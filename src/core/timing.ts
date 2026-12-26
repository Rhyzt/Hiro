import { SM_ROWS_PER_BEAT } from "./snaps";

const SNAP_TOLERANCE = 1; // ms: a position this close to a line counts as being on it
const MIN_USABLE_SNAP_STEP_MS = 0.01; // below this (~6e6 BPM at 1/1), snap grid is sub-pixel

// A timing point as the snap grid sees it. Without `beat` the grid starts again
// at the point, like at the red lines of .osu / .qua. The points of a
// StepMania chart know their beat (see chartGridPoints), so the lines stay on
// its beats after a BPM change, stop, delay or warp anywhere in a beat.
export interface GridPoint {
    time: number;
    bpm: number;
    meter: number;
    beat?: number;
    // Beat of a warp's first row, on the point where that warp ends: both rows
    // share its time
    warpBeat?: number;
    // The row of `beat` plays at another time: before its stop, after its delay
    noRow?: boolean;
    // The beat stays the same until the next point
    paused?: boolean;
    // #TIMESIGNATURES: a beat where a bar starts, and the beats of a bar
    barBeat?: number;
    barLength?: number;
}

// Returns the timing point in effect at time t (ms), or undefined
// if there are none. Assumes `points` is sorted by time.
export function timingPointAt<T extends { time: number }>(
    points: readonly T[],
    t: number,
): T | undefined {
    const index = timingPointIndexAt(points, t);
    return index < 0 ? undefined : points[index];
}

// Index of the timing point in effect at time t (binary search), or -1 when
// there are none. Before the first point, the first one (index 0).
export function timingPointIndexAt(
    points: readonly { time: number }[],
    t: number,
): number {
    if (points.length === 0) return -1;

    let lo = 0;
    let hi = points.length - 1;
    let result = 0; // before the first point, use the first one

    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (points[mid].time <= t) {
            result = mid; // candidate; look for a later one
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return result;
}

// True when both lists have the same red lines, give or take their rounding
export function sameTimingPoints(
    a: readonly { time: number; bpm: number }[],
    b: readonly { time: number; bpm: number }[],
): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (
            Math.abs(a[i].time - b[i].time) > 0.5 ||
            Math.abs(a[i].bpm - b[i].bpm) > 1e-3
        ) {
            return false;
        }
    }
    return true;
}

// Distance in ms between snap lines for a given BPM and divisor.
export function snapStep(bpm: number, divisor: number): number {
    const absBpm = Math.abs(bpm);
    if (!(absBpm > 0) || !Number.isFinite(absBpm) || !(divisor > 0)) {
        return NaN;
    }
    return 60000 / absBpm / divisor;
}

// --- Lines of points that know their beat ---

export function hasGridBeats(points: readonly GridPoint[]): boolean {
    return points.length > 0 && points[0].beat !== undefined;
}

// Beats in the files are rounded to 4 decimals
const LINE_BEAT_EPS = 1e-4;

// Lines from one point to the next. Line n is `n / divisor` beats after
// `origin`, the whole beat at or before the point.
export interface GridSpan {
    time: number;
    step: number; // ms between lines
    offset: number; // where the point itself is, in lines
    origin: number;
    startLine?: number; // line on the row that plays at the point
    startOrigin: number; // whole beat `startLine` counts from
    first: number; // lines after the point, none when first > last
    last: number;
}

export function gridSpanLineTime(span: GridSpan, n: number): number {
    return span.time + (n - span.offset) * span.step;
}

function rowOfBeat(beat: number): number {
    return Math.round(beat * SM_ROWS_PER_BEAT) / SM_ROWS_PER_BEAT;
}

function wholeBeatBefore(beat: number): number {
    return Math.floor(rowOfBeat(beat) + 1e-6);
}

// The first line on the row of `beat` or after it, counted from `origin`. A
// beat is on its 1/48 row even when the file rounds it to a few decimals.
function lineOnRow(
    beat: number,
    divisor: number,
    origin: number,
): { next: number; onRow: boolean } {
    const row = rowOfBeat(beat);
    const from = Math.min(beat, row) - LINE_BEAT_EPS - origin;
    const to = Math.max(beat, row) + LINE_BEAT_EPS - origin;
    const next = Math.ceil(from * divisor);
    return { next, onRow: next <= to * divisor };
}

