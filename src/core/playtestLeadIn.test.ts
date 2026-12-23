import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import type { Chart, Note } from "./model";
import {
    advancePlaytest,
    createPlaytestState,
    DEFAULT_PLAYTEST_WINDOWS,
    playtestLeadMs,
    pressPlaytestLane,
    releasePlaytestLane,
    stepPlaytestAuto,
    syncPlaytestChart,
    type PlaytestState,
} from "./playtest";
import { wallClockAtRate, wallClockMs } from "./wallClock";

const rice = (id: number, time: number, lane = 0): Note => ({
    id,
    type: "rice",
    lane,
    time,
});
const ln = (id: number, time: number, release: number, lane = 0): Note => ({
    id,
    type: "ln",
    lane,
    time,
    release,
});
const withNotes = (...notes: Note[]): Chart => ({ ...demoChart, notes });

const START = 5000;
const LEAD = 2000;

function run(chart: Chart, start = START, lead = LEAD): PlaytestState {
    return createPlaytestState(chart, start, DEFAULT_PLAYTEST_WINDOWS, lead);
}

function expectUntouched(state: PlaytestState) {
    expect(Object.values(state.counts).every((c) => c === 0)).toBe(true);
    expect(state.combo).toBe(0);
    expect(state.mineHits).toBe(0);
    expect(state.hitErrors).toHaveLength(0);
}

describe("playtest lead-in", () => {
    it("lasts the same real time at every rate", () => {
        expect(playtestLeadMs(2, 1)).toBe(2000);
        expect(playtestLeadMs(2, 1.5)).toBe(3000);
        expect(playtestLeadMs(2, 0.5)).toBe(1000);
        expect(playtestLeadMs(0, 1.5)).toBe(0);
    });

    it("changes nothing when it is off", () => {
        const chart = withNotes(rice(1, 4000), ln(2, 4500, 6000), rice(3, 5000));
        const off = run(chart, START, 0);
        expect(off.notes.map((n) => n.note.id)).toEqual([3]);
        expect(off.notes[0]).toEqual({ note: chart.notes[2], status: "pending" });
        expect(off).toEqual(createPlaytestState(chart, START));
    });

    it("shows the notes before the start without judging them", () => {
        const chart = withNotes(
            rice(1, 2000), // over before the lead-in begins
            rice(2, 3500),
            { id: 3, type: "mine", lane: 1, time: 4000 },
            rice(4, 5000),
        );
        const state = run(chart);
        expect(state.notes.map((n) => [n.note.id, n.leadIn === true])).toEqual([
            [2, true],
            [3, true],
            [4, false],
        ]);
        expect(pressPlaytestLane(state, 0, 3500)).toBeNull();
        advancePlaytest(state, 4010, new Set([1]));
        advancePlaytest(state, 4900);
        expectUntouched(state);

        expect(pressPlaytestLane(state, 0, 5000)).toBe("MAX");
        expect(state.combo).toBe(1);
    });

    it("never judges a hold that starts before and ends after the start", () => {
        // One of them started before the lead-in itself
        const chart = withNotes(ln(1, 1000, 5500, 0), ln(2, 4000, 6000, 1));
        const state = run(chart);
        expect(state.notes.every((n) => n.leadIn)).toBe(true);
        pressPlaytestLane(state, 1, 4000);
        expect(releasePlaytestLane(state, 1, 6000)).toBeNull();
        advancePlaytest(state, 9000);
        expectUntouched(state);
    });

    it("does not hit the first note with a press meant for a lead-in note", () => {
        const state = run(withNotes(rice(1, 4900), rice(2, 5000)));
        expect(pressPlaytestLane(state, 0, 4905)).toBeNull();
        expectUntouched(state);
        // An early press nearer the real note still counts
        expect(pressPlaytestLane(state, 0, 4980)).toBe("300");
    });

    it("lets Auto skip the lead-in notes and their sounds", () => {
        const state = run(
            withNotes(rice(1, 3500), ln(2, 4500, 5500, 1), rice(3, 5000)),
        );
        const pulses = new Map<number, number>();
        const hits: number[] = [];
        for (let t = 3000; t <= 6000; t += 10) {
            const res = stepPlaytestAuto(state, t, pulses);
            hits.push(...res.hitNotes.map((n) => n.id));
            if (t < START) expect(res.activeLanes.size).toBe(0);
        }
        expect(hits).toEqual([3]);
        expect(state.counts.MAX).toBe(1);
        expect(state.combo).toBe(1);
    });

    it("waits before 0 without judging anything", () => {
        const state = run(withNotes(rice(1, 0)), 0);
        advancePlaytest(state, -2000);
        expect(pressPlaytestLane(state, 0, -1000)).toBeNull();
        expectUntouched(state);
        expect(pressPlaytestLane(state, 0, -10)).toBe("MAX");
    });

    it("keeps lead-in notes out of the score after an edit", () => {
        const chart = withNotes(rice(1, 4000), rice(2, 6000));
        const state = run(chart);
        // Placed before the start, and moved from after it
        syncPlaytestChart(
            state,
            withNotes(rice(1, 4000), rice(3, 4500), rice(2, 4800)),
            3500,
        );
        expect(state.notes.map((n) => [n.note.id, n.leadIn])).toEqual([
            [1, true],
            [3, true],
            [2, true],
        ]);
        advancePlaytest(state, 7000);
        expectUntouched(state);
    });

    it("judges a lead-in note moved after the start, and keeps results", () => {
        const state = run(withNotes(rice(1, 4000), rice(2, 5000, 1)));
        syncPlaytestChart(state, withNotes(rice(1, 5000), rice(2, 5000, 1)), 3500);
        expect(state.notes.every((n) => n.status === "pending")).toBe(true);
        expect(pressPlaytestLane(state, 1, 5000)).toBe("MAX");
        syncPlaytestChart(state, withNotes(rice(2, 4900, 1)), 5050);
        expect(state.notes[0].status).toBe("hit");
    });
});

describe("wall clock", () => {
    it("runs from before 0 at the rate and changes rate without a jump", () => {
        const clock = { anchorPerf: 100, anchorSong: -3000, rate: 1.5 };
        expect(wallClockMs(clock, 100)).toBe(-3000);
        expect(wallClockMs(clock, 2100)).toBe(0);

        const slower = wallClockAtRate(clock, 1100, 0.5);
        expect(wallClockMs(slower, 1100)).toBe(-1500);
        expect(wallClockMs(slower, 2100)).toBe(-1000);
        expect(wallClockAtRate(clock, 1100, 1.5)).toBe(clock);
    });
});
