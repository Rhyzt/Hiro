import { describe, expect, it } from "vitest";
import {
    closeDockWindow,
    DOCK_BLOCKS,
    DOCK_WINDOW_WIDTH,
    dockBlocksForSide,
    initialDockWindowPos,
    patchDockWindow,
    toggleDockWindow,
    type DockWindowState,
} from "./dockLayout";

const VIEWPORT = { width: 1600, height: 900 };

describe("dock blocks", () => {
    it("splits the 8 blocks into editing (left) and map (right) strips", () => {
        expect(DOCK_BLOCKS).toHaveLength(8);
        expect(dockBlocksForSide("left").map((b) => b.id)).toEqual([
            "compose",
            "hitsounds",
            "timing",
            "structure",
        ]);
        expect(dockBlocksForSide("right").map((b) => b.id)).toEqual([
            "setup",
            "checks",
            "view",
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

    it("cascades windows opened on the same side", () => {
        const first = toggleDockWindow([], "compose", 1, 2, VIEWPORT);
        const second = toggleDockWindow(first, "timing", 2, 3, VIEWPORT);
        expect(second[1].x).toBeGreaterThan(second[0].x);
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
