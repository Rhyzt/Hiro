import { describe, expect, it } from "vitest";
import { computeFieldLayout, timeToY, yToTime } from "./view";
import { buildSvTrack, svTimeToY, svYToTime } from "./svEdit";
import { minimapTimeToY, minimapVisibleRange, minimapYToTime } from "./minimap";

describe("upscroll geometry", () => {
    it("places hitY near the top and projects future notes downward", () => {
        const down = computeFieldLayout(600, 700, 4, false);
        const up = computeFieldLayout(600, 700, 4, true);
        expect(down.hitY).toBeGreaterThan(500);
        expect(up.hitY).toBeLessThan(200);
        expect(up.hitY).toBeCloseTo(700 - down.hitY, 5);

        // Future time (1500 ms when currentTime = 1000 ms) is below hitY in upscroll
        const yFuture = timeToY(1500, 1000, 0.5, up.hitY, true);
        expect(yFuture).toBeGreaterThan(up.hitY);
        expect(yToTime(yFuture, 1000, 0.5, up.hitY, true)).toBeCloseTo(1500, 5);
    });

    it("round-trips SV scroll positions in upscroll", () => {
        const track = buildSvTrack(
            [{ time: 0, bpm: 120, meter: 4 }],
            [{ time: 1000, multiplier: 2 }],
            4000,
        );
        const hitY = 100;
        // 0..1000 @ 1x -> +1000 pos -> y = 100 + 500 = 600
        expect(svTimeToY(track, 1000, 0, 0.5, hitY, true)).toBeCloseTo(600, 5);
        for (const t of [-200, 0, 500, 1400, 2200]) {
            const y = svTimeToY(track, t, 500, 0.5, hitY, true);
            expect(svYToTime(track, y, 500, 0.5, hitY, true)).toBeCloseTo(t, 5);
        }
    });

    it("maps minimap coordinates and visible range symmetrically in upscroll", () => {
        const yStart = minimapTimeToY(0, 0, 10000, 500, 8, true);
        const yEnd = minimapTimeToY(10000, 0, 10000, 500, 8, true);
        expect(yStart).toBe(8);
        expect(yEnd).toBe(492);
        expect(minimapYToTime(250, 0, 10000, 500, 8, true)).toBeCloseTo(
            5000,
            5,
        );

        const downRange = minimapVisibleRange(5000, 0.5, 600, false);
        const upRange = minimapVisibleRange(5000, 0.5, 600, true);
        expect(upRange.startMs).toBeCloseTo(downRange.startMs, 5);
        expect(upRange.endMs).toBeCloseTo(downRange.endMs, 5);
    });
});
