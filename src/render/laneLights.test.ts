import { describe, expect, it } from "vitest";
import { LANE_LIGHT_FADE_MS, LaneLights } from "./laneLights";

describe("LaneLights", () => {
    it("stays lit while held and goes out after letting go", () => {
        const lights = new LaneLights();
        expect(lights.update(new Set([1]), 1000).get(1)).toBe(1);
        expect(lights.update(new Set([1]), 5000).get(1)).toBe(1);

        const half = lights.update(new Set(), 5000 + LANE_LIGHT_FADE_MS / 2);
        expect(half.get(1)).toBeCloseTo(0.5);
        expect(lights.update(new Set(), 5000 + LANE_LIGHT_FADE_MS).size).toBe(0);
    });

    it("lights up again when pressed while going out", () => {
        const lights = new LaneLights();
        lights.update(new Set([0]), 0);
        lights.update(new Set(), 200);
        expect(lights.update(new Set([0]), 210).get(0)).toBe(1);
        expect(lights.update(new Set(), 220).get(0)).toBeCloseTo(0.96);
    });

    it("keeps each lane on its own", () => {
        const lights = new LaneLights();
        lights.update(new Set([0, 2]), 0);
        const levels = lights.update(new Set([2]), 125);
        expect(levels.get(0)).toBeCloseTo(0.5);
        expect(levels.get(1)).toBeUndefined();
        expect(levels.get(2)).toBe(1);
    });
});
