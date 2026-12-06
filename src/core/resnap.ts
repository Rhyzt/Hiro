import {
    isHoldNote,
    noteEnd,
    type Chart,
    type Note,
    type SVPoint,
    type TimingPoint,
} from "./model";
import { isNoteLocked, isRangeLocked, type ChartSection } from "./sections";
import { buildSmBeatClock, cloneSmTiming, roundSmBeat } from "./smTiming";
import { snapTime } from "./timing";
import { clampBpm, roundBpm } from "./timingEdit";

export type ResnapScope = "full" | "selection" | "fromAnchor";

export type ResnapPresetId = "active" | "4+3" | "8+6" | "16+12";

export interface ResnapPresetOption {
    id: ResnapPresetId;
    label: string;
    divisors: readonly number[];
}

export const RESNAP_PRESETS: readonly ResnapPresetOption[] = [
    { id: "active", label: "Active snap", divisors: [] },
    { id: "4+3", label: "1/4 + 1/3", divisors: [4, 3] },
    { id: "8+6", label: "1/8 + 1/6", divisors: [8, 6] },
    { id: "16+12", label: "1/16 + 1/12", divisors: [16, 12] },
];

export interface TimingTransformResult {
    chart: Chart;
    movedNotes: number;
    unchangedNotes: number;
    movedTimingPoints: number;
    movedSvPoints: number;
    skippedLocked: number;
    skippedCollision: number;
    skippedOutOfBounds: number;
    skippedTolerance: number;
    changed: boolean;
}

export interface ResnapNotesOptions {
    scope: ResnapScope;
    selectedIds?: ReadonlySet<number>;
    anchorMs?: number;
    divisors: readonly number[];
    maxToleranceMs: number; // 0 = unlimited
    snapHoldTails: boolean;
    sections?: readonly ChartSection[];
}

export interface ShiftOffsetOptions {
    scope: ResnapScope;
    selectedIds?: ReadonlySet<number>;
    anchorMs?: number;
    deltaMs: number;
    updateTiming: boolean;
    sections?: readonly ChartSection[];
}

export interface RemapBpmOptions {
    scope: ResnapScope;
    selectedIds?: ReadonlySet<number>;
    anchorMs: number;
    sourceBpm: number;
    targetBpm: number;
    offsetDeltaMs: number;
    quantizeSourceDivisor: number | null;
    updateTiming: boolean;
    sections?: readonly ChartSection[];
}

const COLLISION_EPS = 1; // ms
const NOOP_EPS = 1e-4; // ms

interface Interval {
    start: number;
    end: number;
}

function cleanZero(n: number): number {
    return Object.is(n, -0) ? 0 : n;
}

function roundTimingMs(ms: number): number {
    return cleanZero(Math.round(ms * 1000) / 1000);
}

function roundSmOffsetSec(sec: number): number {
    const clamped = Math.min(3600, Math.max(-3600, sec));
    return cleanZero(Math.round(clamped * 10000) / 10000);
}

function clampSmBpm(bpm: number): number {
    const clamped = Math.min(100000, Math.max(1, bpm));
    return Math.round(clamped * 1000) / 1000;
}

function intervalsOverlap(a: Interval, b: Interval): boolean {
    return a.start <= b.end + COLLISION_EPS && b.start <= a.end + COLLISION_EPS;
}

function overlapsAny(target: Interval, list: readonly Interval[]): boolean {
    for (let i = 0; i < list.length; i++) {
        if (intervalsOverlap(target, list[i])) return true;
    }
    return false;
}

function isNoteInScope(
    note: Note,
    scope: ResnapScope,
    selectedIds: ReadonlySet<number> | undefined,
    anchorMs: number,
): boolean {
    if (scope === "full") return true;
    if (scope === "selection") return Boolean(selectedIds?.has(note.id));
    return note.time >= anchorMs - 0.5;
}

function withNoteTiming(note: Note, nextTime: number, nextEnd: number): Note {
    if (isHoldNote(note)) {
        return {
            ...note,
            time: cleanZero(nextTime),
            release: cleanZero(Math.max(nextTime + 1, nextEnd)),
        };
    }
    return {
        ...note,
        time: cleanZero(nextTime),
    };
}

