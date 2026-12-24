import { describe, expect, it } from "vitest";
import {
    addWorkTime,
    copyWorkTimeKey,
    countableWorkMs,
    formatWorkDuration,
    MAX_WORK_TICK_MS,
    parseWorkTimeStore,
    renameWorkTimeKey,
    resetWorkTimeKey,
    serializeWorkTimeStore,
    WORK_IDLE_LIMIT_MS,
} from "./workTimer";

describe("workTimer", () => {
    it("round-trips the store and drops invalid entries", () => {
        const store = { "c:/songs/a.osu": 61000, "c:/songs/b.sm#1": 5 };
        expect(parseWorkTimeStore(serializeWorkTimeStore(store))).toEqual(
            store,
        );
        expect(
            parseWorkTimeStore(
                JSON.stringify({ a: "x", b: -3, " ": 4, c: Infinity, d: 9 }),
            ),
        ).toEqual({ d: 9 });
        expect(parseWorkTimeStore("not json")).toEqual({});
        expect(parseWorkTimeStore("[1,2]")).toEqual({});
    });

    it("copies the time of a chart to the one made from it", () => {
        const store = { "a.osu": 61000, "a.qua": 5 };
        expect(copyWorkTimeKey(store, "a.osu", "a.qua")).toEqual({
            "a.osu": 61000,
            "a.qua": 61000,
        });
        // Nothing to copy: what an older file left there goes too
        expect(copyWorkTimeKey(store, "b.osu", "a.qua")).toEqual({
            "a.osu": 61000,
        });
        expect(copyWorkTimeKey(store, "a.osu", "a.osu")).toBe(store);
    });

    it("counts only active, non-idle time unless playback is running", () => {
        const now = 1_000_000;
        const base = { active: true, playing: false, lastActivityMs: now };
        expect(countableWorkMs(base, now - 1000, now)).toBe(1000);
        expect(
            countableWorkMs({ ...base, active: false }, now - 1000, now),
        ).toBe(0);
        const idle = { ...base, lastActivityMs: now - WORK_IDLE_LIMIT_MS };
        expect(countableWorkMs(idle, now - 1000, now)).toBe(0);
        expect(
            countableWorkMs({ ...idle, playing: true }, now - 1000, now),
        ).toBe(1000);
    });

    it("caps long gaps such as system sleep", () => {
        const now = 5_000_000;
        const state = { active: true, playing: true, lastActivityMs: now };
        expect(countableWorkMs(state, now - 3_600_000, now)).toBe(
            MAX_WORK_TICK_MS,
        );
        expect(countableWorkMs(state, now + 10, now)).toBe(0);
    });

    it("adds, renames and resets per-difficulty time", () => {
        let store = addWorkTime({}, "a.sm#0", 1500);
        store = addWorkTime(store, "a.sm#0", 500);
        expect(store).toEqual({ "a.sm#0": 2000 });
        store = renameWorkTimeKey(store, "a.sm#0", "a.ssc#0");
        expect(store).toEqual({ "a.ssc#0": 2000 });
        expect(resetWorkTimeKey(store, "a.ssc#0")).toEqual({});
        expect(addWorkTime(store, "", 100)).toBe(store);
    });

    it("formats durations as hours and minutes", () => {
        expect(formatWorkDuration(0)).toBe("0m");
        expect(formatWorkDuration(59_999)).toBe("0m");
        expect(formatWorkDuration(42 * 60000)).toBe("42m");
        expect(formatWorkDuration(65 * 60000)).toBe("1h 05m");
    });
});