// The span that starts at points[index]; index -1 is everything before the
// first point
export function gridSpanAt(
    points: readonly GridPoint[],
    index: number,
    divisor: number,
): GridSpan {
    const point = points[Math.max(0, index)];
    const beat = point.beat ?? 0;
    const origin = wholeBeatBefore(beat);
    const { next, onRow } = lineOnRow(beat, divisor, origin);
    const step = snapStep(point.bpm, divisor);
    const span: GridSpan = {
        time: point.time,
        step,
        offset: (beat - origin) * divisor,
        origin,
        startOrigin: origin,
        first: Infinity,
        last: -Infinity,
    };
    const usable = step >= MIN_USABLE_SNAP_STEP_MS && Number.isFinite(step);
    if (index < 0) {
        if (usable) {
            span.first = -Infinity;
            span.last = next - 1;
        }
        return span;
    }

    if (onRow && !point.noRow) {
        span.startLine = next;
    } else if (point.warpBeat !== undefined) {
        const warpOrigin = wholeBeatBefore(point.warpBeat);
        const warp = lineOnRow(point.warpBeat, divisor, warpOrigin);
        if (warp.onRow) {
            span.startLine = warp.next;
            span.startOrigin = warpOrigin;
        }
    }
    if (point.paused || !usable) return span;

    span.first = onRow ? next + 1 : next;
    const after = points[index + 1];
    if (after === undefined) {
        span.last = Infinity;
    } else {
        // The row this span ends on belongs to the next point
        const reached = beat + (after.time - point.time) / (step * divisor);
        span.last = lineOnRow(reached, divisor, origin).next - 1;
    }
    return span;
}

// Span with time t: -1 before the first point
export function gridSpanIndexAt(
    points: readonly GridPoint[],
    t: number,
): number {
    return t < points[0].time ? -1 : timingPointIndexAt(points, t);
}

// Fraction of a line lost to floating point
const LINE_EPS = 1e-6;

// The last line at or before t
function gridLineBefore(
    points: readonly GridPoint[],
    t: number,
    divisor: number,
): number | undefined {
    for (let i = gridSpanIndexAt(points, t); i >= -1; i--) {
        const span = gridSpanAt(points, i, divisor);
        const at = Math.floor((t - span.time) / span.step + span.offset + LINE_EPS);
        const n = Math.min(span.last, at);
        if (n >= span.first) return gridSpanLineTime(span, n);
        if (span.startLine !== undefined && span.time <= t) return span.time;
    }
    return undefined;
}

// The first line after t
function gridLineAfter(
    points: readonly GridPoint[],
    t: number,
    divisor: number,
): number | undefined {
    for (let i = gridSpanIndexAt(points, t); i < points.length; i++) {
        const span = gridSpanAt(points, i, divisor);
        if (span.startLine !== undefined && span.time > t) return span.time;
        const at = Math.floor((t - span.time) / span.step + span.offset + LINE_EPS);
        const n = Math.max(span.first, at + 1);
        if (n <= span.last) return gridSpanLineTime(span, n);
    }
    return undefined;
}

function snapToGridBeat(
    points: readonly GridPoint[],
    t: number,
    divisor: number,
): number {
    if (!(divisor > 0) || !Number.isFinite(t)) return t;
    const before = gridLineBefore(points, t, divisor);
    const after = gridLineAfter(points, t, divisor);
    if (before === undefined) return after ?? t;
    if (after === undefined) return before;
    return after - t <= t - before ? after : before;
}

function stepGridBeat(
    points: readonly GridPoint[],
    t: number,
    divisor: number,
    direction: 1 | -1,
): number {
    const { bpm } = points[timingPointIndexAt(points, t)];
    const tol = Math.min(SNAP_TOLERANCE, snapStep(bpm, divisor) * 0.25);
    if (!(tol > 0) || !Number.isFinite(t)) return t + direction * 100;
    const line =
        direction === 1
            ? gridLineAfter(points, t + tol, divisor)
            : gridLineBefore(points, t - tol, divisor);
    return line ?? t + direction * 100;
}

// Returns the time of the snap line closest to t (ms).
export function snapTime(
    points: readonly GridPoint[],
    t: number,
    divisor: number,
): number {
    if (hasGridBeats(points)) return snapToGridBeat(points, t, divisor);

    // Index from the binary search: indexOf() here made every call linear
    // and snapping all notes of a chart with many red lines quadratic
    const index = timingPointIndexAt(points, t);
    if (index < 0) return t;
    const tp = points[index];

    const step = snapStep(tp.bpm, divisor);
    if (!(step >= MIN_USABLE_SNAP_STEP_MS) || !Number.isFinite(step)) {
        return Math.round(t);
    }

    const ratio = (t - tp.time) / step;
    if (!Number.isFinite(ratio)) return Math.round(t);
    const n = Math.round(ratio);
    let snapped = tp.time + n * step;
    if (!Number.isFinite(snapped)) return Math.round(t);

    // Never cross into the next timing point using the previous grid.
    // Also check if the next timing point itself is closer than our snap line.
    const next = points[index + 1];
    if (next !== undefined) {
        if (snapped > next.time) {
            const lastBefore =
                tp.time + Math.floor((next.time - tp.time) / step) * step;
            const prevLine =
                lastBefore >= next.time - 1e-6 ? lastBefore - step : lastBefore;
            snapped = Math.max(tp.time, prevLine);
        }
        if (Math.abs(next.time - t) < Math.abs(snapped - t)) {
            return next.time;
        }
    }

    return snapped;
}

