import { describe, expect, it } from "vitest";
import {
    buildPaletteCommands,
    type PaletteCommandActions,
} from "../app/buildPaletteCommands";
import type { PaletteCommand } from "./commandPalette";
import { resolveShortcuts } from "./keybinds";
import {
    EDITOR_MENUS,
    MENU_COMMAND_PALETTE_ID,
    MENU_OPEN_IMPORT_ID,
    resolveMenuItems,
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
        ]);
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
                cmd("layout.preset.a", { badge: "✓" }),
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
        expect(entries[1]).toMatchObject({ badge: "✓" });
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
        actions,
    });
    return new Set(commands.map((c) => c.id));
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
