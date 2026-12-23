/*
 * Ported from Quaver.API (DifficultyProcessorKeys v0.0.5).
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Copyright (c) 2017-2018 Swan & The Quaver Team <support@quavergame.com>.
 */

import { isHoldNote, noteEnd, type Chart } from "../../../model";
import type { AnalysisSeriesPoint } from "../../types";
import type {
    DifficultyBreakdownItem,
    DifficultyCalculator,
    DifficultyCalcOptions,
    DifficultyReport,
    HardestSection,
} from "./types";
import { buildTimeline, playableChartNotes } from "./types";

const SECONDS_TO_MILLISECONDS = 1000;
const BIN_SIZE_MS = 1000;
const MAX_CURVE_POINTS = 240;
const MAX_HARDEST_SECTIONS = 10;

// StrainConstantsKeys defaults (Quaver.API v0.0.5)
const CONSTANTS = {
    lnEndThresholdMs: 42,
    chordClumpToleranceMs: 8,

    // Simple Jack
    sJackLowerBoundaryMs: 40,
    sJackUpperBoundaryMs: 320,
    sJackMaxStrainValue: 68,
    sJackCurveExponential: 1.17,

    // Tech Jack
    tJackLowerBoundaryMs: 40,
    tJackUpperBoundaryMs: 330,
    tJackMaxStrainValue: 70,
    tJackCurveExponential: 1.14,

    // Roll / Trill
    rollLowerBoundaryMs: 30,
    rollUpperBoundaryMs: 230,
    rollMaxStrainValue: 55,
    rollCurveExponential: 1.13,

    // Bracket
    bracketLowerBoundaryMs: 30,
    bracketUpperBoundaryMs: 230,
    bracketMaxStrainValue: 56,
    bracketCurveExponential: 1.13,

    // LN
    lnBaseMultiplier: 0.6,
    lnLayerToleranceMs: 60,
    lnLayerThresholdMs: 93.7,
    lnReleaseAfterMultiplier: 1.0,
    lnReleaseBeforeMultiplier: 1.3,
    lnTapMultiplier: 1.05,

    // LongJack Manipulation (Vibro)
    vibroActionDurationMs: 88.2,
    vibroActionToleranceMs: 88.2,
    vibroMultiplier: 0.75,
    vibroLengthMultiplier: 0.3,
    vibroMaxLength: 6,

    // Roll Manipulation
    rollRatioToleranceMs: 2,
    rollRatioMultiplier: 0.25,
    rollLengthMultiplier: 0.6,
    rollMaxLength: 14,
} as const;

const enum Hand {
    Left = 0,
    Right = 1,
    Ambiguous = 2,
}

const enum FingerAction {
    None = 0,
    SimpleJack = 1,
    TechnicalJack = 2,
    Roll = 3,
    Bracket = 4,
}

const enum LnLayerType {
    None = 0,
    InsideRelease = 1,
    OutsideRelease = 2,
    InsideTap = 3,
}

const FINGER_NONE = 0;
const FINGER_THUMB = 1 << 4;

interface QssHitObject {
    id: number;
    lane: number; // 1-based (Quaver convention)
    startTime: number; // raw ms
    endTime: number; // raw ms (0 for rice notes, matching Quaver.API)
    fingerState: number;
    lnLayerType: LnLayerType;
    lnStrainMultiplier: number;
    strainValue: number;
}

class StrainSolverData {
    hitObjects: QssHitObject[];
    nextOnHand: StrainSolverData | null = null;
    startTime: number;
    endTime: number;
    actionStrainCoefficient = 1;
    patternStrainMultiplier = 1;
    rollManipulationStrainMultiplier = 1;
    jackManipulationStrainMultiplier = 1;
    totalStrainValue = 0;
    hand: Hand = Hand.Left;
    fingerAction: FingerAction = FingerAction.None;
    fingerActionDurationMs = 0;
    fingerState = FINGER_NONE;

    constructor(hitOb: QssHitObject, rate: number) {
        this.startTime = hitOb.startTime / rate;
        this.endTime = hitOb.endTime / rate;
        this.hitObjects = [hitOb];
    }

