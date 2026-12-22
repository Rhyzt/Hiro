import { describe, expect, it } from "vitest";
import { MetronomeScheduler } from "./metronome";
import type { Player } from "./player";

// Beep start times (audio clock, seconds) of a player that is at song time
// 0 ms when its audio clock reads 10 s
function beepTimes(rate: number, songMs: number, offsetMs: number): number[] {
    const starts: number[] = [];
    const param = {
        value: 0,
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {},
    };
    const node = () => ({
        connect() {},
        disconnect() {},
        gain: param,
        frequency: param,
        start: (at: number) => starts.push(at),
        stop() {},
    });
    const player = {
        clockReady: true,
        rate,
        output: {},
        ctx: {
            currentTime: 10 + songMs / 1000 / rate,
            createGain: node,
            createOscillator: node,
            createBiquadFilter: node,
        },
        timeMs: () => songMs,
        toCtxTime: (ms: number) => 10 + ms / 1000 / rate,
    } as unknown as Player;
    new MetronomeScheduler(player).tick(
        [{ time: 0, bpm: 60, meter: 4 }],
        offsetMs,
    );
    return starts;
}

describe("MetronomeScheduler", () => {
    it("applies the click offset in real time at any rate", () => {
        for (const rate of [0.5, 1, 1.5]) {
            for (const offsetMs of [40, 0, -40]) {
                // 60 ms of real time before the beat at 1000 ms is heard
                const songMs = 1000 - (offsetMs + 60) * rate;
                const starts = beepTimes(rate, songMs, offsetMs);
                expect(starts).toHaveLength(1);
                expect(starts[0]).toBeCloseTo(
                    10 + 1 / rate - offsetMs / 1000,
                    9,
                );
            }
        }
    });
});
