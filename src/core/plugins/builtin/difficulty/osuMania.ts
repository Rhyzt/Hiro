// Ported 1:1 from ppy/osu (osu.Game.Rulesets.Mania.Difficulty, Version 20241007).
// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.

import { isHoldNote, noteEnd, type Chart, type Note } from "../../../model";
import type { AnalysisSeriesPoint } from "../../types";
import type {
    DifficultyBreakdownItem,
    DifficultyCalculator,
    DifficultyCalcOptions,
    DifficultyReport,
    HardestSection,
} from "./types";
import { buildTimeline, playableChartNotes } from "./types";

const DIFFICULTY_MULTIPLIER = 0.018;
const INDIVIDUAL_DECAY_BASE = 0.125;
const OVERALL_DECAY_BASE = 0.3;
const RELEASE_THRESHOLD_MS = 30;
const RELEASE_LOGISTIC_MULT = 0.27;
const SECTION_LENGTH_MS = 400;
const DECAY_WEIGHT = 0.9;
const MAX_CURVE_POINTS = 240;
const MAX_HARDEST_SECTIONS = 10;

interface RawManiaObject {
    id: number;
    column: number;
    rawStartTime: number;
    rawEndTime: number;
}

interface ManiaDifficultyObject {
    id: number;
    index: number;
    column: number;
    rawStartTime: number;
    startTime: number;
    endTime: number;
    deltaTime: number;
    columnStrainTime: number;
    previousHitObjects: (ManiaDifficultyObject | null)[];
}

interface SectionRecord {
    sectionEndScaled: number;
    peakStrain: number;
    noteIds: number[];
}

interface CoreStrainOutput {
    starRating: number;
    maxCombo: number;
    peakStrain: number;
    avgStrain: number;
    sections: SectionRecord[];
    columnPeakStrain: number[];
    columnPeakTimeMs: number[];
    columnPeakNoteIds: number[][];
}

// osu.Framework.Utils.Precision.DefinitelyBigger(value1, value2, 1)
function definitelyBigger(a: number, b: number, acceptableDiff = 1): boolean {
    return a - acceptableDiff > b;
}

// osu.Game.Rulesets.Difficulty.Utils.DiffUtils.Logistic
function logistic(
    x: number,
    midpointOffset: number,
    multiplier: number,
    maxValue = 1,
): number {
    return maxValue / (1 + Math.exp(multiplier * (midpointOffset - x)));
}

function applyDecay(value: number, deltaMs: number, decayBase: number): number {
    return value * Math.pow(decayBase, deltaMs / 1000);
}

// IndividualStrainEvaluator.EvaluateDifficultyOf
function evaluateIndividualStrain(current: ManiaDifficultyObject): number {
    const startTime = current.startTime;
    const endTime = current.endTime;
    let holdFactor = 1.0;

    for (const prev of current.previousHitObjects) {
        if (prev === null) continue;
        if (
            definitelyBigger(prev.endTime, endTime, 1) &&
            definitelyBigger(startTime, prev.startTime, 1)
        ) {
            holdFactor = 1.25;
            break;
        }
    }

    return 2.0 * holdFactor;
}

// OverallStrainEvaluator.EvaluateDifficultyOf
function evaluateOverallStrain(current: ManiaDifficultyObject): number {
    const startTime = current.startTime;
    const endTime = current.endTime;
    let isOverlapping = false;
    let closestEndTime = Math.abs(endTime - startTime);
    let holdFactor = 1.0;
    let holdAddition = 0;

    for (const prev of current.previousHitObjects) {
        if (prev === null) continue;

        isOverlapping =
            isOverlapping ||
            (definitelyBigger(prev.endTime, startTime, 1) &&
                definitelyBigger(endTime, prev.endTime, 1) &&
                definitelyBigger(startTime, prev.startTime, 1));

        if (
            definitelyBigger(prev.endTime, endTime, 1) &&
            definitelyBigger(startTime, prev.startTime, 1)
        ) {
            holdFactor = 1.25;
        }

        closestEndTime = Math.min(
            closestEndTime,
            Math.abs(endTime - prev.endTime),
        );
    }

    if (isOverlapping) {
        holdAddition = logistic(
            closestEndTime,
            RELEASE_THRESHOLD_MS,
            RELEASE_LOGISTIC_MULT,
        );
    }

    return (1 + holdAddition) * holdFactor;
}