    get handChord(): boolean {
        return this.hitObjects.length > 1;
    }

    solveFingerState(): void {
        for (const hitOb of this.hitObjects) {
            this.fingerState |= hitOb.fingerState;
        }
    }

    calculateStrainValue(): void {
        for (const hitOb of this.hitObjects) {
            hitOb.strainValue =
                this.actionStrainCoefficient *
                this.patternStrainMultiplier *
                this.rollManipulationStrainMultiplier *
                this.jackManipulationStrainMultiplier *
                hitOb.lnStrainMultiplier;
            this.totalStrainValue += hitOb.strainValue;
        }
        this.totalStrainValue /= this.hitObjects.length;
    }
}

interface QssBinSummary {
    startScaled: number;
    endScaled: number;
    avgStrain: number;
    noteIds: number[];
}

function laneToHand(lane: number, keyCount: number): Hand {
    const half = Math.floor(keyCount / 2);
    if (keyCount % 2 === 0) {
        return lane <= half ? Hand.Left : Hand.Right;
    }
    if (lane <= half) return Hand.Left;
    if (lane === half + 1) return Hand.Ambiguous;
    return Hand.Right;
}

function laneToFinger(lane: number, keyCount: number): number {
    const half = Math.floor(keyCount / 2);
    if (keyCount <= 9) {
        if (keyCount % 2 === 0) {
            return lane <= half ? 1 << (half - lane) : 1 << (lane - (half + 1));
        }
        if (lane <= half) return 1 << (half - lane);
        if (lane === half + 1) return FINGER_THUMB;
        return 1 << (lane - (half + 2));
    }

    if (keyCount === 10) {
        if (lane <= half - 1) return 1 << (half - 1 - lane);
        if (lane === half || lane === half + 1) return FINGER_THUMB;
        return 1 << (lane - (half + 2));
    }

    // Graceful extension for Hiro keymodes > 10K (Quaver natively supports 1K..10K)
    if (keyCount % 2 === 0) {
        const offset = lane <= half ? half - lane : lane - (half + 1);
        return 1 << (offset % 30);
    }
    if (lane === half + 1) return FINGER_THUMB;
    const offset = lane <= half ? half - lane : lane - (half + 2);
    return 1 << (offset % 30);
}

interface PreparedNote {
    id: number;
    lane: number; // 1-based
    startTime: number;
    endTime: number; // 0 for rice
}

class QssProcessor {
    readonly keyCount: number;
    readonly notes: readonly PreparedNote[];
    readonly mapLength: number;

    strainSolverData: StrainSolverData[] = [];
    averageNoteDensity = 0;
    vibroInaccuracyConfidence = 0;
    rollInaccuracyConfidence = 0;
    lastBins: QssBinSummary[] = [];

    constructor(
        notes: readonly PreparedNote[],
        keyCount: number,
        mapLength: number,
    ) {
        this.notes = notes;
        this.keyCount = keyCount;
        this.mapLength = mapLength;
    }

    solve(rate: number): number {
        if (this.notes.length < 2) return 0;
        if (this.keyCount % 2 === 0) {
            return this.computeForOverallDifficulty(rate, Hand.Right);
        }
        const left = this.computeForOverallDifficulty(rate, Hand.Left);
        const right = this.computeForOverallDifficulty(rate, Hand.Right);
        return (left + right) / 2;
    }

    private computeForOverallDifficulty(
        rate: number,
        assumeHand: Hand,
    ): number {
        this.computeNoteDensityData(rate);
        this.computeBaseStrainStates(rate, assumeHand);
        this.computeForChords();
        this.computeForFingerActions();
        this.computeForRollManipulation();
        this.computeForJackManipulation();
        this.computeForLnMultiplier();
        return this.calculateOverallDifficulty();
    }

    private computeNoteDensityData(rate: number): void {
        // Quaver formula: 1000 * count / (mapLength * (-0.5 * rate + 1.5))
        // Clamped only past 2.9x so extreme Hiro rates (e.g. 3.0x) cannot divide by zero.
        const rateScale = Math.max(0.05, -0.5 * rate + 1.5);
        const denom = this.mapLength * rateScale;
        this.averageNoteDensity =
            denom > 0
                ? (SECONDS_TO_MILLISECONDS * this.notes.length) / denom
                : 0;
    }

