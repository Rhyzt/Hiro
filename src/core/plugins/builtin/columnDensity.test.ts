import { describe, expect, it } from "vitest";
import type { Chart } from "../../model";
import { runBuiltinPlugin } from "../runner";
import { analyzeColumnDensity, columnDensityPlugin } from "./columnDensity";

function makeChart(): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Density Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: "4K",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        // 0..2000ms = 4 beats @ 120 BPM (500ms/beat)
        // 2000..4000ms = 8 beats @ 240 BPM (250ms/beat)
        timingPoints: [
            { time: 0, bpm: 120, meter: 4 },
            { time: 2000, bpm: 240, meter: 4 },
        ],
        svPoints: [],
        breaks: [],
        notes: [
            // Lane 0: beats 0,1,2,3,4
            { id: 1, type: "rice", lane: 0, time: 0 },
            { id: 2, type: "rice", lane: 0, time: 500 },
            { id: 3, type: "rice", lane: 0, time: 1000 },
            { id: 4, type: "rice", lane: 0, time: 1500 },
            { id: 5, type: "rice", lane: 0, time: 2000 },
            // Lane 2: 6 notes inside 4 beats @ 240 BPM (2000..3000ms = 1 second)
            { id: 10, type: "rice", lane: 2, time: 2000 },
            { id: 11, type: "rice", lane: 2, time: 2125 },
            { id: 12, type: "rice", lane: 2, time: 2250 },
            { id: 13, type: "rice", lane: 2, time: 2500 },
            { id: 14, type: "rice", lane: 2, time: 2625 },
            { id: 15, type: "ln", lane: 2, time: 2750, release: 2875 },
        ],
    };
}

describe("Per-Column Density plugin", () => {
    it("leaves out fake notes", () => {
        const chart = makeChart();
        const options = {
            windowBeats: 4,
            stepBeats: 1,
            scope: "all",
            noteMode: "all",
            metric: "perWindow",
        } as const;
        const withFakes: Chart = {
            ...chart,
            notes: [
                ...chart.notes,
                { id: 20, type: "rice", lane: 1, time: 500, fake: true },
                { id: 21, type: "rice", lane: 1, time: 2500, warped: true },
            ],
        };
        expect(analyzeColumnDensity(withFakes, options)).toEqual(
            analyzeColumnDensity(chart, options),
        );
    });

    it("measures exact half-open 1/1 beat windows across BPM changes and builds movable per-window column frames", () => {
        const chart = makeChart();
        const report = analyzeColumnDensity(chart, {
            windowBeats: 4,
            stepBeats: 1,
            scope: "all",
            noteMode: "all",
            metric: "perWindow",
        });

        expect(report.totalEvents).toBe(11);
        expect(report.hottestLane).toBe(2);

        // Lane 0 has notes at beats 0..4 -> 4-beat window [0,4) counts 4, not 5
        expect(report.columns[0].peakCount).toBe(4);
        expect(report.columns[0].peakPerBeat).toBeCloseTo(1, 5);
        expect(report.columns[0].peakNps).toBeCloseTo(2, 3);

        // Lane 2 has 6 notes in 4 beats @ 240 BPM (2000..3000ms = 1s)
        expect(report.columns[2].peakCount).toBe(6);
        expect(report.columns[2].peakNps).toBeCloseTo(6, 3);
        expect(report.columns[2].peakTimeMs).toBe(2000);
        expect(report.columns[2].peakNoteIds).toEqual([10, 11, 12, 13, 14, 15]);

        // Movable windows: window 0 covers [0, 4) -> K1=4, K2=0, K3=0, K4=0
        expect(report.windows.length).toBeGreaterThanOrEqual(5);
        expect(report.windows[0].values).toEqual([4, 0, 0, 0]);
        // Window 4 starts at beat 4 (2000ms) -> K1=1 (note @ 2000), K3=6
        expect(report.windows[4].startMs).toBe(2000);
        expect(report.windows[4].values).toEqual([1, 0, 6, 0]);
    });

    it("counts LN tails in lnEvents mode without duplicating noteIds", () => {
        const chart = makeChart();
        const report = analyzeColumnDensity(chart, {
            windowBeats: 4,
            stepBeats: 4,
            scope: "all",
            noteMode: "lnEvents",
            metric: "perWindow",
        });

        expect(report.columns[2].peakCount).toBe(7);
        expect(report.columns[2].peakNoteIds).toEqual([10, 11, 12, 13, 14, 15]);
        // Step 4 gives non-overlapping 4-beat windows (0..4, 4..8)
        expect(report.windows.map((w) => w.startMs)).toEqual([0, 2000]);
    });

    it("emits a single non-redundant window-bars comparator alongside summary and table", async () => {
        const chart = makeChart();

        const emptySel = await runBuiltinPlugin(
            columnDensityPlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 5000,
                playbackRate: 1,
            },
            { scope: "selection" },
        );
        expect(emptySel.type).toBe("error");

        const ok = await runBuiltinPlugin(
            columnDensityPlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 5000,
                playbackRate: 1,
            },
            {
                windowBeats: 4,
                stepBeats: 1,
                metric: "perWindow",
                noteMode: "all",
                scope: "all",
            },
        );
        expect(ok.type).toBe("analysis");
        if (ok.type !== "analysis") return;
        expect(ok.blocks.map((b) => b.type)).toEqual([
            "metrics",
            "window-bars",
            "table",
        ]);
    });
});
