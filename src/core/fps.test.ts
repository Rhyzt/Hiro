import { describe, expect, it } from "vitest";
import { FpsTracker } from "./fps";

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
