import { describe, expect, it } from "vitest";
import {
    audioOffsetForMap,
    DEFAULT_SETTINGS,
    MAX_AUDIO_OFFSET,
    MAX_CLICK_OFFSET,
    MAX_RATE,
    MIN_AUDIO_OFFSET,
    MIN_CLICK_OFFSET,
    DEFAULT_LIBRARY_AUDIO_OFFSETS,
    MIN_RATE,
    parseSettings,
    serializeSettings,
    defaultAudioOffsetForLibrary,
    normalizeMapAudioOffsetKey,
    parseMapAudioOffsetStore,
    resolveMapAudioOffset,
    serializeMapAudioOffsetStore,
    stepRateOnGrid,
    fillSkinIniColumnWidths,
    MAX_COLUMN_WIDTH,
    MIN_COLUMN_WIDTH,
    skinIniColumnWidth,
    type Settings,
} from "./settings";
import { parseHiroSkin } from "./skin";
import {
    addQuickAction,
    defaultUiLayout,
    dockBlock,
    newInstallUiLayout,
    setFieldAnchor,
} from "./uiLayout";

describe("settings", () => {
    it("falls back to defaults on null or invalid JSON", () => {
        expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
        expect(parseSettings("not json")).toEqual(DEFAULT_SETTINGS);
        expect(parseSettings("[]")).toEqual(DEFAULT_SETTINGS);
    });

    it("opens panels docked on new installs only", () => {
        expect(parseSettings(null).uiLayout).toEqual(newInstallUiLayout());
        // Settings from before layouts existed keep them floating
        expect(parseSettings("{}").uiLayout).toEqual(defaultUiLayout());
        const uiLayout = defaultUiLayout();
        const layoutPresets = [{ id: "a", name: "Mine", layout: uiLayout }];
        const saved = parseSettings(
            JSON.stringify({ uiLayout, layoutPresets }),
        );
        expect(saved.uiLayout).toEqual(uiLayout);
        expect(saved.layoutPresets).toEqual(layoutPresets);
    });

    it("never hands out the shared default objects on a fallback", () => {
        for (const raw of [null, "not json", "[]"]) {
            expect(parseSettings(raw).snapColors).not.toBe(
                DEFAULT_SETTINGS.snapColors,
            );
        }
        for (const raw of ["not json", "[]"]) {
            expect(parseSettings(raw).libraryAudioOffsets).not.toBe(
                DEFAULT_SETTINGS.libraryAudioOffsets,
            );
        }
    });

    it("keeps only primitive plugin params", () => {
        const parsed = parseSettings(
            JSON.stringify({
                pluginParams: {
                    a: {
                        n: 2,
                        s: "x",
                        b: false,
                        bad: { nested: 1 },
                        inf: null,
                    },
                    b: "not an object",
                    c: { onlyBad: [1] },
                },
            }),
        );
        expect(parsed.pluginParams).toEqual({ a: { n: 2, s: "x", b: false } });
    });

    it("round-trips valid settings", () => {
        const custom: Settings = {
            collabAutoDownloadFiles: false,
            collabAutoAcceptUploads: true,
            collabProfileName: "Andre",
            collabProfileAvatar: "data:image/jpeg;base64,AAAA",
            collabProfileColor: "#12ab9f",
            collabCursorLabel: "picture",
            collabJoinPolicy: "whitelistOnly",
            collabDefaultRole: "viewer",
            collabWhitelist: [{ uid: "abcd1234", name: "Ana" }],
            discordShowCollabUsers: true,
            collabChatPopups: false,
            collabChatSound: false,
            collabChatSoundVolume: 0.25,
            musicVolume: 0.45,
            clickVolume: 0.8,
            clicksOn: false,
            defaultHitsoundLineVolume: true,
            chordVolumes: { 7: [1, 1.5, 1, 1, 1] },
            customSnaps: [1.5, 5],
            smSnapBpmSkipPrompt: true,
            clickOffsetMs: -12,
            stableAudioOffsetMs: 24,
            upscroll: true,
            playtestUpscroll: false,
            playtestJudgementLine: "hide",
            playtestLeadInSec: 3.5,
            sectionLabelFontSize: 14,
            rateStep: 0.1,
            uiScale: 1.25,
            pxPerMs: 0.9,
            backgroundDim: 0.5,
            fieldOpacity: 0.5,
            librarySortBy: "bpm",
            audioDecoder: "rust",
            invertScroll: true,
            playbackRate: 0.75,
            referenceSvOn: true,
            referenceOpacity: 0.75,
            skinColumnWidths: { "hiro-default": { 4: 58, 7: 44 } },
            fastScrollOnPlay: false,
            fastScrollBeats: 2,
            showFpsCounter: true,
            editorSkinId: "hiro-circles",
            playtestSkinId: "my-osu-skin-hd",
            referenceSkinId: "hiro-mania-bars",
            preservePitch: true,
            autosaveEnabled: false,
            autosaveIntervalSec: 300,
            mapHitsoundsOn: false,
            playtestHitsoundsOn: false,
            equalChordVolume: true,
            metronomeOn: true,
            masterVolume: 0.75,
            showTimingLines: false,
            riceOnLn: true,
            freeGhost: true,
            rateIndependentScroll: true,
            densityColorMode: "type",
            snapColors: {
                measure: "#ffffff",
                default: "#444455",
                byDivisor: {
                    "1": "#aaaaaa",
                    "2": "#ff0000",
                    "4": "#0088ff",
                    "5": "#00ff88",
                },
            },
            coarseSnapOpacity: 0.35,
            snapKeybinds: [
                { divisor: 5.5, combo: { code: "KeyQ", alt: true } },
                { divisor: 24, combo: null },
            ],
            masterMuted: true,
            musicMuted: true,
            homeMusicEnabled: false,
            homeMusicPaused: false,
            homeMapNameMode: "smart",
            audioOutputDeviceId: "speakers-2",
            customDefaultHitsound: true,
            disabledPluginIds: ["user.sample-note-stats"],
            metronomeVolume: 0.35,
            waveformOn: false,
            audioVisualMode: "spectrogram",
            spectrogramOpacity: 0.65,
            spectrogramScale: "linear",
            spectrogramMinHz: 80,
            spectrogramMaxHz: 10000,
            spectrogramGainDb: 6,
            spectrogramRangeDb: 55,
            spectrogramPalette: "viridis",
            waveformOpacity: 0.7,
            playtestPxPerMs: 1.4,
            playtestSvOn: false,
            waveformGain: 2.5,
            smartPasteAdapt: false,
            videoEnabled: false,
            hideLazerStableLinks: false,
            libraryAutoPreviewDiff: false,
            playtestJudgmentMode: "custom",
            playtestCustomWindows: {
                max: 16,
                w300: 40,
                w200: 75,
                w100: 105,
                w50: 130,
                miss: 165,
            },
            libraryAudioOffsets: {
                ...DEFAULT_LIBRARY_AUDIO_OFFSETS,
                "osu-stable": 24,
                quaver: 20,
                stepmania: -10,
            },
            waveformThreshold: 0.15,
            laneKeybinds: { 4: ["KeyZ", "KeyX", "Period", "Slash"] },
            disabledShortcuts: ["toggleBookmark"],
            shortcuts: {
                save: { code: "KeyE", ctrl: true },
                mirror: null,
            },
            waveformColorMode: "solid",
            dockLayout: {
                visible: false,
                windows: [{ id: "timing", x: 112, y: 50, collapsed: true }],
                plugins: { open: true, x: 1200, y: 54, collapsed: false },
                pluginWindows: [
                    { id: "sv-normalizer", x: 600, y: 80, collapsed: false },
                ],
            },
            uiLayout: setFieldAnchor(
                addQuickAction(
                    dockBlock(defaultUiLayout(), "timing", "left"),
                    "right",
                    "audio.metronome",
                    "Metro",
                ),
                "editor",
                0.3,
            ),
            layoutPresets: [
                {
                    id: "preset-1",
                    name: "Docked",
                    layout: dockBlock(defaultUiLayout(), "setup", "right"),
                },
            ],
            activeLayoutPresetId: "preset-1",
            pluginParams: {
                "sv-normalizer": { mode: "average", keepKiai: true, bpm: 180 },
            },
            discordPresenceEnabled: false,
            discordShowMapDetails: false,
            checkUpdatesOnStartup: false,
            waveformPresets: [
                {
                    id: "wf-quiet-hats",
                    name: "Quiet Hats",
                    filter: { mode: "hpf", freqHz: 5000, q: 0.7 },
                    gain: 3.5,
                    threshold: 0.12,
                },
            ],
        };
        expect(parseSettings(serializeSettings(custom))).toEqual(custom);
    });

    it("enables Discord presence with map details by default", () => {
        const parsed = parseSettings(
            JSON.stringify({
                discordPresenceEnabled: "no", // wrong type -> fallback
            }),
        );
        expect(parsed.discordPresenceEnabled).toBe(true);
        expect(parsed.discordShowMapDetails).toBe(true);
    });

    it("starts the Home music paused when an older version had it off", () => {
        const paused = (raw: object) =>
            parseSettings(JSON.stringify(raw)).homeMusicPaused;
        expect(paused({})).toBe(false);
        expect(paused({ homeMusicEnabled: true })).toBe(false);
        expect(paused({ homeMusicEnabled: false })).toBe(true);
        // Once resumed, the old switch no longer matters
        expect(paused({ homeMusicEnabled: false, homeMusicPaused: false })).toBe(
            false,
        );
    });

    it("shows set titles on Home unless a known mode was saved", () => {
        const mode = (homeMapNameMode?: string) =>
            parseSettings(JSON.stringify({ homeMapNameMode })).homeMapNameMode;
        expect(mode()).toBe("set");
        expect(mode("difficulty")).toBe("difficulty");
        expect(mode("other")).toBe("set");
    });

    it("keeps chord hitsounds scaled by chord size by default", () => {
        expect(DEFAULT_SETTINGS.equalChordVolume).toBe(false);
        expect(parseSettings(JSON.stringify({})).equalChordVolume).toBe(false);
        expect(
            parseSettings(JSON.stringify({ equalChordVolume: true }))
                .equalChordVolume,
        ).toBe(true);
        // A wrong type falls back to the default
        expect(
            parseSettings(JSON.stringify({ equalChordVolume: "yes" }))
                .equalChordVolume,
        ).toBe(false);
    });

    it("clamps out-of-range numbers and fills missing fields", () => {
        const parsed = parseSettings(
            JSON.stringify({
                musicVolume: 5,
                clickVolume: -1,
                playbackRate: 99,
                clickOffsetMs: 1500,
                stableAudioOffsetMs: 1500,
                pxPerMs: 0.001,
                invertScroll: "yes", // wrong type -> fallback
            }),
        );
        expect(parsed.musicVolume).toBe(1);
        expect(parsed.clickVolume).toBe(0);
        expect(parsed.playbackRate).toBe(MAX_RATE);
        expect(parsed.clickOffsetMs).toBe(MAX_CLICK_OFFSET);
        expect(parsed.stableAudioOffsetMs).toBe(MAX_AUDIO_OFFSET);
        expect(parsed.pxPerMs).toBe(0.1);
        expect(parsed.invertScroll).toBe(false);

        const low = parseSettings(
            JSON.stringify({
                playbackRate: 0.01,
                clickOffsetMs: -1500,
                stableAudioOffsetMs: -1500,
            }),
        );
        expect(low.playbackRate).toBe(MIN_RATE);
        expect(low.clickOffsetMs).toBe(MIN_CLICK_OFFSET);
        expect(low.stableAudioOffsetMs).toBe(MIN_AUDIO_OFFSET);
    });

    it("defaults the audio decoder to Rust, keeps a saved choice and rejects unknown values", () => {
        expect(DEFAULT_SETTINGS.audioDecoder).toBe("rust");
        expect(parseSettings("{}").audioDecoder).toBe("rust");
        expect(
            parseSettings(JSON.stringify({ audioDecoder: "chromium" }))
                .audioDecoder,
        ).toBe("chromium");
        expect(
            parseSettings(JSON.stringify({ audioDecoder: "rust" }))
                .audioDecoder,
        ).toBe("rust");
        expect(
            parseSettings(JSON.stringify({ audioDecoder: "libmad" }))
                .audioDecoder,
        ).toBe("rust");
    });

    it("keeps only a valid collab color and cursor label", () => {
        const ok = parseSettings(
            JSON.stringify({
                collabProfileColor: "#AABBCC",
                collabCursorLabel: "picture",
            }),
        );
        expect(ok.collabProfileColor).toBe("#aabbcc");
        expect(ok.collabCursorLabel).toBe("picture");
        const bad = parseSettings(
            JSON.stringify({
                collabProfileColor: "red",
                collabCursorLabel: "avatar",
            }),
        );
        expect(bad.collabProfileColor).toBe("");
        expect(bad.collabCursorLabel).toBe("name");
    });

    it("keeps a valid join policy, default role and whitelist", () => {
        const parsed = parseSettings(
            JSON.stringify({
                collabJoinPolicy: "everyone",
                collabDefaultRole: "admin",
                collabWhitelist: [
                    { uid: "a1", name: "Ana" },
                    { uid: "a1", name: "Again" },
                    { uid: "", name: "Empty" },
                    "nope",
                    { uid: "b2" },
                ],
            }),
        );
        expect(parsed.collabJoinPolicy).toBe("ask");
        expect(parsed.collabDefaultRole).toBe("editor");
        expect(parsed.collabWhitelist).toEqual([
            { uid: "a1", name: "Ana" },
            { uid: "b2", name: "" },
        ]);
        expect(parsed.discordShowCollabUsers).toBe(false);
    });
});

