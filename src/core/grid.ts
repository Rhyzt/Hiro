import type { TimingPoint } from "./model";
import { snapStep } from "./timing";

export type GridKind = "measure" | "beat" | "sub";

export interface GridLine {
    time: number; // ms
    kind: GridKind;
}

// The snap lines with from <= time <= to. Each timing point owns the stretch
// until the next one, and its grid starts again at its own time.
export function gridLines(
    points: TimingPoint[],
    from: number,
    to: number,
    divisor: number,
): GridLine[] {
    const lines: GridLine[] = [];

    for (let i = 0; i < points.length; i++) {
        const tp = points[i];
        const next = points[i + 1];

        // The first point also covers everything before it (like snapTime does)
        const start = i === 0 ? -Infinity : tp.time;
        const lo = Math.max(from, start);
        const hi = next === undefined ? to : Math.min(to, next.time);

        const step = snapStep(tp.bpm, divisor);
        if (!(step > 0) || !Number.isFinite(step) || (hi - lo) / step > 2000) continue;

        const first = Math.ceil((lo - tp.time) / step);
        const last = Math.floor((hi - tp.time) / step);
        for (let n = first; n <= last; n++) {
            const time = tp.time + n * step;
            if (next !== undefined && time >= next.time) break; // the next point owns it
            lines.push({ time, kind: kindOf(n / divisor, tp.meter) });
        }
    }
    return lines;
}

// beats = how many whole beats from the timing point (e.g. 4.25 is a subdivision)
function kindOf(beats: number, meter: number): GridKind {
    const whole = Math.round(beats);
    if (Math.abs(beats - whole) > 1e-6) return "sub";
    return whole % meter === 0 ? "measure" : "beat";
}