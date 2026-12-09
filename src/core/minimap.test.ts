import { describe, expect, it } from "vitest";
import {
    clampMinimapWidth,
    computeMinimapPlacement,
    defaultMinimapLayout,
    followMinimapStart,
    minimapFallbackCenter,
    minimapSpanMs,
    minimapTimeToY,
    minimapVisibleRange,
    minimapYToTime,
    resizeMinimapLayout,
    snapMinimapPosition,
    type MinimapLayout,
} from "./minimap";

// 4K centered in a 960x600 pane: lanes of 70 px, field spans 340..620
function mm(patch: Partial<MinimapLayout>): MinimapLayout {
    return { ...defaultMinimapLayout(), ...patch };
}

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

describe("movable minimap layout", () => {
    it("keeps the default layout identical to the legacy placement", () => {
        expect(
            computeMinimapPlacement(960, 600, 4, defaultMinimapLayout()),
        ).toEqual(computeMinimapPlacement(960, 600, 4, "left"));
        expect(computeMinimapPlacement(960, 600, 4, "left")).toEqual({
            left: 274,
            width: 54,
            side: "left",
        });
    });

    it("attaches a custom width to the playfield side, clamped to 26–160 px", () => {
        expect(
            computeMinimapPlacement(960, 600, 4, mm({ width: 100 })),
        ).toEqual({ left: 228, width: 100, side: "left" });
        expect(
            computeMinimapPlacement(
                960,
                600,
                4,
                mm({ position: "right", width: 100 }),
            ),
        ).toEqual({ left: 632, width: 100, side: "right" });
        expect(clampMinimapWidth(500)).toBe(160);
        expect(clampMinimapWidth(3)).toBe(26);
        expect(clampMinimapWidth(Number.NaN)).toBe(54);
        expect(
            computeMinimapPlacement(960, 600, 4, mm({ width: 500 }))!.width,
        ).toBe(160);
    });

    it("places a free minimap at its center fraction inside the pane edges", () => {
        expect(
            computeMinimapPlacement(960, 600, 4, mm({ position: 0.1 })),
        ).toEqual({ left: 69, width: 54, side: "left" });
        expect(
            computeMinimapPlacement(960, 600, 4, mm({ position: 0 })),
        ).toEqual({ left: 6, width: 54, side: "left" });
        expect(
            computeMinimapPlacement(960, 600, 4, mm({ position: 1 })),
        ).toEqual({ left: 900, width: 54, side: "right" });
    });

    it("draws a free minimap that would cover the playfield attached to the nearest side", () => {
        expect(
            computeMinimapPlacement(960, 600, 4, mm({ position: 0.45 })),
        ).toEqual({ left: 274, width: 54, side: "left" });
        expect(
            computeMinimapPlacement(960, 600, 4, mm({ position: 0.55 })),
        ).toEqual({ left: 632, width: 54, side: "right" });
        // Cramped 18K pane: no room anywhere
        expect(
            computeMinimapPlacement(600, 500, 18, mm({ position: 0.02 })),
        ).toBeNull();
    });

    it("snaps a dragged minimap to the playfield sides and the pane edges", () => {
        // Attached spots are centered at 301 (left) and 659 (right)
        expect(snapMinimapPosition(310, 54, 960, 600, 4)).toBe("left");
        expect(snapMinimapPosition(650, 54, 960, 600, 4)).toBe("right");
        // Dropped over the playfield: nearest side
        expect(snapMinimapPosition(400, 54, 960, 600, 4)).toBe("left");
        expect(snapMinimapPosition(560, 54, 960, 600, 4)).toBe("right");
        // Near the left pane edge (center 33): snaps to the edge
        expect(snapMinimapPosition(40, 54, 960, 600, 4)).toBe(0.034);
        // Anywhere else stays free
        expect(snapMinimapPosition(150, 54, 960, 600, 4)).toBe(0.156);
    });

    it("resizes from the outer edge keeping the edge that faces the playfield", () => {
        const attached = mm({ position: "left" });
        expect(
            resizeMinimapLayout(
                attached,
                computeMinimapPlacement(960, 600, 4, attached)!,
                228,
                960,
            ),
        ).toEqual({ position: "left", width: 100 });

        const freeLeft = mm({ position: 0.1 });
        expect(
            resizeMinimapLayout(
                freeLeft,
                computeMinimapPlacement(960, 600, 4, freeLeft)!,
                23,
                960,
            ),
        ).toEqual({ position: 0.076, width: 100 });

        const freeRight = mm({ position: 0.9 });
        expect(
            resizeMinimapLayout(
                freeRight,
                computeMinimapPlacement(960, 600, 4, freeRight)!,
                937,
                960,
            ),
        ).toEqual({ position: 0.924, width: 100 });
    });

    it("shows the handle of a minimap without room where it would go", () => {
        expect(minimapFallbackCenter(mm({}), 960, 600, 4)).toBe(301);
        expect(
            minimapFallbackCenter(mm({ position: "right" }), 960, 600, 4),
        ).toBe(659);
        expect(minimapFallbackCenter(mm({ position: 0.25 }), 960, 600, 4)).toBe(
            240,
        );
        expect(minimapFallbackCenter(mm({ position: 0 }), 960, 600, 4)).toBe(
            27,
        );
    });
});