    private computeBaseStrainStates(rate: number, assumeHand: Hand): void {
        for (const n of this.notes) {
            const curHitOb: QssHitObject = {
                id: n.id,
                lane: n.lane,
                startTime: n.startTime,
                endTime: n.endTime,
                fingerState: laneToFinger(n.lane, this.keyCount),
                lnLayerType: LnLayerType.None,
                lnStrainMultiplier: 1,
                strainValue: 0,
            };
            const curStrainData = new StrainSolverData(curHitOb, rate);
            const hand = laneToHand(n.lane, this.keyCount);
            curStrainData.hand = hand === Hand.Ambiguous ? assumeHand : hand;
            this.strainSolverData.push(curStrainData);
        }
    }

    private computeForChords(): void {
        const data = this.strainSolverData;
        for (let i = 0; i < data.length - 1; i++) {
            for (let j = i + 1; j < data.length; j++) {
                const msDiff = data[j].startTime - data[i].startTime;
                if (msDiff > CONSTANTS.chordClumpToleranceMs) break;

                if (Math.abs(msDiff) <= CONSTANTS.chordClumpToleranceMs) {
                    if (data[i].hand === data[j].hand) {
                        for (const k of data[j].hitObjects) {
                            let sameStateFound = false;
                            for (const l of data[i].hitObjects) {
                                if (l.fingerState === k.fingerState) {
                                    sameStateFound = true;
                                }
                            }
                            if (!sameStateFound) {
                                data[i].hitObjects.push(k);
                            }
                        }
                        // Matches Quaver.API's RemoveAt(j) without decrementing j
                        data.splice(j, 1);
                    }
                }
            }
        }

        for (let i = 0; i < data.length; i++) {
            data[i].solveFingerState();
        }
    }

    private computeForFingerActions(): void {
        const data = this.strainSolverData;
        for (let i = 0; i < data.length - 1; i++) {
            const cur = data[i];
            for (let j = i + 1; j < data.length; j++) {
                const next = data[j];
                if (cur.hand === next.hand && next.startTime > cur.startTime) {
                    const actionJackFound =
                        (cur.fingerState & next.fingerState) !== 0;
                    const actionChordFound = cur.handChord || next.handChord;
                    const actionSameState =
                        cur.fingerState === next.fingerState;
                    const actionDuration = next.startTime - cur.startTime;

                    cur.nextOnHand = next;
                    cur.fingerActionDurationMs = actionDuration;

                    if (!actionChordFound && !actionSameState) {
                        cur.fingerAction = FingerAction.Roll;
                        cur.actionStrainCoefficient = this.getCoefficientValue(
                            actionDuration,
                            CONSTANTS.rollLowerBoundaryMs,
                            CONSTANTS.rollUpperBoundaryMs,
                            CONSTANTS.rollMaxStrainValue,
                            CONSTANTS.rollCurveExponential,
                        );
                    } else if (actionSameState) {
                        cur.fingerAction = FingerAction.SimpleJack;
                        cur.actionStrainCoefficient = this.getCoefficientValue(
                            actionDuration,
                            CONSTANTS.sJackLowerBoundaryMs,
                            CONSTANTS.sJackUpperBoundaryMs,
                            CONSTANTS.sJackMaxStrainValue,
                            CONSTANTS.sJackCurveExponential,
                        );
                    } else if (actionJackFound) {
                        cur.fingerAction = FingerAction.TechnicalJack;
                        cur.actionStrainCoefficient = this.getCoefficientValue(
                            actionDuration,
                            CONSTANTS.tJackLowerBoundaryMs,
                            CONSTANTS.tJackUpperBoundaryMs,
                            CONSTANTS.tJackMaxStrainValue,
                            CONSTANTS.tJackCurveExponential,
                        );
                    } else {
                        cur.fingerAction = FingerAction.Bracket;
                        cur.actionStrainCoefficient = this.getCoefficientValue(
                            actionDuration,
                            CONSTANTS.bracketLowerBoundaryMs,
                            CONSTANTS.bracketUpperBoundaryMs,
                            CONSTANTS.bracketMaxStrainValue,
                            CONSTANTS.bracketCurveExponential,
                        );
                    }

                    break;
                }
            }
        }
    }

