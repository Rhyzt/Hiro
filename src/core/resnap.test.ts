import { describe, expect, it } from "vitest";
import type { Chart } from "./model";
import { remapChartBpm, resnapChartNotes, shiftChartOffset } from "./resnap";
import type { ChartSection } from "./sections";
import { createEmptySmTiming } from "./smTiming";

function makeChart(overrides?: Partial<Chart>): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Test",
            artist: "Artist",
            mapper: "Mapper",
            diffName: "4K",
            source: "",
            tags: [],
        },
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        audioFile: "audio.mp3",
        notes: [],
        ...overrides,
    };
}

describe("resnapChartNotes", () => {
    it("snaps slightly off-grid notes using combined multi-snap (1/4 + 1/3) and respects tolerance", () => {
        // 120 BPM: beat = 500 ms -> 1/4 = 125 ms, 1/3 = 166.6667 ms
        const chart = makeChart({
            notes: [
                { id: 1, type: "rice", lane: 0, time: 128 }, // +3 ms from 1/4
                { id: 2, type: "rice", lane: 1, time: 164 }, // -2.67 ms from 1/3
                { id: 3, type: "ln", lane: 2, time: 503, release: 746 }, // 500..750
                { id: 4, type: "rice", lane: 3, time: 550 }, // 50 ms from 500, 75 ms from 625 -> outside 15 ms tol
            ],
        });

        const res = resnapChartNotes(chart, {
            scope: "full",
            divisors: [4, 3],
            maxToleranceMs: 15,
            snapHoldTails: true,
        });

        expect(res.changed).toBe(true);
        expect(res.movedNotes).toBe(3);
        expect(res.skippedTolerance).toBe(1);
        expect(res.chart.notes.find((n) => n.id === 1)?.time).toBeCloseTo(
            125,
            4,
        );
        expect(res.chart.notes.find((n) => n.id === 2)?.time).toBeCloseTo(
            500 / 3,
            4,
        );
        const ln = res.chart.notes.find((n) => n.id === 3);
        expect(ln?.type === "ln" && ln.time).toBeCloseTo(500, 4);
        expect(ln?.type === "ln" && ln.release).toBeCloseTo(750, 4);
        expect(res.chart.notes.find((n) => n.id === 4)?.time).toBe(550);
    });

    it("protects locked sections and prevents duplicate collisions on the same snap", () => {
        const sections: ChartSection[] = [
            {
                id: "s1",
                name: "Locked",
                start: 450,
                end: 600,
                locked: true,
                color: "#f0a85a",
            },
        ];
        const chart = makeChart({
            sections,
            notes: [
                { id: 1, type: "rice", lane: 0, time: 123 },
                { id: 2, type: "rice", lane: 0, time: 127 }, // would also snap to 125
                { id: 3, type: "rice", lane: 1, time: 504 }, // inside locked section
            ],
        });

        const res = resnapChartNotes(chart, {
            scope: "full",
            divisors: [4],
            maxToleranceMs: 20,
            snapHoldTails: true,
        });

        expect(res.movedNotes).toBe(1);
        expect(res.skippedCollision).toBe(1);
        expect(res.skippedLocked).toBe(1);
        expect(res.chart.notes.find((n) => n.id === 1)?.time).toBeCloseTo(
            125,
            4,
        );
        expect(res.chart.notes.find((n) => n.id === 2)?.time).toBe(127);
        expect(res.chart.notes.find((n) => n.id === 3)?.time).toBe(504);
    });
});

