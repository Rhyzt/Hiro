import {
    gridSpanAt,
    gridSpanIndexAt,
    gridSpanLineTime,
    hasGridBeats,
    snapStep,
    type GridPoint,
} from "./timing";

export type GridKind = "measure" | "beat" | "sub";

export interface GridLine {
    time: number; // ms
    kind: GridKind;
}

export interface DetailedGridLine extends GridLine {
    snapDivisor: number;
    onHalfGrid: boolean; // see isHalfGridLine
}

const MIN_GRID_STEP_MS = 0.05;
const MAX_LINES_PER_SECTION = 2000;
const MAX_SAFE_GRID_INDEX = 1e15;

function gcdInt(a: number, b: number): number {
    let x = Math.abs(a);
    let y = Math.abs(b);
    while (y !== 0) {
        const t = x % y;
        x = y;
        y = t;
    }
    return x || 1;
}

// Irreducible divisor of the beat for grid step `n` under `divisor`.
// Example: at divisor=16, n=4 -> 4 (1/4), n=8 -> 2 (1/2), n=1 -> 16 (1/16).
export function resolveGridLineDivisor(n: number, divisor: number): number {
    const beats = n / divisor;
    const whole = Math.round(beats);
    if (Math.abs(beats - whole) <= 1e-6) return 1;

    const roundedDiv = Math.round(divisor);
    if (Math.abs(divisor - roundedDiv) <= 1e-6 && roundedDiv >= 1) {
        const rem = ((n % roundedDiv) + roundedDiv) % roundedDiv;
        if (rem === 0) return 1;
        return roundedDiv / gcdInt(rem, roundedDiv);
    }

    return Math.round(divisor * 10000) / 10000;
}

// Whether grid step `n` is also a line of the snap with half its irreducible
// divisor, when that divisor is odd: every other line of 1/11 is one of 1/5.5.
// Steps count from the timing point, as 1/5.5 only meets a beat every 2 beats.
export function isHalfGridLine(n: number, divisor: number): boolean {
    const lineDivisor = resolveGridLineDivisor(n, divisor);
    if (lineDivisor === 1 || lineDivisor % 2 !== 1) return false;
    return Math.round((n * lineDivisor) / divisor) % 2 === 0;
}

// The snap lines with from <= time <= to, including each line's irreducible
// beat divisor (for snap-colored grid rendering).
export function detailedGridLines(
    points: readonly GridPoint[],
    from: number,
    to: number,
    divisor: number,
): DetailedGridLine[] {
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
        return [];
    }
    if (hasGridBeats(points)) return beatGridLines(points, from, to, divisor);

    const lines: DetailedGridLine[] = [];

    for (let i = 0; i < points.length; i++) {
        const tp = points[i];
        const next = points[i + 1];

        // The first point also covers everything before it (like snapTime does)
        const start = i === 0 ? -Infinity : tp.time;
        const lo = Math.max(from, start);
        const hi = next === undefined ? to : Math.min(to, next.time);
        if (hi < lo) continue;

        const step = snapStep(tp.bpm, divisor);
        if (
            !(step >= MIN_GRID_STEP_MS) ||
            !Number.isFinite(step) ||
            (hi - lo) / step > MAX_LINES_PER_SECTION
        ) {
            continue;
        }

        const first = Math.ceil((lo - tp.time) / step);
        const last = Math.floor((hi - tp.time) / step);
        if (
            !Number.isFinite(first) ||
            !Number.isFinite(last) ||
            Math.abs(first) > MAX_SAFE_GRID_INDEX ||
            Math.abs(last) > MAX_SAFE_GRID_INDEX ||
            last - first > MAX_LINES_PER_SECTION
        ) {
            continue;
        }

        const meter = Math.max(1, Math.round(tp.meter) || 4);
        for (let n = first; n <= last; n++) {
            const time = tp.time + n * step;
            if (next !== undefined && time >= next.time) break; // the next point owns it
            lines.push({
                time,
                kind: kindOf(n / divisor, meter),
                snapDivisor: resolveGridLineDivisor(n, divisor),
                onHalfGrid: isHalfGridLine(n, divisor),
            });
        }
    }
    return lines;
}

// The lines of points that know their beat (StepMania): bars and beats are
// those of the chart, wherever its timing changes
function beatGridLines(
    points: readonly GridPoint[],
    from: number,
    to: number,
    divisor: number,
): DetailedGridLine[] {
    const lines: DetailedGridLine[] = [];
    if (!(divisor > 0)) return lines;

    for (let i = gridSpanIndexAt(points, from); i < points.length; i++) {
        if (i >= 0 && points[i].time > to) break;
        const span = gridSpanAt(points, i, divisor);
        const point = points[Math.max(0, i)];
        const add = (time: number, n: number, origin: number) => {
            const snapDivisor = resolveGridLineDivisor(n, divisor);
            lines.push({
                time,
                kind:
                    snapDivisor !== 1
                        ? "sub"
                        : isBarStart(point, origin + n / divisor)
                          ? "measure"
                          : "beat",
                snapDivisor,
                onHalfGrid: isHalfGridLine(n, divisor),
            });
        };

        if (span.startLine !== undefined && span.time >= from) {
            add(span.time, span.startLine, span.startOrigin);
        }
        const { step, offset, origin } = span;
        const first = Math.max(
            span.first,
            Math.ceil((from - span.time) / step + offset),
        );
        const last = Math.min(
            span.last,
            Math.floor((to - span.time) / step + offset),
        );
        if (
            !(step >= MIN_GRID_STEP_MS) ||
            !(last - first <= MAX_LINES_PER_SECTION) ||
            Math.abs(first) > MAX_SAFE_GRID_INDEX
        ) {
            continue;
        }
        for (let n = first; n <= last; n++) {
            add(gridSpanLineTime(span, n), n, origin);
        }
    }
    return lines;
}

function isBarStart(point: GridPoint, beat: number): boolean {
    const bars = (beat - (point.barBeat ?? 0)) / (point.barLength ?? 4);
    return Math.abs(bars - Math.round(bars)) <= 1e-3;
}

// The snap lines with from <= time <= to. Each timing point owns the stretch
// until the next one, and its grid starts again at its own time (unless the
// points know their beat).
export function gridLines(
    points: readonly GridPoint[],
    from: number,
    to: number,
    divisor: number,
): GridLine[] {
    return detailedGridLines(points, from, to, divisor).map(
        ({ time, kind }) => ({ time, kind }),
    );
}

// beats = how many whole beats from the timing point (e.g. 4.25 is a subdivision)
function kindOf(beats: number, meter: number): GridKind {
    const whole = Math.round(beats);
    if (Math.abs(beats - whole) > 1e-6) return "sub";
    return whole % meter === 0 ? "measure" : "beat";
}

// All snap line times between `a` and `b` (in any order).
// A tiny padding prevents floating-point rounding from dropping the endpoints.
export function snapTimesInRange(
    points: readonly GridPoint[],
    a: number,
    b: number,
    divisor: number,
): number[] {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return [];
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (hi - lo < 1e-3 || points.length === 0) return [lo];

    const pad = 1e-3;
    const times = gridLines(points, lo - pad, hi + pad, divisor).map(
        (l) => l.time,
    );
    return times.length > 0 ? times : [lo];
}
