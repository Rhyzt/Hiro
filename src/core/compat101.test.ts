// What Hiro 1.0.1 saved still loads after updating. The fixtures were
// written by the 1.0.1 code itself (serializeSettings and
// serializeMapDataFile of tag v1.0.1, with a few settings changed from their
// defaults): never edit them by hand.

import { describe, expect, it } from "vitest";
import mapData101 from "./__fixtures__/v1.0.1/mapData.json?raw";
import settings101 from "./__fixtures__/v1.0.1/settings.json?raw";
import { resolveShortcuts } from "./keybinds";
import { parseMapDataFile, serializeMapDataFile } from "./mapData";
import { DEFAULT_SETTINGS, parseSettings, serializeSettings } from "./settings";
import { defaultSnapKeybinds } from "./snapKeybinds";
import { defaultUiLayout } from "./uiLayout";

describe("settings saved by Hiro 1.0.1", () => {
    const parsed = parseSettings(settings101);

    it("keeps what the mapper had set", () => {
        expect(parsed.musicVolume).toBe(0.42);
        expect(parsed.clickVolume).toBe(0.8);
        expect(parsed.customSnaps).toEqual([5, 7]);
        expect(parsed.laneKeybinds[4]).toEqual(["KeyA", "KeyS", "KeyK", "KeyL"]);
        expect(parsed.shortcuts.rateUp).toEqual({ code: "KeyP", shift: true });
    });

    it("gives the settings added since their defaults", () => {
        expect(parsed.collabJoinPolicy).toBe(DEFAULT_SETTINGS.collabJoinPolicy);
        expect(parsed.collabAutoDownloadFiles).toBe(
            DEFAULT_SETTINGS.collabAutoDownloadFiles,
        );
        expect(parsed.discordShowCollabUsers).toBe(false);
        expect(parsed.collabChatPopups).toBe(true);
        expect(parsed.collabChatSound).toBe(true);
        expect(parsed.collabChatSoundVolume).toBe(
            DEFAULT_SETTINGS.collabChatSoundVolume,
        );
        expect(parsed.disabledShortcuts).toEqual([]);
        expect(parsed.snapKeybinds).toEqual(defaultSnapKeybinds());
        expect(parsed.coarseSnapOpacity).toBe(1);
        expect(parsed.defaultHitsoundLineVolume).toBe(
            DEFAULT_SETTINGS.defaultHitsoundLineVolume,
        );
    });

    it("keeps Shift+P on rate up and pauses the playtest with Shift+Space", () => {
        const active = resolveShortcuts(parsed.shortcuts);
        expect(active.rateUp).toEqual({ code: "KeyP", shift: true });
        expect(active.playtestPause).toEqual({ code: "Space", shift: true });
    });

    it("has every panel of this version in the layout", () => {
        const ids = (layout: ReturnType<typeof defaultUiLayout>) =>
            new Set(layout.blocks.map((b) => b.id));
        const have = ids(parsed.uiLayout);
        for (const id of ids(defaultUiLayout())) expect(have.has(id)).toBe(true);
        const stripped = new Set(
            [...parsed.uiLayout.strips.left, ...parsed.uiLayout.strips.right]
                .filter((item) => item.kind === "block")
                .map((item) => (item as { id: string }).id),
        );
        for (const id of ids(defaultUiLayout())) {
            expect(stripped.has(id)).toBe(true);
        }
    });

    it("keeps every panel floating, also the ones added since", () => {
        expect(
            parsed.uiLayout.blocks.every((b) => b.placement === "floating"),
        ).toBe(true);
        const saved = JSON.parse(settings101).uiLayout;
        const savedIds = saved.blocks.map((b: { id: string }) => b.id);
        expect(savedIds).not.toContain("history");
        for (const block of saved.blocks) {
            expect(parsed.uiLayout.blocks).toContainEqual(block);
        }
        expect(parsed.uiLayout.zones).toEqual(saved.zones);
    });

    it("saves and loads again unchanged", () => {
        const again = parseSettings(serializeSettings(parsed));
        expect(again).toEqual(parsed);
    });
});

describe("map data saved by Hiro 1.0.1", () => {
    it("keeps sections and offsets, and starts the usage totals empty", () => {
        const parsed = parseMapDataFile(mapData101);
        expect(parsed).not.toBeNull();
        const key = "c:/maps/song/song [hard].osu";
        expect(parsed!.audioOffsets[key]).toBe(12);
        expect(parsed!.sections[key]).toEqual([
            {
                id: "sec-1",
                name: "Intro",
                start: 0,
                end: 5000,
                locked: true,
                color: "#ffd166",
            },
        ]);
        expect(parsed!.usage).toEqual({ appMs: 0, editingMs: 0 });
        expect(parseMapDataFile(serializeMapDataFile(parsed!))).toEqual(parsed);
    });
});
