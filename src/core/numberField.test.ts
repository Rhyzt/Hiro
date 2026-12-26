import { describe, expect, it } from "vitest";
import { clampFieldValue, numberFieldCommit } from "./numberField";

describe("numberFieldCommit", () => {
    it("commits nothing when the value was not changed", () => {
        // Out of the range, and with more decimals than an edit keeps
        expect(numberFieldCommit("-120", -120, 1, 1000)).toBeNull();
        expect(numberFieldCommit("0.0104166", 0.0104166, 0.05, 10)).toBeNull();
        expect(numberFieldCommit("120.0", 120, 1, 1000)).toBeNull();
        expect(numberFieldCommit("", 120, 1, 1000)).toBeNull();
        expect(numberFieldCommit("abc", 120, 1, 1000)).toBeNull();
    });

    it("keeps an edited value in the range", () => {
        expect(numberFieldCommit("150", 120, 1, 1000)).toBe(150);
        expect(numberFieldCommit("0", 120, 1, 1000)).toBe(1);
        expect(numberFieldCommit("5000", 120, 1, 1000)).toBe(1000);
        expect(numberFieldCommit("-5", 120, 1, 1000)).toBe(1);
    });

    it("keeps the sign where negative values are allowed", () => {
        expect(numberFieldCommit("-150", 120, 1, 1000, true)).toBe(-150);
        expect(clampFieldValue(-0.5, 1, 1000, true)).toBe(-1);
        expect(clampFieldValue(-5000, 1, 1000, true)).toBe(-1000);
        expect(clampFieldValue(0, 1, 1000, true)).toBe(1);
    });
});
