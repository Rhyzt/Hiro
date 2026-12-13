import { afterEach, describe, expect, it } from "vitest";
import type { Chart, Note } from "../model";
import {
    calculateEtternaWindows,
    setMinaCalcBlocksBackend,
    type MinaCalcRow,
    type MinaCalcScores,
} from "./builtin/difficulty/etterna";
import {
    overTimeWindowStarts,
    slideTimelineBins,
} from "./builtin/difficulty/overTime";
import {
    difficultyOverTimePlugin,
    mergeEqualFrames,
} from "./builtin/difficultyOverTime";
import { createPluginDifficultyApi } from "./difficultyApi";
import { runBuiltinPlugin } from "./runner";

function makeChart(notes: Note[], format?: "sm"): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "T",
            artist: "A",
            mapper: "M",
            diffName: "D",
            source: "",
            tags: [],
        },
        audioFile: "a.mp3",
        // 120 BPM: a beat every 500 ms
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
        ...(format ? { original: { format } as Chart["original"] } : {}),
    };
}

function notesAt(times: readonly number[]): Note[] {
    return times.map((time, i) => ({ id: i + 1, type: "rice", lane: i % 4, time }));
}

afterEach(() => setMinaCalcBlocksBackend(null));

describe("difficulty over time: update interval", () => {
    it("starts a window on every beat snap that still reaches a note", () => {
        const chart = makeChart(notesAt([1000, 3000]));
        // 1/1 at 120 BPM, windows of 1 s: from just after 0 ms up to 3000 ms
        expect(overTimeWindowStarts(chart, 1000, { stepSnap: 1 })).toEqual([
            500, 1000, 1500, 2000, 2500, 3000,
        ]);
        expect(
            overTimeWindowStarts(chart, 1000, { stepSnap: 4 })?.slice(0, 3),
        ).toEqual([125, 250, 375]);
    });

    it("starts a window every N ms, or keeps blocks without a step", () => {
        const chart = makeChart(notesAt([1000, 2000]));
        expect(overTimeWindowStarts(chart, 1000, { stepMs: 500 })).toEqual([
            500, 1000, 1500, 2000,
        ]);
        expect(overTimeWindowStarts(chart, 1000, {})).toBeNull();
    });

    it("refuses more windows than a showcase can hold", () => {
        const chart = makeChart(notesAt([0, 30 * 60 * 1000]));
        expect(() =>
            overTimeWindowStarts(chart, 1000, { stepMs: 50 }),
        ).toThrow(/Too many windows/);
    });

    it("rates the window that starts at each step until the next one", () => {
        const bins = [
            { startMs: 0, endMs: 400, value: 2 },
            { startMs: 400, endMs: 800, value: 4 },
            { startMs: 800, endMs: 1200, value: 6 },
            { startMs: 5000, endMs: 5400, value: 8 },
        ];
        expect(slideTimelineBins(bins, [0, 500, 1000, 3000], 1000)).toEqual([
            // mids 200, 600
            { startMs: 0, endMs: 500, value: 3 },
            // mids 600, 1000
            { startMs: 500, endMs: 1000, value: 5 },
            // mid 1000
            { startMs: 1000, endMs: 3000, value: 6 },
        ]);
    });

    it("sends each Etterna window on its own clock", async () => {
        let sent: MinaCalcRow[][] = [];
        setMinaCalcBlocksBackend(async (blocks, _keys, rate) => {
            sent = blocks;
            return blocks.map(
                (rows) => ({ rate, overall: rows.length }) as MinaCalcScores,
            );
        });
        const chart = makeChart(notesAt([0, 500, 1000, 4000]), "sm");
        expect(
            await calculateEtternaWindows(chart, 1, [0, 500, 2000], 1000),
        ).toEqual([
            { startMs: 0, endMs: 500, value: 2 },
            { startMs: 500, endMs: 2000, value: 2 },
        ]);
        expect(sent.map((rows) => rows.map((r) => r.time))).toEqual([
            [0, 0.5],
            [0, 0.5],
        ]);
    });

    it("refuses overlapping Etterna windows with too many rows before sending them", async () => {
        let calls = 0;
        setMinaCalcBlocksBackend(async (blocks, _keys, rate) => {
            calls++;
            return blocks.map(
                (rows) => ({ rate, overall: rows.length }) as MinaCalcScores,
            );
        });
        // 2000 rows in 20 s, each of 300 windows of 30 s holds about all of
        // them: ~600k rows in total
        const chart = makeChart(
            notesAt(Array.from({ length: 2000 }, (_, i) => i * 10)),
            "sm",
        );
        const starts = Array.from({ length: 300 }, (_, i) => i);
        await expect(
            calculateEtternaWindows(chart, 1, starts, 30000),
        ).rejects.toThrow(/too long to rate in blocks/);
        expect(calls).toBe(0);
        // Fewer windows still go through
        await calculateEtternaWindows(chart, 1, starts.slice(0, 100), 30000);
        expect(calls).toBe(1);
    });

    it("joins neighbouring frames with the same text", () => {
        expect(
            mergeEqualFrames([
                { startMs: 0, endMs: 100, text: "1.00★" },
                { startMs: 100, endMs: 200, text: "1.00★" },
                { startMs: 200, endMs: 300, text: "2.00★" },
                { startMs: 400, endMs: 500, text: "2.00★" },
            ]),
        ).toEqual([
            { startMs: 0, endMs: 200, text: "1.00★" },
            { startMs: 200, endMs: 300, text: "2.00★" },
            { startMs: 400, endMs: 500, text: "2.00★" },
        ]);
    });

    it("updates on beat snaps through the plugin API and the plugin", async () => {
        const times = Array.from({ length: 80 }, (_, i) => 1000 + i * 125);
        const chart = makeChart(notesAt(times));
        const api = createPluginDifficultyApi(chart, 1);
        const blocks = (await api.overTime({ blockMs: 1000, stepSnap: 2 }))
            .blocks;
        expect(blocks.length).toBeGreaterThan(3);
        // Every window starts on a 1/2 beat line (250 ms at 120 BPM)
        for (const b of blocks) expect(b.startMs % 250).toBeCloseTo(0, 6);

        const res = await runBuiltinPlugin(
            difficultyOverTimePlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 20000,
                playbackRate: 1,
            },
            { stepMode: "snap", stepSnap: 2, blockSec: 1 },
        );
        expect(res.type).toBe("showcase");
    });

    it("sends the run's cancel key with its MinaCalc requests", async () => {
        const keys: (string | undefined)[] = [];
        setMinaCalcBlocksBackend(async (blocks, _keys, rate, cancelKey) => {
            keys.push(cancelKey);
            return blocks.map(
                (rows) => ({ rate, overall: rows.length }) as MinaCalcScores,
            );
        });
        const chart = makeChart(notesAt([0, 500, 1000, 4000]), "sm");
        await createPluginDifficultyApi(chart, 1, "showcase-box:a").overTime({
            calculator: "etterna",
        });
        // The Difficulty Calculator panel and other runs send none
        await createPluginDifficultyApi(chart, 1).overTime({
            calculator: "etterna",
        });
        await runBuiltinPlugin(
            difficultyOverTimePlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 20000,
                playbackRate: 1,
            },
            { calculator: "etterna" },
            "showcase-box:b",
        );
        expect(keys).toEqual(["showcase-box:a", undefined, "showcase-box:b"]);
    });
});
