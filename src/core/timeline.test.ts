import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { gridLines, snapTimesInRange } from "./grid";
import { noteTimesInWindow } from "./schedule";
import { snapStep, snapTime, stepSnap, timingPointAt } from "./timing";
import {
    autoLaneWidth,
    clampZoom,
    computeFieldLayout,
    coverRect,
    fieldLeft,
    timeToY,
    xToLane,
    yToTime,
} from "./view";

describe("snap", () => {
    it("computes the distance between snap lines", () => {
        expect(snapStep(120, 4)).toBe(125);
        expect(snapStep(180, 4)).toBeCloseTo(83.333, 3);
        expect(snapStep(120, 1.5)).toBeCloseTo(333.333, 3); // decimal snapping
    });

    it("does not cross a BPM change using the old grid", () => {
        const points = [
            { time: 0, bpm: 120, meter: 4 }, // 1/1 step = 500 ms (0, 500, 1000)
            { time: 900, bpm: 180, meter: 4 },
        ];
        expect(snapTime(points, 820, 1)).toBe(900);
        expect(snapTime(points, 650, 1)).toBe(500);
    });

    it("snaps to the nearest line, counting from the timing point", () => {
        const points = [{ time: 2000, bpm: 120, meter: 4 }];
        expect(snapTime(points, 2600, 4)).toBe(2625);
        expect(snapTime(points, 2600, 3)).toBeCloseTo(2666.667, 3);
    });

    it("finds the timing point in effect", () => {
        const points = [
            { time: 0, bpm: 120, meter: 4 },
            { time: 2000, bpm: 180, meter: 4 },
            { time: 5000, bpm: 90, meter: 4 },
        ];
        expect(timingPointAt(points, 3500)?.time).toBe(2000);
        expect(timingPointAt(points, 5000)?.time).toBe(5000);
        expect(timingPointAt(points, -100)?.time).toBe(0);
        expect(timingPointAt([], 100)).toBeUndefined();
    });

    it("moves one snap line at a time, across timing points", () => {
        const points = [
            { time: 0, bpm: 120, meter: 4 },
            { time: 1000, bpm: 60, meter: 4 },
        ];
        expect([
            stepSnap(points, 0, 4, 1), // 125
            stepSnap(points, 900, 4, 1), // the next timing point starts first
            stepSnap(points, 1000, 4, 1), // the new grid has a 250 ms step
            stepSnap(points, 999.5, 4, 1), // within 1 ms of the line at 1000: counts as on it
            stepSnap(points, 1250, 4, -1),
            stepSnap(points, 1000, 4, -1), // back into the previous grid
            stepSnap(points, 125, 4, -1),
            stepSnap(points, 0, 4, -1), // the caller clamps it to 0
        ]).toEqual([125, 1000, 1250, 1250, 1000, 875, 0, -125]);
    });
});

describe("gridLines", () => {
    it("lists the snap lines of one timing point", () => {
        expect(
            gridLines([{ time: 0, bpm: 120, meter: 4 }], 1900, 2300, 4),
        ).toEqual([
            { time: 2000, kind: "measure" },
            { time: 2125, kind: "sub" },
            { time: 2250, kind: "sub" },
        ]);
    });

    it("restarts the grid at every timing point", () => {
        const points = [
            { time: 0, bpm: 120, meter: 4 },
            { time: 1000, bpm: 60, meter: 4 },
        ];
        const lines = gridLines(points, 500, 2000, 2);
        expect(lines.map((l) => l.time)).toEqual([500, 750, 1000, 1500, 2000]);
        expect(lines.map((l) => l.kind)).toEqual([
            "beat",
            "sub",
            "measure",
            "sub",
            "beat",
        ]);
    });

    it("works with decimal divisors", () => {
        const lines = gridLines(
            [{ time: 0, bpm: 120, meter: 4 }],
            0,
            1000,
            1.5,
        );
        expect(lines.slice(0, 3).map((l) => l.kind)).toEqual([
            "measure",
            "sub",
            "sub",
        ]);
    });

    it("draws nothing for an invalid BPM", () => {
        expect(gridLines([{ time: 0, bpm: 0, meter: 4 }], 0, 1000, 4)).toEqual(
            [],
        );
    });

    it("lists all snap times in a drag range, including triplets and BPM changes", () => {
        const points = [
            { time: 0, bpm: 120, meter: 4 },
            { time: 1000, bpm: 60, meter: 4 },
        ];
        expect(snapTimesInRange(points, 500, 2000, 2)).toEqual([
            500, 750, 1000, 1500, 2000,
        ]);

        const triplet = [{ time: 0, bpm: 120, meter: 4 }];
        const times = snapTimesInRange(triplet, 0, 500, 3);
        expect(times).toHaveLength(4); // 0, 166.67, 333.33, 500
        expect(times[0]).toBe(0);
        expect(times[3]).toBeCloseTo(500, 5);
    });
});

