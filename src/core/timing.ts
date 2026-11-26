import type { TimingPoint } from "./model";

// Returns the timing point in effect at time t (ms), or undefined
// if there are none. Assumes `points` is sorted by time.
export function timingPointAt(
    points: TimingPoint[],
    t: number,
): TimingPoint | undefined {
    if (points.length === 0) return undefined;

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
    return points[result];
}

// Distance in ms between snap lines for a given BPM and divisor.
export function snapStep(bpm: number, divisor: number): number {
    return 60000 / bpm / divisor;
}

// Returns the time of the snap line closest to t (ms).
export function snapTime(
    points: TimingPoint[],
    t: number,
    divisor: number,
): number {
    const tp = timingPointAt(points, t);
    if (tp === undefined) return t;

    const step = snapStep(tp.bpm, divisor);
    const n = Math.round((t - tp.time) / step);
    return tp.time + n * step;
}

const SNAP_TOLERANCE = 1; // ms: a position this close to a line counts as being on it

// The snap line strictly after (direction 1) or before (-1) time t.
// Positions within SNAP_TOLERANCE of a line count as being on it, so a time
// rounded by the audio does not leave the user "stuck" next to a line.
export function stepSnap(
    points: TimingPoint[],
    t: number,
    divisor: number,
    direction: 1 | -1,
): number {
    if (points.length === 0) return t + direction * 100; // no grid: fixed step

    // Whose grid are we moving through?
    const owner = timingPointAt(points, t + direction * SNAP_TOLERANCE);
    if (owner === undefined) return t;
    const index = points.indexOf(owner);
    const next = points[index + 1];
    const step = snapStep(owner.bpm, divisor);

    if (direction === 1) {
        const n = Math.floor((t - owner.time + SNAP_TOLERANCE) / step) + 1;
        const candidate = owner.time + n * step;
        // Past the next timing point? Then its first line comes first.
        if (next !== undefined && candidate >= next.time - SNAP_TOLERANCE) return next.time;
        return candidate;
    }

    const n = Math.ceil((t - owner.time - SNAP_TOLERANCE) / step) - 1;
    const candidate = owner.time + n * step;
    // Before the start of this timing point? Continue in the previous one.
    if (index > 0 && candidate < owner.time - 1e-6) {
        return stepSnap(points, owner.time, divisor, -1);
    }
    return candidate;
}