function createDifficultyObjects(
    rawObjects: readonly RawManiaObject[],
    totalColumns: number,
    clockRate: number,
): ManiaDifficultyObject[] {
    // Stable sort matching LegacySortHelper((a, b) => Round(a.StartTime) - Round(b.StartTime))
    const sorted = [...rawObjects].sort(
        (a, b) => Math.round(a.rawStartTime) - Math.round(b.rawStartTime),
    );

    const objects: ManiaDifficultyObject[] = [];
    const perColumnLast: (ManiaDifficultyObject | null)[] = new Array(
        totalColumns,
    ).fill(null);

    for (let i = 1; i < sorted.length; i++) {
        const hitObject = sorted[i];
        const lastObject = sorted[i - 1];
        const index = objects.length;
        const col = hitObject.column;

        const startTime = hitObject.rawStartTime / clockRate;
        const endTime = hitObject.rawEndTime / clockRate;
        const deltaTime =
            (hitObject.rawStartTime - lastObject.rawStartTime) / clockRate;

        const prevInCol = perColumnLast[col];
        const columnStrainTime =
            prevInCol !== null ? startTime - prevInCol.startTime : startTime;

        const previousHitObjects: (ManiaDifficultyObject | null)[] =
            index > 0
                ? [...objects[index - 1].previousHitObjects]
                : new Array<ManiaDifficultyObject | null>(totalColumns).fill(
                      null,
                  );

        if (index > 0) {
            const prevNote = objects[index - 1];
            // Intentionally depends on processing order to match live osu!mania.
            previousHitObjects[prevNote.column] = prevNote;
        }

        const obj: ManiaDifficultyObject = {
            id: hitObject.id,
            index,
            column: col,
            rawStartTime: hitObject.rawStartTime,
            startTime,
            endTime,
            deltaTime,
            columnStrainTime,
            previousHitObjects,
        };

        objects.push(obj);
        perColumnLast[col] = obj;
    }

    return objects;
}

