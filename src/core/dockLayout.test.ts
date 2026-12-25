import { describe, expect, it } from "vitest";
import {
    clampDockWindows,
    clampFloatingPos,
    closeDockWindow,
    DEFAULT_DOCK_LAYOUT,
    DOCK_BLOCKS,
    DOCK_WINDOW_WIDTH,
    dockBlocksForSide,
    freeDockWindowPos,
    initialDockWindowPos,
    isWindowSpotTaken,
    patchDockWindow,
    restoreDockWindows,
    sanitizeDockLayout,
    toggleDockWindow,
    toSavedDockWindows,
    type DockWindowState,
} from "./dockLayout";

const VIEWPORT = { width: 1600, height: 900 };

describe("dock blocks", () => {
    it("splits the 10 blocks into editing (left) and map (right) strips", () => {
        expect(DOCK_BLOCKS).toHaveLength(10);
        expect(dockBlocksForSide("left").map((b) => b.id)).toEqual([
            "compose",
            "hitsounds",
            "timing",
            "structure",
            "history",
        ]);
        expect(dockBlocksForSide("right").map((b) => b.id)).toEqual([
            "setup",
            "checks",
            "view",
            "collab",
            "plugins",
        ]);
    });
});

describe("initialDockWindowPos", () => {
    it("opens left windows next to the left strip and cascades", () => {
        const a = initialDockWindowPos("left", 0, VIEWPORT);
        const b = initialDockWindowPos("left", 1, VIEWPORT);
        expect(a.x).toBeLessThan(200);
        expect(b.x).toBeGreaterThan(a.x);
        expect(b.y).toBeGreaterThan(a.y);
    });

    it("opens right windows next to the right strip", () => {
        const pos = initialDockWindowPos("right", 0, VIEWPORT);
        expect(pos.x + DOCK_WINDOW_WIDTH).toBeLessThanOrEqual(VIEWPORT.width);
        expect(pos.x).toBeGreaterThan(VIEWPORT.width / 2);
    });

    it("stays inside tiny viewports", () => {
        const pos = initialDockWindowPos("right", 3, {
            width: 320,
            height: 200,
        });
        expect(pos.x).toBeGreaterThanOrEqual(8);
        expect(pos.y).toBeGreaterThanOrEqual(42);
    });
});

describe("free window positions", () => {
    // Tall enough to leave no room below it
    const win = (x: number, y = 50, height = 700) => ({
        x,
        y,
        width: DOCK_WINDOW_WIDTH,
        height,
    });

    it("uses the edge of its side while it is free", () => {
        expect(freeDockWindowPos("left", 0, [], VIEWPORT)).toEqual(
            initialDockWindowPos("left", 0, VIEWPORT),
        );
        expect(freeDockWindowPos("right", 0, [], VIEWPORT)).toEqual(
            initialDockWindowPos("right", 0, VIEWPORT),
        );
    });

    it("goes to the opposite edge, then between both, without overlapping", () => {
        const taken = [win(initialDockWindowPos("left", 0, VIEWPORT).x)];
        const second = freeDockWindowPos("left", 1, taken, VIEWPORT);
        expect(second).toEqual(initialDockWindowPos("right", 0, VIEWPORT));
        taken.push(win(second.x));
        const third = freeDockWindowPos("left", 2, taken, VIEWPORT);
        for (const r of taken) {
            expect(
                third.x >= r.x + r.width ||
                    third.x + DOCK_WINDOW_WIDTH <= r.x,
            ).toBe(true);
        }
    });

    it("fits below a collapsed window", () => {
        const edge = initialDockWindowPos("left", 0, VIEWPORT);
        const pos = freeDockWindowPos(
            "left",
            1,
            [win(edge.x, 50, 36)],
            VIEWPORT,
        );
        expect(pos.x).toBe(edge.x);
        expect(pos.y).toBeGreaterThanOrEqual(86);
    });

    it("keeps off a docked column", () => {
        const zone = { x: 112, y: 38, width: 300, height: 818 };
        const pos = freeDockWindowPos("left", 0, [zone], VIEWPORT);
        expect(pos.x).toBeGreaterThanOrEqual(zone.x + zone.width);
    });

    it("fits two windows at 960x600 and cascades the third", () => {
        const small = { width: 960, height: 600 };
        const first = freeDockWindowPos("left", 0, [], small);
        const second = freeDockWindowPos("left", 1, [win(first.x)], small);
        expect(second.x).toBeGreaterThanOrEqual(first.x + DOCK_WINDOW_WIDTH);
        expect(
            freeDockWindowPos(
                "left",
                2,
                [win(first.x), win(second.x)],
                small,
            ),
        ).toEqual(initialDockWindowPos("left", 2, small));
    });

    it("tells a spot mostly over another window from a free one", () => {
        const taken = [win(400, 100, 300)];
        expect(isWindowSpotTaken({ x: 410, y: 110 }, taken)).toBe(true);
        // Its lower part would cover the other window
        expect(isWindowSpotTaken({ x: 400, y: 60 }, taken)).toBe(true);
        expect(isWindowSpotTaken({ x: 640, y: 100 }, taken)).toBe(false);
        expect(isWindowSpotTaken({ x: 400, y: 420 }, taken)).toBe(false);
    });
});

