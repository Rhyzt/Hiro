import { afterEach, describe, expect, it } from "vitest";
import type { Chart, Note } from "../../../model";
import { runBuiltinPlugin } from "../../runner";
import {
    buildMinaCalcRows,
    calculateEtternaDifficulty,
    isMinaCalcRateSupported,
    setMinaCalcBackend,
    type MinaCalcScores,
} from "./etterna";
import {
    computeDifficulty,
    difficultyCalculatorPlugin,
    setDifficultyWorkerExecutor,
} from "./index";
import { osuManiaCalculator } from "./osuMania";
import { sunnyCalculator } from "./sunny";

function makeChart(notes: Note[], keyCount = 4): Chart {
    return {
        keyCount,
        metadata: {
            title: "MSD Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: `${keyCount}K`,
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 180, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
    };
}

function streamNotes(count: number, keyCount = 4): Note[] {
    return Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        type: "rice" as const,
        lane: i % keyCount,
        time: i * 100,
    }));
}

function fakeScores(rate: number): MinaCalcScores {
    return {
        rate,
        overall: 20 * rate,
        stream: 20 * rate,
        jumpstream: 15 * rate,
        handstream: 12 * rate,
        stamina: 18 * rate,
        jackspeed: 9 * rate,
        chordjack: 10 * rate,
        technical: 16 * rate,
    };
}

afterEach(() => {
    setMinaCalcBackend(null);
    setDifficultyWorkerExecutor(null);
});

describe("Etterna MinaCalc calculator", () => {
    it("merges chords into rows, ignores mines and treats holds as taps", () => {
        const notes: Note[] = [
            { id: 1, type: "rice", lane: 0, time: 0 },
            { id: 2, type: "rice", lane: 3, time: 0 },
            { id: 3, type: "mine", lane: 1, time: 50 },
            { id: 4, type: "ln", lane: 1, time: 100, release: 400 },
            { id: 5, type: "rice", lane: 2, time: 100.0004 },
        ];
        expect(buildMinaCalcRows(notes, 4)).toEqual([
            { notes: 0b1001, time: 0 },
            { notes: 0b0110, time: 0.1 },
        ]);
    });

    it("only rates 0.70x–2.00x", () => {
        expect(isMinaCalcRateSupported(0.7)).toBe(true);
        expect(isMinaCalcRateSupported(2)).toBe(true);
        expect(isMinaCalcRateSupported(0.5)).toBe(false);
        expect(isMinaCalcRateSupported(2.5)).toBe(false);
    });

    it("reports unsupported keymodes, rates and a missing backend", async () => {
        setMinaCalcBackend(async (_rows, _k, rates) => rates.map(fakeScores));
        const five = await calculateEtternaDifficulty(
            makeChart(streamNotes(50, 5), 5),
            { rate: 1 },
        );
        expect(five.unsupported).toContain("4K, 6K and 7K");

        const slow = await calculateEtternaDifficulty(
            makeChart(streamNotes(50)),
            { rate: 0.5 },
        );
        expect(slow.unsupported).toContain("0.70x–2.00x");

        setMinaCalcBackend(null);
        const noBackend = await calculateEtternaDifficulty(
            makeChart(streamNotes(50)),
            { rate: 1 },
        );
        expect(noBackend.unsupported).toContain("desktop backend");
    });

    it("builds the MSD report from the backend skillsets", async () => {
        const calls: number[][] = [];
        setMinaCalcBackend(async (rows, keyCount, rates) => {
            expect(keyCount).toBe(4);
            expect(rows).toHaveLength(80);
            calls.push(rates);
            return rates.map(fakeScores);
        });
        const report = await calculateEtternaDifficulty(
            makeChart(streamNotes(80)),
            { rate: 1.2 },
        );
        expect(calls).toEqual([[1.2]]);
        expect(report.unsupported).toBeUndefined();
        expect(report.rating).toBe(24);
        expect(report.unit).toBe("MSD");
        expect(report.breakdown).toHaveLength(7);
        expect(report.metrics[1].value).toBe("Stream");
    });

    it("shows supported rates in the table even when the chosen rate is out of range", async () => {
        setMinaCalcBackend(async (_rows, _k, rates) => rates.map(fakeScores));
        const res = await runBuiltinPlugin(
            difficultyCalculatorPlugin,
            {
                chart: makeChart(streamNotes(80)),
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 9000,
                playbackRate: 2.5,
            },
            { ruleset: "etterna", rateMode: "editor", showRateTable: true },
        );
        expect(res.type).toBe("analysis");
        if (res.type !== "analysis") return;
        expect(res.blocks.map((b) => b.type)).toEqual(["notice", "table"]);
        const table = res.blocks[1];
        if (table.type !== "table") return;
        expect(table.rows.map((r) => r.cells[1])).toEqual([
            "15.00 MSD",
            "20.00 MSD",
            "25.00 MSD",
            "30.00 MSD",
        ]);
    });
});

describe("difficulty worker executor", () => {
    it("sends worker-safe calculators to the executor and refuses unsupported keymodes", async () => {
        const seen: string[] = [];
        setDifficultyWorkerExecutor(async (calcId, chart, options) => {
            seen.push(calcId);
            return osuManiaCalculator.compute(chart, options);
        });
        const chart = makeChart(streamNotes(60));
        const report = await computeDifficulty(osuManiaCalculator, chart, {
            rate: 1,
        });
        expect(seen).toEqual(["osu-mania"]);
        expect(report.rating).toBeGreaterThan(0);

        // 12K is outside Sunny's range: refused before reaching the worker
        const wide = await computeDifficulty(
            sunnyCalculator,
            makeChart(streamNotes(60, 12), 12),
            { rate: 1 },
        );
        expect(wide.unsupported).toContain("1K–10K");
        expect(seen).toEqual(["osu-mania"]);
    });
});
