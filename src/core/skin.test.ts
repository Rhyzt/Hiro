import { describe, expect, it } from "vitest";
import {
    BUILTIN_SKINS,
    collectSkinAssetPaths,
    createCustomNativeSkin,
    DEFAULT_EDITOR_SKIN_ID,
    DEFAULT_REFERENCE_SKIN_ID,
    fitSpriteDrawSize,
    INHERIT_SKIN_ID,
    MAX_SKIN_SPRITE_DIM,
    laneRoleFor,
    parseHiroSkin,
    resolveContextSkin,
    resolveSkinLane,
    skinSupportsKeymode,
    type HiroSkin,
    setSkinLaneSprite,
    setSkinKeymodeLnBodyStyle,
    applySkinIniLayouts,
    judgementLineVisible,
    parseSkinIniLayouts,
    setSkinStageLight,
    stageLightBox,
    stageLightFrame,
} from "./skin";

describe("Hiro native skin system", () => {
    it("provides distinct default colors for Editor and Reference skins", () => {
        const editor = BUILTIN_SKINS.find(
            (s) => s.id === DEFAULT_EDITOR_SKIN_ID,
        );
        const reference = BUILTIN_SKINS.find(
            (s) => s.id === DEFAULT_REFERENCE_SKIN_ID,
        );
        expect(editor).toBeDefined();
        expect(reference).toBeDefined();
        expect(editor!.palette.lane1.note).not.toBe(
            reference!.palette.lane1.note,
        );
    });

    it("excludes removed arrow preset and sets custom lane sprites with single/mirror/all scopes", () => {
        expect(BUILTIN_SKINS.some((s) => s.id === "hiro-arrows")).toBe(false);

        let custom = createCustomNativeSkin("My Images", new Set());
        custom = setSkinLaneSprite(
            custom,
            4,
            0,
            "note",
            "assets/note-outer.png",
            "mirror",
        );
        expect(custom.keymodes[4].sprites?.[0].note).toBe(
            "assets/note-outer.png",
        );
        expect(custom.keymodes[4].sprites?.[3].note).toBe(
            "assets/note-outer.png",
        );
        expect(custom.keymodes[4].sprites?.[1].note).toBeUndefined();

        custom = setSkinLaneSprite(
            custom,
            4,
            0,
            "lnBody",
            "assets/body.png",
            "all",
        );
        expect(
            custom.keymodes[4].sprites?.every(
                (s) => s.lnBody === "assets/body.png",
            ),
        ).toBe(true);

        custom = setSkinLaneSprite(custom, 4, 0, "lnBody", undefined, "all");
        custom = setSkinLaneSprite(custom, 4, 0, "note", undefined, "mirror");
        expect(custom.keymodes[4]).toBeUndefined();
    });

    it("computes symmetrical osu!mania lane roles across 1K..18K", () => {
        expect([0, 1, 2, 3].map((l) => laneRoleFor(4, l))).toEqual([
            "lane1",
            "lane2",
            "lane2",
            "lane1",
        ]);
        expect([0, 1, 2, 3, 4, 5, 6].map((l) => laneRoleFor(7, l))).toEqual([
            "lane1",
            "lane2",
            "lane1",
            "laneS",
            "lane1",
            "lane2",
            "lane1",
        ]);
        expect(laneRoleFor(1, 0)).toBe("laneS");
        expect(laneRoleFor(9, 4)).toBe("laneS");
    });

    it("falls back to the native fallback skin when an imported skin lacks the active keymode", () => {
        const imported4k: HiroSkin = {
            version: 1,
            id: "test-osu-2x",
            name: "Test Skin (@2x)",
            author: "Skinner",
            kind: "imported",
            resolution: "hd",
            sourceFormat: "osu",
            noteShape: "bar",
            noteHeightScale: 1,
            palette: BUILTIN_SKINS[2].palette,
            keymodes: {
                4: {
                    keyCount: 4,
                    sprites: [
                        { note: "assets/n1.png", lnBody: "assets/l1.png" },
                        { note: "assets/n2.png", lnBody: "assets/l2.png" },
                        { note: "assets/n2.png", lnBody: "assets/l2.png" },
                        { note: "assets/n1.png", lnBody: "assets/l1.png" },
                    ],
                },
            },
        };

        expect(skinSupportsKeymode(imported4k, 4)).toBe(true);
        expect(skinSupportsKeymode(imported4k, 7)).toBe(false);

        const lane4k = resolveSkinLane(imported4k, 4, 0);
        expect(lane4k.usedFallback).toBe(false);
        expect(lane4k.sprites?.note).toBe("assets/n1.png");

        const lane7kCenter = resolveSkinLane(imported4k, 7, 3);
        expect(lane7kCenter.usedFallback).toBe(true);
        expect(lane7kCenter.sprites).toBeUndefined();
        expect(lane7kCenter.color).toEqual(BUILTIN_SKINS[0].palette.laneS);

        expect(collectSkinAssetPaths(imported4k).sort()).toEqual([
            "assets/l1.png",
            "assets/l2.png",
            "assets/n1.png",
            "assets/n2.png",
        ]);
    });

    it("resolves inherit slot to active editor skin and sanitizes unsafe asset paths", () => {
        const all = [...BUILTIN_SKINS];
        const inherited = resolveContextSkin(
            all,
            INHERIT_SKIN_ID,
            "hiro-circles",
        );
        expect(inherited.id).toBe("hiro-circles");

        const explicit = resolveContextSkin(
            all,
            DEFAULT_REFERENCE_SKIN_ID,
            "hiro-circles",
        );
        expect(explicit.id).toBe(DEFAULT_REFERENCE_SKIN_ID);

        const parsed = parseHiroSkin({
            id: "my-skin",
            name: "My Skin",
            kind: "imported",
            resolution: "sd",
            noteHeightScale: 99,
            keymodes: {
                4: {
                    keyCount: 4,
                    sprites: [
                        { note: "../secret.png", lnBody: "assets/ok.png" },
                        {},
                        {},
                        {},
                    ],
                },
            },
        });
        expect(parsed).not.toBeNull();
        expect(parsed!.noteHeightScale).toBe(2.5);
        expect(parsed!.keymodes[4].sprites?.[0].note).toBeUndefined();
        expect(parsed!.keymodes[4].sprites?.[0].lnBody).toBe("assets/ok.png");
    });

    it("creates unique custom native skin IDs without colliding with built-ins", () => {
        const created = createCustomNativeSkin(
            "Hiro Default",
            new Set(["hiro-default-2"]),
        );
        expect(created.id).toBe("hiro-default-3");
        expect(created.kind).toBe("native");
        expect(created.resolution).toBe("vector");
    });

    it("parses and updates NoteBodyStyle (0=stretch, 1=tail->head, 2=head->tail)", () => {
        const parsed = parseHiroSkin({
            id: "percy-test",
            name: "Percy Test",
            kind: "imported",
            resolution: "hd",
            keymodes: {
                4: { keyCount: 4, lnBodyStyle: 1 },
                7: { keyCount: 7, lnBodyStyle: 99 },
            },
        });
        expect(parsed?.keymodes[4].lnBodyStyle).toBe(1);
        expect(parsed?.keymodes[7].lnBodyStyle).toBeUndefined();

        const updated = setSkinKeymodeLnBodyStyle(parsed!, 7, 2);
        expect(updated.keymodes[7].lnBodyStyle).toBe(2);
    });

    it("keeps valid skin.ini values and loads skins saved without them", () => {
        const parsed = parseHiroSkin({
            id: "ini-test",
            kind: "imported",
            keymodes: {
                4: { columnWidths: [63, 63, 63, 63], judgementLine: false },
                5: { columnWidths: [63, 63], judgementLine: 0 },
                6: { columnWidths: [1, 2, 3, 4, 5, "6"] },
                7: { keyCount: 7, lnBodyStyle: 1 },
            },
        })!;
        expect(parsed.keymodes[4]).toEqual({
            keyCount: 4,
            columnWidths: [63, 63, 63, 63],
            judgementLine: false,
        });
        expect(parsed.keymodes[5]).toEqual({ keyCount: 5 });
        expect(parsed.keymodes[6]).toEqual({ keyCount: 6 });
        expect(parsed.keymodes[7]).toEqual({ keyCount: 7, lnBodyStyle: 1 });
        expect(parseHiroSkin(JSON.parse(JSON.stringify(parsed)))).toEqual(
            parsed,
        );

        // Clearing the last image of a keymode does not lose them
        const withImage = setSkinLaneSprite(parsed, 4, 0, "note", "assets/a.png");
        const cleared = setSkinLaneSprite(withImage, 4, 0, "note", undefined);
        expect(cleared.keymodes[4]).toEqual(parsed.keymodes[4]);
    });

    it("adds skin.ini values only to the keymodes the skin has", () => {
        const skin = parseHiroSkin({
            id: "old-import",
            kind: "imported",
            keymodes: { 4: { lnBodyStyle: 1 }, 7: { lnBodyStyle: 2 } },
        })!;
        const layouts = parseSkinIniLayouts({
            4: { columnWidths: [70, 70, 70, 70], judgementLine: false },
            5: { judgementLine: true },
            7: { columnWidths: [70] },
            99: { judgementLine: true },
        });
        expect(Object.keys(layouts)).toEqual(["4", "5"]);
        const updated = applySkinIniLayouts(skin, layouts);
        expect(updated.keymodes).toEqual({
            4: {
                keyCount: 4,
                lnBodyStyle: 1,
                columnWidths: [70, 70, 70, 70],
                judgementLine: false,
            },
            7: { keyCount: 7, lnBodyStyle: 2 },
        });
        expect(skin.keymodes[4].columnWidths).toBeUndefined();
    });

    it("shows the judgement line unless the skin or the user hides it", () => {
        const skin = parseHiroSkin({
            id: "line-test",
            kind: "imported",
            keymodes: { 4: { judgementLine: false }, 7: {} },
        })!;
        expect(judgementLineVisible("skin", skin, 4)).toBe(false);
        expect(judgementLineVisible("skin", skin, 7)).toBe(true);
        expect(judgementLineVisible("skin", BUILTIN_SKINS[0], 4)).toBe(true);
        expect(judgementLineVisible("show", skin, 4)).toBe(true);
        expect(judgementLineVisible("hide", skin, 7)).toBe(false);
    });

    it("keeps valid key lights and loads skins saved without them", () => {
        const light = {
            frames: ["assets/l0.png", "assets/l1.png"],
            fps: 24,
            colors: ["#ff000080", "#ffffffff", "#ffffffff", "#ffffffff"],
            offset: 11,
            pixelRatio: 2,
        };
        const parsed = parseHiroSkin({
            id: "light-test",
            kind: "imported",
            keymodes: {
                4: { stageLight: light },
                5: { stageLight: { frames: [] } },
                6: { stageLight: { frames: ["../secret.png"] } },
                7: {
                    stageLight: {
                        frames: ["assets/l0.png"],
                        fps: 0,
                        colors: ["#ffffffff"],
                        offset: "11",
                        pixelRatio: 3,
                    },
                },
                8: {},
            },
        })!;
        expect(parsed.keymodes[4]).toEqual({ keyCount: 4, stageLight: light });
        expect(parsed.keymodes[5].stageLight).toEqual({ frames: [] });
        expect(parsed.keymodes[6]).toEqual({ keyCount: 6 });
        expect(parsed.keymodes[7].stageLight).toEqual({
            frames: ["assets/l0.png"],
        });
        expect(parsed.keymodes[8]).toEqual({ keyCount: 8 });
        expect(parseHiroSkin(JSON.parse(JSON.stringify(parsed)))).toEqual(
            parsed,
        );
        expect(collectSkinAssetPaths(parsed).sort()).toEqual([
            "assets/l0.png",
            "assets/l1.png",
        ]);
    });

    it("sets and resets the key light of a keymode", () => {
        const base = createCustomNativeSkin("Light", new Set());
        const none = setSkinStageLight(base, 4, { frames: [] });
        expect(none.keymodes[4].stageLight).toEqual({ frames: [] });

        // Clearing the last image of the keymode does not lose it
        const withImage = setSkinLaneSprite(none, 4, 0, "note", "assets/a.png");
        const cleared = setSkinLaneSprite(withImage, 4, 0, "note", undefined);
        expect(cleared.keymodes[4].stageLight).toEqual({ frames: [] });

        const reset = setSkinStageLight(withImage, 4, undefined);
        expect(reset.keymodes[4].stageLight).toBeUndefined();
        expect(reset.keymodes[4].sprites).toEqual(
            withImage.keymodes[4].sprites,
        );
    });

    it("plays the images of an animated key light in a loop", () => {
        const light = { frames: ["a", "b", "c"], fps: 10 };
        expect(
            [0, 99, 100, 250, 300].map((ms) => stageLightFrame(light, ms)),
        ).toEqual(["a", "a", "b", "c", "a"]);
        expect(stageLightFrame({ frames: ["a"] }, 9999)).toBe("a");
        expect(stageLightFrame({ frames: [] }, 0)).toBeUndefined();
    });

    it("sizes key lights like osu!, or by their proportions when picked by hand", () => {
        const osu = {
            keyCount: 4,
            columnWidths: [50, 50, 50, 50],
            stageLight: { frames: ["a"], offset: 10, pixelRatio: 2 as const },
        };
        // 100 px column of 50 units: 2 px per unit
        const box = stageLightBox(osu, 0, 60, 640, 100);
        expect(box.height).toBeCloseTo(400);
        expect(box.offset).toBeCloseTo(20);

        const picked = { keyCount: 4, stageLight: { frames: ["a"] } };
        expect(stageLightBox(picked, 0, 50, 200, 100)).toEqual({
            height: 400,
            offset: 0,
        });
    });

    it("downscales only the axis that exceeds the GPU texture limit", () => {
        expect(fitSpriteDrawSize(128, 16384, MAX_SKIN_SPRITE_DIM)).toBeNull();
        expect(fitSpriteDrawSize(128, 64, MAX_SKIN_SPRITE_DIM)).toBeNull();

        // Tall LN body keeps its full width
        expect(fitSpriteDrawSize(128, 40000, MAX_SKIN_SPRITE_DIM)).toEqual({
            width: 128,
            height: 16384,
        });
        expect(fitSpriteDrawSize(20000, 100, 8192)).toEqual({
            width: 8192,
            height: 100,
        });
        expect(fitSpriteDrawSize(30000, 20000, 16384)).toEqual({
            width: 16384,
            height: 16384,
        });

        for (const bad of [
            [0, 100, 16384],
            [100, -1, 16384],
            [100, 100, 0],
            [Number.NaN, 100, 16384],
        ] as const) {
            expect(fitSpriteDrawSize(bad[0], bad[1], bad[2])).toBeNull();
        }
    });
});
