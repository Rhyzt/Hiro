import { describe, expect, it } from "vitest";
import {
    isModalLayerOpen,
    isTopModalLayer,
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
});
