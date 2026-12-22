import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import type { Chart, Note } from "./model";
import {
    advancePlaytest,
    clampPlaytestSpeed,
    computePlaytestAccuracy,
    createPlaytestState,
    DEFAULT_PLAYTEST_WINDOWS,
    maniaWindows,
    pressPlaytestLane,
    releasePlaytestLane,
    mapJudgmentPreset,
    resolvePlaytestWindows,
    sanitizeJudgmentWindows,
    syncPlaytestChart,
    AUTO_TAP_PULSE_MS,
    stepPlaytestAuto,
} from "./playtest";
import { createEmptySmTiming } from "./smTiming";

describe("playtest engine", () => {
    it("computes OD-based osu!mania windows and clamps scroll speed", () => {
        const od8 = maniaWindows(8);
        expect(od8.max).toBe(16.5);
        expect(od8.w300).toBe(40);
        expect(od8.miss).toBe(164);

        expect(clampPlaytestSpeed(0.05)).toBe(0.2);
        expect(clampPlaytestSpeed(9)).toBe(3.5);
        expect(clampPlaytestSpeed(1.234)).toBe(1.23);
    });

    it("plays rice, LN, roll, and lift perfectly in Auto mode while avoiding mines and fakes", () => {
        const chart: Chart = {
            ...demoChart,
            notes: [
                { id: 1, type: "rice", lane: 0, time: 500 },
                { id: 2, type: "mine", lane: 0, time: 540 },
                { id: 3, type: "ln", lane: 1, time: 600, release: 900 },
                { id: 4, type: "roll", lane: 2, time: 600, release: 1200 },
                { id: 5, type: "lift", lane: 3, time: 700 },
                { id: 6, type: "rice", lane: 0, time: 800, fake: true },
            ],
        };
        const state = createPlaytestState(chart, 0);
        const pulses = new Map<number, number>();

        // 500 ms: rice hit, lane 0 pulses
        let res = stepPlaytestAuto(state, 500, pulses);
        expect(res.hitNotes.map((n) => n.id)).toEqual([1]);
        expect(res.activeLanes.has(0)).toBe(true);

        // 600 ms: LN + roll start; rice pulse has expired (600 > 500 + 65); mine at 540 avoided
        res = stepPlaytestAuto(state, 600, pulses);
        expect(res.hitNotes.map((n) => n.id)).toEqual([3, 4]);
        expect(res.activeLanes.has(0)).toBe(false);
        expect(res.activeLanes.has(1)).toBe(true);
        expect(res.activeLanes.has(2)).toBe(true);
        expect(state.mineHits).toBe(0);

        // 700 ms: lift hit, LN & roll still held
        res = stepPlaytestAuto(state, 700, pulses);
        expect(res.hitNotes.map((n) => n.id)).toEqual([5]);
        expect(res.activeLanes.has(1)).toBe(true);
        expect(res.activeLanes.has(2)).toBe(true);
        expect(res.activeLanes.has(3)).toBe(true);

        // 800 ms: fake note skipped (no hitsound, no judgment)
        res = stepPlaytestAuto(state, 800, pulses);
        expect(res.hitNotes).toEqual([]);

        // 900 ms: LN releases cleanly (lane 1 unlit), roll stays held
        res = stepPlaytestAuto(state, 900, pulses);
        expect(res.activeLanes.has(1)).toBe(false);
        expect(res.activeLanes.has(2)).toBe(true);

        // 1200 ms: roll finishes cleanly, all playable judgments are MAX and 100% acc
        res = stepPlaytestAuto(state, 1200, pulses);
        expect(res.activeLanes.size).toBe(0);
        expect(state.mineHits).toBe(0);
        expect(state.counts.MISS).toBe(0);
        // rice(1) + ln head(1) + ln release(1) + roll head(1) + roll end(1) + lift(1) = 6 MAX
        expect(state.counts.MAX).toBe(6);
        expect(computePlaytestAccuracy(state.counts)).toBe(100);
        expect(state.finished).toBe(true);
        expect(AUTO_TAP_PULSE_MS).toBeGreaterThan(0);
    });

    it("uses 15/37/70/100/124/161 as default preset and sanitizes custom windows", () => {
        expect(DEFAULT_PLAYTEST_WINDOWS).toEqual({
            max: 15,
            w300: 37,
            w200: 70,
            w100: 100,
            w50: 124,
            miss: 161,
        });
        expect(
            sanitizeJudgmentWindows({
                max: 30,
                w300: 20, // coerced up to >= max
                w200: 60,
                w100: 90,
                w50: 120,
                miss: 150,
            }),
        ).toEqual({
            max: 30,
            w300: 30,
            w200: 60,
            w100: 90,
            w50: 120,
            miss: 150,
        });
        expect(
            resolvePlaytestWindows("default", DEFAULT_PLAYTEST_WINDOWS, 5),
        ).toEqual(DEFAULT_PLAYTEST_WINDOWS);
        expect(
            resolvePlaytestWindows("mapOd", DEFAULT_PLAYTEST_WINDOWS, 8).w300,
        ).toBe(40);
        // Maps without an OD use their own game's windows
        expect(
            resolvePlaytestWindows("mapOd", DEFAULT_PLAYTEST_WINDOWS, 8, "qua"),
        ).toEqual({ max: 18, w300: 43, w200: 76, w100: 106, w50: 127, miss: 164 });
        for (const format of ["sm", "ssc"] as const) {
            expect(
                resolvePlaytestWindows(
                    "mapOd",
                    DEFAULT_PLAYTEST_WINDOWS,
                    8,
                    format,
                ),
            ).toEqual({ max: 18, w300: 38, w200: 76, w100: 113, w50: 151, miss: 180 });
        }
        expect(mapJudgmentPreset("osu", 7).label).toBe("Map OD7");
        expect(mapJudgmentPreset("qua", 7).label).toBe("Quaver");
        expect(mapJudgmentPreset("ssc", 7).label).toBe("Etterna J5");

        const state = createPlaytestState(demoChart, 0);
        const withExtra = {
            ...demoChart,
            notes: [
                ...demoChart.notes,
                { id: 999, type: "rice" as const, lane: 1, time: 3000 },
            ],
        };
        syncPlaytestChart(state, withExtra, 100);
        expect(state.notes.some((n) => n.note.id === 999)).toBe(true);
    });

    it("judges rice hits, empty presses, misses, and accuracy", () => {
        const state = createPlaytestState(demoChart, 0);
        // Empty press far from any note does not break combo or score a miss
        expect(pressPlaytestLane(state, 0, 100)).toBeNull();
        expect(state.counts.MISS).toBe(0);

        // Note 1: lane 0 at 500 ms -> exact hit = MAX
        expect(pressPlaytestLane(state, 0, 505)).toBe("MAX");
        expect(state.combo).toBe(1);
        expect(state.hitErrors).toHaveLength(1);
        expect(state.hitErrors[0].deltaMs).toBe(5);

        // Note 2: lane 1 at 750 ms -> 55 ms late at OD 8 -> 200
        expect(pressPlaytestLane(state, 1, 805)).toBe("200");
        expect(state.combo).toBe(2);

        // Advance past Note 3 (lane 2 at 1000 ms) without pressing -> MISS
        advancePlaytest(state, 1200);
        expect(state.counts.MISS).toBe(1);
        expect(state.combo).toBe(0);
        expect(state.maxCombo).toBe(2);

        const acc = computePlaytestAccuracy(state.counts);
        // (300 + 200 + 0) / (3 * 300) = 55.56%
        expect(acc).toBeCloseTo(55.555, 2);
    });

    it("handles LN press, clean release, and early drop", () => {
        // Start right before LN at lane 0 (1500..2000) and rice at lane 2 (1500)
        const state = createPlaytestState(demoChart, 1500);
        expect(state.notes[0].note.time).toBe(1500);

        // Hit LN head accurately
        expect(pressPlaytestLane(state, 0, 1500)).toBe("MAX");
        expect(state.notes.find((n) => n.note.id === 5)?.status).toBe(
            "holding",
        );

        // Release on time -> MAX
        expect(releasePlaytestLane(state, 0, 2010)).toBe("MAX");
        expect(state.notes.find((n) => n.note.id === 5)?.status).toBe("hit");
        expect(state.combo).toBe(2);

        // Early drop breaks combo
        const dropState = createPlaytestState(demoChart, 1500);
        expect(pressPlaytestLane(dropState, 0, 1500)).toBe("MAX");
        expect(releasePlaytestLane(dropState, 0, 1650)).toBe("MISS");
        expect(dropState.notes.find((n) => n.note.id === 5)?.status).toBe(
            "dropped",
        );
        expect(dropState.combo).toBe(0);
    });
});

