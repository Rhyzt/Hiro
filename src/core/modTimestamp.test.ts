import { describe, expect, it } from "vitest";
import { parseQuickPaletteInput } from "./commandPalette";
import type { Note } from "./model";
import {
    formatModTimestamp,
    noteIdsForTimestamp,
    parseModTimestamp,
    parseSeekInput,
    timestampSeekTime,
} from "./modTimestamp";

describe("osu! modding timestamps", () => {
    it("parses the time and the listed time|column notes", () => {
        expect(parseModTimestamp("01:24:500 (84500|2,84750|3) - ")).toEqual({
            timeMs: 84500,
            notes: [
                { time: 84500, lane: 2 },
                { time: 84750, lane: 3 },
            ],
        });
        expect(
            parseModTimestamp("00:05:010 (5010|0) - this stack is unrankable"),
        ).toEqual({ timeMs: 5010, notes: [{ time: 5010, lane: 0 }] });
    });

    it("accepts a bare timestamp, a leading colon and skips combo numbers", () => {
        expect(parseModTimestamp("02:00:000")).toEqual({
            timeMs: 120000,
            notes: [],
        });
        expect(parseModTimestamp(":00:01:250 -")?.timeMs).toBe(1250);
        expect(parseModTimestamp("00:01:250 (1,2,3) - ")).toEqual({
            timeMs: 1250,
            notes: [],
        });
    });

    it("rejects text that is not a timestamp", () => {
        expect(parseModTimestamp("1:24")).toBeNull();
        expect(parseModTimestamp("1:24.500")).toBeNull();
        expect(parseModTimestamp("00:75:000")).toBeNull();
        expect(parseModTimestamp("rate 0.8")).toBeNull();
    });

    it("formats the earliest note first and lists notes by time then column", () => {
        expect(
            formatModTimestamp([
                { time: 84750.4, lane: 3 },
                { time: 84500, lane: 2 },
                { time: 84500, lane: 0 },
            ]),
        ).toBe("01:24:500 (84500|0,84500|2,84750|3) - ");
        expect(formatModTimestamp([])).toBe("");
        const text = formatModTimestamp([{ time: 61005, lane: 1 }]);
        expect(parseModTimestamp(text)).toEqual({
            timeMs: 61005,
            notes: [{ time: 61005, lane: 1 }],
        });
    });

    it("finds the notes a timestamp lists within 1 ms", () => {
        const notes: Note[] = [
            { id: 1, type: "rice", lane: 2, time: 84500.4 },
            { id: 2, type: "rice", lane: 3, time: 84750 },
            { id: 3, type: "rice", lane: 2, time: 84750 },
            { id: 4, type: "rice", lane: 0, time: 90000 },
        ];
        expect(
            noteIdsForTimestamp(notes, [
                { time: 84500, lane: 2 },
                { time: 84750, lane: 3 },
            ]),
        ).toEqual([1, 2]);
        expect(noteIdsForTimestamp(notes, [])).toEqual([]);
    });

    it("reads the time readout input: timestamps, clock times and ms", () => {
        expect(parseSeekInput("01:24:500 (84500|2) - ")).toEqual({
            timeMs: 84500,
            notes: [{ time: 84500, lane: 2 }],
        });
        expect(parseSeekInput("01:24.500")).toEqual({
            timeMs: 84500,
            notes: [],
        });
        expect(parseSeekInput(" 1:24,5 ")).toEqual({
            timeMs: 84500,
            notes: [],
        });
        expect(parseSeekInput("1:24")).toEqual({ timeMs: 84000, notes: [] });
        expect(parseSeekInput("84500")).toEqual({ timeMs: 84500, notes: [] });
        expect(parseSeekInput("1:75")).toBeNull();
        expect(parseSeekInput("")).toBeNull();
        expect(parseSeekInput("abc")).toBeNull();
    });

    it("seeks to the first listed note, or to the timestamp time", () => {
        expect(
            timestampSeekTime({
                timeMs: 84000,
                notes: [
                    { time: 84750, lane: 3 },
                    { time: 84500, lane: 2 },
                ],
            }),
        ).toBe(84500);
        expect(timestampSeekTime({ timeMs: 84000, notes: [] })).toBe(84000);
    });

    it("turns a pasted timestamp into a palette quick action", () => {
        const action = parseQuickPaletteInput(
            "01:24:500 (84500|2,84750|3) - ",
            200000,
        );
        expect(action).toMatchObject({
            kind: "seek",
            value: 84500,
            subtitle: "osu! timestamp",
            notes: [
                { time: 84500, lane: 2 },
                { time: 84750, lane: 3 },
            ],
        });
        expect(action?.title).toContain("select 2 notes");
        // Clamped to the map length; no notes means no selection
        expect(parseQuickPaletteInput("09:00:000", 60000)).toMatchObject({
            kind: "seek",
            value: 60000,
        });
        expect(
            parseQuickPaletteInput("09:00:000", 60000)?.notes,
        ).toBeUndefined();
        // The existing short forms keep working
        expect(parseQuickPaletteInput(":1:24.500", 200000)?.value).toBe(84500);
    });
});