function snapToBestDivisor(
    timingPoints: TimingPoint[],
    time: number,
    divisors: readonly number[],
): { time: number; dist: number } {
    let bestTime = time;
    let bestDist = Infinity;

    for (let i = 0; i < divisors.length; i++) {
        const d = divisors[i];
        if (!(d > 0) || !Number.isFinite(d)) continue;
        const cand = snapTime(timingPoints, time, d);
        const dist = Math.abs(cand - time);
        if (dist < bestDist - 1e-4) {
            bestDist = dist;
            bestTime = cand;
        }
    }

    return { time: bestTime, dist: bestDist };
}

interface CandidateProposal {
    note: Note;
    nextTime: number;
    nextEnd: number;
    changed: boolean;
}

function applyNoteProposals(
    chart: Chart,
    scope: ResnapScope,
    selectedIds: ReadonlySet<number> | undefined,
    anchorMs: number,
    sections: readonly ChartSection[] | undefined,
    propose: (note: Note) => {
        nextTime: number;
        nextEnd: number;
        skippedByTolerance?: boolean;
    },
): {
    notes: Note[];
    movedNotes: number;
    unchangedNotes: number;
    skippedLocked: number;
    skippedCollision: number;
    skippedOutOfBounds: number;
    skippedTolerance: number;
} {
    const fixedByLane: Interval[][] = Array.from(
        { length: chart.keyCount },
        () => [],
    );
    const proposals: CandidateProposal[] = [];
    const outputById = new Map<number, Note>();

    let unchangedNotes = 0;
    let skippedLocked = 0;
    let skippedCollision = 0;
    let skippedOutOfBounds = 0;
    let skippedTolerance = 0;

    const addFixed = (note: Note) => {
        outputById.set(note.id, note);
        if (note.lane >= 0 && note.lane < chart.keyCount) {
            fixedByLane[note.lane].push({
                start: note.time,
                end: noteEnd(note),
            });
        }
    };

    for (const note of chart.notes) {
        if (!isNoteInScope(note, scope, selectedIds, anchorMs)) {
            addFixed(note);
            continue;
        }
        if (isNoteLocked(sections, note)) {
            skippedLocked++;
            addFixed(note);
            continue;
        }

        const prop = propose(note);
        if (prop.skippedByTolerance) {
            skippedTolerance++;
            addFixed(note);
            continue;
        }

        let nextTime = prop.nextTime;
        let nextEnd = isHoldNote(note) ? prop.nextEnd : prop.nextTime;

        if (!Number.isFinite(nextTime) || nextTime < -0.5) {
            skippedOutOfBounds++;
            addFixed(note);
            continue;
        }
        if (nextTime < 0) nextTime = 0;
        if (isHoldNote(note) && nextEnd <= nextTime + 0.5) {
            const origDur = Math.max(1, note.release - note.time);
            nextEnd = nextTime + origDur;
        }

        const origEnd = noteEnd(note);
        const changed =
            Math.abs(nextTime - note.time) > NOOP_EPS ||
            Math.abs(nextEnd - origEnd) > NOOP_EPS;

        if (!changed) {
            unchangedNotes++;
            addFixed(note);
            continue;
        }

        if (isRangeLocked(sections, nextTime, nextEnd)) {
            skippedLocked++;
            addFixed(note);
            continue;
        }

        proposals.push({ note, nextTime, nextEnd, changed });
    }

    // Filter out candidates colliding with fixed notes (iterating to fixed point
    // so newly reverted notes also block any candidate landing on top of them)
    let active = proposals;
    for (let pass = 0; pass < 4; pass++) {
        const nextActive: CandidateProposal[] = [];
        let revertedAny = false;
        for (const item of active) {
            const laneList = fixedByLane[item.note.lane];
            if (
                laneList &&
                overlapsAny(
                    { start: item.nextTime, end: item.nextEnd },
                    laneList,
                )
            ) {
                skippedCollision++;
                addFixed(item.note);
                revertedAny = true;
            } else {
                nextActive.push(item);
            }
        }
        active = nextActive;
        if (!revertedAny) break;
    }

    // Place remaining candidates in chronological order per lane, preventing
    // two moved notes from colliding with each other
    active.sort(
        (a, b) =>
            a.note.lane - b.note.lane ||
            a.nextTime - b.nextTime ||
            a.note.id - b.note.id,
    );

    let movedNotes = 0;
    for (const item of active) {
        const laneList = fixedByLane[item.note.lane];
        const targetInterval = { start: item.nextTime, end: item.nextEnd };
        if (laneList && overlapsAny(targetInterval, laneList)) {
            skippedCollision++;
            addFixed(item.note);
            continue;
        }
        const updated = withNoteTiming(item.note, item.nextTime, item.nextEnd);
        outputById.set(item.note.id, updated);
        if (laneList) laneList.push(targetInterval);
        movedNotes++;
    }

    if (movedNotes === 0) {
        return {
            notes: chart.notes,
            movedNotes: 0,
            unchangedNotes,
            skippedLocked,
            skippedCollision,
            skippedOutOfBounds,
            skippedTolerance,
        };
    }

    const nextNotes = chart.notes
        .map((n) => outputById.get(n.id) ?? n)
        .sort((a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id);

    return {
        notes: nextNotes,
        movedNotes,
        unchangedNotes,
        skippedLocked,
        skippedCollision,
        skippedOutOfBounds,
        skippedTolerance,
    };
}

// Mode 2: Re-snaps existing notes to the nearest line among `divisors`
// (ordered ascending so simpler beat divisions win exact ties).
export function resnapChartNotes(
    chart: Chart,
    options: ResnapNotesOptions,
): TimingTransformResult {
    const cleanDivisors = [...new Set(options.divisors)]
        .filter((d) => Number.isFinite(d) && d > 0)
        .sort((a, b) => a - b);

    if (cleanDivisors.length === 0 || chart.timingPoints.length === 0) {
        return {
            chart,
            movedNotes: 0,
            unchangedNotes: chart.notes.length,
            movedTimingPoints: 0,
            movedSvPoints: 0,
            skippedLocked: 0,
            skippedCollision: 0,
            skippedOutOfBounds: 0,
            skippedTolerance: 0,
            changed: false,
        };
    }

    const maxTol =
        Number.isFinite(options.maxToleranceMs) && options.maxToleranceMs > 0
            ? options.maxToleranceMs
            : Infinity;
    const sections = options.sections ?? chart.sections;
    const anchorMs = options.anchorMs ?? 0;

    const noteRes = applyNoteProposals(
        chart,
        options.scope,
        options.selectedIds,
        anchorMs,
        sections,
        (note) => {
            const headSnap = snapToBestDivisor(
                chart.timingPoints,
                note.time,
                cleanDivisors,
            );
            const headOk = headSnap.dist <= maxTol;

            if (!isHoldNote(note)) {
                if (!headOk) {
                    return {
                        nextTime: note.time,
                        nextEnd: note.time,
                        skippedByTolerance: true,
                    };
                }
                return { nextTime: headSnap.time, nextEnd: headSnap.time };
            }

            const nextTime = headOk ? headSnap.time : note.time;
            let nextRelease = note.release;
            let tailWithinTol = false;

            if (options.snapHoldTails) {
                const tailSnap = snapToBestDivisor(
                    chart.timingPoints,
                    note.release,
                    cleanDivisors,
                );
                if (tailSnap.dist <= maxTol) {
                    tailWithinTol = true;
                    if (tailSnap.time > nextTime + 0.5) {
                        nextRelease = tailSnap.time;
                    }
                }
            }

            if (!headOk && !tailWithinTol) {
                return {
                    nextTime: note.time,
                    nextEnd: note.release,
                    skippedByTolerance: true,
                };
            }

            return { nextTime, nextEnd: nextRelease };
        },
    );

    const changed = noteRes.movedNotes > 0;
    return {
        chart: changed ? { ...chart, notes: noteRes.notes } : chart,
        ...noteRes,
        movedTimingPoints: 0,
        movedSvPoints: 0,
        changed,
    };
}

// Mode 3: Simple fixed-millisecond shift (safe across multiple BPM sections).
export function shiftChartOffset(
    chart: Chart,
    options: ShiftOffsetOptions,
): TimingTransformResult {
    const deltaMs = Number.isFinite(options.deltaMs) ? options.deltaMs : 0;
    if (Math.abs(deltaMs) < NOOP_EPS) {
        return {
            chart,
            movedNotes: 0,
            unchangedNotes: chart.notes.length,
            movedTimingPoints: 0,
            movedSvPoints: 0,
            skippedLocked: 0,
            skippedCollision: 0,
            skippedOutOfBounds: 0,
            skippedTolerance: 0,
            changed: false,
        };
    }

    const sections = options.sections ?? chart.sections;
    const anchorMs = options.anchorMs ?? 0;

    const noteRes = applyNoteProposals(
        chart,
        options.scope,
        options.selectedIds,
        anchorMs,
        sections,
        (note) => ({
            nextTime: note.time + deltaMs,
            nextEnd: noteEnd(note) + deltaMs,
        }),
    );

    const canUpdateTiming =
        options.updateTiming && options.scope !== "selection";

    let nextTimingPoints = chart.timingPoints;
    let nextSvPoints = chart.svPoints;
    let nextSmTiming = chart.smTiming;
    let movedTimingPoints = 0;
    let movedSvPoints = 0;

    if (canUpdateTiming) {
        if (chart.smTiming && options.scope === "full") {
            nextSmTiming = cloneSmTiming(chart.smTiming);
            nextSmTiming.offsetSec = roundSmOffsetSec(
                chart.smTiming.offsetSec - deltaMs / 1000,
            );
            nextTimingPoints = buildSmBeatClock(nextSmTiming, 0).timingPoints;
            movedTimingPoints = nextTimingPoints.length;
        } else if (!chart.smTiming) {
            nextTimingPoints = chart.timingPoints
                .map((tp) => {
                    if (
                        options.scope === "fromAnchor" &&
                        tp.time < anchorMs - 0.5
                    ) {
                        return tp;
                    }
                    movedTimingPoints++;
                    return { ...tp, time: roundTimingMs(tp.time + deltaMs) };
                })
                .sort((a, b) => a.time - b.time);

            nextSvPoints = chart.svPoints
                .map((sv) => {
                    if (
                        options.scope === "fromAnchor" &&
                        sv.time < anchorMs - 0.5
                    ) {
                        return sv;
                    }
                    movedSvPoints++;
                    return { ...sv, time: roundTimingMs(sv.time + deltaMs) };
                })
                .sort((a, b) => a.time - b.time);
        }
    }

    const changed =
        noteRes.movedNotes > 0 || movedTimingPoints > 0 || movedSvPoints > 0;

    return {
        chart: changed
            ? {
                  ...chart,
                  notes: noteRes.notes,
                  timingPoints: nextTimingPoints,
                  svPoints: nextSvPoints,
                  ...(nextSmTiming ? { smTiming: nextSmTiming } : {}),
              }
            : chart,
        ...noteRes,
        movedTimingPoints,
        movedSvPoints,
        changed,
    };
}

// Mode 1: Remaps notes (and optionally timing/SVs) by beat position from
// `sourceBpm` to `targetBpm` around `anchorMs`, with optional `offsetDeltaMs`
// and optional pre-quantization in source beats before projection.
export function remapChartBpm(
    chart: Chart,
    options: RemapBpmOptions,
): TimingTransformResult {
    const sourceBpm = Math.abs(options.sourceBpm);
    const targetBpm = Math.abs(options.targetBpm);
    const offsetDeltaMs = Number.isFinite(options.offsetDeltaMs)
        ? options.offsetDeltaMs
        : 0;
    const anchorMs = Number.isFinite(options.anchorMs) ? options.anchorMs : 0;
    const quantDiv =
        options.quantizeSourceDivisor !== null &&
        Number.isFinite(options.quantizeSourceDivisor) &&
        options.quantizeSourceDivisor > 0
            ? options.quantizeSourceDivisor
            : null;

    if (
        !(sourceBpm > 0) ||
        !Number.isFinite(sourceBpm) ||
        !(targetBpm > 0) ||
        !Number.isFinite(targetBpm)
    ) {
        return {
            chart,
            movedNotes: 0,
            unchangedNotes: chart.notes.length,
            movedTimingPoints: 0,
            movedSvPoints: 0,
            skippedLocked: 0,
            skippedCollision: 0,
            skippedOutOfBounds: 0,
            skippedTolerance: 0,
            changed: false,
        };
    }

    const isIdentity =
        Math.abs(sourceBpm - targetBpm) < 1e-6 &&
        Math.abs(offsetDeltaMs) < NOOP_EPS &&
        quantDiv === null;

    if (isIdentity) {
        return {
            chart,
            movedNotes: 0,
            unchangedNotes: chart.notes.length,
            movedTimingPoints: 0,
            movedSvPoints: 0,
            skippedLocked: 0,
            skippedCollision: 0,
            skippedOutOfBounds: 0,
            skippedTolerance: 0,
            changed: false,
        };
    }

    const mapTime = (t: number, quantize: boolean): number => {
        let beats = ((t - anchorMs) * sourceBpm) / 60000;
        if (quantize && quantDiv !== null) {
            beats = Math.round(beats * quantDiv) / quantDiv;
        }
        return cleanZero(
            anchorMs + offsetDeltaMs + (beats * 60000) / targetBpm,
        );
    };

    const sections = options.sections ?? chart.sections;

    const noteRes = applyNoteProposals(
        chart,
        options.scope,
        options.selectedIds,
        anchorMs,
        sections,
        (note) => {
            const nextTime = mapTime(note.time, true);
            const nextEnd = isHoldNote(note)
                ? mapTime(note.release, true)
                : nextTime;
            return { nextTime, nextEnd };
        },
    );

    const canUpdateTiming =
        options.updateTiming && options.scope !== "selection";

    let nextTimingPoints = chart.timingPoints;
    let nextSvPoints = chart.svPoints;
    let nextSmTiming = chart.smTiming;
    let movedTimingPoints = 0;
    let movedSvPoints = 0;

    if (canUpdateTiming) {
        const bpmScale = targetBpm / sourceBpm;

        if (chart.smTiming) {
            nextSmTiming = cloneSmTiming(chart.smTiming);
            const oldClock = buildSmBeatClock(chart.smTiming, 0);

            if (options.scope === "full") {
                for (let i = 0; i < nextSmTiming.bpms.length; i++) {
                    nextSmTiming.bpms[i] = {
                        ...nextSmTiming.bpms[i],
                        value: clampSmBpm(
                            nextSmTiming.bpms[i].value * bpmScale,
                        ),
                    };
                }
                const oldBeat0Ms = -chart.smTiming.offsetSec * 1000;
                const newBeat0Ms = mapTime(oldBeat0Ms, false);
                nextSmTiming.offsetSec = roundSmOffsetSec(-newBeat0Ms / 1000);
                movedTimingPoints = nextSmTiming.bpms.length;
            } else {
                const anchorBeat = Math.max(
                    0,
                    roundSmBeat(oldClock.msToBeat(anchorMs)),
                );
                let hasAtAnchor = false;
                for (let i = 0; i < nextSmTiming.bpms.length; i++) {
                    if (nextSmTiming.bpms[i].beat >= anchorBeat - 1e-4) {
                        if (
                            Math.abs(nextSmTiming.bpms[i].beat - anchorBeat) <
                            1e-4
                        ) {
                            hasAtAnchor = true;
                        }
                        nextSmTiming.bpms[i] = {
                            ...nextSmTiming.bpms[i],
                            value: clampSmBpm(
                                nextSmTiming.bpms[i].value * bpmScale,
                            ),
                        };
                        movedTimingPoints++;
                    }
                }
                if (!hasAtAnchor) {
                    nextSmTiming.bpms.push({
                        beat: anchorBeat,
                        value: clampSmBpm(targetBpm),
                    });
                    nextSmTiming.bpms.sort((a, b) => a.beat - b.beat);
                    movedTimingPoints++;
                }
            }

            nextTimingPoints = buildSmBeatClock(nextSmTiming, 0).timingPoints;
        } else {
            nextTimingPoints = chart.timingPoints
                .map((tp): TimingPoint => {
                    if (
                        options.scope === "fromAnchor" &&
                        tp.time < anchorMs - 0.5
                    ) {
                        return tp;
                    }
                    const nextTime = roundTimingMs(mapTime(tp.time, false));
                    const nextBpm = clampBpm(roundBpm(tp.bpm * bpmScale));
                    if (
                        Math.abs(nextTime - tp.time) > NOOP_EPS ||
                        Math.abs(nextBpm - tp.bpm) > 1e-6
                    ) {
                        movedTimingPoints++;
                    }
                    return { ...tp, time: nextTime, bpm: nextBpm };
                })
                .sort((a, b) => a.time - b.time);

            nextSvPoints = chart.svPoints
                .map((sv): SVPoint => {
                    if (
                        options.scope === "fromAnchor" &&
                        sv.time < anchorMs - 0.5
                    ) {
                        return sv;
                    }
                    const nextTime = roundTimingMs(mapTime(sv.time, false));
                    if (Math.abs(nextTime - sv.time) > NOOP_EPS) {
                        movedSvPoints++;
                    }
                    return { ...sv, time: nextTime };
                })
                .sort((a, b) => a.time - b.time);
        }
    }

    const changed =
        noteRes.movedNotes > 0 || movedTimingPoints > 0 || movedSvPoints > 0;

    return {
        chart: changed
            ? {
                  ...chart,
                  notes: noteRes.notes,
                  timingPoints: nextTimingPoints,
                  svPoints: nextSvPoints,
                  ...(nextSmTiming ? { smTiming: nextSmTiming } : {}),
              }
            : chart,
        ...noteRes,
        movedTimingPoints,
        movedSvPoints,
        changed,
    };
}