describe("StepMania #COMBOS in the playtest", () => {
    // 120 BPM: beat 2 is at 1000 ms, beat 4 at 2000 ms
    const chart: Chart = {
        ...demoChart,
        smTiming: {
            ...createEmptySmTiming(0, 120),
            combos: [
                { beat: 0, hit: 1, miss: 1 },
                { beat: 2, hit: 5, miss: 1 },
                { beat: 4, hit: 0, miss: 1 },
            ],
        },
        notes: [
            { id: 1, type: "rice", lane: 0, time: 500 },
            { id: 2, type: "rice", lane: 0, time: 1000 },
            { id: 3, type: "ln", lane: 1, time: 1500, release: 2000 },
        ],
    };

    it("multiplies the combo of the notes hit, not their judgments", () => {
        const state = createPlaytestState(chart, 0);
        pressPlaytestLane(state, 0, 500);
        expect(state.combo).toBe(1);
        pressPlaytestLane(state, 0, 1000);
        expect(state.combo).toBe(6);
        pressPlaytestLane(state, 1, 1500);
        expect(state.combo).toBe(11);
        // The LN ends where hits add nothing
        releasePlaytestLane(state, 1, 2000);
        expect(state.combo).toBe(11);
        expect(state.counts.MAX).toBe(4);
        expect(computePlaytestAccuracy(state.counts)).toBe(100);
    });

    it("gives Auto the same combo, and follows edits during the run", () => {
        const state = createPlaytestState(chart, 0);
        const pulses = new Map<number, number>();
        for (const t of [500, 1000]) stepPlaytestAuto(state, t, pulses);
        expect(state.combo).toBe(6);

        const sm = chart.smTiming!;
        const edited: Chart = {
            ...chart,
            smTiming: { ...sm, combos: [{ beat: 0, hit: 2, miss: 1 }] },
        };
        syncPlaytestChart(state, edited, 1100);
        for (const t of [1500, 2000]) stepPlaytestAuto(state, t, pulses);
        expect(state.combo).toBe(10);
    });
});

