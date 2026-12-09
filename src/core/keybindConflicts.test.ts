import { describe, expect, it } from "vitest";
import {
    defaultKeybinds,
    FIXED_SHORTCUTS,
    formatShortcut,
    keyLabel,
    laneShortcutConflicts,
    resolveShortcuts,
    setShortcut,
    shortcutLabel,
    shortcutOwner,
} from "./keybinds";

describe("navigation and zoom shortcuts", () => {
    it("binds Home/End, PgUp/PgDn zoom and Ctrl+PgUp/PgDn timing points", () => {
        const sc = resolveShortcuts(undefined);
        expect(formatShortcut(sc.jumpToStart)).toBe("Home");
        expect(formatShortcut(sc.jumpToEnd)).toBe("End");
        expect(formatShortcut(sc.zoomIn)).toBe("PgUp");
        expect(formatShortcut(sc.zoomOut)).toBe("PgDn");
        expect(formatShortcut(sc.nextTimingPoint)).toBe("Ctrl+PgUp");
        expect(formatShortcut(sc.prevTimingPoint)).toBe("Ctrl+PgDn");
        expect(keyLabel("PageUp")).toBe("PgUp");
    });
});

describe("shortcut ownership", () => {
    it("names the action a combo would be taken from", () => {
        expect(shortcutOwner({}, { code: "KeyH", ctrl: true }, "save")).toBe(
            "mirror",
        );
        // The action being rebound never owns its own combo
        expect(
            shortcutOwner({}, { code: "KeyH", ctrl: true }, "mirror"),
        ).toBeNull();
        expect(shortcutOwner({}, { code: "KeyQ", alt: true })).toBeNull();
        // Matches what setShortcut actually unbinds
        const next = setShortcut({}, "save", { code: "KeyH", ctrl: true });
        expect(resolveShortcuts(next).mirror).toBeNull();
        expect(shortcutLabel("mirror")).toBe("Mirror selection");
    });
});

describe("lane key / shortcut overlaps", () => {
    it("lists plain shortcuts whose key is also a lane key", () => {
        const sc = resolveShortcuts(undefined);
        // Default 7K uses Space for the middle lane (Play / Pause)
        expect(laneShortcutConflicts(defaultKeybinds(7), sc)).toEqual([
            { lane: 3, action: "playPause" },
        ]);
        expect(laneShortcutConflicts(defaultKeybinds(4), sc)).toEqual([]);
        // Digit1 is the Edit tool; shortcuts with modifiers never overlap
        expect(
            laneShortcutConflicts(["Digit1", "KeyZ", "Home", "KeyF"], sc),
        ).toEqual([
            { lane: 0, action: "modeEdit" },
            { lane: 2, action: "jumpToStart" },
        ]);
    });

    it("documents the built-in shortcuts that cannot be rebound", () => {
        expect(FIXED_SHORTCUTS.length).toBeGreaterThan(0);
        expect(FIXED_SHORTCUTS.map((f) => f.keys)).toContain("Shift+Space");
        for (const fixed of FIXED_SHORTCUTS) {
            expect(fixed.label.trim()).not.toBe("");
        }
    });
});