describe("noteTimesInWindow", () => {
    it("lists the note times in [from, to)", () => {
        expect(noteTimesInWindow(demoChart.notes, 700, 1300)).toEqual([
            750, 1000, 1250,
        ]);
        expect(noteTimesInWindow(demoChart.notes, 1500, 1501)).toEqual([1500]); // chord: once
        expect(noteTimesInWindow(demoChart.notes, 3000, 4000)).toEqual([]);
    });
});

describe("screen conversions", () => {
    it("converts between time and vertical position", () => {
        expect(timeToY(500, 500, 0.5, 600)).toBe(600); // a note being played is on the line
        expect(timeToY(600, 500, 0.5, 600)).toBe(550); // 100 ms later: 50 px higher
        expect(yToTime(550, 500, 0.5, 600)).toBe(600);
    });

    it("fits any keymode from 1K to 18K inside the canvas width", () => {
        expect(computeFieldLayout(800, 600, 4).laneWidth).toBe(70);

        for (let k = 1; k <= 18; k++) {
            const layout = computeFieldLayout(600, 500, k);
            expect(layout.laneWidth * k).toBeLessThanOrEqual(600);
            expect(layout.hitY).toBeGreaterThan(0);
            expect(layout.hitY).toBeLessThan(500);
        }
    });

    it("tells the automatic lane width of a keymode in a pane", () => {
        expect(autoLaneWidth(1200, 4)).toBe(70);
        expect(autoLaneWidth(1200, 7)).toBe(70);
        expect(autoLaneWidth(900, 18)).toBe(48);
        for (let k = 1; k <= 18; k++) {
            expect(autoLaneWidth(777, k)).toBe(
                computeFieldLayout(777, 600, k).laneWidth,
            );
        }
        // No pane shown yet
        expect(autoLaneWidth(undefined, 18)).toBe(70);
    });

    it("computes cover-fit rectangles without distorting aspect ratio and clamps zoom", () => {
        // 16:9 image inside a 1:1 canvas -> height matches 400, width extends and centers
        const wide = coverRect(1600, 900, 400, 400);
        expect(wide.height).toBeCloseTo(400, 5);
        expect(wide.width).toBeGreaterThan(400);
        expect(wide.x).toBeLessThan(0);
        expect(wide.y).toBeCloseTo(0, 5);

        expect(clampZoom(0.01)).toBe(0.1);
        expect(clampZoom(5)).toBe(2.5);
    });

    it("finds the lane under a horizontal position", () => {
        const x0 = fieldLeft(600, 4, 70);
        expect(x0).toBe(160);
        expect(xToLane(x0 + 2 * 70 + 5, x0, 70, 4)).toBe(2);
        expect(xToLane(100, x0, 70, 4)).toBe(-1);
        expect(xToLane(x0 + 4 * 70 + 1, x0, 70, 4)).toBe(-1);
    });
});
