import { describe, expect, it } from "vitest";
import {
    buildPaletteCommands,
    type BuildPaletteCommandsContext,
    type PaletteCommandActions,
} from "../app/buildPaletteCommands";
import { filterPaletteCommands, type PaletteCommand } from "./commandPalette";
import {
    resolveShortcuts,
    SHORTCUT_ACTIONS,
    type ShortcutAction,
    type ShortcutCombo,
} from "./keybinds";
import {
    EDITOR_MENUS,
    MENU_COMMAND_PALETTE_ID,
    MENU_OPEN_IMPORT_ID,
    resolveMenuItems,
    stepMenu,
    stepMenuItem,
} from "./menuBar";
import type { Chart, ChartFormat } from "./model";
import { createReferenceSyncState } from "./reference";
import { DEFAULT_SETTINGS } from "./settings";

function cmd(id: string, extra: Partial<PaletteCommand> = {}): PaletteCommand {
    return {
        id,
        title: `Title ${id}`,
        category: "File",
        run: () => {},
        ...extra,
    };
}

describe("EDITOR_MENUS", () => {
    it("exposes the full menu bar in order", () => {
        expect(EDITOR_MENUS.map((m) => m.label)).toEqual([
            "File",
            "Edit",
            "View",
            "Playback",
            "Tools",
            "Settings",
            "Help",
        ]);
    });

    function idsOf(menuId: string): string[] {
        const menu = EDITOR_MENUS.find((m) => m.id === menuId);
        return (menu?.items ?? []).map((item) =>
            item === "sep" ? "sep" : "prefix" in item ? item.prefix : item.id,
        );
    }

    it("keeps layout in Settings, reference and rates in Tools", () => {
        expect(idsOf("settings")).toEqual([
            "app.options",
            "app.keybinds",
            "app.skins",
            "sep",
            "layout.customize",
            "layout.reset",
            "layout.presets",
            "layout.preset.",
        ]);
        expect(idsOf("help")).toEqual([
            "app.whats-new",
            "app.check-updates",
            "app.feedback",
        ]);
        for (const id of [
            "file.create-rates",
            "ref.toggle",
            "ref.picker",
            "ref.sync",
            "ref.align",
        ]) {
            expect(idsOf("tools")).toContain(id);
            expect(idsOf("file")).not.toContain(id);
            expect(idsOf("playback")).not.toContain(id);
        }
        expect(idsOf("view")).toContain("view.swap-panes");
        expect(idsOf("view").some((id) => id.startsWith("layout."))).toBe(false);
    });
});

describe("menu keyboard navigation", () => {
    const entries = resolveMenuItems(
        [{ id: "off" }, { id: "a" }, "sep", { id: "b" }, { id: "off2" }, { id: "c" }],
        [
            cmd("off", { disabled: true }),
            cmd("a"),
            cmd("b"),
            cmd("off2", { disabled: true }),
            cmd("c"),
        ],
    );

    it("goes through the items, skipping separators and disabled ones", () => {
        expect(stepMenuItem(entries, null, "ArrowDown")).toBe("a");
        expect(stepMenuItem(entries, "a", "ArrowDown")).toBe("b");
        expect(stepMenuItem(entries, "b", "ArrowDown")).toBe("c");
        expect(stepMenuItem(entries, "c", "ArrowUp")).toBe("b");
        expect(stepMenuItem(entries, null, "ArrowUp")).toBe("c");
    });

    it("wraps around and jumps to the ends", () => {
        expect(stepMenuItem(entries, "c", "ArrowDown")).toBe("a");
        expect(stepMenuItem(entries, "a", "ArrowUp")).toBe("c");
        expect(stepMenuItem(entries, "b", "Home")).toBe("a");
        expect(stepMenuItem(entries, "b", "End")).toBe("c");
    });

    it("has nowhere to go without enabled items", () => {
        expect(stepMenuItem([], null, "ArrowDown")).toBeNull();
        expect(stepMenuItem(entries.slice(0, 1), null, "Home")).toBeNull();
    });

    it("changes menu to both sides, wrapping around", () => {
        expect(stepMenu(EDITOR_MENUS, "file", 1)).toBe("edit");
        expect(stepMenu(EDITOR_MENUS, "edit", -1)).toBe("file");
        expect(stepMenu(EDITOR_MENUS, "file", -1)).toBe("help");
        expect(stepMenu(EDITOR_MENUS, "help", 1)).toBe("file");
    });
});