describe("stepRateOnGrid", () => {
    it("snaps off-grid rates to the next 0.25x multiple", () => {
        expect(stepRateOnGrid(1.1, 1)).toBe(1.25);
        expect(stepRateOnGrid(1.1, -1)).toBe(1);
    });

    it("moves one full step when the rate is already on the grid", () => {
        expect(stepRateOnGrid(1, 1)).toBe(1.25);
        expect(stepRateOnGrid(1, -1)).toBe(0.75);
        expect(stepRateOnGrid(1.75, -1)).toBe(1.5);
    });

    it("clamps at the rate limits", () => {
        expect(stepRateOnGrid(0.25, -1)).toBe(MIN_RATE);
        expect(stepRateOnGrid(MIN_RATE, 1)).toBe(0.25);
        expect(stepRateOnGrid(MAX_RATE, 1)).toBe(MAX_RATE);
        expect(stepRateOnGrid(2.9, 1)).toBe(MAX_RATE);
    });

    it("uses a custom step", () => {
        expect(stepRateOnGrid(1, 1, 0.1)).toBe(1.1);
        expect(stepRateOnGrid(1.05, -1, 0.1)).toBe(1);
        expect(stepRateOnGrid(1, -1, 0.05)).toBe(0.95);
    });
});

describe("phase 1 settings", () => {
    it("defaults the new fields", () => {
        const parsed = parseSettings("{}");
        expect(parsed.rateStep).toBe(0.25);
        expect(parsed.sectionLabelFontSize).toBe(10);
        expect(parsed.playtestUpscroll).toBe(false);
    });

    it("clamps the rate step and the section label size", () => {
        const parsed = parseSettings(
            JSON.stringify({ rateStep: 5, sectionLabelFontSize: 2 }),
        );
        expect(parsed.rateStep).toBe(1);
        expect(parsed.sectionLabelFontSize).toBe(8);
        const low = parseSettings(
            JSON.stringify({ rateStep: 0, sectionLabelFontSize: 99 }),
        );
        expect(low.rateStep).toBe(0.01);
        expect(low.sectionLabelFontSize).toBe(20);
    });

    it("defaults the playtest lead-in to 2 s, keeps 0 and clamps it", () => {
        const leadIn = (playtestLeadInSec?: unknown) =>
            parseSettings(JSON.stringify({ playtestLeadInSec }))
                .playtestLeadInSec;
        expect(leadIn()).toBe(2);
        expect(leadIn("3")).toBe(2);
        expect(leadIn(0)).toBe(0);
        expect(leadIn(-1)).toBe(0);
        expect(leadIn(99)).toBe(10);
    });

    it("gives the playtest pause its new key once, when updating", () => {
        const shortcuts = {
            save: { code: "KeyP", shift: true },
            playtestPause: null,
        };
        const updated = parseSettings(JSON.stringify({ shortcuts }));
        expect(updated.shortcuts).toEqual({ save: shortcuts.save });
        // Unbound afterwards: it stays that way
        const unbound = serializeSettings({ ...updated, shortcuts });
        expect(parseSettings(unbound).shortcuts).toEqual(shortcuts);
    });

    it("takes the old shared upscroll for playtest until it is set", () => {
        expect(
            parseSettings(JSON.stringify({ upscroll: true })).playtestUpscroll,
        ).toBe(true);
        const split = parseSettings(
            JSON.stringify({ upscroll: true, playtestUpscroll: false }),
        );
        expect(split.upscroll).toBe(true);
        expect(split.playtestUpscroll).toBe(false);
    });
});

