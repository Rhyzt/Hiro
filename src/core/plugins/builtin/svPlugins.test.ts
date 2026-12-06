import { describe, expect, it } from "vitest";
import type { Chart } from "../../model";
import { buildSvTrack, svDeltaPos } from "../../svEdit";
import { setSvRangeOnChart } from "../helpers";
import { evaluateCurve, generateSvCurve } from "./svCurve";
import { applySvScaleOrCleanup } from "./svScaleCleanup";
import { generateSvStutter } from "./svStutter";

function makeTestChart(overrides?: Partial<Chart>): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: "Normal",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: [
            { id: 1, type: "rice", lane: 0, time: 0 },
            { id: 2, type: "rice", lane: 1, time: 500 },
            { id: 3, type: "rice", lane: 2, time: 1000 },
            { id: 4, type: "rice", lane: 3, time: 2000 },
        ],
        ...overrides,
    };
}

describe("SV Curve / Ramp plugin", () => {
    it("generates a linear ramp with restore line at the end", () => {
        const chart = makeTestChart();
        const res = generateSvCurve(chart, {
            scope: "selection",
            durationBeats: 4,
            snapDivisor: 1,
            curve: "linear",
            power: 2,
            cycles: 1,
            startSv: 0.5,
            endSv: 2,
            blendMode: "replace",
            restoreAfter: true,
            restoreSv: 1,
            clampOsuLimits: true,
            selectedIds: [1, 4], // 0..2000 ms (4 beats at 120 BPM)
            currentTime: 0,
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        // Ticks: 0, 500, 1000, 1500 ramp 0.5 -> 2.0, and 2000 restores to 1.0
        expect(res.chart.svPoints).toEqual([
            { time: 0, multiplier: 0.5 },
            { time: 500, multiplier: 1 },
            { time: 1000, multiplier: 1.5 },
            { time: 1500, multiplier: 2 },
            { time: 2000, multiplier: 1 },
        ]);
    });

    it("supports easing, exponential, and sine curve shapes", () => {
        expect(evaluateCurve("ease-in", 0.5, 0, 4, 2)).toBeCloseTo(1, 5);
        expect(evaluateCurve("ease-out", 0.5, 0, 4, 2)).toBeCloseTo(3, 5);
        expect(evaluateCurve("ease-in-out", 0.5, 0, 4, 3)).toBeCloseTo(2, 5);
        expect(evaluateCurve("exponential", 0.5, 0.5, 2)).toBeCloseTo(1, 5);
        expect(evaluateCurve("sine", 0, 0.5, 2, 2, 1)).toBeCloseTo(0.5, 5);
        expect(evaluateCurve("sine", 0.5, 0.5, 2, 2, 1)).toBeCloseTo(2, 5);
        expect(evaluateCurve("sine", 1, 0.5, 2, 2, 1)).toBeCloseTo(0.5, 5);
    });

    it("preserves existing sound metadata when replacing SVs in range", () => {
        const kiaiSound = {
            sampleSet: 2,
            sampleIndex: 1,
            volume: 85,
            effects: 1,
        };
        const chart = makeTestChart({
            svPoints: [{ time: 750, multiplier: 1, sound: kiaiSound }],
        });

        const res = generateSvCurve(chart, {
            scope: "cursor",
            durationBeats: 2,
            snapDivisor: 1,
            curve: "linear",
            power: 2,
            cycles: 1,
            startSv: 1,
            endSv: 2,
            blendMode: "replace",
            restoreAfter: false,
            restoreSv: 1,
            clampOsuLimits: true,
            selectedIds: [],
            currentTime: 500,
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        const preserved = res.chart.svPoints.find((sv) => sv.time === 750);
        expect(preserved).toBeDefined();
        expect(preserved?.sound).toEqual(kiaiSound);
        expect(preserved?.multiplier).toBeCloseTo(1.25, 3);
    });
});

describe("SV Stutter & Teleport plugin", () => {
    it("preserves total scroll distance for rhythmic stutters", () => {
        const chart = makeTestChart();
        const res = generateSvStutter(chart, {
            triggerMode: "cursor-grid",
            durationBeats: 4,
            snapDivisor: 1,
            effect: "stutter",
            pulseSv: 2,
            dutyCycle: 25,
            stopSv: 0.1,
            teleportMode: "before-next",
            teleportWidthMs: 10,
            averageSv: 1,
            restoreSv: 1,
            clampOsuLimits: true,
            selectedIds: [],
            currentTime: 0,
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        const track = buildSvTrack(
            res.chart.timingPoints,
            res.chart.svPoints,
            4000,
        );
        // 4 beats @ 120 BPM = 2000 ms; 3-decimal rounding of 2/3 -> 0.667 gives 2000.5
        expect(Math.abs(svDeltaPos(track, 0, 2000) - 2000)).toBeLessThanOrEqual(
            1,
        );
        expect(res.clampedCount).toBe(0);
    });

    it("preserves scroll distance for unclamped 0x stop-teleport bursts", () => {
        const chart = makeTestChart({
            notes: [
                { id: 1, type: "rice", lane: 0, time: 0 },
                { id: 2, type: "rice", lane: 1, time: 0 }, // chord at 0 ms
                { id: 3, type: "rice", lane: 2, time: 500 },
                { id: 4, type: "rice", lane: 3, time: 1000 },
            ],
        });

        const res = generateSvStutter(chart, {
            triggerMode: "selection-notes",
            durationBeats: 2,
            snapDivisor: 1,
            effect: "stop-teleport",
            pulseSv: 2,
            dutyCycle: 25,
            stopSv: 0,
            teleportMode: "before-next",
            teleportWidthMs: 10,
            averageSv: 1,
            restoreSv: 1,
            clampOsuLimits: false,
            selectedIds: [1, 2, 3, 4],
            currentTime: 0,
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        // Chord at 0 ms collapsed into a single boundary -> 2 intervals (0..500, 500..1000)
        expect(res.intervalsCount).toBe(2);
        const track = buildSvTrack(
            res.chart.timingPoints,
            res.chart.svPoints,
            2000,
        );
        expect(svDeltaPos(track, 0, 1000)).toBeCloseTo(1000, 1);
    });
});

describe("SV Scale & Cleanup plugin", () => {
    it("scales SV intensity around 1.0x within selection only", () => {
        const chart = makeTestChart({
            svPoints: [
                { time: 0, multiplier: 2 },
                { time: 1000, multiplier: 0.5 },
                { time: 2000, multiplier: 3 },
            ],
        });

        const res = applySvScaleOrCleanup(chart, {
            operation: "intensity",
            scope: "selection",
            factor: 1,
            intensityPercent: 50,
            tolerance: 0.001,
            preserveSoundLines: true,
            removeNeutralAtRed: true,
            clampOsuLimits: true,
            selectedIds: [2, 3], // 500..1000 ms
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        expect(res.affectedCount).toBe(1);
        expect(res.chart.svPoints).toEqual([
            { time: 0, multiplier: 2 },
            { time: 1000, multiplier: 0.75 },
            { time: 2000, multiplier: 3 },
        ]);
    });

    it("removes redundant green lines while preserving kiai/volume changes and red-line resets", () => {
        const kiai = { sampleSet: 1, sampleIndex: 0, volume: 90, effects: 1 };
        const chart = makeTestChart({
            timingPoints: [
                { time: 0, bpm: 120, meter: 4 },
                { time: 2000, bpm: 150, meter: 4 },
            ],
            svPoints: [
                { time: 0, multiplier: 1 }, // redundant 1.0x at red line
                { time: 500, multiplier: 1.5 }, // keep (changes to 1.5)
                { time: 1000, multiplier: 1.5 }, // redundant duplicate
                { time: 1500, multiplier: 1.5, sound: kiai }, // keep (kiai change)
                { time: 2000, multiplier: 1 }, // redundant 1.0x at red line
                { time: 2500, multiplier: 1 }, // redundant after red reset
            ],
        });

        const res = applySvScaleOrCleanup(chart, {
            operation: "cleanup",
            scope: "all",
            factor: 1,
            intensityPercent: 100,
            tolerance: 0.001,
            preserveSoundLines: true,
            removeNeutralAtRed: true,
            clampOsuLimits: true,
            selectedIds: [],
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        expect(res.removedCount).toBe(4);
        expect(res.chart.svPoints).toEqual([
            { time: 500, multiplier: 1.5 },
            { time: 1500, multiplier: 1.5, sound: kiai },
        ]);
    });

    it("allows 0x and negative multipliers in setSvRangeOnChart", () => {
        const chart = makeTestChart();
        const updated = setSvRangeOnChart(chart, [
            { time: 500, multiplier: 0 },
            { time: 1000, multiplier: -2 },
        ]);
        expect(updated.svPoints).toEqual([
            { time: 500, multiplier: 0 },
            { time: 1000, multiplier: -2 },
        ]);
    });
});