describe("resolveMenuItems", () => {
    it("uses menu labels and keeps palette shortcut, badge and state", () => {
        const run = () => {};
        const entries = resolveMenuItems(
            [{ id: "file.save", label: "Save" }],
            [
                cmd("file.save", {
                    shortcut: "Ctrl+S",
                    badge: "ON",
                    disabled: true,
                    disabledReason: "No unsaved changes",
                    run,
                }),
            ],
        );
        expect(entries).toEqual([
            {
                kind: "item",
                id: "file.save",
                label: "Save",
                shortcut: "Ctrl+S",
                badge: "ON",
                disabled: true,
                disabledReason: "No unsaved changes",
                run,
            },
        ]);
    });

    it("falls back to the palette title when no label is given", () => {
        const [entry] = resolveMenuItems(
            [{ id: "play.toggle" }],
            [cmd("play.toggle", { title: "Pause Playback" })],
        );
        expect(entry).toMatchObject({ kind: "item", label: "Pause Playback" });
    });

    it("skips missing commands and collapses separators", () => {
        const entries = resolveMenuItems(
            [
                "sep",
                { id: "a" },
                "sep",
                { id: "missing" },
                "sep",
                { id: "b" },
                "sep",
                { id: "also-missing" },
            ],
            [cmd("a"), cmd("b")],
        );
        expect(entries.map((e) => e.kind)).toEqual(["item", "sep", "item"]);
    });

    it("expands a prefix item into every matching command", () => {
        const entries = resolveMenuItems(
            [
                { id: "layout.presets" },
                { prefix: "layout.preset." },
                { id: "other" },
            ],
            [
                cmd("layout.presets"),
                cmd("layout.preset.a", { selected: true }),
                cmd("layout.preset.b"),
                cmd("other"),
            ],
        );
        expect(entries.map((e) => (e.kind === "item" ? e.id : "sep"))).toEqual([
            "layout.presets",
            "layout.preset.a",
            "layout.preset.b",
            "other",
        ]);
        expect(entries[1]).toMatchObject({ selected: true });
        expect(
            resolveMenuItems([{ prefix: "layout.preset." }], [cmd("x")]),
        ).toEqual([]);
    });

    it("returns nothing when no command is available", () => {
        expect(resolveMenuItems(["sep", { id: "x" }, "sep"], [])).toEqual([]);
    });
});

// Every editor command a menu can show, with every optional command enabled
function editorCommandIds(format: ChartFormat): Set<string> {
    return new Set(editorCommands(format).map((c) => c.id));
}