describe("skin.ini column widths and judgement line", () => {
    const skin = parseHiroSkin({
        id: "osu-skin",
        kind: "imported",
        keymodes: {
            1: { columnWidths: [100] },
            4: { columnWidths: [63, 63, 63, 63] },
            7: { columnWidths: [54, 54, 54, 54, 54, 54, 54] },
            8: { columnWidths: [45, 40, 40, 40, 40, 40, 40, 40] },
            9: {},
            10: { columnWidths: Array(10).fill(0) },
        },
    })!;

    it("converts osu! units to px within the column width limits", () => {
        expect(skinIniColumnWidth(skin, 4)).toBe(101);
        expect(skinIniColumnWidth(skin, 7)).toBe(86);
        // Average of the columns: the field keeps its total width
        expect(skinIniColumnWidth(skin, 8)).toBe(65);
        expect(skinIniColumnWidth(skin, 1)).toBe(MAX_COLUMN_WIDTH);
        expect(skinIniColumnWidth(skin, 10)).toBe(MIN_COLUMN_WIDTH);
        expect(skinIniColumnWidth(skin, 9)).toBeUndefined();
        expect(skinIniColumnWidth(skin, 5)).toBeUndefined();
    });

    it("never replaces a width the user already chose", () => {
        const before = { "osu-skin": { 4: 58 }, "hiro-default": { 7: 44 } };
        expect(fillSkinIniColumnWidths(before, [skin])).toEqual({
            "osu-skin": { 1: 120, 4: 58, 7: 86, 8: 65, 10: 16 },
            "hiro-default": { 7: 44 },
        });
        expect(before).toEqual({
            "osu-skin": { 4: 58 },
            "hiro-default": { 7: 44 },
        });
    });

    it("follows the skin until another judgement line mode is chosen", () => {
        const mode = (value: unknown) =>
            parseSettings(JSON.stringify({ playtestJudgementLine: value }))
                .playtestJudgementLine;
        expect(parseSettings("{}").playtestJudgementLine).toBe("skin");
        expect(mode("show")).toBe("show");
        expect(mode("hide")).toBe("hide");
        expect(mode(false)).toBe("skin");
    });
});

