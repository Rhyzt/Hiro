import { describe, expect, it } from "vitest";
import {
    CursorSmoother,
    SMOOTH_MAX_MS,
    SMOOTH_MIN_MS,
} from "./cursorSmoothing";

const PX_PER_MS = 0.5;
const LANE_WIDTH = 50;

function at(time: number, x: number, clientId = 2) {
    return { clientId, time, x, color: "#fff", label: "Ana" };
}

describe("CursorSmoother", () => {
    it("shows a new cursor at once", () => {
        const s = new CursorSmoother();
        const cursor = at(1000, 1);
        expect(s.resolve([cursor], 0, PX_PER_MS, LANE_WIDTH)[0]).toBe(cursor);
        expect(s.isAnimating(0)).toBe(false);
    });

    it("glides to each new position over the time between updates", () => {
        const s = new CursorSmoother();
        s.resolve([at(1000, 0)], 0, PX_PER_MS, LANE_WIDTH);
        // Next update 40 ms later: a 40 ms glide
        s.resolve([at(1100, 2)], 40, PX_PER_MS, LANE_WIDTH);
        expect(s.isAnimating(50)).toBe(true);
        const half = s.resolve([at(1100, 2)], 60, PX_PER_MS, LANE_WIDTH)[0];
        expect(half.time).toBeCloseTo(1050);
        expect(half.x).toBeCloseTo(1);
        // Other fields are kept
        expect(half.label).toBe("Ana");
        const end = s.resolve([at(1100, 2)], 80, PX_PER_MS, LANE_WIDTH)[0];
        expect(end).toMatchObject({ time: 1100, x: 2 });
        expect(s.isAnimating(80)).toBe(false);
    });

    it("keeps the glide length within bounds", () => {
        const s = new CursorSmoother();
        s.resolve([at(0, 0)], 0, PX_PER_MS, LANE_WIDTH);
        // A long pause: the glide still ends after SMOOTH_MAX_MS
        s.resolve([at(100, 0)], 5000, PX_PER_MS, LANE_WIDTH);
        expect(s.isAnimating(5000 + SMOOTH_MAX_MS - 1)).toBe(true);
        expect(s.isAnimating(5000 + SMOOTH_MAX_MS)).toBe(false);
        // Two updates in one frame: at least SMOOTH_MIN_MS
        s.resolve([at(200, 0)], 5200, PX_PER_MS, LANE_WIDTH);
        s.resolve([at(210, 0)], 5200, PX_PER_MS, LANE_WIDTH);
        expect(s.isAnimating(5200 + SMOOTH_MIN_MS - 1)).toBe(true);
        expect(s.isAnimating(5200 + SMOOTH_MIN_MS)).toBe(false);
    });

    it("starts each glide from where the cursor is drawn", () => {
        const s = new CursorSmoother();
        s.resolve([at(0, 0)], 0, PX_PER_MS, LANE_WIDTH);
        s.resolve([at(100, 0)], 100, PX_PER_MS, LANE_WIDTH);
        // Halfway (time 50) a new target arrives: no jump back or forth
        const now = s.resolve([at(300, 0)], 150, PX_PER_MS, LANE_WIDTH)[0];
        expect(now.time).toBeCloseTo(50);
    });

    it("jumps when the move is too long to glide", () => {
        const s = new CursorSmoother();
        s.resolve([at(0, 0)], 0, PX_PER_MS, LANE_WIDTH);
        // 2000 ms at 0.5 px/ms = 1000 px
        const far = at(2000, 0);
        expect(s.resolve([far], 40, PX_PER_MS, LANE_WIDTH)[0]).toBe(far);
        expect(s.isAnimating(41)).toBe(false);
    });

    it("forgets cursors that left, so they show again at once", () => {
        const s = new CursorSmoother();
        s.resolve([at(0, 0)], 0, PX_PER_MS, LANE_WIDTH);
        s.resolve([at(100, 0)], 40, PX_PER_MS, LANE_WIDTH);
        expect(s.resolve([], 50, PX_PER_MS, LANE_WIDTH)).toEqual([]);
        expect(s.isAnimating(50)).toBe(false);
        const back = at(150, 1);
        expect(s.resolve([back], 60, PX_PER_MS, LANE_WIDTH)[0]).toBe(back);
    });
});
