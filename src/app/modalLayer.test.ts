import { describe, expect, it } from "vitest";
import {
    cycleFocusIndex,
    isAlwaysOnTopLayerOpen,
    isModalLayerOpen,
    isTopModalLayer,
    modalLayerCount,
    pushModalLayer,
    removeModalLayer,
} from "./modalLayer";

describe("modal layer stack", () => {
    it("reports open while at least one layer is registered", () => {
        expect(isModalLayerOpen()).toBe(false);
        const a = pushModalLayer();
        expect(isModalLayerOpen()).toBe(true);
        removeModalLayer(a);
        expect(isModalLayerOpen()).toBe(false);
    });

    it("only lets the top layer handle Esc", () => {
        const a = pushModalLayer();
        const b = pushModalLayer();
        expect(isTopModalLayer(a)).toBe(false);
        expect(isTopModalLayer(b)).toBe(true);
        removeModalLayer(b);
        expect(isTopModalLayer(a)).toBe(true);
        removeModalLayer(a);
    });

    it("ignores removing an unknown layer twice", () => {
        const a = pushModalLayer();
        removeModalLayer(a);
        removeModalLayer(a);
        expect(isModalLayerOpen()).toBe(false);
    });

    it("counts the open layers", () => {
        const a = pushModalLayer();
        const b = pushModalLayer();
        expect(modalLayerCount()).toBe(2);
        removeModalLayer(a);
        expect(modalLayerCount()).toBe(1);
        removeModalLayer(b);
        expect(modalLayerCount()).toBe(0);
    });

    it("keeps an always-on-top layer above the ones opened later", () => {
        const a = pushModalLayer();
        const confirm = pushModalLayer(true);
        const b = pushModalLayer();
        expect(isAlwaysOnTopLayerOpen()).toBe(true);
        expect(isTopModalLayer(confirm)).toBe(true);
        removeModalLayer(confirm);
        expect(isAlwaysOnTopLayerOpen()).toBe(false);
        expect(isTopModalLayer(b)).toBe(true);
        removeModalLayer(b);
        removeModalLayer(a);
    });
});

describe("cycleFocusIndex", () => {
    it("wraps Tab and Shift+Tab around the focusable elements", () => {
        expect(cycleFocusIndex(0, 3, false)).toBe(1);
        expect(cycleFocusIndex(2, 3, false)).toBe(0);
        expect(cycleFocusIndex(0, 3, true)).toBe(2);
        expect(cycleFocusIndex(1, 3, true)).toBe(0);
    });

    it("starts at the edge when nothing inside has focus", () => {
        expect(cycleFocusIndex(-1, 3, false)).toBe(0);
        expect(cycleFocusIndex(-1, 3, true)).toBe(2);
        expect(cycleFocusIndex(5, 3, false)).toBe(0);
        expect(cycleFocusIndex(0, 0, false)).toBe(-1);
    });
});
