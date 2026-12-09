export interface FpsSnapshot {
    fps: number;
    avgMs: number;
    low1PctFps: number;
    maxMs: number;
    sampleCount: number;
}

const MAX_SAMPLE_DT_MS = 500; // ignore window blur/minimize pauses
const DEFAULT_WINDOW_MS = 500;
const MAX_HISTORY_SAMPLES = 1024;

export class FpsTracker {
    private readonly deltas: number[];
    private head = 0; // oldest sample index
    private tail = 0; // next write index
    private count = 0;
    private totalSpanMs = 0;
    private lastTimestamp: number | null = null;
    private readonly windowMs: number;

    constructor(windowMs: number = DEFAULT_WINDOW_MS) {
        this.windowMs = Math.max(100, windowMs);
        this.deltas = new Array<number>(MAX_HISTORY_SAMPLES).fill(0);
    }

    reset(): void {
        this.head = 0;
        this.tail = 0;
        this.count = 0;
        this.totalSpanMs = 0;
        this.lastTimestamp = null;
    }

    record(nowMs: number): void {
        if (!Number.isFinite(nowMs)) return;
        if (this.lastTimestamp !== null) {
            const dt = nowMs - this.lastTimestamp;
            if (dt > 0.05 && dt <= MAX_SAMPLE_DT_MS) {
                if (this.count === this.deltas.length) {
                    this.totalSpanMs -= this.deltas[this.head];
                    this.head = (this.head + 1) % this.deltas.length;
                    this.count--;
                }
                this.deltas[this.tail] = dt;
                this.tail = (this.tail + 1) % this.deltas.length;
                this.count++;
                this.totalSpanMs += dt;

                // Evict oldest samples outside the rolling time window (keep at least 1)
                while (this.count > 1 && this.totalSpanMs > this.windowMs) {
                    const oldest = this.deltas[this.head];
                    if (this.totalSpanMs - oldest < this.windowMs * 0.5) break;
                    this.totalSpanMs -= oldest;
                    this.head = (this.head + 1) % this.deltas.length;
                    this.count--;
                }
            }
        }
        this.lastTimestamp = nowMs;
    }

    snapshot(): FpsSnapshot {
        if (this.count === 0) {
            return {
                fps: 0,
                avgMs: 0,
                low1PctFps: 0,
                maxMs: 0,
                sampleCount: 0,
            };
        }

        const samples = new Array<number>(this.count);
        let sum = 0;
        let maxMs = 0;
        for (let i = 0; i < this.count; i++) {
            const dt = this.deltas[(this.head + i) % this.deltas.length];
            samples[i] = dt;
            sum += dt;
            if (dt > maxMs) maxMs = dt;
        }

        const avgMs = sum / this.count;
        const fps = avgMs > 0 ? 1000 / avgMs : 0;

        // 1% low = average FPS of the slowest 1% (at least 1) frames in the window
        samples.sort((a, b) => b - a);
        const worstCount = Math.max(1, Math.ceil(this.count * 0.01));
        let worstSum = 0;
        for (let i = 0; i < worstCount; i++) {
            worstSum += samples[i];
        }
        const worstAvgMs = worstSum / worstCount;
        const low1PctFps = worstAvgMs > 0 ? 1000 / worstAvgMs : 0;

        return {
            fps,
            avgMs,
            low1PctFps,
            maxMs,
            sampleCount: this.count,
        };
    }
}

// Gap between the top of the counter's area and its default spot
export const FPS_BASE_TOP_PX = 8;

export interface VerticalSpan {
    top: number;
    bottom: number;
}

// Space taken by the bars stacked at the top of the counter's area (offsets
// relative to that area): only bars that would overlap the counter at its
// current spot count, so a stack pushes it down one bar at a time
export function stackedBarsInset(
    bars: readonly VerticalSpan[],
    counterHeight: number,
    baseTop: number = FPS_BASE_TOP_PX,
): number {
    const sorted = bars
        .filter((b) => b.bottom > b.top)
        .sort((a, b) => a.top - b.top);
    let inset = 0;
    for (const bar of sorted) {
        if (bar.top >= inset + baseTop + counterHeight) break;
        inset = Math.max(inset, bar.bottom);
    }
    return Math.max(0, Math.round(inset));
}
