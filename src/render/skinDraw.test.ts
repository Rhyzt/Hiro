import { describe, expect, it } from "vitest";
import { BUILTIN_SKINS, type HiroSkin } from "../core/skin";
import type { LoadedSkinSprite } from "../platform/skinStore";
import { drawSkinNote } from "./skinDraw";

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
