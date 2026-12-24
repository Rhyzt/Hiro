import type { PaletteCommand } from "./commandPalette";

// Editor menu bar. Every item points to a Command Palette command id, so the
// menus reuse the palette's labels, shortcuts, enabled state and actions.

// `prefix` expands to every available command whose id starts with it
// (dynamic lists such as the saved layout presets)
export type MenuItemDef =
    | { id: string; label?: string }
    | { prefix: string }
    | "sep";

export interface MenuDef {
    id: string;
    label: string;
    items: readonly MenuItemDef[];
}

export type ResolvedMenuEntry =
    | {
          kind: "item";
          id: string;
          label: string;
          shortcut?: string;
          badge?: string;
          checked?: boolean;
          selected?: boolean;
          disabled: boolean;
          disabledReason?: string;
          run: () => void;
      }
    | { kind: "sep" };

// Menu-only command id (not listed in the palette itself)
export const MENU_COMMAND_PALETTE_ID = "app.command-palette";
export const MENU_OPEN_IMPORT_ID = "file.open-import";
// Palette command ids of saved layout presets are this prefix + preset id
export const LAYOUT_PRESET_ID_PREFIX = "layout.preset.";

export const EDITOR_MENUS: readonly MenuDef[] = [
    {
        id: "file",
        label: "File",
        items: [
            { id: "file.new-chart", label: "New chart…" },
            { id: "file.new-diff", label: "New difficulty…" },
            { id: MENU_OPEN_IMPORT_ID, label: "Open / Import…" },
            "sep",
            { id: "file.save", label: "Save" },
            { id: "file.save-exit", label: "Save & Exit" },
            { id: "file.close", label: "Close map" },
            "sep",
            { id: "file.export", label: "Export…" },
            { id: "file.copy-to-library", label: "Copy to library…" },
            // "Convert to .qua…" / "Convert to .osu…"
            { id: "file.convert-format" },
            { id: "file.open-folder", label: "Open map folder" },
            { id: "file.version-history", label: "Version history…" },
            "sep",
            { id: "nav.home", label: "Home" },
            { id: "nav.library", label: "Library Explorer" },
        ],
    },
    {
        id: "edit",
        label: "Edit",
        items: [
            { id: "edit.undo", label: "Undo" },
            { id: "edit.redo", label: "Redo" },
            "sep",
            { id: "edit.cut", label: "Cut" },
            { id: "edit.copy", label: "Copy" },
            { id: "edit.paste", label: "Paste" },
            { id: "edit.delete", label: "Delete" },
            "sep",
            { id: "edit.select-all", label: "Select all" },
            { id: "edit.select-range", label: "Range select" },
            { id: "edit.deselect", label: "Clear selection" },
            { id: "edit.copy-timestamp", label: "Copy timestamp" },
            "sep",
            { id: "patterns.mirror", label: "Mirror" },
            { id: "edit.nudge-up", label: "Move up 1 snap" },
            { id: "edit.nudge-down", label: "Move down 1 snap" },
            { id: "edit.toggle-hold-type", label: "Toggle LN / Roll" },
            { id: "edit.toggle-fake", label: "Toggle Fake" },
        ],
    },
    {
        id: "view",
        label: "View",
        items: [
            { id: "view.inspector", label: "Dock panels" },
            { id: "view.plugins-drawer", label: "Plugins panel" },
            "sep",
            { id: "view.hide-notes", label: "Show notes" },
            { id: "view.hide-playfield", label: "Show playfield" },
            { id: "view.minimap-editor", label: "Editor minimap" },
            { id: "view.minimap-reference", label: "Reference minimap" },
            { id: "view.zoom-in", label: "Zoom in" },
            { id: "view.zoom-out", label: "Zoom out" },
            { id: "view.timing-lines", label: "Timing lines" },
            { id: "view.rate-scroll", label: "Keep scroll speed at any rate" },
            { id: "view.upscroll", label: "Upscroll" },
            { id: "view.video", label: "Background video" },
            "sep",
            { id: "view.audio-off", label: "Audio visual: Off" },
            { id: "view.audio-waveform", label: "Audio visual: Waveform" },
            {
                id: "view.audio-spectrogram",
                label: "Audio visual: Spectrogram",
            },
            "sep",
            { id: "view.fps", label: "FPS counter" },
            "sep",
            { id: "view.swap-panes", label: "Swap panes" },
        ],
    },
    {
        id: "playback",
        label: "Playback",
        items: [
            { id: "play.toggle" },
            { id: "play.playtest-cursor", label: "Playtest from cursor" },
            { id: "play.playtest-start", label: "Playtest from start" },
            "sep",
            { id: "nav.bookmark-toggle", label: "Toggle bookmark" },
            { id: "nav.bookmark-prev", label: "Previous bookmark" },
            { id: "nav.bookmark-next", label: "Next bookmark" },
            { id: "nav.start", label: "Jump to start" },
            { id: "nav.end", label: "Jump to end" },
            { id: "nav.timing-prev", label: "Previous timing point" },
            { id: "nav.timing-next", label: "Next timing point" },
            { id: "nav.step-forward", label: "Step forward 1 snap" },
            { id: "nav.step-backward", label: "Step backward 1 snap" },
            "sep",
            { id: "audio.metronome", label: "Metronome" },
            { id: "audio.clicks", label: "Note hitsounds" },
            { id: "audio.map-hitsounds", label: "Map hitsounds" },
            { id: "audio.pitch", label: "Keep pitch" },
            { id: "audio.rate-up", label: "Increase rate" },
            { id: "audio.rate-down", label: "Decrease rate" },
            { id: "audio.rate-reset", label: "Reset rate to 1.00x" },
            "sep",
            { id: "audio.mute-master", label: "Mute all audio" },
            { id: "audio.mute-music", label: "Mute music" },
            { id: "audio.volume", label: "Volume mixer" },
        ],
    },
    {
        id: "tools",
        label: "Tools",
        items: [
            { id: MENU_COMMAND_PALETTE_ID, label: "Command Palette…" },
            "sep",
            { id: "file.create-rates", label: "Create rates…" },
            "sep",
            { id: "ref.toggle", label: "Reference map" },
            { id: "ref.picker", label: "Change reference chart…" },
            { id: "ref.sync", label: "Reference sync" },
            { id: "ref.align", label: "Align reference red line" },
            "sep",
            { id: "view.plugins-drawer", label: "Plugins panel" },
            { id: "plugins.manage", label: "Manage plugins…" },
        ],
    },
    {
        id: "settings",
        label: "Settings",
        items: [
            { id: "app.options", label: "Options…" },
            { id: "app.keybinds", label: "Keybinds…" },
            { id: "app.skins", label: "Skins…" },
            "sep",
            { id: "layout.customize", label: "Customize layout" },
            { id: "layout.reset", label: "Reset layout" },
            { id: "layout.presets", label: "Layout presets…" },
            { prefix: LAYOUT_PRESET_ID_PREFIX },
        ],
    },
    {
        id: "help",
        label: "Help",
        items: [
            { id: "app.whats-new", label: "What's new…" },
            { id: "app.check-updates", label: "Check for updates…" },
            { id: "app.feedback", label: "Report a bug / Suggest a feature…" },
        ],
    },
];

