import { describe, expect, it } from "vitest";
import { placePopup } from "./popupPosition";

const viewport = { viewportWidth: 1280, viewportHeight: 720 };
const menu = { width: 190, height: 120 };

describe("placePopup", () => {
    it("opens at the anchor when the popup fits", () => {
        expect(placePopup({ x: 300, y: 200, ...menu, ...viewport })).toEqual({
            x: 300,
            y: 200,
        });
    });

    it("flips to the left of the anchor near the right edge", () => {
        // Right dock strip: 48 px wide, glued to the viewport edge
        expect(placePopup({ x: 1260, y: 200, ...menu, ...viewport })).toEqual({
            x: 1070,
            y: 200,
        });
    });

    it("flips above the anchor near the bottom edge", () => {
        expect(placePopup({ x: 300, y: 690, ...menu, ...viewport })).toEqual({
            x: 300,
            y: 570,
        });
    });

    it("flips both axes in the bottom-right corner", () => {
        expect(placePopup({ x: 1270, y: 710, ...menu, ...viewport })).toEqual({
            x: 1080,
            y: 590,
        });
    });

    it("keeps a flipped popup inside the margin when it still doesn't fit", () => {
        // Flipping left would start at -90: clamped to the margin
        expect(
            placePopup({
                x: 100,
                y: 50,
                ...menu,
                viewportWidth: 200,
                viewportHeight: 720,
            }),
        ).toEqual({ x: 8, y: 50 });
    });

    it("keeps the start visible when the popup is larger than the viewport", () => {
        expect(
            placePopup({
                x: 400,
                y: 300,
                width: 900,
                height: 900,
                viewportWidth: 800,
                viewportHeight: 600,
            }),
        ).toEqual({ x: 8, y: 8 });
    });

    it("only pushes the popup back inside when flipping is off", () => {
        expect(
            placePopup({ x: 1260, y: 690, ...menu, ...viewport, flip: false }),
        ).toEqual({ x: 1082, y: 592 });
        expect(
            placePopup({ x: 2, y: 3, ...menu, ...viewport, flip: false }),
        ).toEqual({ x: 8, y: 8 });
    });

    it("honors a custom margin", () => {
        expect(
            placePopup({
                x: 1270,
                y: 100,
                ...menu,
                ...viewport,
                margin: 0,
                flip: false,
            }),
        ).toEqual({ x: 1090, y: 100 });
    });
});
