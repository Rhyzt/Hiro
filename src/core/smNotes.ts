// Placing and editing notes inside StepMania warps. Every row of a warp shares
// one time, so there the beat says where a note is. Charts without warps are
// edited by time alone (smWarpClock returns null), except to move notes around
// a stop or delay (smMoveClock).

import { snapTimesInRange } from "./grid";
import { isHoldNote, type Note, type SmTimingData } from "./model";
import { smNoteBeats, type SmNoteBeats } from "./smScroll";
import {
    beatToRow,
    getCachedSmBeatClock,
    lastIndexWhere,
    noteBeatOn,
    SM_BEAT_EPS,
    type SmBeatClock,
} from "./smTiming";
import { SM_ROWS_PER_BEAT } from "./snaps";
import { snapTime, stepSnap, type GridPoint } from "./timing";

// A place on the field. `beat` is set when the time alone does not tell the
// row: on a warp.
export interface SmSpot {
    time: number;
    beat?: number;
}

// Beats of a note being placed, each one set only when it is on a warp
export interface SmPlacedBeats {
    beat?: number;
    endBeat?: number;
}

export interface WarpSpan {
    start: number;
    end: number;
    ms: number;
}

// ms: a time this close to a warp's is that warp's
const SAME_MS = 1;

function rowBeat(beat: number): number {
    return Number.isFinite(beat) ? beatToRow(beat) / SM_ROWS_PER_BEAT : beat;
}

const warpSpanCache = new WeakMap<SmBeatClock, WarpSpan[]>();

// Stretches of beats that take no time, in order. A stop or delay in the
// middle of a warp splits it: its row is a place of its own.
export function warpSpans(clock: SmBeatClock): readonly WarpSpan[] {
    let spans = warpSpanCache.get(clock);
    if (spans) return spans;
    spans = [];
    const { states } = clock;
    states.forEach((st, i) => {
        if (!st.warpedAfter) return;
        const end = i + 1 < states.length ? states[i + 1].beat : Infinity;
        const last = spans![spans!.length - 1];
        const paused = st.departSec > st.arriveSec + 1e-9;
        if (last && !paused && Math.abs(last.end - st.beat) <= SM_BEAT_EPS) {
            last.end = end;
        } else {
            spans!.push({ start: st.beat, end, ms: st.departSec * 1000 });
        }
    });
    for (const span of spans) {
        span.start = rowBeat(span.start);
        span.end = rowBeat(span.end);
    }
    warpSpanCache.set(clock, spans);
    return spans;
}

// The chart's beat clock when it has warps, else null
export function smWarpClock(
    timing: SmTimingData | undefined,
): SmBeatClock | null {
    if (!timing) return null;
    const clock = getCachedSmBeatClock(timing);
    return warpSpans(clock).length > 0 ? clock : null;
}

const pauseBeatCache = new WeakMap<SmBeatClock, number[]>();

// Beats with a stop or delay, in order
function pauseBeats(clock: SmBeatClock): readonly number[] {
    let beats = pauseBeatCache.get(clock);
    if (!beats) {
        beats = clock.states
            .filter((st) => st.departSec > st.arriveSec)
            .map((st) => st.beat);
        pauseBeatCache.set(clock, beats);
    }
    return beats;
}

// The clock of a chart where a time shift does not move every note by the same
// beats: it has warps, stops or delays. Null for the others.
export function smMoveClock(
    timing: SmTimingData | undefined,
): SmBeatClock | null {
    if (!timing) return null;
    const clock = getCachedSmBeatClock(timing);
    return warpSpans(clock).length > 0 || pauseBeats(clock).length > 0
        ? clock
        : null;
}

// True when a row from `from` to `to` (both included) has a stop or delay
export function smTouchesPause(
    clock: SmBeatClock,
    from: number,
    to: number,
): boolean {
    const beats = pauseBeats(clock);
    const i = lastIndexWhere(
        beats.length,
        (k) => beatToRow(beats[k]) <= beatToRow(to),
    );
    return i >= 0 && beatToRow(beats[i]) >= beatToRow(from);
}

function spanAt(clock: SmBeatClock, beat: number): WarpSpan | undefined {
    const spans = warpSpans(clock);
    const i = lastIndexWhere(
        spans.length,
        (k) => spans[k].start <= beat + SM_BEAT_EPS,
    );
    return i >= 0 && beat < spans[i].end - SM_BEAT_EPS ? spans[i] : undefined;
}

// True when any row from `from` to `to` (both included) is on a warp
export function smTouchesWarp(
    clock: SmBeatClock,
    from: number,
    to: number,
): boolean {
    const spans = warpSpans(clock);
    const i = lastIndexWhere(
        spans.length,
        (k) => spans[k].start <= to + SM_BEAT_EPS,
    );
    return i >= 0 && spans[i].end > from + SM_BEAT_EPS;
}