    private computeForRollManipulation(): void {
        let manipulationIndex = 0;

        for (const data of this.strainSolverData) {
            let manipulationFound = false;

            const middle = data.nextOnHand;
            const last = middle?.nextOnHand ?? null;
            if (middle !== null && last !== null) {
                if (
                    data.fingerAction === FingerAction.Roll &&
                    middle.fingerAction === FingerAction.Roll &&
                    data.fingerState === last.fingerState &&
                    data.fingerActionDurationMs > 0 &&
                    middle.fingerActionDurationMs > 0
                ) {
                    const durationRatio = Math.max(
                        data.fingerActionDurationMs /
                            middle.fingerActionDurationMs,
                        middle.fingerActionDurationMs /
                            data.fingerActionDurationMs,
                    );

                    if (durationRatio >= CONSTANTS.rollRatioToleranceMs) {
                        const durationMultiplier =
                            1 /
                            (1 +
                                (durationRatio - 1) *
                                    CONSTANTS.rollRatioMultiplier);
                        const manipulationFoundRatio =
                            1 -
                            (manipulationIndex / CONSTANTS.rollMaxLength) *
                                (1 - CONSTANTS.rollLengthMultiplier);
                        data.rollManipulationStrainMultiplier =
                            durationMultiplier * manipulationFoundRatio;

                        manipulationFound = true;
                        this.rollInaccuracyConfidence++;

                        if (manipulationIndex < CONSTANTS.rollMaxLength) {
                            manipulationIndex++;
                        }
                    }
                }
            }

            if (!manipulationFound && manipulationIndex > 0) {
                manipulationIndex--;
            }
        }
    }

    private computeForJackManipulation(): void {
        let longJackSize = 0;

        for (const data of this.strainSolverData) {
            let manipulationFound = false;

            if (data.nextOnHand !== null) {
                const next = data.nextOnHand;
                if (
                    data.fingerAction === FingerAction.SimpleJack &&
                    next.fingerAction === FingerAction.SimpleJack
                ) {
                    const durationValue = Math.min(
                        1,
                        Math.max(
                            0,
                            (CONSTANTS.vibroActionDurationMs +
                                CONSTANTS.vibroActionToleranceMs -
                                data.fingerActionDurationMs) /
                                CONSTANTS.vibroActionToleranceMs,
                        ),
                    );

                    const durationMultiplier =
                        1 - durationValue * (1 - CONSTANTS.vibroMultiplier);
                    const manipulationFoundRatio =
                        1 -
                        (longJackSize / CONSTANTS.vibroMaxLength) *
                            (1 - CONSTANTS.vibroLengthMultiplier);

                    // Intentionally assigns RollManipulationStrainMultiplier to match Quaver.API v0.0.5
                    data.rollManipulationStrainMultiplier =
                        durationMultiplier * manipulationFoundRatio;

                    manipulationFound = true;
                    this.vibroInaccuracyConfidence++;

                    if (longJackSize < CONSTANTS.vibroMaxLength) {
                        longJackSize++;
                    }
                }
            }

            if (!manipulationFound) {
                longJackSize = 0;
            }
        }
    }

