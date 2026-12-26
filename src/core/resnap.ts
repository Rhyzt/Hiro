import {
    isHoldNote,
    noteEnd,
    type Chart,
    type Note,
    type SmBeatValue,
    type SmTimingData,
    type SVPoint,
    type TimingPoint,
} from "./model";
import { isInsideBody } from "./edit";
import { activeLineSoundAt, EFFECT_KIAI } from "./hitsounds";
import { isNoteLocked, isRangeLocked, type ChartSection } from "./sections";
import { smTouchesWarp, smWarpClock, withSettledSmBeats } from "./smNotes";
import { smNoteBeats } from "./smScroll";
import {
    buildSmBeatClock,
    cloneSmTiming,
    noteBeatOn,
    roundSmBeat,
} from "./smTiming";
import { SM_ROWS_PER_BEAT } from "./snaps";
import { activeSvAt } from "./svEdit";
import { chartGridPoints } from "./smGrid";
import { snapTime, type GridPoint } from "./timing";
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
const SM_ROW_EPS = 1e-4; // beats

// The beats a note takes and where it was (ms) before a StepMania remap
interface BeatSpan {
    from: number;
    to: number;
    oldStart: number;
    oldEnd: number;
}

interface Interval {
    start: number;
    end: number;
    beats?: BeatSpan;
    // As it was before the change
    note?: Note;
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

// Rows inside a #WARPS range share one time: notes that already did and still
// take different beats are not on top of each other
function areWarpedApart(
    a: BeatSpan | undefined,
    b: BeatSpan | undefined,
): boolean {
    if (!a || !b) return false;
    return (
        intervalsOverlap(
            { start: a.oldStart, end: a.oldEnd },
            { start: b.oldStart, end: b.oldEnd },
        ) &&
        (a.to < b.from - SM_ROW_EPS || b.to < a.from - SM_ROW_EPS)
    );
}

// A rice on an LN body that already was on it is not a collision, whether or
// not "Allow rice on LN bodies" is on now
function isKeptOnBody(a: Interval, b: Interval): boolean {
    if (!a.note || !b.note) return false;
    const [rice, hold] = a.note.type === "rice" ? [a, b] : [b, a];
    return (
        rice.note!.type === "rice" &&
        isHoldNote(hold.note!) &&
        isInsideBody(rice.note!.time, hold.note!.time, hold.note!.release) &&
        isInsideBody(rice.start, hold.start, hold.end)
    );
}

function overlapsAny(target: Interval, list: readonly Interval[]): boolean {
    for (let i = 0; i < list.length; i++) {
        if (
            intervalsOverlap(target, list[i]) &&
            !areWarpedApart(target.beats, list[i].beats) &&
            !isKeptOnBody(target, list[i])
        ) {
            return true;
        }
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

function withNoteTiming(
    note: Note,
    nextTime: number,
    nextEnd: number,
    beats?: BeatSpan,
): Note {
    if (isHoldNote(note)) {
        return {
            ...note,
            time: cleanZero(nextTime),
            release: cleanZero(
                beats && beats.to > beats.from
                    ? Math.max(nextTime, nextEnd)
                    : Math.max(nextTime + 1, nextEnd),
            ),
            ...(beats ? { smBeat: beats.from, smEndBeat: beats.to } : {}),
        };
    }
    return {
        ...note,
        time: cleanZero(nextTime),
        ...(beats ? { smBeat: beats.from } : {}),
    };
}

function snapToBestDivisor(
    grid: readonly GridPoint[],
    time: number,
    divisors: readonly number[],
): { time: number; dist: number } {
    let bestTime = time;
    let bestDist = Infinity;

    for (let i = 0; i < divisors.length; i++) {
        const d = divisors[i];
        if (!(d > 0) || !Number.isFinite(d)) continue;
        const cand = snapTime(grid, time, d);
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
    beats?: BeatSpan;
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
        // StepMania remap: the beats the note ends up on
        smBeat?: number;
        smEndBeat?: number;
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

    const addFixed = (note: Note, beats?: BeatSpan) => {
        outputById.set(note.id, note);
        if (note.lane >= 0 && note.lane < chart.keyCount) {
            fixedByLane[note.lane].push({
                start: note.time,
                end: noteEnd(note),
                ...(beats ? { beats } : {}),
                note,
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
        // A hold that takes beats but no time (inside a warp) stays that way
        const takesBeats =
            prop.smBeat !== undefined &&
            prop.smEndBeat !== undefined &&
            prop.smEndBeat > prop.smBeat;
        if (
            isHoldNote(note) &&
            nextEnd <= nextTime + 0.5 &&
            !(takesBeats && nextEnd >= nextTime)
        ) {
            const origDur = Math.max(1, note.release - note.time);
            nextEnd = nextTime + origDur;
        }

        const origEnd = noteEnd(note);
        const beats: BeatSpan | undefined =
            prop.smBeat !== undefined
                ? {
                      from: prop.smBeat,
                      to: prop.smEndBeat ?? prop.smBeat,
                      oldStart: note.time,
                      oldEnd: origEnd,
                  }
                : undefined;
        const changed =
            Math.abs(nextTime - note.time) > NOOP_EPS ||
            Math.abs(nextEnd - origEnd) > NOOP_EPS;

        if (!changed) {
            unchangedNotes++;
            addFixed(note, beats);
            continue;
        }

        if (isRangeLocked(sections, nextTime, nextEnd)) {
            skippedLocked++;
            addFixed(note);
            continue;
        }

        proposals.push({
            note,
            nextTime,
            nextEnd,
            changed,
            ...(beats ? { beats } : {}),
        });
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
                    {
                        start: item.nextTime,
                        end: item.nextEnd,
                        beats: item.beats,
                        note: item.note,
                    },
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
        const targetInterval: Interval = {
            start: item.nextTime,
            end: item.nextEnd,
            beats: item.beats,
            note: item.note,
        };
        if (laneList && overlapsAny(targetInterval, laneList)) {
            skippedCollision++;
            addFixed(item.note);
            continue;
        }
        const updated = withNoteTiming(
            item.note,
            item.nextTime,
            item.nextEnd,
            item.beats,
        );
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

// StepMania notes after a change: some moved off their beat, or stayed while
// the beats moved
function settleSmNotes(
    notes: Note[],
    timing: SmTimingData | undefined,
): Note[] {
    if (!timing) return notes;
    const clock = buildSmBeatClock(timing, 0);
    return notes.map((n) => withSettledSmBeats(clock, n));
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
    const warpClock = smWarpClock(chart.smTiming);
    const grid = chartGridPoints(chart);

    const noteRes = applyNoteProposals(
        chart,
        options.scope,
        options.selectedIds,
        anchorMs,
        sections,
        (note) => {
            // The rows of a StepMania warp share one time: a snap by time would
            // take the note out of it
            if (warpClock) {
                const { head, tail } = smNoteBeats(warpClock, note);
                if (smTouchesWarp(warpClock, head, tail)) {
                    return {
                        nextTime: note.time,
                        nextEnd: noteEnd(note),
                        smBeat: head,
                        smEndBeat: tail,
                    };
                }
            }
            const headSnap = snapToBestDivisor(
                grid,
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
                    grid,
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
        chart: changed
            ? {
                  ...chart,
                  notes: settleSmNotes(noteRes.notes, chart.smTiming),
              }
            : chart,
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

    const canUpdateTiming =
        options.updateTiming && options.scope !== "selection";
    // The whole StepMania chart moves with its #OFFSET: every note keeps its beat
    const smClock =
        chart.smTiming && canUpdateTiming && options.scope === "full"
            ? buildSmBeatClock(chart.smTiming, 0)
            : null;

    const noteRes = applyNoteProposals(
        chart,
        options.scope,
        options.selectedIds,
        anchorMs,
        sections,
        (note) => {
            const nextTime = note.time + deltaMs;
            const nextEnd = noteEnd(note) + deltaMs;
            if (!smClock) return { nextTime, nextEnd };
            const { head, tail } = smNoteBeats(smClock, note);
            return isHoldNote(note)
                ? { nextTime, nextEnd, smBeat: head, smEndBeat: tail }
                : { nextTime, nextEnd, smBeat: head };
        },
    );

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
                  notes: settleSmNotes(noteRes.notes, nextSmTiming),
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

// #STOPS and #DELAYS are in seconds: they shrink as the BPM grows. Written with
// 6 decimals like the file, so many short ones do not drift from the audio.
// Negative ones (.sm warps) keep their sign, so the warp keeps its beats.
function scaleSmPause(item: SmBeatValue, bpmScale: number): SmBeatValue {
    if (item.value === 0) return item;
    const sec = Math.min(
        600,
        Math.max(1e-6, Math.abs(item.value) / bpmScale),
    );
    return {
        ...item,
        value: (Math.sign(item.value) * Math.round(sec * 1e6)) / 1e6,
    };
}

// The timing of a StepMania remap and the beat where it starts to change
function remapSmTiming(
    timing: SmTimingData,
    scope: "full" | "fromAnchor",
    anchorMs: number,
    bpmScale: number,
    mapBeat0Ms: (ms: number) => number,
): { timing: SmTimingData; anchorBeat: number; movedBpms: number } {
    const next = cloneSmTiming(timing);
    const rawAnchorBeat = buildSmBeatClock(timing, 0).msToBeat(anchorMs);
    const scaleBpm = (b: SmBeatValue): SmBeatValue =>
        b.value === 0
            ? b
            : {
                  ...b,
                  value:
                      Math.sign(b.value) *
                      clampSmBpm(Math.abs(b.value) * bpmScale),
              };

    if (scope === "full") {
        next.bpms = next.bpms.map(scaleBpm);
        next.stops = next.stops.map((s) => scaleSmPause(s, bpmScale));
        next.delays = next.delays.map((d) => scaleSmPause(d, bpmScale));
        next.offsetSec = roundSmOffsetSec(
            -mapBeat0Ms(-timing.offsetSec * 1000) / 1000,
        );
        return {
            timing: next,
            anchorBeat: rawAnchorBeat,
            movedBpms: next.bpms.length,
        };
    }

    const anchorBeat = Math.max(
        0,
        roundSmBeat(
            Math.round(rawAnchorBeat * SM_ROWS_PER_BEAT) / SM_ROWS_PER_BEAT,
        ),
    );
    let movedBpms = 0;
    let hasAtAnchor = false;
    let activeBpm = timing.bpms.find((b) => b.value > 0)?.value ?? 120;
    next.bpms = next.bpms.map((b) => {
        if (b.beat < anchorBeat - SM_ROW_EPS) {
            if (b.value > 0) activeBpm = b.value;
            return b;
        }
        if (b.beat < anchorBeat + SM_ROW_EPS) hasAtAnchor = true;
        movedBpms++;
        return scaleBpm(b);
    });
    if (!hasAtAnchor) {
        next.bpms.push({
            beat: anchorBeat,
            value: clampSmBpm(activeBpm * bpmScale),
        });
        next.bpms.sort((a, b) => a.beat - b.beat);
        movedBpms++;
    }
    next.stops = next.stops.map((s) =>
        s.beat >= anchorBeat - SM_ROW_EPS ? scaleSmPause(s, bpmScale) : s,
    );
    // A delay on the anchor row plays before it, so it is not part of the scope
    next.delays = next.delays.map((d) =>
        d.beat > anchorBeat + SM_ROW_EPS ? scaleSmPause(d, bpmScale) : d,
    );
    return { timing: next, anchorBeat, movedBpms };
}

// The red line a .osu / .qua remap needs at the anchor, where the grid changes
// under notes that belong to an earlier line; null when one is already there or
// none comes before it. A red line resets the SV and the line sound, so it
// carries the active sound and comes with a green line when the SV is not 1x.
function anchorTimingLine(
    chart: Chart,
    anchorMs: number,
    time: number,
    bpmScale: number,
): { red: TimingPoint; green: SVPoint | null } | null {
    let active: TimingPoint | undefined;
    for (const tp of chart.timingPoints) {
        if (tp.time < anchorMs - 0.5) active = tp;
        else if (tp.time <= anchorMs + 0.5) return null;
        else break;
    }
    if (!active) return null;

    const hasSounds =
        chart.timingPoints.some((tp) => tp.sound) ||
        chart.svPoints.some((sv) => sv.sound);
    const activeSound = activeLineSoundAt(
        chart.timingPoints,
        chart.svPoints,
        anchorMs,
    );
    const sound = hasSounds
        ? { sound: { ...activeSound, effects: activeSound.effects & EFFECT_KIAI } }
        : {};
    const multiplier = activeSvAt(chart.timingPoints, chart.svPoints, anchorMs);
    return {
        red: {
            time,
            bpm: clampBpm(roundBpm(active.bpm * bpmScale)),
            meter: active.meter,
            ...sound,
        },
        green: multiplier !== 1 ? { time, multiplier, ...sound } : null,
    };
}

// Mode 1: Remaps notes (and optionally timing/SVs) by beat position from
// `sourceBpm` to `targetBpm` around `anchorMs`, with optional `offsetDeltaMs`
// and optional pre-quantization in source beats before projection. StepMania
// charts have a single #OFFSET, so the delta is ignored when their timing is
// updated from the anchor on.
export function remapChartBpm(
    chart: Chart,
    options: RemapBpmOptions,
): TimingTransformResult {
    const sourceBpm = Math.abs(options.sourceBpm);
    const targetBpm = Math.abs(options.targetBpm);
    const ignoresOffset =
        chart.smTiming !== undefined &&
        options.updateTiming &&
        options.scope === "fromAnchor";
    const offsetDeltaMs =
        !ignoresOffset && Number.isFinite(options.offsetDeltaMs)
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
    const bpmScale = targetBpm / sourceBpm;

    // StepMania notes follow their beat onto the remapped clock, so stops,
    // delays and warps stay under them
    const smRemap =
        chart.smTiming && options.updateTiming && options.scope !== "selection"
            ? remapSmTiming(
                  chart.smTiming,
                  options.scope,
                  anchorMs,
                  bpmScale,
                  (ms) => mapTime(ms, false),
              )
            : null;
    const oldSmClock =
        smRemap && chart.smTiming ? buildSmBeatClock(chart.smTiming, 0) : null;
    const newSmClock = smRemap ? buildSmBeatClock(smRemap.timing, 0) : null;

    const proposeNote = (note: Note) => {
        if (smRemap && oldSmClock && newSmClock) {
            const { anchorBeat } = smRemap;
            const quantizeBeat = (beat: number): number =>
                quantDiv === null
                    ? beat
                    : anchorBeat +
                      Math.round((beat - anchorBeat) * quantDiv) / quantDiv;
            const smBeat = quantizeBeat(
                noteBeatOn(oldSmClock, note.smBeat, note.time),
            );
            const nextTime = cleanZero(newSmClock.beatToMs(smBeat));
            if (!isHoldNote(note)) {
                return { nextTime, nextEnd: nextTime, smBeat };
            }
            const smEndBeat = quantizeBeat(
                noteBeatOn(oldSmClock, note.smEndBeat, note.release),
            );
            const nextEnd = cleanZero(newSmClock.beatToMs(smEndBeat));
            return { nextTime, nextEnd, smBeat, smEndBeat };
        }
        const nextTime = mapTime(note.time, true);
        const nextEnd = isHoldNote(note)
            ? mapTime(note.release, true)
            : nextTime;
        return { nextTime, nextEnd };
    };

    const noteRes = applyNoteProposals(
        chart,
        options.scope,
        options.selectedIds,
        anchorMs,
        sections,
        proposeNote,
    );

    const canUpdateTiming =
        options.updateTiming && options.scope !== "selection";

    let nextTimingPoints = chart.timingPoints;
    let nextSvPoints = chart.svPoints;
    let nextSmTiming = chart.smTiming;
    let movedTimingPoints = 0;
    let movedSvPoints = 0;

    if (canUpdateTiming) {
        if (smRemap && newSmClock) {
            nextSmTiming = smRemap.timing;
            movedTimingPoints = smRemap.movedBpms;
            nextTimingPoints = newSmClock.timingPoints;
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

            const anchorLine =
                options.scope === "fromAnchor" &&
                (Math.abs(bpmScale - 1) > 1e-6 ||
                    Math.abs(offsetDeltaMs) >= NOOP_EPS)
                    ? anchorTimingLine(
                          chart,
                          anchorMs,
                          roundTimingMs(mapTime(anchorMs, false)),
                          bpmScale,
                      )
                    : null;
            if (anchorLine) {
                const { red, green } = anchorLine;
                nextTimingPoints = [...nextTimingPoints, red].sort(
                    (a, b) => a.time - b.time,
                );
                movedTimingPoints++;
                if (
                    green &&
                    !nextSvPoints.some(
                        (sv) => Math.abs(sv.time - green.time) < NOOP_EPS,
                    )
                ) {
                    nextSvPoints = [...nextSvPoints, green].sort(
                        (a, b) => a.time - b.time,
                    );
                    movedSvPoints++;
                }
            }
        }
    }

    const changed =
        noteRes.movedNotes > 0 || movedTimingPoints > 0 || movedSvPoints > 0;

    return {
        chart: changed
            ? {
                  ...chart,
                  notes: settleSmNotes(noteRes.notes, nextSmTiming),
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
