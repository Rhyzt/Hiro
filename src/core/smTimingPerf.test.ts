import { describe, expect, it } from "vitest";
import type { SmBeatValue, SmTimingData } from "./model";
import { buildSmScrollTrack } from "./smScroll";
import { buildSmBeatClock } from "./smTiming";

function emptyTiming(): SmTimingData {
    return {
        offsetSec: 0,
        bpms: [{ beat: 0, value: 150 }],
        stops: [],
        delays: [],
        warps: [],
        scrolls: [],
        speeds: [],
        fakes: [],
        tickcounts: [],
        combos: [],
        timeSignatures: [],
    };
}

// Small deterministic generator so the test is repeatable
function rng(seed: number): () => number {
    let s = seed;
    return () => {
        s = (s * 1664525 + 1013904223) % 4294967296;
        return s / 4294967296;
    };
}

describe("StepMania clock on huge gimmick charts", () => {
    it("answers warp / fake membership exactly like a full scan", () => {
        const rand = rng(7);
        const warps: SmBeatValue[] = [];
        const fakes: SmBeatValue[] = [];
        for (let i = 0; i < 300; i++) {
            warps.push({ beat: Math.round(rand() * 4000) / 4, value: rand() * 6 });
            fakes.push({ beat: Math.round(rand() * 4000) / 4, value: rand() * 3 });
        }
        warps.sort((a, b) => a.beat - b.beat);
        fakes.sort((a, b) => a.beat - b.beat);
        const clock = buildSmBeatClock({ ...emptyTiming(), warps, fakes });
        const row = (beat: number) => Math.round(beat * 48);
        const inside = (list: SmBeatValue[], beat: number) =>
            list.some(
                (r) =>
                    r.value > 0 &&
                    row(beat) >= row(r.beat) &&
                    row(beat) < row(r.beat) + row(r.value),
            );
        for (let i = 0; i < 4000; i++) {
            const beat = rand() * 1000;
            expect(clock.isBeatWarped(beat)).toBe(inside(warps, beat));
            expect(clock.isBeatFake(beat)).toBe(inside(fakes, beat));
        }
    });

    it("builds the clock and scroll track for 20k timing entries quickly", () => {
        const timing = emptyTiming();
        for (let i = 1; i <= 10_000; i++) {
            timing.bpms.push({ beat: i, value: 150 + (i % 7) });
            timing.stops.push({ beat: i + 0.5, value: 0.01 });
        }
        for (let i = 0; i < 2_000; i++) {
            timing.scrolls.push({ beat: i * 5, value: i % 2 ? 0.5 : 1 });
        }
        const start = performance.now();
        const clock = buildSmBeatClock(timing);
        buildSmScrollTrack(timing, clock.beatToMs(10_000));
        const elapsed = performance.now() - start;
        // Quadratic scans took tens of seconds here
        expect(elapsed).toBeLessThan(3_000);
        expect(clock.timingPoints.length).toBeGreaterThan(10_000);
    });
});
