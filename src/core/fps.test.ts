import { describe, expect, it } from "vitest";
import { FpsTracker, stackedBarsInset } from "./fps";

describe("FPS counter top inset", () => {
    // Counter 22 px tall at 8 px from the top of its area
    it("moves below the bars stacked at the top", () => {
        expect(stackedBarsInset([], 22)).toBe(0);
        // Customize bar
        expect(stackedBarsInset([{ top: 0, bottom: 32 }], 22)).toBe(32);
        // Customize + Playtest bars, in any order
        expect(
            stackedBarsInset(
                [
                    { top: 32, bottom: 64 },
                    { top: 0, bottom: 32 },
                ],
                22,
            ),
        ).toBe(64);
        // Home scan banner (fractional height)
        expect(stackedBarsInset([{ top: 0, bottom: 37.6 }], 22)).toBe(38);
    });

    it("ignores bars that never reach the counter and collapsed ones", () => {
        // Starts below the counter (8 + 22 = 30)
        expect(stackedBarsInset([{ top: 40, bottom: 72 }], 22)).toBe(0);
        // A gap below the first bar: the second one is out of reach
        expect(
            stackedBarsInset(
                [
                    { top: 0, bottom: 32 },
                    { top: 200, bottom: 232 },
                ],
                22,
            ),
        ).toBe(32);
        expect(stackedBarsInset([{ top: 0, bottom: 0 }], 22)).toBe(0);
    });
});

describe("fps core helpers", () => {
    it("computes steady FPS, 1% low, and ignores long focus pauses", () => {
        const tracker = new FpsTracker(500);
        let t = 0;
        tracker.record(t);
        for (let i = 0; i < 20; i++) {
            t += 10; // 100 FPS
            tracker.record(t);
        }
        // Inject one stutter frame (40 ms -> 25 FPS) and one long tab pause (2000 ms, ignored)
        t += 40;
        tracker.record(t);
        t += 2000;
        tracker.record(t);

        const snap = tracker.snapshot();
        expect(snap.sampleCount).toBe(21);
        expect(snap.maxMs).toBeCloseTo(40, 2);
        expect(snap.low1PctFps).toBeCloseTo(25, 1);
        expect(snap.fps).toBeGreaterThan(80);
        expect(snap.fps).toBeLessThan(95);
    });

    it("reacts within ~500 ms when FPS drops sharply from 100 to 10", () => {
        const tracker = new FpsTracker(500);
        let t = 0;
        tracker.record(t);
        for (let i = 0; i < 60; i++) {
            t += 10; // 100 FPS
            tracker.record(t);
        }
        expect(tracker.snapshot().fps).toBeCloseTo(100, 1);

        // 5 slow frames = 500 ms at 10 FPS
        for (let i = 0; i < 5; i++) {
            t += 100;
            tracker.record(t);
        }
        expect(tracker.snapshot().fps).toBeLessThan(12);
    });
});
