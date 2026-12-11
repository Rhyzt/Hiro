import { describe, expect, it } from "vitest";
import {
    beatPositionAt,
    formatBeatPosition,
    smBeatPositionAt,
} from "./beatPosition";
import type { TimingPoint } from "./model";
import { createEmptySmTiming } from "./smTiming";
import { addUsage, parseUsageTotals } from "./workTimer";

// 120 BPM = 500 ms per beat
const points: TimingPoint[] = [
    { time: 0, bpm: 120, meter: 4 },
    // 3 beats in: a partial measure, then 3/4 at 240 BPM (250 ms per beat)
    { time: 3500, bpm: 240, meter: 3 },
];

describe("beatPositionAt", () => {
    it("counts measures and beats from the first red line", () => {
        expect(beatPositionAt(points, 0)).toEqual({ measure: 1, beat: 1 });
        expect(beatPositionAt(points, 1500)).toEqual({ measure: 1, beat: 4 });
        expect(beatPositionAt(points, 2000)).toEqual({ measure: 2, beat: 1 });
        expect(beatPositionAt(points, 2250)).toEqual({ measure: 2, beat: 1.5 });
    });

    it("starts a new measure at each red line with its meter", () => {
        // Measures 1-2 before the second line (2 full beats-worth rounds up)
        expect(beatPositionAt(points, 3500)).toEqual({ measure: 3, beat: 1 });
        expect(beatPositionAt(points, 4000)).toEqual({ measure: 3, beat: 3 });
        expect(beatPositionAt(points, 4250)).toEqual({ measure: 4, beat: 1 });
    });

    it("has nothing without timing points", () => {
        expect(beatPositionAt([], 1000)).toBeNull();
    });
});

describe("smBeatPositionAt", () => {
    it("uses 4/4 and the beat clock", () => {
        const timing = createEmptySmTiming(0, 120);
        expect(smBeatPositionAt(timing, 0)).toEqual({ measure: 1, beat: 1 });
        expect(smBeatPositionAt(timing, 2500)).toEqual({ measure: 2, beat: 2 });
    });

    it("follows #TIMESIGNATURES", () => {
        const timing = {
            ...createEmptySmTiming(0, 120),
            timeSignatures: [{ beat: 4, numerator: 3, denominator: 4 }],
        };
        // Beat 4 starts measure 2 in 3/4; beat 7 starts measure 3
        expect(smBeatPositionAt(timing, 2000)).toEqual({ measure: 2, beat: 1 });
        expect(smBeatPositionAt(timing, 3500)).toEqual({ measure: 3, beat: 1 });
    });
});

describe("formatBeatPosition", () => {
    it("prints measure:beat with the fraction only when off the beat", () => {
        expect(formatBeatPosition({ measure: 17, beat: 3 })).toBe("17:3");
        expect(formatBeatPosition({ measure: 17, beat: 3.5 })).toBe("17:3.5");
        expect(formatBeatPosition({ measure: 2, beat: 1.25 })).toBe("2:1.25");
        expect(formatBeatPosition(null)).toBe("–:–");
    });
});

describe("usage totals", () => {
    it("sanitizes and adds", () => {
        expect(parseUsageTotals({ appMs: 1000.4, editingMs: -5 })).toEqual({
            appMs: 1000,
            editingMs: 0,
        });
        expect(parseUsageTotals("x")).toEqual({ appMs: 0, editingMs: 0 });
        const base = { appMs: 10, editingMs: 5 };
        expect(addUsage(base, 0, 0)).toBe(base);
        expect(addUsage(base, 1000, 0)).toEqual({ appMs: 1010, editingMs: 5 });
    });
});
