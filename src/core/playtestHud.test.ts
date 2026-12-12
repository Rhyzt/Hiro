import { describe, expect, it } from "vitest";
import {
    clampHudCenter,
    clampHudScale,
    defaultHudElement,
    hudFractionFromPoint,
    sanitizeHudElement,
    setHudElement,
} from "./hudLayout";
import {
    defaultPlaytestHud,
    playtestHudBoxes,
    sanitizePlaytestHud,
} from "./playtestHud";
import {
    defaultUiLayout,
    sanitizeUiLayout,
    setPlaytestHudElement,
} from "./uiLayout";

const geom = {
    width: 400,
    height: 600,
    fieldCenterX: 180,
    fieldWidth: 200,
    upscroll: false,
    accuracyWidth: 150,
};

describe("hud layout", () => {
    it("needs both coordinates for a stored position", () => {
        const el = sanitizeHudElement({ x: 0.2, scale: 2 }, defaultHudElement());
        expect(el).toEqual({ x: null, y: null, scale: 2, visible: true });
    });

    it("clamps positions and scale", () => {
        const el = sanitizeHudElement(
            { x: 2, y: -1, scale: 99, visible: false },
            defaultHudElement(),
        );
        expect(el).toEqual({ x: 1, y: 0, scale: 4, visible: false });
        expect(clampHudScale(Number.NaN)).toBe(1);
    });

    it("returns the same layout when nothing changes and resets with null", () => {
        const hud = defaultPlaytestHud();
        expect(setHudElement(hud, "combo", { scale: 1 }, defaultHudElement())).toBe(
            hud,
        );
        const moved = setHudElement(
            hud,
            "combo",
            { x: 0.5, y: 0.5 },
            defaultHudElement(),
        );
        expect(moved.combo).toEqual({ x: 0.5, y: 0.5, scale: 1, visible: true });
        expect(
            setHudElement(moved, "combo", null, defaultHudElement()).combo,
        ).toEqual(defaultHudElement());
    });

    it("turns a dragged center into pane fractions", () => {
        expect(hudFractionFromPoint({ x: 100, y: 450 }, 400, 600)).toEqual({
            x: 0.25,
            y: 0.75,
        });
        expect(hudFractionFromPoint({ x: -50, y: 900 }, 400, 600)).toEqual({
            x: 0,
            y: 1,
        });
    });
});

describe("playtest HUD", () => {
    it("puts the default HUD where it always was", () => {
        const boxes = playtestHudBoxes(geom, defaultPlaytestHud());
        expect(boxes.combo).toMatchObject({ x: 180, y: 216 });
        expect(boxes.judgment).toMatchObject({ x: 180, y: 250 });
        expect(boxes.errorBar).toMatchObject({ x: 180, y: 278 });
        expect(boxes.accuracy).toMatchObject({ x: 400 - 8 - 75, y: 29 });
        expect(boxes.auto).toMatchObject({ x: 34, y: 19 });
    });

    it("moves the default combo down with upscroll", () => {
        const boxes = playtestHudBoxes(
            { ...geom, upscroll: true },
            defaultPlaytestHud(),
        );
        expect(boxes.combo.y).toBeCloseTo(348);
    });

    it("uses stored positions, scale and visibility", () => {
        const hud = sanitizePlaytestHud({
            combo: { x: 0.5, y: 0.1, scale: 1.5, visible: false },
        });
        const boxes = playtestHudBoxes(geom, hud);
        expect(boxes.combo).toMatchObject({
            x: 200,
            y: 60,
            scale: 1.5,
            visible: false,
        });
        expect(boxes.accuracy.visible).toBe(true);
    });

    it("is part of the UI layout and its presets", () => {
        expect(defaultUiLayout().playtestHud).toEqual(defaultPlaytestHud());
        const layout = setPlaytestHudElement(defaultUiLayout(), "auto", {
            visible: false,
        });
        const restored = sanitizeUiLayout(JSON.parse(JSON.stringify(layout)));
        expect(restored.playtestHud.auto.visible).toBe(false);
        // Layouts saved before the HUD existed get the default one
        const legacy = JSON.parse(JSON.stringify(defaultUiLayout()));
        delete legacy.playtestHud;
        expect(sanitizeUiLayout(legacy).playtestHud).toEqual(
            defaultPlaytestHud(),
        );
    });

    it("keeps a moved element whole inside the pane", () => {
        // Combo is 120 x 40: at 1.5x its center stays 90 / 30 px from the edges
        const hud = sanitizePlaytestHud({
            combo: { x: 0, y: 1, scale: 1.5, visible: true },
        });
        expect(playtestHudBoxes(geom, hud).combo).toMatchObject({
            x: 90,
            y: 600 - 30,
        });
    });
});

describe("hud clamp", () => {
    it("keeps the whole box inside while dragging", () => {
        const extent = { w: 100, h: 20, scale: 2 };
        expect(
            hudFractionFromPoint({ x: -50, y: 900 }, 400, 600, extent),
        ).toEqual({ x: 0.25, y: round3((600 - 20) / 600) });
        expect(
            clampHudCenter({ x: 390, y: 5 }, { w: 40, h: 10, scale: 1 }, 400, 600),
        ).toEqual({ x: 380, y: 5 });
    });

    it("centers a box larger than the pane", () => {
        expect(
            clampHudCenter({ x: 10, y: 10 }, { w: 500, h: 10, scale: 1 }, 400, 600),
        ).toEqual({ x: 200, y: 10 });
    });
});

function round3(n: number): number {
    return Math.round(n * 1000) / 1000;
}
