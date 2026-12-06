import { describe, expect, it } from "vitest";
import type { Chart } from "../../model";
import { buildSvTrack } from "../../svEdit";
import { runBuiltinPlugin } from "../runner";
import { svNormalizerPlugin } from "./svNormalizer";

function makeBpmChart(): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "BPM Shifts",
            artist: "Hiro",
            mapper: "Tester",
            diffName: "4K",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [
            {
                time: 0,
                bpm: 120,
                meter: 4,
                sound: { sampleSet: 2, sampleIndex: 1, volume: 80, effects: 0 },
            },
            {
                time: 2000.5,
                bpm: 240,
                meter: 4,
                sound: { sampleSet: 2, sampleIndex: 1, volume: 90, effects: 1 },
            },
            {
                time: 4000,
                bpm: 60,
                meter: 4,
            },
            {
                time: 5000,
                bpm: 120,
                meter: 4,
            },
        ],
        svPoints: [],
        breaks: [],
        notes: [],
    };
}

describe("SV Normalizer plugin", () => {
    it("produces constant 1.0x scroll speed across all red lines (including decimal timestamps)", async () => {
        const chart = makeBpmChart();
        const res = await runBuiltinPlugin(
            svNormalizerPlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 10000,
                playbackRate: 1,
            },
            {
                baseBpmMode: "dominant",
                existingSvMode: "replace",
                clampOsuLimits: true,
                omitNeutral: true,
            },
        );

        expect(res.type).toBe("chart");
        if (res.type !== "chart") return;

        // Dominant BPM is 120 (0..2000.5 + 5000..10000 = 7000.5 ms)
        // Neutral 1.0x lines at 0ms and 5000ms are omitted; 2000.5ms gets 0.5x, 4000ms gets 2.0x
        expect(res.chart.svPoints).toHaveLength(2);
        expect(res.chart.svPoints[0]).toMatchObject({
            time: 2000.5,
            multiplier: 0.5,
            sound: { sampleSet: 2, sampleIndex: 1, volume: 90, effects: 1 },
        });
        expect(res.chart.svPoints[1]).toMatchObject({
            time: 4000,
            multiplier: 2,
        });

        const track = buildSvTrack(
            res.chart.timingPoints,
            res.chart.svPoints,
            10000,
        );
        for (const seg of track.segments) {
            expect(seg.speed).toBeCloseTo(1, 5);
        }
    });

    it("preserves and scales existing stylistic SVs while neutralizing BPM changes", async () => {
        const base = makeBpmChart();
        const chart: Chart = {
            ...base,
            svPoints: [
                // Stylistic 1.5x speedup during the 240 BPM section
                { time: 3000, multiplier: 1.5 },
            ],
        };

        const res = await runBuiltinPlugin(
            svNormalizerPlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 10000,
                playbackRate: 1,
            },
            {
                baseBpmMode: "dominant",
                existingSvMode: "preserve",
                clampOsuLimits: true,
                omitNeutral: true,
            },
        );

        expect(res.type).toBe("chart");
        if (res.type !== "chart") return;

        const track = buildSvTrack(
            res.chart.timingPoints,
            res.chart.svPoints,
            10000,
        );
        // At 0ms -> 1.0x, at 2000.5ms -> 1.0x, at 3000ms -> 1.5x (preserved!), at 4000ms -> 1.0x
        const speeds = track.segments.map(
            (s) => Math.round(s.speed * 100) / 100,
        );
        expect(speeds).toEqual([1, 1, 1.5, 1, 1]);
    });

    it("supports custom base BPM and warns when extreme BPM ratios hit osu! 0.1x–10x clamp", async () => {
        const chart: Chart = {
            ...makeBpmChart(),
            timingPoints: [
                { time: 0, bpm: 200, meter: 4 },
                { time: 2000, bpm: 10, meter: 4 }, // 200 / 10 = 20x -> clamped to 10x
            ],
        };

        const res = await runBuiltinPlugin(
            svNormalizerPlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 6000,
                playbackRate: 1,
            },
            {
                baseBpmMode: "custom",
                customBpm: 200,
                existingSvMode: "replace",
                clampOsuLimits: true,
                omitNeutral: true,
            },
        );

        expect(res.type).toBe("chart");
        if (res.type !== "chart") return;
        expect(res.chart.svPoints[0].multiplier).toBe(10);
        expect(res.warnings?.length).toBe(1);
    });
});