// Maps menu definitions to available commands; skips missing commands and
// collapses leading, trailing and repeated separators.
export function resolveMenuItems(
    items: readonly MenuItemDef[],
    commands: readonly PaletteCommand[],
): ResolvedMenuEntry[] {
    const byId = new Map<string, PaletteCommand>();
    for (const cmd of commands) {
        if (!byId.has(cmd.id)) byId.set(cmd.id, cmd);
    }

    const toEntry = (cmd: PaletteCommand, label?: string): ResolvedMenuEntry => ({
        kind: "item",
        id: cmd.id,
        label: label ?? cmd.title,
        shortcut: cmd.shortcut,
        badge: cmd.badge,
        checked: cmd.checked,
        selected: cmd.selected,
        disabled: Boolean(cmd.disabled),
        disabledReason: cmd.disabled ? cmd.disabledReason : undefined,
        run: cmd.run,
    });

    const out: ResolvedMenuEntry[] = [];
    for (const item of items) {
        if (item === "sep") {
            if (out.length > 0 && out[out.length - 1].kind !== "sep") {
                out.push({ kind: "sep" });
            }
            continue;
        }
        if ("prefix" in item) {
            for (const cmd of byId.values()) {
                if (cmd.id.startsWith(item.prefix)) out.push(toEntry(cmd));
            }
            continue;
        }
        const cmd = byId.get(item.id);
        if (!cmd) continue;
        out.push(toEntry(cmd, item.label));
    }
    while (out.length > 0 && out[out.length - 1].kind === "sep") out.pop();
    return out;
}

// Menu that ← / → goes to; wraps around at both ends.
export function stepMenu(
    menus: readonly MenuDef[],
    currentId: string,
    direction: -1 | 1,
): string {
    const idx = menus.findIndex((m) => m.id === currentId);
    return menus[(idx + direction + menus.length) % menus.length].id;
}

export type MenuItemKey = "ArrowUp" | "ArrowDown" | "Home" | "End";

export function isMenuItemKey(key: string): key is MenuItemKey {
    return (
        key === "ArrowUp" ||
        key === "ArrowDown" ||
        key === "Home" ||
        key === "End"
    );
}

// Item a key goes to from the focused one (null: none yet). Wraps around at
// both ends, and skips separators and disabled items.
export function stepMenuItem(
    entries: readonly ResolvedMenuEntry[],
    currentId: string | null,
    key: MenuItemKey,
): string | null {
    const ids: string[] = [];
    for (const entry of entries) {
        if (entry.kind === "item" && !entry.disabled) ids.push(entry.id);
    }
    if (ids.length === 0) return null;
    const last = ids.length - 1;
    const idx = currentId === null ? -1 : ids.indexOf(currentId);
    if (key === "Home") return ids[0];
    if (key === "End") return ids[last];
    if (key === "ArrowDown") return ids[idx === last ? 0 : idx + 1];
    return ids[idx <= 0 ? last : idx - 1];
}
