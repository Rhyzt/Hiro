import { describe, expect, it } from "vitest";
import {
    computeMinimapPlacement,
    followMinimapStart,
    minimapSpanMs,
    minimapTimeToY,
    minimapVisibleRange,
    minimapYToTime,
} from "./minimap";

describe("minimap conversions", () => {
    it("maps window bounds to bottom/top and round-trips", () => {
        const height = 500;
        const pad = 10;
        const viewStart = 10000;
        const span = 20000;

        expect(minimapTimeToY(10000, viewStart, span, height, pad)).toBe(490);
        expect(minimapTimeToY(30000, viewStart, span, height, pad)).toBe(10);
        expect(minimapTimeToY(20000, viewStart, span, height, pad)).toBe(250);

        const y = minimapTimeToY(17500, viewStart, span, height, pad);
        expect(minimapYToTime(y, viewStart, span, height, pad)).toBeCloseTo(
            17500,
            5,
        );
    });

    it("places the minimap to the right of the playfield when side is 'right'", () => {
        const placed = computeMinimapPlacement(960, 600, 4, "right");
        expect(placed).not.toBeNull();
        expect(placed!.width).toBe(54);
        // 4K centered in 960px has rightEdge = 620
        expect(placed!.left).toBeGreaterThanOrEqual(632);
        expect(placed!.left + placed!.width).toBeLessThanOrEqual(954);

        expect(computeMinimapPlacement(600, 500, 18, "right")).toBeNull();
    });

    it("falls back to the other side when the moved playfield leaves no room", () => {
        const atLeftEdge = computeMinimapPlacement(
            960,
            600,
            4,
            "left",
            undefined,
            0,
        );
        expect(atLeftEdge).not.toBeNull();
        expect(atLeftEdge!.side).toBe("right");

        const atRightEdge = computeMinimapPlacement(
            960,
            600,
            4,
            "right",
            undefined,
            1,
        );
        expect(atRightEdge!.side).toBe("left");

        // Centered playfields keep the preferred side
        expect(computeMinimapPlacement(960, 600, 4)!.side).toBe("left");
        expect(computeMinimapPlacement(960, 600, 4, "right")!.side).toBe(
            "right",
        );
    });

    it("clamps minimap span to maxTime on short songs and follows currentTime", () => {
        expect(minimapSpanMs(600, 0.025, 5000, 8)).toBe(5000);
        expect(minimapSpanMs(600, 0.025, 120000, 8)).toBeCloseTo(
            584 / 0.025,
            2,
        );

        // Stays still while inside the comfort band
        expect(followMinimapStart(10000, 15000, 100000, 20000)).toBe(10000);
        // Scrolls up once currentTime passes 55% of the window
        expect(followMinimapStart(10000, 25000, 100000, 20000)).toBe(14000);
        // Scrolls down when seeking behind 15% of the window
        expect(followMinimapStart(20000, 21000, 100000, 20000)).toBe(18000);
    });

    it("places the minimap just to the left of the playfield without overlapping lane 0", () => {
        const placed = computeMinimapPlacement(960, 600, 4);
        expect(placed).not.toBeNull();
        expect(placed!.width).toBe(54);
        expect(placed!.left + placed!.width).toBeLessThan(340);

        // Cramped 18K stage returns null rather than covering lane 0
        expect(computeMinimapPlacement(600, 500, 18)).toBeNull();

        const range = minimapVisibleRange(2000, 0.5, 600);
        expect(range.startMs).toBeLessThan(2000);
        expect(range.endMs).toBeGreaterThan(2000);
    });
});
