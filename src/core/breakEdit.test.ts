import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import {
    addBreak,
    autoDetectBreaks,
    breakConflictIndices,
    removeBreak,
    suggestBreakAt,
    updateBreak,
} from "./breakEdit";
import type { Chart } from "./model";

describe("breakEdit", () => {
    it("adds, updates, and removes breaks while rejecting invalid or overlapping ranges", () => {
        const base: Chart = { ...demoChart, breaks: [] };
        const withFirst = addBreak(base, 3000, 7000);
        expect(withFirst.breaks).toEqual([{ start: 3000, end: 7000 }]);

        // Invalid (end <= start) and overlapping ranges are rejected
        expect(addBreak(withFirst, 5000, 5000)).toBe(withFirst);
        expect(addBreak(withFirst, 6000, 9000)).toBe(withFirst);

        // Adds another break earlier and keeps array sorted
        const withTwo = addBreak(withFirst, 100, 400);
        expect(withTwo.breaks).toEqual([
            { start: 100, end: 400 },
            { start: 3000, end: 7000 },
        ]);

        // Updates start/end cleanly and blocks overlapping the sibling break
        const moved = updateBreak(withTwo, 0, { start: 150, end: 450 });
        expect(moved.breaks[0]).toEqual({ start: 150, end: 450 });
        expect(updateBreak(moved, 0, { end: 3500 })).toBe(moved);

        const removed = removeBreak(moved, 0);
        expect(removed.breaks).toEqual([{ start: 3000, end: 7000 }]);
    });

    it("detects break conflicts against notes and LN bodies", () => {
        // demoChart has an LN in lane 0 from 1500..2000
        const base: Chart = { ...demoChart, breaks: [] };
        const withBreaks = addBreak(addBreak(base, 1700, 1900), 3000, 5000);
        const conflicts = breakConflictIndices(withBreaks);
        expect([...conflicts]).toEqual([0]);
    });

    it("suggests a padded break inside a gap between surrounding notes", () => {
        const chart: Chart = {
            ...demoChart,
            breaks: [],
            notes: [
                { id: 1, type: "ln", lane: 0, time: 1000, release: 2000 },
                { id: 2, type: "rice", lane: 1, time: 10000 },
            ],
        };
        const suggested = suggestBreakAt(chart, 5000, 20000);
        expect(suggested).toEqual({ start: 2200, end: 9350 });
    });

    it("auto-detects breaks across gaps >= minGapMs respecting LN tails", () => {
        const chart: Chart = {
            ...demoChart,
            breaks: [],
            notes: [
                { id: 1, type: "rice", lane: 0, time: 1000 },
                // LN extends to 4000, so gap to next note (10000) is 6000 ms
                { id: 2, type: "ln", lane: 1, time: 1500, release: 4000 },
                { id: 3, type: "rice", lane: 2, time: 10000 },
                // Gap of 2000 ms is too short for default 5000 ms threshold
                { id: 4, type: "rice", lane: 3, time: 12000 },
            ],
        };

        const detected = autoDetectBreaks(chart);
        expect(detected.breaks).toEqual([{ start: 4200, end: 9350 }]);
        expect([...breakConflictIndices(detected)]).toEqual([]);
        // Running again with no changes returns same chart reference
        expect(autoDetectBreaks(detected)).toBe(detected);
    });
});
