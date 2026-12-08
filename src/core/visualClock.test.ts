import { describe, expect, it } from "vitest";
import {
    VISUAL_CLOCK_MAX_LEAD_SEC,
    VisualClock,
} from "./visualClock";

// Audio clock that, like Chromium's currentTime, only advances once per
// callback: a staircase over a linear clock running at `speed`.
function staircase(
    perfMs: number,
    periodMs: number,
    speed = 1,
    phaseMs = 0,
): number {
    const callbacks = Math.floor((perfMs - phaseMs) / periodMs);
    return Math.max(0, (callbacks * periodMs * speed) / 1000);
}

describe("VisualClock", () => {
    it("starts at the first reading", () => {
        const clock = new VisualClock();
        expect(clock.at(1.5, 1000)).toBeCloseTo(1.5, 9);
    });

    it("turns a 10 ms staircase into even steps at 144 Hz", () => {
        const clock = new VisualClock();
        const frameMs = 1000 / 144;
        const periodMs = 10;
        let prev = -Infinity;
        const deltas: number[] = [];
        for (let i = 0; i < 2000; i++) {
            const perf = 1000 + i * frameMs;
            const ctx = staircase(perf, periodMs, 1, 3);
            const t = clock.at(ctx, perf);
            // Never behind the raw clock, never too far ahead of it
            expect(t).toBeGreaterThanOrEqual(ctx);
            expect(t - ctx).toBeLessThanOrEqual(periodMs / 1000 + 1e-9);
            // Never goes backwards
            expect(t).toBeGreaterThanOrEqual(prev - 1e-12);
            if (i > 200) deltas.push((t - prev) * 1000);
            prev = t;
        }
        // After warm-up every frame advances about one frame of time
        for (const d of deltas) {
            expect(Math.abs(d - frameMs)).toBeLessThan(0.5);
        }
    });

    it("stops running ahead when the audio clock stalls", () => {
        const clock = new VisualClock();
        for (let i = 0; i < 100; i++) {
            const perf = i * 5;
            clock.at(staircase(perf, 10), perf);
        }
        const frozen = staircase(500, 10);
        for (let i = 0; i < 100; i++) {
            const t = clock.at(frozen, 500 + i * 5);
            expect(t - frozen).toBeLessThanOrEqual(
                VISUAL_CLOCK_MAX_LEAD_SEC + 1e-9,
            );
        }
    });

    it("follows the audio clock again after a suspend", () => {
        const clock = new VisualClock();
        for (let i = 0; i <= 100; i++) clock.at(i * 0.005, i * 5);
        // 2 s without audio progress, then the clock runs again
        const resumedCtx = 0.5;
        const t = clock.at(resumedCtx, 2500);
        expect(t).toBeCloseTo(resumedCtx, 9);
        const later = clock.at(resumedCtx + 0.01, 2510);
        expect(later - (resumedCtx + 0.01)).toBeLessThan(0.002);
    });

    it("tracks a sound card clock slightly slower than performance.now()", () => {
        const clock = new VisualClock();
        const periodMs = 10;
        const speed = 1 - 100e-6; // 100 ppm slow
        for (let i = 0; i < 60 * 144; i++) {
            const perf = i * (1000 / 144);
            const ctx = staircase(perf, periodMs, speed, 1);
            const t = clock.at(ctx, perf);
            expect(t - ctx).toBeLessThanOrEqual(periodMs / 1000 + 0.002);
        }
    });

    it("restarts from scratch after reset", () => {
        const clock = new VisualClock();
        clock.at(10, 1000);
        clock.reset();
        expect(clock.at(3, 50)).toBeCloseTo(3, 9);
    });
});