// Beats of a span given by time, or by beat where it is on a warp
export function smSpanBeats(
    clock: SmBeatClock,
    time: number,
    end: number,
    at: SmPlacedBeats = {},
): SmNoteBeats {
    const head = at.beat ?? noteBeatOn(clock, undefined, time);
    const tail =
        at.endBeat ??
        (end <= time ? head : noteBeatOn(clock, undefined, end));
    return { head, tail };
}

// Two notes of a lane that share a time are still apart when they take
// different rows and one of them is on a warp
export function smBeatsApart(
    clock: SmBeatClock,
    a: SmNoteBeats,
    b: SmNoteBeats,
): boolean {
    const apart =
        beatToRow(a.tail) < beatToRow(b.head) ||
        beatToRow(b.tail) < beatToRow(a.head);
    return (
        apart &&
        (smTouchesWarp(clock, a.head, a.tail) ||
            smTouchesWarp(clock, b.head, b.tail))
    );
}

// The note without its StepMania beats (it is where its time says)
export function withoutSmBeats(note: Note): Note {
    const { warped: _w, smBeat: _b, smEndBeat: _e, ...rest } = note;
    return rest as Note;
}

// The note on these beats. A time that already matches is kept as it is.
export function withSmBeats(
    clock: SmBeatClock,
    note: Note,
    beats: SmNoteBeats,
): Note {
    const timeOf = (beat: number, current: number) => {
        const ms = clock.beatToMs(beat);
        // A beat before 0 ms has its time at 0 (see noteBeatOn)
        return Math.abs(ms - current) <= SAME_MS || (current === 0 && ms < 0)
            ? current
            : Math.round(ms);
    };
    const time = timeOf(beats.head, note.time);
    const warped = clock.isBeatWarped(beats.head);
    const placed = {
        ...withoutSmBeats(note),
        time,
        ...(warped ? { warped: true } : {}),
        smBeat: beats.head,
    };
    if (!isHoldNote(note)) return placed as Note;
    return {
        ...placed,
        release: Math.max(time, timeOf(beats.tail, note.release)),
        smEndBeat: beats.tail,
    } as Note;
}

// The note with the beats and the warp flag its time has on this clock, after
// one of the two moved without the other
export function withSettledSmBeats(clock: SmBeatClock, note: Note): Note {
    const { head, tail } = smNoteBeats(clock, note);
    const warped = clock.isBeatWarped(head);
    if (
        (note.smBeat === undefined || note.smBeat === head) &&
        (!isHoldNote(note) ||
            note.smEndBeat === undefined ||
            note.smEndBeat === tail) &&
        Boolean(note.warped) === warped
    ) {
        return note;
    }
    return {
        ...withoutSmBeats(note),
        ...(warped ? { warped: true } : {}),
        smBeat: head,
        ...(isHoldNote(note) ? { smEndBeat: tail } : {}),
    } as Note;
}

// Rows from the first to the last of these notes, or null without notes
function notesBeatRange(
    clock: SmBeatClock,
    notes: readonly Note[],
): { min: number; max: number } | null {
    let min = Infinity;
    let max = -Infinity;
    for (const n of notes) {
        const { head, tail } = smNoteBeats(clock, n);
        min = Math.min(min, head);
        max = Math.max(max, tail);
    }
    return min <= max ? { min, max } : null;
}

// Whether shifting these notes by `deltaBeats` starts, ends or passes on a warp
export function smMoveTouchesWarp(
    clock: SmBeatClock,
    notes: readonly Note[],
    deltaBeats: number,
): boolean {
    const range = notesBeatRange(clock, notes);
    return (
        range !== null &&
        (smTouchesWarp(clock, range.min, range.max) ||
            smTouchesWarp(clock, range.min + deltaBeats, range.max + deltaBeats))
    );
}

// Whether shifting these notes by `deltaBeats` leaves them, before or after, on
// both sides of a stop or delay (or on its row): the same ms would move some of
// them by other beats
export function smMoveTouchesPause(
    clock: SmBeatClock,
    notes: readonly Note[],
    deltaBeats: number,
): boolean {
    const range = notesBeatRange(clock, notes);
    return (
        range !== null &&
        (smTouchesPause(clock, range.min, range.max) ||
            smTouchesPause(clock, range.min + deltaBeats, range.max + deltaBeats))
    );
}

// Whether these notes shift by beats and not by ms
export function smMovesByBeats(
    clock: SmBeatClock,
    notes: readonly Note[],
    deltaBeats: number,
): boolean {
    return (
        smMoveTouchesWarp(clock, notes, deltaBeats) ||
        smMoveTouchesPause(clock, notes, deltaBeats)
    );
}

// --- Snapping ---

function spotOn(clock: SmBeatClock, beat: number): SmSpot {
    const ms = clock.beatToMs(beat);
    return spanAt(clock, beat) ? { time: Math.round(ms), beat } : { time: ms };
}