function editorCommands(
    format: ChartFormat,
    overrides: Partial<BuildPaletteCommandsContext> = {},
): PaletteCommand[] {
    const actions = new Proxy(
        {},
        { get: () => () => {} },
    ) as PaletteCommandActions;
    const chart: Chart = {
        keyCount: 4,
        metadata: {
            title: "T",
            artist: "A",
            mapper: "M",
            diffName: "D",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        backgroundFile: "bg.jpg",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: [],
    };
    const commands = buildPaletteCommands({
        view: "editor",
        shortcuts: resolveShortcuts(undefined),
        scanning: false,
        libraries: [],
        session: {
            libraryId: "lib",
            libraryName: "Lib",
            libraryKind: "osu-stable",
            format,
            readOnly: false,
            entryKey: "k",
            mapPath: `C:/Songs/Set/map.${format}`,
            backupDir: "C:/backups/set",
            known: { text: "" },
        },
        chart,
        dirty: true,
        settings: { ...DEFAULT_SETTINGS, playbackRate: 1.5 },
        playing: false,
        sideMode: "reference",
        refMap: null,
        refSync: createReferenceSyncState(),
        mode: "edit",
        allowedNoteTypes: ["rice", "ln", "roll", "mine", "lift"],
        keyboardMode: false,
        canUndo: true,
        canRedo: true,
        selectedCount: 1,
        canSwapColumns: true,
        notesHidden: false,
        playfieldHidden: false,
        hasClipboard: true,
        selectedHasHold: true,
        selectedHasRice: true,
        activeFormat: format,
        svPreview: false,
        sectionsCount: 1,
        inspectorOpen: true,
        pluginsOpen: false,
        pluginCatalog: [],
        customizingLayout: false,
        layoutPresets: [],
        activeLayoutPresetId: null,
        playtestAuto: false,
        playtestPaused: false,
        editorMinimapHidden: false,
        referenceMinimapHidden: false,
        fpsPositionCustom: false,
        actions,
        ...overrides,
    });
    return commands;
}

describe("EDITOR_MENUS ids", () => {
    it("point to commands the palette really builds", () => {
        const known = new Set([
            ...editorCommandIds("osu"),
            ...editorCommandIds("ssc"),
            // Injected by App next to the palette commands
            MENU_COMMAND_PALETTE_ID,
            MENU_OPEN_IMPORT_ID,
        ]);
        const missing: string[] = [];
        for (const menu of EDITOR_MENUS) {
            for (const item of menu.items) {
                if (item === "sep" || "prefix" in item) continue;
                if (!known.has(item.id)) missing.push(`${menu.id}: ${item.id}`);
            }
        }
        expect(missing).toEqual([]);
    });
});

describe("palette coverage of the keyboard shortcuts", () => {
    // Shortcuts that are no command of the palette, and why
    const WITHOUT_COMMAND: readonly ShortcutAction[] = [
        "commandPalette", // opens the palette itself
    ];

    it("has a command showing every shortcut", () => {
        // A key of its own for each action, to tell which ones are shown
        const shortcuts = Object.fromEntries(
            SHORTCUT_ACTIONS.map((action) => [action, { code: `<${action}>` }]),
        ) as Record<ShortcutAction, ShortcutCombo>;
        const shown = new Set(
            (["osu", "ssc"] as const)
                .flatMap((format) => [
                    ...editorCommands(format, { shortcuts }),
                    ...editorCommands(format, { shortcuts, sideMode: "playtest" }),
                    ...editorCommands(format, { shortcuts, view: "home" }),
                    ...editorCommands(format, { shortcuts, view: "library" }),
                ])
                .map((c) => c.shortcut),
        );
        const missing = SHORTCUT_ACTIONS.filter(
            (action) =>
                !shown.has(`<${action}>`) && !WITHOUT_COMMAND.includes(action),
        );
        expect(missing).toEqual([]);
    });
});

// Actions that record every call as [name, ...args]
function recordingActions(calls: unknown[][]): PaletteCommandActions {
    return new Proxy(
        {},
        {
            get:
                (_target, name) =>
                (...args: unknown[]) =>
                    calls.push([String(name), ...args]),
        },
    ) as PaletteCommandActions;
}

function byId(commands: PaletteCommand[], id: string): PaletteCommand {
    const found = commands.find((c) => c.id === id);
    if (!found) throw new Error(`Missing command ${id}`);
    return found;
}

describe("convert format command", () => {
    it("names the other format, and is not there in StepMania", () => {
        const id = "file.convert-format";
        expect(byId(editorCommands("osu"), id).title).toBe("Convert to .qua…");
        expect(byId(editorCommands("qua"), id).title).toBe("Convert to .osu…");
        expect(editorCommandIds("sm").has(id)).toBe(false);
        expect(editorCommandIds("ssc").has(id)).toBe(false);
    });
});

describe("palette commands for minimap, playback and settings", () => {
    it("toggles and resets the minimaps, showing their state", () => {
        const calls: unknown[][] = [];
        const commands = editorCommands("osu", {
            editorMinimapHidden: true,
            actions: recordingActions(calls),
        });
        const editor = byId(commands, "view.minimap-editor");
        expect(editor.checked).toBe(false);
        expect(editor.shortcut).toBe("Ctrl+M");
        expect(byId(commands, "view.minimap-reference").checked).toBe(true);
        editor.run();
        byId(commands, "view.minimap-reference").run();
        byId(commands, "view.reset-minimap").run();
        byId(commands, "view.reset-minimap-reference").run();
        expect(calls).toEqual([
            ["toggleMinimap", "editor"],
            ["toggleMinimap", "reference"],
            ["resetMinimap", "editor"],
            ["resetMinimap", "reference"],
        ]);
    });

    it("lists reference and playtest commands only with their pane open", () => {
        const alone = new Set(
            editorCommands("osu", { sideMode: "none" }).map((c) => c.id),
        );
        expect(alone.has("view.minimap-editor")).toBe(true);
        expect(alone.has("view.minimap-reference")).toBe(false);
        expect(alone.has("ref.sv")).toBe(false);
        expect(alone.has("play.playtest-sv")).toBe(false);

        const playtest = editorCommands("osu", { sideMode: "playtest" });
        const ids = new Set(playtest.map((c) => c.id));
        expect(ids.has("play.playtest-sv")).toBe(true);
        expect(ids.has("play.playtest-hitsounds")).toBe(true);
        expect(byId(playtest, "play.playtest-judgment.default").selected).toBe(
            true,
        );
        expect(byId(playtest, "play.playtest-judgment.mapOd").title).toBe(
            "Playtest Judgment: Map OD8",
        );
        // Without an OD, the map's own game windows
        for (const [format, label] of [
            ["qua", "Quaver"],
            ["sm", "Etterna J5"],
            ["ssc", "Etterna J5"],
        ] as const) {
            const commands = editorCommands(format, { sideMode: "playtest" });
            expect(byId(commands, "play.playtest-judgment.mapOd").title).toBe(
                `Playtest Judgment: ${label}`,
            );
        }
        expect(ids.has("ref.sv")).toBe(false);
    });

    it("steps snaps and playback rate through the app actions", () => {
        const calls: unknown[][] = [];
        const commands = editorCommands("osu", {
            actions: recordingActions(calls),
        });
        expect(byId(commands, "nav.step-forward").shortcut).toBe("↑");
        byId(commands, "nav.step-forward").run();
        byId(commands, "nav.step-backward").run();
        byId(commands, "audio.rate-up").run();
        byId(commands, "audio.rate-down").run();
        expect(byId(commands, "audio.rate-reset").shortcut).toBe("Ctrl+0");
        expect(calls).toEqual([
            ["stepSnap", 1],
            ["stepSnap", -1],
            ["stepPlaybackRate", 1],
            ["stepPlaybackRate", -1],
        ]);
    });

    it("toggles stored settings and reflects them in the state", () => {
        const calls: unknown[][] = [];
        const commands = editorCommands("osu", {
            sideMode: "playtest",
            settings: {
                ...DEFAULT_SETTINGS,
                masterMuted: true,
                discordPresenceEnabled: false,
            },
            actions: recordingActions(calls),
        });
        expect(byId(commands, "audio.mute-master").checked).toBe(true);
        expect(byId(commands, "audio.mute-music").checked).toBe(false);
        expect(byId(commands, "app.discord-details").disabled).toBe(true);
        for (const id of [
            "audio.mute-master",
            "audio.mute-music",
            "file.autosave",
            "edit.smart-paste",
            "app.discord",
            "play.playtest-sv",
            "play.playtest-hitsounds",
            "view.waveform-colors",
            "view.spectrogram-scale",
            "view.spectrogram-palette.viridis",
            "play.playtest-judgment.custom",
        ]) {
            byId(commands, id).run();
        }
        expect(calls).toEqual([
            ["setSetting", "masterMuted", false],
            ["setSetting", "musicMuted", true],
            ["setSetting", "autosaveEnabled", false],
            ["setSetting", "smartPasteAdapt", false],
            ["setSetting", "discordPresenceEnabled", true],
            ["setSetting", "playtestSvOn", false],
            ["setSetting", "playtestHitsoundsOn", false],
            ["setSetting", "waveformColorMode", "solid"],
            ["setSetting", "spectrogramScale", "linear"],
            ["setSetting", "spectrogramPalette", "viridis"],
            ["setSetting", "playtestJudgmentMode", "custom"],
        ]);
    });

    it("offers the mute and Discord toggles in Home, Library and the editor", () => {
        for (const view of ["home", "library", "editor"] as const) {
            const calls: unknown[][] = [];
            const commands = editorCommands("osu", {
                view,
                settings: { ...DEFAULT_SETTINGS, musicMuted: true },
                actions: recordingActions(calls),
            });
            expect(byId(commands, "audio.mute-music").checked).toBe(true);
            for (const id of [
                "audio.mute-master",
                "audio.mute-music",
                "app.discord",
                "app.discord-details",
            ]) {
                byId(commands, id).run();
            }
            expect(calls).toEqual([
                ["setSetting", "masterMuted", true],
                ["setSetting", "musicMuted", false],
                ["setSetting", "discordPresenceEnabled", false],
                ["setSetting", "discordShowMapDetails", false],
            ]);
        }
    });

    it("reaches what Home, the Library and a collab host can do", () => {
        const calls: unknown[][] = [];
        const actions = recordingActions(calls);
        const home = editorCommands("osu", { view: "home", session: null, actions });
        byId(home, "home.music").run();
        byId(home, "home.map-names.smart").run();
        byId(home, "app.whats-new").run();
        expect(byId(home, "home.map-names.set").selected).toBe(true);
        const library = editorCommands("osu", { view: "library", actions });
        byId(library, "lib.preview.map").run();
        byId(library, "view.fps").run();
        const host = editorCommands("osu", {
            collabRole: "host",
            collabRoomLocked: true,
            actions,
        });
        byId(host, "collab.chat").run();
        byId(host, "collab.copy-invite").run();
        byId(host, "collab.allow-new").run();
        expect(calls).toEqual([
            ["toggleHomeMusic"],
            ["setSetting", "homeMapNameMode", "smart"],
            ["openWhatsNew"],
            ["toggleLibraryPreview"],
            ["setSetting", "showFpsCounter", true],
            ["openCollabChat"],
            ["copyCollabInvite"],
            ["setCollabRoomLocked", false],
        ]);
        const guest = editorCommands("osu", { collabRole: "guest" });
        expect(byId(guest, "collab.copy-invite").disabled).toBe(true);
        expect(byId(guest, "collab.chat").disabled).toBe(false);
    });

    it("only offers to reset the FPS counter once it was moved", () => {
        expect(
            byId(editorCommands("osu"), "view.reset-fps-position").disabled,
        ).toBe(true);
        expect(
            byId(
                editorCommands("osu", { fpsPositionCustom: true }),
                "view.reset-fps-position",
            ).disabled,
        ).toBe(false);
    });
});

// Every command of every view, with each pane open
function allCommands(
    overrides: Partial<BuildPaletteCommandsContext> = {},
): PaletteCommand[] {
    return [
        ...editorCommands("osu", overrides),
        ...editorCommands("ssc", overrides),
        ...editorCommands("osu", { ...overrides, sideMode: "playtest" }),
        ...editorCommands("osu", { ...overrides, view: "home" }),
        ...editorCommands("osu", {
            ...overrides,
            view: "library",
            libraries: [
                { id: "lazer", kind: "osu-lazer" },
            ] as unknown as BuildPaletteCommandsContext["libraries"],
        }),
    ];
}

describe("on / off and option states", () => {
    it("never mixes both states, nor writes a state as text", () => {
        const wrong = allCommands().filter(
            (c) =>
                (c.checked !== undefined && c.selected !== undefined) ||
                /^(on|off|shown|hidden|open|closed|active|muted|✓)$/i.test(
                    c.badge ?? "",
                ),
        );
        expect(wrong.map((c) => c.id)).toEqual([]);
    });

    it("checks what is shown, and mute while it is muted", () => {
        const shown = editorCommands("osu");
        const hidden = editorCommands("osu", {
            notesHidden: true,
            playfieldHidden: true,
            settings: { ...DEFAULT_SETTINGS, masterMuted: true },
        });
        for (const [id, title] of [
            ["view.hide-notes", "Show Notes"],
            ["view.hide-playfield", "Show Playfield"],
        ]) {
            expect(byId(shown, id)).toMatchObject({ title, checked: true });
            expect(byId(hidden, id)).toMatchObject({ title, checked: false });
        }
        expect(byId(shown, "audio.mute-master").checked).toBe(false);
        expect(byId(hidden, "audio.mute-master").checked).toBe(true);
    });

    it("selects one option of each group", () => {
        const commands = editorCommands("osu", {
            mode: "ln",
            settings: { ...DEFAULT_SETTINGS, audioVisualMode: "spectrogram" },
            layoutPresets: [
                { id: "a", name: "A" },
                { id: "b", name: "B" },
            ],
            activeLayoutPresetId: "b",
        });
        const selected = (prefix: string) =>
            commands
                .filter((c) => c.id.startsWith(prefix) && c.selected)
                .map((c) => c.id);
        expect(selected("tool.")).toEqual(["tool.ln"]);
        expect(selected("view.audio-")).toEqual(["view.audio-spectrogram"]);
        expect(selected("layout.preset.")).toEqual(["layout.preset.b"]);
    });

    it("gives the menus the same state as the palette", () => {
        const [notes, off] = resolveMenuItems(
            [{ id: "view.hide-notes" }, { id: "view.audio-off" }],
            editorCommands("osu", {
                notesHidden: true,
                settings: { ...DEFAULT_SETTINGS, audioVisualMode: "off" },
            }),
        );
        expect(notes).toMatchObject({ checked: false, selected: undefined });
        expect(off).toMatchObject({ checked: undefined, selected: true });
    });
});

describe("commands found by their former titles", () => {
    // Titles up to 1.1.2 of the commands that were renamed
    const FORMER_TITLES: readonly (readonly [id: string, title: string])[] = [
        ["audio.mute-master", "Toggle Mute All Audio"],
        ["audio.mute-music", "Toggle Mute Music"],
        ["app.discord", "Toggle Discord Rich Presence"],
        ["app.discord-details", "Toggle Discord Map Details (Title & Difficulty)"],
        ["view.fps", "Toggle FPS Counter"],
        ["home.music", "Pause / Resume Home Music"],
        ["lib.preview.diff", "Toggle Library Audio Preview (Off / Diff)"],
        ["lib.lazer-links", "Toggle Hide osu!lazer Stable Links"],
        ["dev.collab-loopback", "Toggle Collab Test Mode (Loopback)"],
        ["collab.allow-new", "Collab: Toggle Allow New Mappers"],
        ["collab.auto-download", "Collab: Toggle Auto-download New Map Files"],
        ["collab.auto-accept", "Collab: Toggle Auto-accept Uploads from Guests"],
        ["ref.toggle", "Open Reference Map"],
        ["ref.toggle", "Close Reference Map"],
        ["ref.sync", "Toggle Reference Sync"],
        ["ref.sv", "Toggle Reference SV"],
        ["tool.keyboard", "Toggle Keyboard Placement Mode"],
        ["timing.sv-preview", "Toggle SV Preview"],
        ["view.upscroll", "Toggle Upscroll / Downscroll"],
        ["view.playtest-upscroll", "Toggle Playtest Upscroll / Downscroll"],
        ["view.timing-lines", "Toggle Timing Lines (Red / Green / Gimmicks)"],
        ["view.rate-scroll", "Toggle Scroll Speed Kept at Any Rate"],
        ["view.hide-notes", "Toggle Hide Notes (Inspect Audio)"],
        ["view.hide-playfield", "Toggle Hide Playfield (Clean BG / Video)"],
        ["view.minimap-editor", "Toggle Editor Minimap"],
        ["view.minimap-reference", "Toggle Reference Minimap"],
        ["view.video", "Toggle Background Video"],
        ["view.inspector", "Toggle Dock Panels"],
        ["view.plugins-drawer", "Toggle Plugins Panel"],
        ["view.fast-scroll", "Toggle Fast Scroll While Playing"],
        ["view.invert-scroll", "Toggle Invert Wheel Scroll"],
        ["play.playtest-auto", "Toggle Playtest Auto Play"],
        ["play.playtest-sv", "Toggle Playtest SV"],
        ["play.playtest-hitsounds", "Toggle Playtest Hitsounds"],
        ["audio.clicks", "Toggle Hitsound Clicks"],
        ["audio.map-hitsounds", "Toggle Map Custom Hitsounds"],
        ["audio.equal-chord-volume", "Toggle Same Volume for Chords"],
        ["audio.metronome", "Toggle Metronome (Beats)"],
        ["audio.pitch", "Toggle Keep Pitch (WSOLA)"],
        ["file.autosave", "Toggle Autosave"],
        ["edit.smart-paste", "Toggle Smart Paste Adaptation"],
        ["edit.rice-on-ln", "Toggle Rice on LN Bodies"],
        ["edit.free-ghost", "Toggle Free Placement Ghost"],
    ];

    it("has each word of the former title in the title or a keyword", () => {
        const commands = allCommands();
        const missing: string[] = [];
        for (const [id, title] of FORMER_TITLES) {
            const command = byId(commands, id);
            const text = [command.title, ...(command.keywords ?? [])]
                .join(" ")
                .toLowerCase();
            for (const word of title.toLowerCase().split(/[^a-z!-]+/)) {
                if (!text.includes(word)) missing.push(`${id}: ${word}`);
            }
        }
        expect(missing).toEqual([]);
    });

    it("lists them first for what people used to type", () => {
        const commands = editorCommands("osu");
        for (const [query, id] of [
            ["hide notes", "view.hide-notes"],
            ["hide playfield", "view.hide-playfield"],
            ["toggle metronome", "audio.metronome"],
            ["open reference", "ref.toggle"],
            ["downscroll", "view.upscroll"],
        ]) {
            expect(filterPaletteCommands(commands, query)[0].id).toBe(id);
        }
    });
});
