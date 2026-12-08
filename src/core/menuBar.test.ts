import { describe, expect, it } from "vitest";
import type { PaletteCommand } from "./commandPalette";
import { EDITOR_MENUS, resolveMenuItems } from "./menuBar";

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
