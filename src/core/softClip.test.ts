import { describe, expect, it } from "vitest";
import {
    SOFT_CLIP_HEADROOM,
    SOFT_CLIP_KNEE,
    softClip,
    softClipCurve,
} from "./softClip";

describe("softClip", () => {
    it("leaves levels under the knee untouched", () => {
        for (const x of [0, 0.25, -0.5, SOFT_CLIP_KNEE, -SOFT_CLIP_KNEE]) {
            expect(softClip(x)).toBe(x);
        }
    });

    it("rises smoothly above the knee and never passes full scale", () => {
        let prev = softClip(SOFT_CLIP_KNEE);
        for (const x of [0.97, 1, 1.05, 1.1]) {
            const y = softClip(x);
            expect(y).toBeLessThan(1);
            expect(y).toBeGreaterThan(prev);
            prev = y;
        }
        for (const x of [2, 3, 4, 100]) {
            expect(softClip(x)).toBeLessThanOrEqual(1);
        }
        expect(softClip(-3)).toBe(-softClip(3));
    });

    it("builds a curve that is linear in the middle", () => {
        const size = 4097;
        const curve = softClipCurve(size);
        expect(curve[(size - 1) / 2]).toBe(0);
        // Scaled input 0.1 -> real input 0.4, still linear
        const i = Math.round(((0.1 + 1) / 2) * (size - 1));
        const scaled = (i / (size - 1)) * 2 - 1;
        expect(curve[i]).toBeCloseTo(scaled * SOFT_CLIP_HEADROOM, 5);
        expect(curve[size - 1]).toBeLessThanOrEqual(1);
        expect(curve[0]).toBeGreaterThanOrEqual(-1);
    });
});