    private computeForLnMultiplier(): void {
        for (const data of this.strainSolverData) {
            if (data.endTime > data.startTime) {
                const durationValue =
                    1 -
                    Math.min(
                        1,
                        Math.max(
                            0,
                            (CONSTANTS.lnLayerThresholdMs +
                                CONSTANTS.lnLayerToleranceMs -
                                (data.endTime - data.startTime)) /
                                CONSTANTS.lnLayerToleranceMs,
                        ),
                    );
                const baseMultiplier =
                    1 + durationValue * CONSTANTS.lnBaseMultiplier;

                for (const k of data.hitObjects) {
                    k.lnStrainMultiplier = baseMultiplier;
                }

                const next = data.nextOnHand;
                if (
                    next !== null &&
                    next.startTime <
                        data.endTime - CONSTANTS.lnEndThresholdMs &&
                    next.startTime >=
                        data.startTime + CONSTANTS.lnEndThresholdMs
                ) {
                    if (
                        next.endTime >
                        data.endTime + CONSTANTS.lnEndThresholdMs
                    ) {
                        for (const k of data.hitObjects) {
                            k.lnLayerType = LnLayerType.OutsideRelease;
                            k.lnStrainMultiplier *=
                                CONSTANTS.lnReleaseAfterMultiplier;
                        }
                    } else if (next.endTime > 0) {
                        for (const k of data.hitObjects) {
                            k.lnLayerType = LnLayerType.InsideRelease;
                            k.lnStrainMultiplier *=
                                CONSTANTS.lnReleaseBeforeMultiplier;
                        }
                    } else {
                        for (const k of data.hitObjects) {
                            k.lnLayerType = LnLayerType.InsideTap;
                            k.lnStrainMultiplier *= CONSTANTS.lnTapMultiplier;
                        }
                    }
                }
            }
        }
    }

    private calculateOverallDifficulty(): number {
        const data = this.strainSolverData;
        if (data.length === 0) return 0;

        for (const d of data) {
            d.calculateStrainValue();
        }

        let diffSum = 0;
        let diffCount = 0;
        let mapStart = Infinity;
        let mapEnd = -Infinity;

        for (const d of data) {
            if (d.hand === Hand.Left || d.hand === Hand.Right) {
                diffSum += d.totalStrainValue;
                diffCount++;
            }
            if (d.startTime < mapStart) mapStart = d.startTime;
            const end = Math.max(d.startTime, d.endTime);
            if (end > mapEnd) mapEnd = end;
        }

        let calculatedDiff = diffCount > 0 ? diffSum / diffCount : 0;

        const bins: number[] = [];
        const binSummaries: QssBinSummary[] = [];
        const useFallback = this.keyCount % 2 === 1;

        let leftIndex = 0;
        let rightIndex = 0;
        while (
            leftIndex < data.length &&
            data[leftIndex].startTime < mapStart
        ) {
            leftIndex++;
        }

        for (let t = mapStart; t < mapEnd; t += BIN_SIZE_MS) {
            let valuesInBin: StrainSolverData[];
            if (useFallback) {
                valuesInBin = data.filter(
                    (s) => s.startTime >= t && s.startTime < t + BIN_SIZE_MS,
                );
            } else {
                while (
                    rightIndex < data.length - 1 &&
                    data[rightIndex + 1].startTime < t + BIN_SIZE_MS
                ) {
                    rightIndex++;
                }

                if (leftIndex >= data.length) {
                    bins.push(0);
                    binSummaries.push({
                        startScaled: t,
                        endScaled: t + BIN_SIZE_MS,
                        avgStrain: 0,
                        noteIds: [],
                    });
                    continue;
                }

                const count = Math.max(0, rightIndex - leftIndex + 1);
                valuesInBin = data.slice(leftIndex, leftIndex + count);
            }

            let binAvg = 0;
            const noteIdSet = new Set<number>();
            if (valuesInBin.length > 0) {
                let sum = 0;
                for (const v of valuesInBin) {
                    sum += v.totalStrainValue;
                    for (const ho of v.hitObjects) noteIdSet.add(ho.id);
                }
                binAvg = sum / valuesInBin.length;
            }

            bins.push(binAvg);
            binSummaries.push({
                startScaled: t,
                endScaled: t + BIN_SIZE_MS,
                avgStrain: binAvg,
                noteIds: [...noteIdSet],
            });
            leftIndex = rightIndex + 1;
        }

        this.lastBins = binSummaries;

        const positiveBins = bins.filter((s) => s > 0);
        if (positiveBins.length === 0) return 0;

        const cutoffPos = Math.floor(bins.length * 0.4);
        const top40 = [...bins].sort((a, b) => b - a).slice(0, cutoffPos);
        const easyRatingCutoff =
            top40.length > 0
                ? top40.reduce((acc, v) => acc + v, 0) / top40.length
                : 0;

        let contSum = 0;
        for (const s of positiveBins) {
            contSum += Math.sqrt(s / easyRatingCutoff);
        }
        const continuity = contSum / positiveBins.length;

        const maxContinuity = 1.0;
        const avgContinuity = 0.85;
        const minContinuity = 0.6;
        const maxAdjustment = 1.05;
        const avgAdjustment = 1.0;
        const minAdjustment = 0.9;

        let continuityAdjustment: number;
        if (continuity > avgContinuity) {
            const continuityFactor =
                1 -
                (continuity - avgContinuity) / (maxContinuity - avgContinuity);
            continuityAdjustment = Math.min(
                avgAdjustment,
                Math.max(
                    minAdjustment,
                    continuityFactor * (avgAdjustment - minAdjustment) +
                        minAdjustment,
                ),
            );
        } else {
            const continuityFactor =
                1 -
                (continuity - minContinuity) / (avgContinuity - minContinuity);
            continuityAdjustment = Math.min(
                maxAdjustment,
                Math.max(
                    avgAdjustment,
                    continuityFactor * (maxAdjustment - avgAdjustment) +
                        avgAdjustment,
                ),
            );
        }

        calculatedDiff *= continuityAdjustment;

        const maxShortMapAdjustment = 0.75;
        const shortMapThreshold = 60 * SECONDS_TO_MILLISECONDS;
        const trueDrainTime = bins.length * continuity * BIN_SIZE_MS;
        const shortMapAdjustment = Math.min(
            1,
            Math.max(
                maxShortMapAdjustment,
                0.25 * Math.sqrt(trueDrainTime / shortMapThreshold) + 0.75,
            ),
        );

        calculatedDiff *= shortMapAdjustment;
        return Number.isFinite(calculatedDiff) ? calculatedDiff : 0;
    }

