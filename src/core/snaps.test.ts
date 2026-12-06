import { describe, expect, it } from "vitest";
import { gridLines, snapTimesInRange } from "./grid";
import {
    addCustomSnap,
    COMMON_SNAP_DIVISORS,
    directSnapForKeyCode,
    cycleCommonSnap,
    formatSnapDivisor,
    parseSnapInput,
    removeCustomSnap,
    sanitizeCustomSnaps,
} from "./snaps";
import { snapTime, stepSnap } from "./timing";

describe("snaps", () => {
    it("parses integer, decimal, comma, and fraction snap inputs", () => {
        expect(parseSnapInput("5")).toBe(5);
        expect(parseSnapInput("1.5")).toBe(1.5);
        expect(parseSnapInput("2,5")).toBe(2.5);
        expect(parseSnapInput("1/7")).toBe(7);
        expect(parseSnapInput("1/1.5")).toBe(1.5);
        expect(parseSnapInput("0")).toBeNull();
        expect(parseSnapInput("-4")).toBeNull();
        expect(parseSnapInput("abc")).toBeNull();
    });

    it("cycles cleanly through common snaps from both common and custom values", () => {
        expect(COMMON_SNAP_DIVISORS).toHaveLength(10);
        expect(cycleCommonSnap(4, 1)).toBe(6);
        expect(cycleCommonSnap(4, -1)).toBe(3);
        expect(cycleCommonSnap(1, -1)).toBe(1);
        expect(cycleCommonSnap(32, 1)).toBe(32);

        // Starting from custom 1/5 or 1/1.5 jumps to nearest common neighbor
        expect(cycleCommonSnap(5, 1)).toBe(6);
        expect(cycleCommonSnap(5, -1)).toBe(4);
        expect(cycleCommonSnap(1.5, 1)).toBe(2);
        expect(cycleCommonSnap(1.5, -1)).toBe(1);
    });

    it("maps Ctrl+1..9 to 1/1..1/9 and Ctrl+0 to 1/10", () => {
        expect(directSnapForKeyCode("Digit1")).toBe(1);
        expect(directSnapForKeyCode("Digit3")).toBe(3);
        expect(directSnapForKeyCode("Digit5")).toBe(5);
        expect(directSnapForKeyCode("Digit7")).toBe(7);
        expect(directSnapForKeyCode("Digit9")).toBe(9);
        expect(directSnapForKeyCode("Digit0")).toBe(10);
        expect(directSnapForKeyCode("Numpad5")).toBe(5);
        expect(directSnapForKeyCode("KeyA")).toBeNull();
    });

    it("manages saved custom snaps without duplicating common divisors", () => {
        const list = addCustomSnap(addCustomSnap([], 5), 1.5);
        expect(list).toEqual([1.5, 5]);
        // Common divisor 4 is ignored
        expect(addCustomSnap(list, 4)).toEqual([1.5, 5]);
        expect(removeCustomSnap(list, 1.5)).toEqual([5]);
        expect(sanitizeCustomSnaps([7, 4, 1.5, 7, -2, "x"])).toEqual([1.5, 7]);
        expect(formatSnapDivisor(1.5)).toBe("1/1.5");
    });

    it("supports decimal and high custom divisors in timing and grid math", () => {
        const tp = [{ time: 0, bpm: 120, meter: 4 }]; // 500 ms per beat
        // 1/1.5 -> step = 333.333... ms
        expect(snapTime(tp, 330, 1.5)).toBeCloseTo(333.333, 2);
        expect(stepSnap(tp, 0, 1.5, 1)).toBeCloseTo(333.333, 2);
        expect(stepSnap(tp, 333.333, 1.5, 1)).toBeCloseTo(666.667, 2);

        const lines = gridLines(tp, 0, 1000, 1.5);
        expect(lines.map((l) => l.kind)).toEqual([
            "measure",
            "sub",
            "sub",
            "beat",
        ]);
        expect(snapTimesInRange(tp, 0, 1000, 1.5)).toHaveLength(4);

        // High custom divisor (1/64 at 300 BPM -> 3.125 ms step) never skips lines
        const fast = [{ time: 0, bpm: 300, meter: 4 }];
        expect(stepSnap(fast, 0, 64, 1)).toBeCloseTo(3.125, 3);
    });
});
