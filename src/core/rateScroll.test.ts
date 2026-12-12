import { describe, expect, it } from "vitest";
import { maniaWindows, scaleWindowsForRate } from "./playtest";
import { rateScrollSpeed } from "./view";

describe("rate-independent scroll", () => {
    it("divides the drawn speed by the rate only when enabled", () => {
        expect(rateScrollSpeed(0.6, 1.5, false)).toBe(0.6);
        expect(rateScrollSpeed(0.6, 1.5, true)).toBeCloseTo(0.4, 10);
        expect(rateScrollSpeed(0.6, 0.5, true)).toBeCloseTo(1.2, 10);
        // A broken rate leaves the speed alone
        expect(rateScrollSpeed(0.6, 0, true)).toBe(0.6);
    });

    it("keeps the notes moving as fast in real time at any rate", () => {
        // px per real ms = px per chart ms * rate
        for (const rate of [0.5, 1, 1.25, 2]) {
            expect(rateScrollSpeed(0.8, rate, true) * rate).toBeCloseTo(0.8, 10);
        }
    });

    it("scales the judgment windows to last the same in real time", () => {
        const base = maniaWindows(8);
        expect(scaleWindowsForRate(base, 1)).toBe(base);
        const fast = scaleWindowsForRate(base, 1.5);
        expect(fast.max).toBeCloseTo(base.max * 1.5, 10);
        expect(fast.miss).toBeCloseTo(base.miss * 1.5, 10);
        expect(scaleWindowsForRate(base, Number.NaN)).toBe(base);
    });
});