// The snap line strictly after (direction 1) or before (-1) time t.
// Safe against extreme BPMs (e.g. 1e100) and stacked consecutive red lines.
export function stepSnap(
    points: readonly GridPoint[],
    t: number,
    divisor: number,
    direction: 1 | -1,
): number {
    if (points.length === 0) return t + direction * 100; // no grid: fixed step
    if (hasGridBeats(points)) return stepGridBeat(points, t, divisor, direction);

    let cursor = t;
    const base = timingPointAt(points, cursor);
    if (base === undefined) return t;
    let index = points.indexOf(base);

    // Treat positions within SNAP_TOLERANCE of a section boundary as already on it,
    // while capping by 45% of the section gap so 1ms-spaced SV red lines are never skipped.
    if (direction === 1) {
        const next = points[index + 1];
        if (next !== undefined) {
            const boundaryTol = Math.min(
                SNAP_TOLERANCE,
                Math.max(0, (next.time - base.time) * 0.45),
            );
            if (next.time - cursor <= boundaryTol) {
                index++;
            }
        }
    } else if (index > 0) {
        const prev = points[index - 1];
        const boundaryTol = Math.min(
            SNAP_TOLERANCE,
            Math.max(0, (base.time - prev.time) * 0.45),
        );
        if (cursor - base.time <= boundaryTol) {
            cursor = base.time;
            index--;
        }
    }

    for (let guard = 0; guard <= points.length; guard++) {
        const owner = points[index];
        const next = points[index + 1];
        const step = snapStep(owner.bpm, divisor);

        // Extreme BPM (e.g. 1e100): jump directly across the red-line span instead of getting stuck
        if (!(step >= MIN_USABLE_SNAP_STEP_MS) || !Number.isFinite(step)) {
            if (direction === 1) {
                if (next !== undefined && next.time > cursor + 1e-6) {
                    return next.time;
                }
                return cursor + 100;
            }
            if (cursor > owner.time + 1e-6) return owner.time;
            if (index > 0) {
                cursor = owner.time;
                index--;
                continue;
            }
            return cursor - 100;
        }

        const tol = Math.min(SNAP_TOLERANCE, step * 0.25);

        if (direction === 1) {
            const n = Math.floor((cursor - owner.time + tol) / step) + 1;
            const candidate = owner.time + n * step;
            if (
                next !== undefined &&
                (!Number.isFinite(candidate) || candidate >= next.time - tol)
            ) {
                return next.time;
            }
            return Number.isFinite(candidate) ? candidate : cursor + 100;
        }

        const n = Math.ceil((cursor - owner.time - tol) / step) - 1;
        const candidate = owner.time + n * step;
        if (
            index > 0 &&
            (!Number.isFinite(candidate) || candidate < owner.time - 1e-6)
        ) {
            cursor = owner.time;
            index--;
            continue;
        }
        return Number.isFinite(candidate) ? candidate : cursor - 100;
    }

    return t + direction * 100;
}

const PLAYBACK_SCROLL_BACK_GRACE_MS = 180;
const PLAYBACK_SCROLL_FWD_GRACE_MS = 60;

// Steps forward or backward by `beats` whole beats (multiples of 1/1) during
// active playback. Bounded grace windows prevent getting trapped on a beat
// line just passed while rewinding or wasting a notch right before a beat.
export function stepPlaybackBeats(
    points: readonly GridPoint[],
    t: number,
    beats: number,
    direction: 1 | -1,
    playbackRate: number = 1,
): number {
    const count = Number.isFinite(beats) ? Math.max(1, Math.round(beats)) : 1;
    let cursor = t;

    const tp = timingPointAt(points, cursor);
    const beatMs = tp ? snapStep(tp.bpm, 1) : 500;
    const safeBeatMs = Number.isFinite(beatMs) && beatMs > 0 ? beatMs : 500;
    const rateScale = Math.max(0.5, playbackRate);

    if (direction === -1) {
        const grace = Math.min(
            PLAYBACK_SCROLL_BACK_GRACE_MS * rateScale,
            safeBeatMs * 0.45,
        );
        cursor -= grace;
    } else {
        const grace = Math.min(
            PLAYBACK_SCROLL_FWD_GRACE_MS * rateScale,
            safeBeatMs * 0.2,
        );
        cursor += grace;
    }

    for (let i = 0; i < count; i++) {
        cursor = stepSnap(points, cursor, 1, direction);
    }
    return cursor;
}