    private getCoefficientValue(
        duration: number,
        xMin: number,
        xMax: number,
        strainMax: number,
        exp: number,
    ): number {
        const lowestDifficulty = 1;
        const densityMultiplier = 0.266;
        const densityDifficultyMin = 0.4;

        const ratio = Math.max(0, 1 - (duration - xMin) / (xMax - xMin));

        if (ratio === 0 && this.averageNoteDensity < 4) {
            if (this.averageNoteDensity < 1) return densityDifficultyMin;
            return this.averageNoteDensity * densityMultiplier + 0.134;
        }

        return (
            lowestDifficulty +
            (strainMax - lowestDifficulty) * Math.pow(ratio, exp)
        );
    }
}

export function calculateQuaverDifficulty(
    chart: Chart,
    options: DifficultyCalcOptions,
): DifficultyReport {
    const rate = Math.min(3, Math.max(0.1, options.rate || 1));
    const keyCount = Math.max(1, chart.keyCount);

    const playableNotes = playableChartNotes(chart).filter(
        (n) => n.lane >= 0 && n.lane < keyCount,
    );

    const prepared: PreparedNote[] = [...playableNotes]
        .sort((a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id)
        .map((n) => ({
            id: n.id,
            lane: n.lane + 1,
            startTime: Math.max(0, n.time),
            endTime: isHoldNote(n) ? Math.max(n.time, n.release) : 0,
        }));

    if (prepared.length < 2) {
        return {
            calculatorId: "quaver",
            calculatorName: "Quaver",
            rating: 0,
            unit: "QSR",
            rate,
            overallNps: 0,
            peakStrain: 0,
            avgStrain: 0,
            metrics: [
                { label: "Quaver Rating", value: "0.00", accent: "accent" },
                { label: "Left / Right", value: "0% / 0%" },
                { label: "Peak Bin", value: "0.0" },
                { label: "Avg NPS", value: "0.0/s" },
            ],
            breakdownTitle: "Hand & action peak strain",
            breakdown: [],
            strainCurve: [],
            strainMaxTimeMs: 1,
            hardestSections: [],
        };
    }

    let firstMs = Infinity;
    let mapLength = 0;
    for (const n of playableNotes) {
        if (n.time < firstMs) firstMs = n.time;
        const end = noteEnd(n);
        if (end > mapLength) mapLength = end;
    }

    const processor = new QssProcessor(prepared, keyCount, mapLength);
    const rawRating = processor.solve(rate);
    const rating = Math.round(rawRating * 100) / 100;

    // Collect hand balance & per-action peak telemetry from the solved QSS data
    let leftSum = 0;
    let rightSum = 0;
    let leftPeak = 0;
    let rightPeak = 0;
    let leftPeakMs = 0;
    let rightPeakMs = 0;
    let leftPeakIds: number[] = [];
    let rightPeakIds: number[] = [];

    const actionPeaks: Record<
        FingerAction,
        {
            label: string;
            peak: number;
            count: number;
            timeMs: number;
            ids: number[];
        }
    > = {
        [FingerAction.None]: {
            label: "None",
            peak: 0,
            count: 0,
            timeMs: 0,
            ids: [],
        },
        [FingerAction.Roll]: {
            label: "Roll",
            peak: 0,
            count: 0,
            timeMs: 0,
            ids: [],
        },
        [FingerAction.SimpleJack]: {
            label: "S-Jack",
            peak: 0,
            count: 0,
            timeMs: 0,
            ids: [],
        },
        [FingerAction.TechnicalJack]: {
            label: "T-Jack",
            peak: 0,
            count: 0,
            timeMs: 0,
            ids: [],
        },
        [FingerAction.Bracket]: {
            label: "Bracket",
            peak: 0,
            count: 0,
            timeMs: 0,
            ids: [],
        },
    };

    for (const d of processor.strainSolverData) {
        const rawTime = Math.round(d.startTime * rate);
        const ids = d.hitObjects.map((h) => h.id);
        if (d.hand === Hand.Left) {
            leftSum += d.totalStrainValue;
            if (d.totalStrainValue > leftPeak) {
                leftPeak = d.totalStrainValue;
                leftPeakMs = rawTime;
                leftPeakIds = ids;
            }
        } else if (d.hand === Hand.Right) {
            rightSum += d.totalStrainValue;
            if (d.totalStrainValue > rightPeak) {
                rightPeak = d.totalStrainValue;
                rightPeakMs = rawTime;
                rightPeakIds = ids;
            }
        }

        if (d.fingerAction !== FingerAction.None) {
            const bucket = actionPeaks[d.fingerAction];
            bucket.count++;
            if (d.totalStrainValue > bucket.peak) {
                bucket.peak = d.totalStrainValue;
                bucket.timeMs = rawTime;
                bucket.ids = ids;
            }
        }
    }

    const totalHand = leftSum + rightSum;
    const leftPct = totalHand > 0 ? (leftSum / totalHand) * 100 : 0;
    const rightPct = totalHand > 0 ? (rightSum / totalHand) * 100 : 0;

    const breakdown: DifficultyBreakdownItem[] = [
        {
            label: "Left",
            value: leftPeak,
            valueLabel: `${leftPeak.toFixed(1)} (${leftPct.toFixed(0)}%)`,
            ...(leftPeak > 0 ? { timeMs: leftPeakMs } : {}),
            ...(leftPeakIds.length > 0 ? { noteIds: leftPeakIds } : {}),
        },
        {
            label: "Right",
            value: rightPeak,
            valueLabel: `${rightPeak.toFixed(1)} (${rightPct.toFixed(0)}%)`,
            ...(rightPeak > 0 ? { timeMs: rightPeakMs } : {}),
            ...(rightPeakIds.length > 0 ? { noteIds: rightPeakIds } : {}),
        },
    ];

    for (const act of [
        FingerAction.Roll,
        FingerAction.SimpleJack,
        FingerAction.TechnicalJack,
        FingerAction.Bracket,
    ]) {
        const b = actionPeaks[act];
        if (b.count === 0) continue;
        breakdown.push({
            label: b.label,
            value: b.peak,
            valueLabel: `${b.peak.toFixed(1)}`,
            color: "#7be88c",
            timeMs: b.timeMs,
            noteIds: b.ids,
        });
    }

    const bins = processor.lastBins;
    let peakStrain = 0;
    let posSum = 0;
    let posCount = 0;
    for (const b of bins) {
        if (b.avgStrain > peakStrain) peakStrain = b.avgStrain;
        if (b.avgStrain > 0) {
            posSum += b.avgStrain;
            posCount++;
        }
    }
    const avgStrain = posCount > 0 ? posSum / posCount : 0;

    const stride = Math.max(1, Math.ceil(bins.length / MAX_CURVE_POINTS));
    const strainCurve: AnalysisSeriesPoint[] = [];
    for (let i = 0; i < bins.length; i += stride) {
        let best = bins[i];
        const end = Math.min(bins.length, i + stride);
        for (let j = i + 1; j < end; j++) {
            if (bins[j].avgStrain > best.avgStrain) best = bins[j];
        }
        strainCurve.push({
            timeMs: Math.max(0, Math.round(best.startScaled * rate)),
            value: best.avgStrain,
            label: `${best.avgStrain.toFixed(1)} QSR`,
        });
    }

    const hardestSections: HardestSection[] = [...bins]
        .filter((b) => b.noteIds.length > 0 && b.avgStrain > 0)
        .sort((a, b) => b.avgStrain - a.avgStrain)
        .slice(0, MAX_HARDEST_SECTIONS)
        .map((b) => ({
            startMs: Math.max(0, Math.round(b.startScaled * rate)),
            endMs: Math.max(0, Math.round(b.endScaled * rate)),
            strain: b.avgStrain,
            noteCount: b.noteIds.length,
            noteIds: b.noteIds,
        }));

    const activeSec = Math.max(0.5, (mapLength - firstMs) / 1000 / rate);
    const overallNps = prepared.length / activeSec;

    // QSS pattern flags (ComputeForPatternFlags)
    const warnings: string[] = [];
    const dataCount = processor.strainSolverData.length;
    if (dataCount > 0) {
        if (processor.vibroInaccuracyConfidence / dataCount > 0.1) {
            warnings.push(
                "QSS Flag: SimpleVibro (>10% long-jack manipulation detected).",
            );
        }
        if (processor.rollInaccuracyConfidence / dataCount > 0.15) {
            warnings.push("QSS Flag: Rolls (>15% roll manipulation detected).");
        }
    }
    if (keyCount > 10) {
        warnings.push(
            `Quaver.API natively supports 1K–10K; ${keyCount}K uses extended finger bitmasks.`,
        );
    }

    const ratingAccent =
        rawRating >= 28 ? "danger" : rawRating >= 18 ? "warn" : "accent";

    return {
        calculatorId: "quaver",
        calculatorName: "Quaver",
        rating,
        unit: "QSR",
        rate,
        overallNps,
        peakStrain,
        avgStrain,
        metrics: [
            {
                label: "Quaver Rating",
                value: rawRating.toFixed(2),
                hint: `Exact Quaver QSS v0.0.5 difficulty at ${rate.toFixed(2)}x`,
                accent: ratingAccent,
            },
            {
                label: "Left / Right",
                value: `${leftPct.toFixed(0)}% / ${rightPct.toFixed(0)}%`,
                hint: "Share of total QSS strain across Left and Right hands",
            },
            {
                label: "Peak 1s Bin",
                value: peakStrain.toFixed(1),
                hint: `Average active 1s bin: ${avgStrain.toFixed(1)}`,
            },
            {
                label: "Avg NPS",
                value: `${overallNps.toFixed(1)}/s`,
            },
        ],
        breakdownTitle: "Hand & action peak strain (click to jump)",
        breakdown,
        strainCurve,
        strainMaxTimeMs: Math.max(1, mapLength),
        hardestSections,
        timeline: buildTimeline(
            playableNotes,
            bins.map((b) => ({ noteIds: b.noteIds, value: b.avgStrain })),
        ),
        ...(warnings.length > 0 ? { warnings } : {}),
    };
}

export const quaverCalculator: DifficultyCalculator = {
    id: "quaver",
    name: "Quaver (QSS v0.0.5)",
    shortName: "Quaver",
    unit: "QSR",
    description:
        "Exact port of Quaver.API's DifficultyProcessorKeys v0.0.5 (finger actions, chords, LN layering, roll/vibro manipulation, continuity, and short-map scaling).",
    workerSafe: true,
    compute: calculateQuaverDifficulty,
};
