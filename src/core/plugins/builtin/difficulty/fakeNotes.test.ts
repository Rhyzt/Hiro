import { afterEach, describe, expect, it } from "vitest";
import type { Chart, Note, SmTimingData } from "../../../model";
import { runBuiltinPlugin } from "../../runner";
import {
    calculateEtternaBlocks,
    calculateEtternaWindows,
    setMinaCalcBackend,
    setMinaCalcBlocksBackend,
    type MinaCalcRow,
    type MinaCalcScores,
} from "./etterna";
import { DIFFICULTY_CALCULATORS, difficultyCalculatorPlugin } from "./index";
import { overTimeWindowStarts } from "./overTime";

function makeChart(notes: Note[], smTiming?: SmTimingData): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Fakes",
            artist: "Hiro",
            mapper: "Tester",
            diffName: "4K",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: [...notes].sort((a, b) => a.time - b.time),
        ...(smTiming ? { smTiming } : {}),
    };
}

const stream: Note[] = Array.from({ length: 120 }, (_, i) => ({
    id: i + 1,
    type: "rice" as const,
    lane: i % 4,
    time: i * 125,
}));

// Between the notes of the stream and long after it, so that counting them
// would change the ratings and the average NPS
const fakes: Note[] = [
    ...Array.from({ length: 60 }, (_, i) => ({
        id: 1000 + i,
        type: "rice" as const,
        lane: (i + 2) % 4,
        time: i * 125 + 60,
        fake: true,
    })),
    { id: 2000, type: "ln", lane: 1, time: 40000, release: 60000, fake: true },
    { id: 2001, type: "rice", lane: 2, time: 50000, warped: true },
];

// Scores that follow the rows, so any extra row shows
function scoresOf(rows: readonly MinaCalcRow[], rate: number): MinaCalcScores {
    const v = rows.reduce((sum, r) => sum + r.notes + r.time, 0) * rate;
    return {
        rate,
        overall: v,
        stream: v,
        jumpstream: 1,
        handstream: 1,
        stamina: 1,
        jackspeed: 1,
        chordjack: 1,
        technical: 1,
    };
}

function installBackends() {
    setMinaCalcBackend(async (rows, _keys, rates) =>
        rates.map((rate) => scoresOf(rows, rate)),
    );
    setMinaCalcBlocksBackend(async (blocks, _keys, rate) =>
        blocks.map((rows) => scoresOf(rows, rate)),
    );
}

afterEach(() => {
    setMinaCalcBackend(null);
    setMinaCalcBlocksBackend(null);
});

describe("fake notes and difficulty", () => {
    it("rate a chart the same with and without its fakes", async () => {
        installBackends();
        for (const calc of DIFFICULTY_CALCULATORS) {
            const plain = await calc.compute(makeChart(stream), { rate: 1 });
            const withFakes = await calc.compute(
                makeChart([...stream, ...fakes]),
                { rate: 1 },
            );
            expect(plain.rating, calc.id).toBeGreaterThan(0);
            expect(withFakes, calc.id).toEqual(plain);
        }
    });

    it("skip the notes of a #FAKES range", async () => {
        installBackends();
        // Beats 16 to 32 at 120 BPM: 8 s to 16 s
        const smTiming: SmTimingData = {
            offsetSec: 0,
            bpms: [{ beat: 0, value: 120 }],
            stops: [],
            delays: [],
            warps: [],
            scrolls: [],
            speeds: [],
            fakes: [{ beat: 16, value: 16 }],
            tickcounts: [],
            combos: [],
            timeSignatures: [],
        };
        const played = stream.filter((n) => n.time < 8000);
        for (const calc of DIFFICULTY_CALCULATORS) {
            const plain = await calc.compute(makeChart(played), { rate: 1 });
            const ranged = await calc.compute(makeChart(stream, smTiming), {
                rate: 1,
            });
            expect(ranged.rating, calc.id).toBe(plain.rating);
            expect(ranged.overallNps, calc.id).toBe(plain.overallNps);
        }
    });

    it("stay out of Etterna's rating over time", async () => {
        installBackends();
        const plain = makeChart(stream);
        const withFakes = makeChart([...stream, ...fakes]);
        expect(await calculateEtternaBlocks(withFakes, 1, 4000)).toEqual(
            await calculateEtternaBlocks(plain, 1, 4000),
        );
        const starts = [0, 2000, 4000, 40000];
        expect(
            await calculateEtternaWindows(withFakes, 1, starts, 4000),
        ).toEqual(await calculateEtternaWindows(plain, 1, starts, 4000));
    });

    it("do not add windows to the rating over time", () => {
        const step = { stepMs: 500 };
        expect(
            overTimeWindowStarts(makeChart([...stream, ...fakes]), 4000, step),
        ).toEqual(overTimeWindowStarts(makeChart(stream), 4000, step));
    });

    it("do not count as notes to rate", async () => {
        const res = await runBuiltinPlugin(
            difficultyCalculatorPlugin,
            {
                chart: makeChart([stream[0], ...fakes]),
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 60000,
                playbackRate: 1,
            },
            { ruleset: "osu-mania" },
        );
        expect(res.type === "analysis" && res.summary).toContain(
            "at least 2 notes",
        );
    });
});