// Snap line closest to a point of the field. On a warp the lines are those of
// its beats, plus its first and last row.
export function smSnapSpot(
    clock: SmBeatClock,
    points: readonly GridPoint[],
    divisor: number,
    time: number,
    beat: number,
): SmSpot {
    const span = spanAt(clock, beat);
    if (span) {
        let best = span.start;
        const consider = (b: number) => {
            if (Math.abs(b - beat) < Math.abs(best - beat)) best = b;
        };
        const line = rowBeat(Math.round(beat * divisor) / divisor);
        if (line > span.start && line < span.end) consider(line);
        if (Number.isFinite(span.end)) consider(span.end);
        return spotOn(clock, best);
    }

    const snapped = snapTime(points, time, divisor);
    // The edges of the warps around are lines too, and the nearest line in time
    // may be on the other side of one
    const distance = Math.abs(clock.msToBeat(snapped) - beat);
    const spans = warpSpans(clock);
    const next = spans[
        lastIndexWhere(spans.length, (k) => spans[k].start <= beat) + 1
    ] as WarpSpan | undefined;
    const prev = spans[
        lastIndexWhere(spans.length, (k) => spans[k].end <= beat + SM_BEAT_EPS)
    ] as WarpSpan | undefined;
    const toNext = next ? next.start - beat : Infinity;
    const toPrev = prev ? beat - prev.end : Infinity;
    const acrossWarp =
        (next !== undefined && snapped >= next.ms - SAME_MS) ||
        (prev !== undefined && snapped < prev.ms - SAME_MS);
    if (!acrossWarp && Math.min(toNext, toPrev) >= distance) {
        return { time: snapped };
    }
    return next && toNext <= toPrev
        ? spotOn(clock, next.start)
        : prev
          ? spotOn(clock, prev.end)
          : { time: snapped };
}

// Beat of a spot
export function smSpotBeat(clock: SmBeatClock, spot: SmSpot): number {
    return spot.beat ?? noteBeatOn(clock, undefined, spot.time);
}

// Every snap line between two spots (in any order, both included)
export function smSnapSpotsInRange(
    clock: SmBeatClock,
    points: readonly GridPoint[],
    divisor: number,
    a: SmSpot,
    b: SmSpot,
): SmSpot[] {
    const beatA = smSpotBeat(clock, a);
    const beatB = smSpotBeat(clock, b);
    const lo = Math.min(beatA, beatB);
    const hi = Math.max(beatA, beatB);
    if (hi - lo < SM_BEAT_EPS || !smTouchesWarp(clock, lo, hi)) {
        return hi - lo < SM_BEAT_EPS
            ? [a]
            : snapTimesInRange(points, a.time, b.time, divisor).map((time) => ({
                  time,
              }));
    }

    const spots = new Map<number, SmSpot>();
    const add = (spot: SmSpot) => {
        const beat = smSpotBeat(clock, spot);
        if (beat < lo - SM_BEAT_EPS || beat > hi + SM_BEAT_EPS) return;
        const row = beatToRow(beat);
        if (!spots.has(row)) spots.set(row, spot);
    };
    for (const span of warpSpans(clock)) {
        if (span.end <= lo || span.start > hi) continue;
        add(spotOn(clock, span.start));
        const last = Math.min(span.end, hi + SM_BEAT_EPS) * divisor;
        for (
            let n = Math.ceil(Math.max(span.start, lo) * divisor - 1e-6);
            n < last;
            n++
        ) {
            const beat = rowBeat(n / divisor);
            if (beat > span.start && beat < span.end) add(spotOn(clock, beat));
        }
    }
    add(a);
    add(b);
    for (const time of snapTimesInRange(points, a.time, b.time, divisor)) {
        add({ time });
    }
    return [...spots.entries()].sort((x, y) => x[0] - y[0]).map(([, s]) => s);
}

// The snap line after (1) or before (-1) a beat, warps included
export function smStepSpot(
    clock: SmBeatClock,
    points: readonly GridPoint[],
    divisor: number,
    beat: number,
    direction: 1 | -1,
): SmSpot {
    const spans = warpSpans(clock);
    if (direction === 1) {
        const span = spanAt(clock, beat);
        if (span) {
            const n = Math.floor(beat * divisor + 1e-6) + 1;
            const next = rowBeat(n / divisor);
            return spotOn(clock, Math.min(next, span.end));
        }
        const target = stepSnap(points, clock.beatToMs(beat), divisor, 1);
        const ahead = spans[
            lastIndexWhere(spans.length, (k) => spans[k].start <= beat) + 1
        ] as WarpSpan | undefined;
        return ahead && target >= ahead.ms - SAME_MS
            ? spotOn(clock, ahead.start)
            : { time: target };
    }
    // Going back, a warp is entered from its end
    const i = lastIndexWhere(
        spans.length,
        (k) => spans[k].start < beat - SM_BEAT_EPS,
    );
    const span = i >= 0 ? spans[i] : undefined;
    if (span && beat <= span.end + SM_BEAT_EPS) {
        const n = Math.ceil(beat * divisor - 1e-6) - 1;
        const prev = rowBeat(n / divisor);
        return spotOn(clock, Math.max(prev, span.start));
    }
    const target = stepSnap(points, clock.beatToMs(beat), divisor, -1);
    return span && target < span.ms - SAME_MS
        ? spotOn(clock, span.end)
        : { time: target };
}