function computeOsuManiaCore(
    notes: readonly Note[],
    keyCount: number,
    clockRate: number,
    treatAsRice: boolean,
): CoreStrainOutput {
    const totalColumns = Math.max(1, keyCount);
    const columnPeakStrain = new Array<number>(totalColumns).fill(0);
    const columnPeakTimeMs = new Array<number>(totalColumns).fill(0);
    const columnPeakNoteIds: number[][] = Array.from(
        { length: totalColumns },
        () => [],
    );

    const rawObjects: RawManiaObject[] = [];
    let maxCombo = 0;

    for (const n of notes) {
        if (n.lane < 0 || n.lane >= totalColumns || n.type === "mine") continue;
        const rawEnd = treatAsRice ? n.time : Math.max(n.time, noteEnd(n));
        rawObjects.push({
            id: n.id,
            column: n.lane,
            rawStartTime: n.time,
            rawEndTime: rawEnd,
        });
        if (!treatAsRice && isHoldNote(n) && rawEnd > n.time) {
            maxCombo += 1 + Math.trunc((rawEnd - n.time) / 100);
        } else {
            maxCombo += 1;
        }
    }

    const objects = createDifficultyObjects(
        rawObjects,
        totalColumns,
        clockRate,
    );

    if (objects.length === 0) {
        return {
            starRating: 0,
            maxCombo,
            peakStrain: 0,
            avgStrain: 0,
            sections: [],
            columnPeakStrain,
            columnPeakTimeMs,
            columnPeakNoteIds,
        };
    }

    const individualStrains = new Array<number>(totalColumns).fill(0);
    let highestIndividualStrain = 0;
    let overallStrain = 1;

    const sections: SectionRecord[] = [];
    let currentSectionEnd = 0;
    let currentSectionPeak = 0;
    let currentSectionIds: number[] = [];

    const saveCurrentPeak = (endScaled: number) => {
        sections.push({
            sectionEndScaled: endScaled,
            peakStrain: currentSectionPeak,
            noteIds: currentSectionIds,
        });
        currentSectionIds = [];
    };

    for (let i = 0; i < objects.length; i++) {
        const current = objects[i];

        if (current.index === 0) {
            currentSectionEnd =
                Math.ceil(current.startTime / SECTION_LENGTH_MS) *
                SECTION_LENGTH_MS;
        }

        while (current.startTime > currentSectionEnd) {
            saveCurrentPeak(currentSectionEnd);
            const prevStart = objects[i - 1].startTime;
            const decayDelta = currentSectionEnd - prevStart;
            currentSectionPeak =
                applyDecay(
                    highestIndividualStrain,
                    decayDelta,
                    INDIVIDUAL_DECAY_BASE,
                ) + applyDecay(overallStrain, decayDelta, OVERALL_DECAY_BASE);
            currentSectionEnd += SECTION_LENGTH_MS;
        }

        const col = current.column;
        individualStrains[col] =
            applyDecay(
                individualStrains[col],
                current.columnStrainTime,
                INDIVIDUAL_DECAY_BASE,
            ) + evaluateIndividualStrain(current);

        // Chord handling: take max individual strain for simultaneous notes (DeltaTime <= 1 ms)
        highestIndividualStrain =
            current.deltaTime <= 1
                ? Math.max(highestIndividualStrain, individualStrains[col])
                : individualStrains[col];

        overallStrain =
            applyDecay(overallStrain, current.deltaTime, OVERALL_DECAY_BASE) +
            evaluateOverallStrain(current);

        const currentStrain = highestIndividualStrain + overallStrain;

        if (currentStrain > currentSectionPeak) {
            currentSectionPeak = currentStrain;
        }
        currentSectionIds.push(current.id);

        if (individualStrains[col] > columnPeakStrain[col]) {
            columnPeakStrain[col] = individualStrains[col];
            columnPeakTimeMs[col] = current.rawStartTime;
            columnPeakNoteIds[col] = [current.id];
        }
    }

    saveCurrentPeak(currentSectionEnd);

    // StrainSkill.DifficultyValue(): filter > 0, sort descending, weight *= 0.9
    const positivePeaks = sections
        .map((s) => s.peakStrain)
        .filter((p) => p > 0)
        .sort((a, b) => b - a);

    let difficulty = 0;
    let weight = 1;
    let sum = 0;
    for (const strain of positivePeaks) {
        difficulty += strain * weight;
        weight *= DECAY_WEIGHT;
        sum += strain;
    }

    const starRating = difficulty * DIFFICULTY_MULTIPLIER;
    const peakStrain = positivePeaks[0] ?? 0;
    const avgStrain = positivePeaks.length > 0 ? sum / positivePeaks.length : 0;

    return {
        starRating,
        maxCombo,
        peakStrain,
        avgStrain,
        sections,
        columnPeakStrain,
        columnPeakTimeMs,
        columnPeakNoteIds,
    };
}

function downsampleCurve(
    sections: readonly SectionRecord[],
    rate: number,
): AnalysisSeriesPoint[] {
    if (sections.length === 0) return [];
    const stride = Math.max(1, Math.ceil(sections.length / MAX_CURVE_POINTS));
    const points: AnalysisSeriesPoint[] = [];

    for (let i = 0; i < sections.length; i += stride) {
        let best = sections[i];
        const end = Math.min(sections.length, i + stride);
        for (let j = i + 1; j < end; j++) {
            if (sections[j].peakStrain > best.peakStrain) {
                best = sections[j];
            }
        }
        const timeMs = Math.max(
            0,
            Math.round((best.sectionEndScaled - SECTION_LENGTH_MS) * rate),
        );
        points.push({
            timeMs,
            value: best.peakStrain,
            label: `${best.peakStrain.toFixed(1)} strain`,
        });
    }

    return points;
}

// Star rating a chart would get by holding `strain` in every section:
// difficulty is the sum of strain * 0.9^n, which tends to strain * 10.
// Hiro's own reading of the strain (osu! has no official per-section SR).
export function strainToStarRating(strain: number): number {
    return (strain / (1 - DECAY_WEIGHT)) * DIFFICULTY_MULTIPLIER;
}