describe("toggleDockWindow", () => {
    it("opens a closed block on top", () => {
        const next = toggleDockWindow([], "timing", 1, 2, VIEWPORT);
        expect(next).toHaveLength(1);
        expect(next[0]).toMatchObject({ id: "timing", z: 2, collapsed: false });
    });

    it("closes a block that is already open and on top", () => {
        const open: DockWindowState[] = [
            { id: "timing", x: 10, y: 50, z: 5, collapsed: false },
        ];
        expect(toggleDockWindow(open, "timing", 5, 6, VIEWPORT)).toEqual([]);
    });

    it("raises and expands a block that is behind or collapsed", () => {
        const open: DockWindowState[] = [
            { id: "timing", x: 10, y: 50, z: 3, collapsed: true },
            { id: "setup", x: 900, y: 50, z: 5, collapsed: false },
        ];
        const next = toggleDockWindow(open, "timing", 5, 6, VIEWPORT);
        expect(next.find((w) => w.id === "timing")).toMatchObject({
            z: 6,
            collapsed: false,
            x: 10,
        });
        expect(next).toHaveLength(2);
    });

    it("opens next to the strip side that holds the button when given", () => {
        const next = toggleDockWindow([], "timing", 1, 2, VIEWPORT, "right");
        expect(next[0].x + DOCK_WINDOW_WIDTH).toBeLessThanOrEqual(
            VIEWPORT.width,
        );
        expect(next[0].x).toBeGreaterThan(VIEWPORT.width / 2);
    });

    it("cascades windows opened on the same side", () => {
        const first = toggleDockWindow([], "compose", 1, 2, VIEWPORT);
        const second = toggleDockWindow(first, "timing", 2, 3, VIEWPORT);
        expect(second[1].x).toBeGreaterThan(second[0].x);
    });

    it("opens in free space when told what is taken", () => {
        const first = toggleDockWindow([], "compose", 1, 2, VIEWPORT, "left", []);
        const { x, y } = first[0];
        const second = toggleDockWindow(first, "timing", 2, 3, VIEWPORT, "left", [
            { x, y, width: DOCK_WINDOW_WIDTH, height: 700 },
        ]);
        expect(second[1].x).toBeGreaterThanOrEqual(x + DOCK_WINDOW_WIDTH);
    });
});

