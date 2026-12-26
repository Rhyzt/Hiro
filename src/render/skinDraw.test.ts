import { describe, expect, it } from "vitest";
import {
    BUILTIN_SKINS,
    type HiroSkin,
    type SkinKeymodeConfig,
} from "../core/skin";
import type { LoadedSkinSprite } from "../platform/skinStore";
import { drawSkinNote, drawSkinStageLight } from "./skinDraw";

interface DrawImageCall {
    source: unknown;
    args: number[];
}

// Minimal Canvas 2D stand-in that records drawImage calls
function makeRecordingContext(): {
    ctx: CanvasRenderingContext2D;
    calls: DrawImageCall[];
} {
    const calls: DrawImageCall[] = [];
    const noop = () => {};
    const ctx = {
        globalAlpha: 1,
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        drawImage: (source: unknown, ...args: number[]) => {
            calls.push({ source, args });
        },
        save: noop,
        restore: noop,
        translate: noop,
        scale: noop,
        beginPath: noop,
        rect: noop,
        clip: noop,
        fill: noop,
        fillRect: noop,
        stroke: noop,
        strokeRect: noop,
        setLineDash: noop,
        getTransform: () => ({ d: 1 }),
    } as unknown as CanvasRenderingContext2D;
    return { ctx, calls };
}

const NOTE_ASSET = "assets/note.png";

const skin: HiroSkin = {
    version: 1,
    id: "test-sprite-skin",
    name: "Test Sprite Skin",
    author: "Tester",
    kind: "imported",
    resolution: "sd",
    sourceFormat: "osu",
    noteShape: "bar",
    noteHeightScale: 1,
    palette: BUILTIN_SKINS[0].palette,
    keymodes: {
        4: {
            keyCount: 4,
            sprites: Array.from({ length: 4 }, () => ({ note: NOTE_ASSET })),
        },
    },
};

const image = { naturalWidth: 128, naturalHeight: 64 } as HTMLImageElement;
const trim = { sx: 0, sy: 4, sw: 128, sh: 56 };

function drawRiceWith(sprite: LoadedSkinSprite): DrawImageCall[] {
    const { ctx, calls } = makeRecordingContext();
    drawSkinNote(ctx, {
        skinCtx: { skin, images: new Map([[NOTE_ASSET, sprite]]) },
        keyCount: 4,
        lane: 1,
        x0: 0,
        laneWidth: 64,
        baseNoteHeight: 20,
        yHead: 300,
        noteType: "rice",
        upscroll: false,
        viewportHeight: 600,
    });
    return calls;
}

describe("skin sprite drawing", () => {
    it("draws a regular sprite from its image with the natural source rectangle", () => {
        const calls = drawRiceWith({ image, trim });
        expect(calls).toHaveLength(1);
        expect(calls[0].source).toBe(image);
        expect(calls[0].args.slice(0, 4)).toEqual([0, 4, 128, 56]);
    });

    it("draws an oversized sprite from its downscaled copy with a scaled source rectangle", () => {
        const baked = { width: 128, height: 32 };
        const calls = drawRiceWith({
            image,
            trim,
            drawSource: {
                source: baked as unknown as CanvasImageSource,
                scaleX: 1,
                scaleY: 0.5,
            },
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].source).toBe(baked);
        expect(calls[0].args.slice(0, 4)).toEqual([0, 2, 128, 28]);
    });
});

describe("key lights", () => {
    const LIGHT = "assets/light.png";
    const KEY_DOWN = "assets/down.png";
    const lightImage = {
        naturalWidth: 32,
        naturalHeight: 100,
    } as HTMLImageElement;
    const images = new Map<string, LoadedSkinSprite>([
        [LIGHT, { image: lightImage, trim: { sx: 0, sy: 0, sw: 32, sh: 100 } }],
        [KEY_DOWN, { image, trim }],
    ]);

    // Images drawn and whether Hiro's beam was
    function drawLight(
        km: Partial<SkinKeymodeConfig>,
        level = 1,
        sprites = images,
    ): { calls: DrawImageCall[]; beam: boolean } {
        const { ctx, calls } = makeRecordingContext();
        let beam = false;
        ctx.createLinearGradient = () => {
            beam = true;
            return { addColorStop: () => {} } as unknown as CanvasGradient;
        };
        drawSkinStageLight(ctx, {
            skinCtx: {
                skin: {
                    ...skin,
                    keymodes: { 4: { ...skin.keymodes[4], ...km } },
                },
                images: sprites,
            },
            keyCount: 4,
            lane: 1,
            x0: 10,
            laneWidth: 64,
            hitY: 500,
            upscroll: false,
            viewportHeight: 600,
            level,
            clockMs: 0,
        });
        return { calls, beam };
    }
    const pressed = Array.from({ length: 4 }, () => ({
        note: NOTE_ASSET,
        keyDown: KEY_DOWN,
    }));

    it("uses Hiro's beam unless a receptor image shows the press", () => {
        expect(drawLight({}).beam).toBe(true);
        expect(drawLight({ sprites: pressed }).beam).toBe(false);
        // A pressed receptor that did not load shows nothing
        expect(drawLight({ sprites: pressed }, 1, new Map()).beam).toBe(true);
        // The beam goes out at once
        expect(drawLight({}, 0.5).beam).toBe(false);
    });

    it("draws the skin's light on the column, shrinking as it goes out", () => {
        const stageLight = { frames: [LIGHT] };
        const lit = drawLight({ sprites: pressed, stageLight });
        expect(lit.beam).toBe(false);
        expect(lit.calls).toHaveLength(1);
        expect(lit.calls[0].source).toBe(lightImage);
        expect(lit.calls[0].args.slice(4)).toEqual([74, 300, 64, 200]);

        const fading = drawLight({ stageLight }, 0.5);
        expect(fading.calls[0].args.slice(4)).toEqual([74, 400, 64, 100]);
        expect(drawLight({ stageLight }, 0).calls).toHaveLength(0);
    });

    it("draws the skin's light in a keymode without images of its own", () => {
        const noSprites = { sprites: undefined };
        const lit = drawLight({
            ...noSprites,
            stageLight: { frames: [LIGHT] },
        });
        expect(lit.beam).toBe(false);
        expect(lit.calls.map((c) => c.source)).toEqual([lightImage]);
        const off = drawLight({ ...noSprites, stageLight: { frames: [] } });
        expect(off.beam).toBe(false);
        expect(drawLight(noSprites).beam).toBe(true);
    });

    it("draws nothing when the skin turns its light off", () => {
        const off = drawLight({ stageLight: { frames: [] } });
        expect(off.beam).toBe(false);
        expect(off.calls).toHaveLength(0);
    });
});