describe("remapChartBpm", () => {
    it("remaps beat positions from source BPM to target BPM with offset and timing update", () => {
        // Anchor 1000 ms, mapped at 120 BPM (beat = 500 ms) -> real song is 150 BPM (beat = 400 ms) + 20 ms offset
        const chart = makeChart({
            timingPoints: [{ time: 1000, bpm: 120, meter: 4 }],
            svPoints: [{ time: 2000, multiplier: 1.5 }], // 2 beats after anchor
            notes: [
                { id: 1, type: "rice", lane: 0, time: 1000 }, // beat 0 -> 1020
                { id: 2, type: "rice", lane: 1, time: 1500 }, // beat 1 -> 1420
                { id: 3, type: "ln", lane: 2, time: 2000, release: 2500 }, // beats 2..3 -> 1820..2220
            ],
        });

        const res = remapChartBpm(chart, {
            scope: "full",
            anchorMs: 1000,
            sourceBpm: 120,
            targetBpm: 150,
            offsetDeltaMs: 20,
            quantizeSourceDivisor: null,
            updateTiming: true,
        });

        expect(res.changed).toBe(true);
        expect(res.movedNotes).toBe(3);
        expect(res.movedTimingPoints).toBe(1);
        expect(res.movedSvPoints).toBe(1);
        expect(res.chart.timingPoints[0]).toMatchObject({
            time: 1020,
            bpm: 150,
        });
        expect(res.chart.svPoints[0]).toMatchObject({
            time: 1820,
            multiplier: 1.5,
        });
        expect(res.chart.notes.find((n) => n.id === 1)?.time).toBeCloseTo(
            1020,
            4,
        );
        expect(res.chart.notes.find((n) => n.id === 2)?.time).toBeCloseTo(
            1420,
            4,
        );
        const ln = res.chart.notes.find((n) => n.id === 3);
        expect(ln?.type === "ln" && ln.time).toBeCloseTo(1820, 4);
        expect(ln?.type === "ln" && ln.release).toBeCloseTo(2220, 4);
    });

    it("supports pre-quantizing source beats before projecting to target BPM", () => {
        const chart = makeChart({
            timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
            notes: [
                { id: 1, type: "rice", lane: 0, time: 126 }, // 1/4 beat + 1 ms rounding noise
            ],
        });

        const res = remapChartBpm(chart, {
            scope: "full",
            anchorMs: 0,
            sourceBpm: 120,
            targetBpm: 240,
            offsetDeltaMs: 0,
            quantizeSourceDivisor: 4,
            updateTiming: false,
        });

        // 1/4 beat at 240 BPM = 62.5 ms exact
        expect(res.chart.notes[0].time).toBeCloseTo(62.5, 6);
    });

    it("updates StepMania smTiming cleanly on full-map remap", () => {
        const smTiming = createEmptySmTiming(-1, 120); // beat 0 at 1000 ms
        const chart = makeChart({
            timingPoints: [{ time: 1000, bpm: 120, meter: 4 }],
            smTiming,
            notes: [{ id: 1, type: "rice", lane: 0, time: 1500 }], // beat 1
        });

        const res = remapChartBpm(chart, {
            scope: "full",
            anchorMs: 1000,
            sourceBpm: 120,
            targetBpm: 150,
            offsetDeltaMs: 0,
            quantizeSourceDivisor: null,
            updateTiming: true,
        });

        expect(res.chart.smTiming?.bpms[0].value).toBe(150);
        expect(res.chart.smTiming?.offsetSec).toBe(-1);
        expect(res.chart.notes[0].time).toBeCloseTo(1400, 4);
    });
});

describe("shiftChartOffset", () => {
    it("shifts a dense stream without self-collisions across multiple BPM sections", () => {
        const chart = makeChart({
            timingPoints: [
                { time: 0, bpm: 120, meter: 4 },
                { time: 1000, bpm: 180, meter: 4 },
            ],
            svPoints: [{ time: 500, multiplier: 0.8 }],
            notes: [
                { id: 1, type: "rice", lane: 0, time: 500 },
                { id: 2, type: "rice", lane: 0, time: 600 },
                { id: 3, type: "rice", lane: 0, time: 700 },
            ],
        });

        // Shifting by +100 ms lands note 1 on note 2's old spot and note 2 on note 3's old spot
        const res = shiftChartOffset(chart, {
            scope: "full",
            deltaMs: 100,
            updateTiming: true,
        });

        expect(res.changed).toBe(true);
        expect(res.movedNotes).toBe(3);
        expect(res.skippedCollision).toBe(0);
        expect(res.chart.notes.map((n) => n.time)).toEqual([600, 700, 800]);
        expect(res.chart.timingPoints.map((tp) => tp.time)).toEqual([
            100, 1100,
        ]);
        expect(res.chart.svPoints[0].time).toBe(600);
    });

    it("skips notes that would shift below 0 ms", () => {
        const chart = makeChart({
            notes: [
                { id: 1, type: "rice", lane: 0, time: 10 },
                { id: 2, type: "rice", lane: 1, time: 200 },
            ],
        });

        const res = shiftChartOffset(chart, {
            scope: "full",
            deltaMs: -50,
            updateTiming: false,
        });

        expect(res.movedNotes).toBe(1);
        expect(res.skippedOutOfBounds).toBe(1);
        expect(res.chart.notes.find((n) => n.id === 1)?.time).toBe(10);
        expect(res.chart.notes.find((n) => n.id === 2)?.time).toBe(150);
    });
});