export function calculateOsuManiaDifficulty(
    chart: Chart,
    options: DifficultyCalcOptions,
): DifficultyReport {
    const rate = Math.min(3, Math.max(0.1, options.rate || 1));
    const keyCount = Math.max(1, chart.keyCount);

    const playableNotes = playableChartNotes(chart);
    const core = computeOsuManiaCore(playableNotes, keyCount, rate, false);
    const hasLns = playableNotes.some((n) => isHoldNote(n));
    const riceCore = hasLns
        ? computeOsuManiaCore(playableNotes, keyCount, rate, true)
        : core;
    const lnBonus = Math.max(0, core.starRating - riceCore.starRating);

    let firstTime = Infinity;
    let lastTime = 0;
    for (const n of playableNotes) {
        if (n.time < firstTime) firstTime = n.time;
        const end = noteEnd(n);
        if (end > lastTime) lastTime = end;
    }
    const activeSec =
        Number.isFinite(firstTime) && lastTime > firstTime
            ? (lastTime - firstTime) / 1000 / rate
            : 1;
    const overallNps = playableNotes.length / Math.max(0.5, activeSec);

    const avgColPeak =
        core.columnPeakStrain.reduce((acc, v) => acc + v, 0) / keyCount;
    const breakdown: DifficultyBreakdownItem[] = core.columnPeakStrain.map(
        (val, lane) => ({
            label: `K${lane + 1}`,
            value: val,
            valueLabel: val.toFixed(1),
            ...(avgColPeak > 0 && val >= avgColPeak * 1.2
                ? { color: "#f0a85a" }
                : {}),
            ...(val > 0 ? { timeMs: core.columnPeakTimeMs[lane] } : {}),
            ...(core.columnPeakNoteIds[lane].length > 0
                ? { noteIds: core.columnPeakNoteIds[lane] }
                : {}),
        }),
    );

    const hardestSections: HardestSection[] = [...core.sections]
        .filter((s) => s.noteIds.length > 0 && s.peakStrain > 0)
        .sort((a, b) => b.peakStrain - a.peakStrain)
        .slice(0, MAX_HARDEST_SECTIONS)
        .map((s) => {
            const startMs = Math.max(
                0,
                Math.round((s.sectionEndScaled - SECTION_LENGTH_MS) * rate),
            );
            const endMs = Math.max(
                startMs,
                Math.round(s.sectionEndScaled * rate),
            );
            return {
                startMs,
                endMs,
                strain: s.peakStrain,
                noteCount: s.noteIds.length,
                noteIds: s.noteIds,
            };
        });

    const srAccent =
        core.starRating >= 6
            ? "danger"
            : core.starRating >= 4
              ? "warn"
              : "accent";

    return {
        calculatorId: "osu-mania",
        calculatorName: "osu!mania",
        rating: Math.round(core.starRating * 100) / 100,
        unit: "★",
        rate,
        overallNps,
        peakStrain: core.peakStrain,
        avgStrain: core.avgStrain,
        metrics: [
            {
                label: "Star Rating",
                value: `${core.starRating.toFixed(2)}★`,
                hint: `Exact osu!mania v20241007 SR at ${rate.toFixed(2)}x · Max Combo ${core.maxCombo}`,
                accent: srAccent,
            },
            {
                label: "LN Impact",
                value: hasLns ? `+${lnBonus.toFixed(2)}★` : "0.00★",
                hint: hasLns
                    ? `Rice-only baseline: ${riceCore.starRating.toFixed(2)}★`
                    : "Chart contains only rice notes",
                accent: lnBonus >= 0.35 ? "warn" : "default",
            },
            {
                label: "Peak Strain",
                value: core.peakStrain.toFixed(1),
                hint: `Average 400ms section strain: ${core.avgStrain.toFixed(1)}`,
            },
            {
                label: "Avg NPS",
                value: `${overallNps.toFixed(1)}/s`,
                hint: `Effective rate ${rate.toFixed(2)}x · Max Combo ${core.maxCombo}`,
            },
        ],
        breakdownTitle: "Peak column strain (click to jump)",
        breakdown,
        strainCurve: downsampleCurve(core.sections, rate),
        strainMaxTimeMs: Math.max(1, lastTime),
        hardestSections,
        timeline: buildTimeline(
            playableNotes,
            core.sections.map((s) => ({
                noteIds: s.noteIds,
                value: strainToStarRating(s.peakStrain),
            })),
        ),
    };
}

export const osuManiaCalculator: DifficultyCalculator = {
    id: "osu-mania",
    name: "osu!mania (v20241007 SR)",
    shortName: "osu!mania",
    unit: "★",
    description:
        "Exact port of osu!lazer ManiaDifficultyCalculator v20241007 (individual + overall strain decay, chord max-strain, LN holdFactor, and 30ms sigmoid release bonus).",
    workerSafe: true,
    compute: calculateOsuManiaDifficulty,
};
