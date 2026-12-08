import { describe, expect, it } from "vitest";
import { createPropsStabilizer } from "./stableProps";

describe("createPropsStabilizer", () => {
    it("returns the same object while only callbacks change", () => {
        const stabilize = createPropsStabilizer<{
            count: number;
            onClick: (n: number) => string;
        }>();
        const first = stabilize({ count: 1, onClick: (n) => `a${n}` });
        const second = stabilize({ count: 1, onClick: (n) => `b${n}` });
        expect(second).toBe(first);
        // The stable wrapper always calls the latest callback
        expect(second.onClick(2)).toBe("b2");
    });

    it("returns a new object when a value changes, keeping wrapper identity", () => {
        const stabilize = createPropsStabilizer<{
            count: number;
            onClick: () => number;
        }>();
        const first = stabilize({ count: 1, onClick: () => 1 });
        const second = stabilize({ count: 2, onClick: () => 2 });
        expect(second).not.toBe(first);
        expect(second.count).toBe(2);
        expect(second.onClick).toBe(first.onClick);
        expect(second.onClick()).toBe(2);
    });

    it("detects added, removed and optional keys", () => {
        const stabilize = createPropsStabilizer<{
            a: number;
            onDone?: () => void;
        }>();
        const first = stabilize({ a: 1 });
        const withCallback = stabilize({ a: 1, onDone: () => {} });
        expect(withCallback).not.toBe(first);
        const without = stabilize({ a: 1 });
        expect(without).not.toBe(withCallback);
        expect(without.onDone).toBeUndefined();
    });
});
