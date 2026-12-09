import type { TimingPoint } from "./model";

const SNAP_TOLERANCE = 1; // ms: a position this close to a line counts as being on it
const MIN_USABLE_SNAP_STEP_MS = 0.01; // below this (~6e6 BPM at 1/1), snap grid is sub-pixel

// Returns the timing point in effect at time t (ms), or undefined
// if there are none. Assumes `points` is sorted by time.
export function timingPointAt(
    points: TimingPoint[],
    t: number,
): TimingPoint | undefined {
    const index = timingPointIndexAt(points, t);
    return index < 0 ? undefined : points[index];
}

// Index of the timing point in effect at time t (binary search), or -1 when
// there are none. Before the first point, the first one (index 0).
export function timingPointIndexAt(
    points: readonly TimingPoint[],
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

// Distance in ms between snap lines for a given BPM and divisor.
export function snapStep(bpm: number, divisor: number): number {
    const absBpm = Math.abs(bpm);
    if (!(absBpm > 0) || !Number.isFinite(absBpm) || !(divisor > 0)) {
        return NaN;
    }
    return 60000 / absBpm / divisor;
}

// Returns the time of the snap line closest to t (ms).
export function snapTime(
    points: TimingPoint[],
    t: number,
    divisor: number,
): number {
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
    points: TimingPoint[],
    t: number,
    divisor: number,
    direction: 1 | -1,
): number {
    if (points.length === 0) return t + direction * 100; // no grid: fixed step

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
    points: TimingPoint[],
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