describe("dock layout persistence", () => {
    it("falls back to defaults for missing or invalid data", () => {
        expect(sanitizeDockLayout(undefined)).toEqual(DEFAULT_DOCK_LAYOUT);
        expect(sanitizeDockLayout("nope")).toEqual(DEFAULT_DOCK_LAYOUT);
        expect(sanitizeDockLayout([])).toEqual(DEFAULT_DOCK_LAYOUT);
    });

    it("drops unknown, duplicate and invalid windows", () => {
        const layout = sanitizeDockLayout({
            visible: false,
            windows: [
                { id: "timing", x: 10.4, y: 60, collapsed: true },
                { id: "timing", x: 20, y: 70 },
                { id: "plugins", x: 0, y: 0 },
                { id: "bogus", x: 0, y: 0 },
                { id: "setup", x: "a", y: 0 },
                { id: "view", x: 900, y: 80 },
            ],
            plugins: { open: true, x: 5, y: null, collapsed: true },
            pluginWindows: [
                { id: " sv-normalizer ", x: 1, y: 2 },
                { id: "sv-normalizer", x: 3, y: 4 },
                { id: "", x: 1, y: 1 },
                { id: "density", x: Number.NaN, y: 1 },
            ],
        });
        expect(layout.visible).toBe(false);
        expect(layout.windows).toEqual([
            { id: "timing", x: 10, y: 60, collapsed: true },
            { id: "view", x: 900, y: 80, collapsed: false },
        ]);
        expect(layout.plugins).toEqual({
            open: true,
            x: null,
            y: null,
            collapsed: true,
        });
        expect(layout.pluginWindows).toEqual([
            { id: "sv-normalizer", x: 1, y: 2, collapsed: false },
        ]);
    });

    it("restores windows clamped to the viewport in saved order", () => {
        let z = 10;
        const restored = restoreDockWindows(
            [
                { id: "compose", x: -50, y: 5, collapsed: false },
                { id: "checks", x: 5000, y: 5000, collapsed: true },
            ],
            VIEWPORT,
            () => ++z,
        );
        expect(restored[0]).toMatchObject({
            id: "compose",
            x: 8,
            y: 42,
            z: 11,
        });
        expect(restored[1].x + DOCK_WINDOW_WIDTH).toBeLessThanOrEqual(
            VIEWPORT.width,
        );
        expect(restored[1].y).toBeLessThan(VIEWPORT.height);
        expect(restored[1]).toMatchObject({ z: 12, collapsed: true });
    });

    it("round-trips live windows without stacking order", () => {
        const saved = toSavedDockWindows([
            { id: "setup", x: 900, y: 50, z: 9, collapsed: false },
            { id: "timing", x: 112, y: 50, z: 3, collapsed: true },
        ]);
        expect(saved).toEqual([
            { id: "setup", x: 900, y: 50, collapsed: false },
            { id: "timing", x: 112, y: 50, collapsed: true },
        ]);
    });

    it("re-clamps after a resize and keeps identity when nothing moves", () => {
        const windows = [{ id: "a", x: 1200, y: 600 }];
        const same = clampDockWindows(windows, VIEWPORT);
        expect(same).toBe(windows);
        const shrunk = clampDockWindows(windows, { width: 800, height: 500 });
        expect(shrunk).not.toBe(windows);
        expect(shrunk[0].x + DOCK_WINDOW_WIDTH).toBeLessThanOrEqual(800);
        expect(shrunk[0].y).toBeLessThanOrEqual(500 - 72);
    });

    it("clamps positions so the header stays reachable", () => {
        expect(clampFloatingPos(-10, 0, VIEWPORT)).toEqual({ x: 8, y: 42 });
    });
});

describe("patch / close", () => {
    it("moves, collapses and closes windows", () => {
        const open: DockWindowState[] = [
            { id: "view", x: 10, y: 50, z: 1, collapsed: false },
        ];
        const moved = patchDockWindow(open, "view", { x: 40, collapsed: true });
        expect(moved[0]).toMatchObject({ x: 40, y: 50, collapsed: true });
        expect(closeDockWindow(moved, "view")).toEqual([]);
    });
});