describe("audioOffsetForMap", () => {
    it("applies the stable audio offset to osu-stable maps regardless of file format", () => {
        expect(audioOffsetForMap("osu-stable", 26)).toBe(26);
        expect(audioOffsetForMap("quaver", 26)).toBe(0);
        expect(audioOffsetForMap(null, 26)).toBe(0);
    });
});

describe("library & per-map audio offsets", () => {
    it("migrates legacy stableAudioOffsetMs into libraryAudioOffsets", () => {
        const parsed = parseSettings(
            JSON.stringify({ stableAudioOffsetMs: 32 }),
        );
        expect(parsed.stableAudioOffsetMs).toBe(32);
        expect(parsed.libraryAudioOffsets["osu-stable"]).toBe(32);
        expect(parsed.libraryAudioOffsets.quaver).toBe(26);
        expect(parsed.libraryAudioOffsets.hiro).toBe(0);
    });

    it("prefers explicit per-map overrides (including 0ms) over library defaults", () => {
        const offsets = { "osu-stable": 26, quaver: 26, hiro: 0 };
        expect(defaultAudioOffsetForLibrary("osu-stable", offsets)).toBe(26);
        expect(resolveMapAudioOffset("osu-stable", offsets, null)).toBe(26);
        expect(resolveMapAudioOffset("osu-stable", offsets, 0)).toBe(0);
        expect(resolveMapAudioOffset("hiro", offsets, 35)).toBe(35);
    });

    it("normalizes and clamps persisted per-map audio offsets", () => {
        const key = normalizeMapAudioOffsetKey("C:\\Maps\\Song\\diff.osu");
        expect(key).toBe("c:/maps/song/diff.osu");

        const raw = serializeMapAudioOffsetStore({
            "C:\\Maps\\Song\\diff.osu": 5000,
            "maps/other.osu": -18,
        });
        const loaded = parseMapAudioOffsetStore(raw);
        expect(loaded["c:/maps/song/diff.osu"]).toBe(1000);
        expect(loaded["maps/other.osu"]).toBe(-18);
    });
});
