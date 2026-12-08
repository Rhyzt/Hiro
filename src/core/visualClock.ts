// Smooth version of AudioContext.currentTime for drawing.
//
// currentTime only advances once per audio callback (~10 ms with WASAPI),
// so reading it every frame makes scrolling step on high-refresh monitors.
// The audio clock and performance.now() run at the same speed, so their
// difference is (almost) constant: right after a callback it is at its
// largest, and between callbacks the staircase falls behind it. Tracking
// that largest difference and adding it to performance.now() gives a
// continuous clock that touches currentTime at every callback and never
// falls behind it. Output latency is not compensated: it is the same time
// reference as currentTime, only without the steps.

// Furthest the smooth clock may run ahead of currentTime. Beyond this the
// audio clock is assumed to have stopped or jumped (stall, suspend, device
// change) and the estimate restarts from the current reading.
export const VISUAL_CLOCK_MAX_LEAD_SEC = 0.06;

// How fast the estimate is allowed to sink (s per s), so a sound card clock
// slightly slower than performance.now() is followed instead of outrun
export const VISUAL_CLOCK_DRIFT_PER_SEC = 0.0005;

export class VisualClock {
    // Estimate of (audio clock - performance.now()) in seconds
    private offsetSec: number | null = null;
    private lastPerfMs = 0;

    // Smooth audio clock time (s) for an audio clock reading `ctxSec` taken
    // at `perfMs` (performance.now() of the same moment). Calls must use a
    // non-decreasing `perfMs`.
    at(ctxSec: number, perfMs: number): number {
        const perfSec = perfMs / 1000;
        const sample = ctxSec - perfSec;
        let offset = this.offsetSec;
        if (offset === null) {
            offset = sample;
        } else {
            const dtSec = Math.max(0, perfMs - this.lastPerfMs) / 1000;
            offset -= dtSec * VISUAL_CLOCK_DRIFT_PER_SEC;
            if (
                sample > offset ||
                offset - sample > VISUAL_CLOCK_MAX_LEAD_SEC
            ) {
                offset = sample;
            }
        }
        this.offsetSec = offset;
        this.lastPerfMs = perfMs;
        return Math.max(ctxSec, perfSec + offset);
    }

    reset(): void {
        this.offsetSec = null;
        this.lastPerfMs = 0;
    }
}