describe("syncPlaytestChart with notes edited during the run", () => {
    const withNotes = (...notes: Note[]): Chart => ({ ...demoChart, notes });
    const rice = (time: number): Note => ({ id: 1, type: "rice", lane: 0, time });
    const ln = (time: number, release: number): Note => ({
        id: 1,
        type: "ln",
        lane: 0,
        time,
        release,
    });

    it("keeps the result of a note that was already hit", () => {
        for (const now of [1000, 1500]) {
            const state = createPlaytestState(withNotes(rice(1000)), 0);
            expect(pressPlaytestLane(state, 0, 1000)).toBe("MAX");
            advancePlaytest(state, now);
            syncPlaytestChart(state, withNotes(rice(1015)), now);
            advancePlaytest(state, 2000);
            expect(state.counts.MISS).toBe(0);
            expect(state.combo).toBe(1);
        }
    });

    it("makes a judged note playable again when it moves ahead", () => {
        const state = createPlaytestState(withNotes(rice(1000)), 0);
        pressPlaytestLane(state, 0, 1000);
        syncPlaytestChart(state, withNotes(rice(3000)), 1100);
        expect(state.notes[0].status).toBe("pending");
        expect(pressPlaytestLane(state, 0, 3000)).toBe("MAX");
    });

    it("leaves out a note that moves into the past before being judged", () => {
        const state = createPlaytestState(withNotes(rice(5000)), 0);
        syncPlaytestChart(state, withNotes(rice(1000)), 3000);
        advancePlaytest(state, 3010);
        expect(state.notes).toHaveLength(0);
        expect(state.counts.MISS).toBe(0);
    });

    it("still counts an unedited note that was missed", () => {
        const chart = withNotes(rice(1000));
        const state = createPlaytestState(chart, 0);
        syncPlaytestChart(state, { ...chart }, 1500);
        advancePlaytest(state, 1500);
        expect(state.counts.MISS).toBe(1);
    });

    it("keeps holding an LN when its end changes", () => {
        const state = createPlaytestState(withNotes(ln(1000, 2000)), 0);
        pressPlaytestLane(state, 0, 1000);
        syncPlaytestChart(state, withNotes(ln(1000, 2500)), 1500);
        expect(state.notes[0].status).toBe("holding");
        expect(releasePlaytestLane(state, 0, 2500)).toBe("MAX");

        // Its new end already went by: nothing left to release
        const short = createPlaytestState(withNotes(ln(1000, 2000)), 0);
        pressPlaytestLane(short, 0, 1000);
        syncPlaytestChart(short, withNotes(ln(1000, 1200)), 1800);
        advancePlaytest(short, 3000);
        expect(short.counts.MISS).toBe(0);
        expect(short.notes[0].status).toBe("hit");
    });
});
