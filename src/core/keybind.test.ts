import { describe, expect, it } from "vitest";
import {
    activeShortcuts,
    defaultKeybinds,
    eventToCombo,
    formatShortcut,
    keyLabel,
    laneForKey,
    matchesShortcut,
    playtestPauseCombo,
    resetLaneKeybinds,
    resetShortcut,
    resolveLaneKeybinds,
    resolveShortcuts,
    sanitizeDisabledShortcuts,
    shortcutOwner,
    shortcutsShareScreen,
    sanitizeLaneKeybinds,
    sanitizeShortcutOverrides,
    setAllLaneKeys,
    setLaneKey,
    setShortcut,
    setShortcutDisabled,
    SHORTCUT_ACTIONS,
    SHORTCUT_DEFINITIONS,
} from "./keybinds";

describe("defaultKeybinds", () => {
    it("provides the expected layouts for common mania keymodes", () => {
        expect(defaultKeybinds(4)).toEqual(["KeyD", "KeyF", "KeyJ", "KeyK"]);
        expect(defaultKeybinds(7)).toEqual([
            "KeyS",
            "KeyD",
            "KeyF",
            "Space",
            "KeyJ",
            "KeyK",
            "KeyL",
        ]);
    });

    it("generates unique keys matching every key count from 1K to 18K", () => {
        for (let k = 1; k <= 18; k++) {
            const binds = defaultKeybinds(k);
            expect(binds).toHaveLength(k);
            expect(new Set(binds).size).toBe(k);
        }
    });

    it("finds the lane for a key code and formats readable labels", () => {
        const binds = defaultKeybinds(7);
        expect(laneForKey(binds, "Space")).toBe(3);
        expect(laneForKey(binds, "KeyZ")).toBe(-1);
        expect(keyLabel("KeyD")).toBe("D");
        expect(keyLabel("Space")).toBe("SPC");
        expect(keyLabel("Semicolon")).toBe(";");
    });
});

describe("custom lane keybinds", () => {
    it("reassigns a key to the new lane and unbinds the previous lane", () => {
        // Default 4K: D, F, J, K
        let overrides = setLaneKey({}, 4, 1, "KeyD");
        expect(resolveLaneKeybinds(overrides, 4)).toEqual([
            "",
            "KeyD",
            "KeyJ",
            "KeyK",
        ]);
        expect(laneForKey(resolveLaneKeybinds(overrides, 4), "")).toBe(-1);

        // Restoring the exact default prunes the override entry
        overrides = setLaneKey(overrides, 4, 0, "KeyD");
        overrides = setLaneKey(overrides, 4, 1, "KeyF");
        expect(overrides).toEqual({});

        const defaults = resolveShortcuts(undefined);
        expect(formatShortcut(defaults.commandPalette)).toBe("Ctrl+P");
    });

    it("supports left-to-right full rebind, deduplication, and reset", () => {
        const overrides = setAllLaneKeys({}, 4, [
            "KeyZ",
            "KeyX",
            "KeyZ",
            "KeyC",
        ]);
        expect(resolveLaneKeybinds(overrides, 4)).toEqual([
            "",
            "KeyX",
            "KeyZ",
            "KeyC",
        ]);
        expect(resetLaneKeybinds(overrides, 4)).toEqual({});
        expect(
            sanitizeLaneKeybinds({
                4: ["KeyZ", "KeyZ", "KeyX", "KeyC"],
                99: ["KeyA"],
            }),
        ).toEqual({ 4: ["KeyZ", "", "KeyX", "KeyC"] });
    });
});

describe("configurable editor shortcuts", () => {
    it("defines every shortcut action exactly once", () => {
        for (const action of SHORTCUT_ACTIONS) {
            const defs = SHORTCUT_DEFINITIONS.filter(
                (d) => d.action === action,
            );
            expect(defs, action).toHaveLength(1);
        }
        for (const def of SHORTCUT_DEFINITIONS) {
            expect(SHORTCUT_ACTIONS).toContain(def.action);
        }
        const resolved = resolveShortcuts(undefined);
        for (const action of SHORTCUT_ACTIONS) {
            expect(resolved[action], action).not.toBeUndefined();
        }
    });

    it("binds the rate shortcuts by default and never repeats a default combo on a screen", () => {
        const defaults = resolveShortcuts(undefined);
        expect(formatShortcut(defaults.rateDown)).toBe("Ctrl+-");
        expect(formatShortcut(defaults.rateUp)).toBe("Ctrl+=");
        expect(formatShortcut(defaults.rateReset)).toBe("Ctrl+0");

        for (const a of SHORTCUT_ACTIONS) {
            if (defaults[a] === null) continue; // no key by default
            for (const b of SHORTCUT_ACTIONS) {
                if (a === b || !shortcutsShareScreen(a, b)) continue;
                expect(formatShortcut(defaults[a]), ` / `).not.toBe(
                    formatShortcut(defaults[b]),
                );
            }
        }
    });

    it("lets the Library Explorer and the editor use the same key", () => {
        const TAB = { code: "Tab" };
        const defaults = resolveShortcuts(undefined);
        expect(defaults.libraryPreview).toEqual(TAB);
        expect(defaults.toggleHideNotes).toEqual(TAB);
        expect(shortcutOwner({}, TAB, "libraryPreview")).toBeNull();
        expect(resetShortcut({}, "toggleHideNotes")).toEqual({});

        // An editor action saved with Tab leaves the library's Tab alone
        const saved = sanitizeShortcutOverrides({ undo: TAB });
        expect(resolveShortcuts(saved).toggleHideNotes).toBeNull();
        expect(resolveShortcuts(saved).libraryPreview).toEqual(TAB);

        // One that works on every screen takes it from both
        const taken = resolveShortcuts(setShortcut({}, "openOptions", TAB));
        expect(taken.toggleHideNotes).toBeNull();
        expect(taken.libraryPreview).toBeNull();
    });

    it("reassigns conflicting shortcuts by unbinding the previous action", () => {
        // Move Save from Ctrl+S to Ctrl+H (which belonged to Mirror)
        const overrides = setShortcut({}, "save", { code: "KeyH", ctrl: true });
        const resolved = resolveShortcuts(overrides);

        expect(resolved.save).toEqual({ code: "KeyH", ctrl: true });
        expect(resolved.mirror).toBeNull();
        expect(formatShortcut(resolved.save)).toBe("Ctrl+H");
        expect(formatShortcut(resolved.mirror)).toBe("");

        // Resetting Mirror restores Ctrl+H to Mirror and unbinds Save
        const afterReset = resetShortcut(overrides, "mirror");
        const resolvedAfter = resolveShortcuts(afterReset);
        expect(resolvedAfter.mirror).toEqual({ code: "KeyH", ctrl: true });
        expect(resolvedAfter.save).toBeNull();
    });

    it("matches KeyboardEvents, ignores lone modifiers, and sanitizes JSON", () => {
        expect(
            eventToCombo({
                code: "ControlLeft",
                ctrlKey: true,
                metaKey: false,
                shiftKey: false,
                altKey: false,
            }),
        ).toBeNull();

        const combo = eventToCombo({
            code: "KeyA",
            ctrlKey: true,
            metaKey: false,
            shiftKey: true,
            altKey: false,
        });
        expect(combo).toEqual({ code: "KeyA", ctrl: true, shift: true });
        expect(
            matchesShortcut(
                {
                    code: "KeyA",
                    ctrlKey: true,
                    metaKey: false,
                    shiftKey: true,
                    altKey: false,
                },
                combo,
            ),
        ).toBe(true);

        expect(
            sanitizeShortcutOverrides({
                save: { code: "KeyE", ctrl: true },
                mirror: null,
                bogusAction: { code: "KeyQ" },
                undo: { code: "ControlLeft" },
            }),
        ).toEqual({
            save: { code: "KeyE", ctrl: true },
            mirror: null,
        });
    });

    it("unbinds a default key that a custom binding already uses", () => {
        // A binding saved before Shift+Space became the playtest pause default
        const loaded = sanitizeShortcutOverrides({
            save: { code: "Space", shift: true },
        });
        expect(loaded).toEqual({
            save: { code: "Space", shift: true },
            playtestPause: null,
        });
        const resolved = resolveShortcuts(loaded);
        expect(resolved.save).toEqual({ code: "Space", shift: true });
        expect(resolved.playtestPause).toBeNull();
        // Loading it again changes nothing
        expect(sanitizeShortcutOverrides(loaded)).toEqual(loaded);
    });
});

describe("playtest pause key", () => {
    const SHIFT_P = { code: "KeyP", shift: true };
    const SHIFT_SPACE = { code: "Space", shift: true };
    const pauseOf = (keyCount: number, shortcuts = resolveShortcuts(undefined)) =>
        playtestPauseCombo(defaultKeybinds(keyCount), shortcuts);
    // Playtest pause after loading shortcuts saved by Hiro 1.1.2
    const upgraded = (raw: unknown) =>
        resolveShortcuts(sanitizeShortcutOverrides(raw, true)).playtestPause;

    it("is Shift+Space in every keymode, never Space alone", () => {
        for (const k of [4, 5, 7, 9]) expect(pauseOf(k)).toEqual(SHIFT_SPACE);
    });

    it("does not work on a lane key or while turned off", () => {
        const onLane = resolveShortcuts({ playtestPause: { code: "KeyD" } });
        expect(pauseOf(4, onLane)).toBeNull();
        expect(pauseOf(3, onLane)).toBeNull();
        expect(pauseOf(1, onLane)).toEqual({ code: "KeyD" });
        expect(pauseOf(4, activeShortcuts(undefined, ["playtestPause"]))).toBeNull();
    });

    it("moves from the old Shift+P default to Shift+Space", () => {
        expect(upgraded(undefined)).toEqual(SHIFT_SPACE);
        expect(upgraded({ save: { code: "KeyE", ctrl: true } })).toEqual(
            SHIFT_SPACE,
        );
        // It had lost Shift+P to another action
        expect(upgraded({ save: SHIFT_P, playtestPause: null })).toEqual(
            SHIFT_SPACE,
        );
    });

    it("stays on Shift+P when another action has Shift+Space", () => {
        const saved = { save: SHIFT_SPACE };
        expect(upgraded(saved)).toEqual(SHIFT_P);
        // Kept once saved by this version
        const loaded = sanitizeShortcutOverrides(saved, true);
        expect(sanitizeShortcutOverrides(loaded)).toEqual(loaded);
        // Both are taken
        expect(upgraded({ ...saved, undo: SHIFT_P })).toBeNull();
        expect(
            upgraded({ ...saved, undo: SHIFT_P, playtestPause: null }),
        ).toBeNull();
        // Shift+P was never its default there
        expect(
            resolveShortcuts(sanitizeShortcutOverrides(saved)).playtestPause,
        ).toBeNull();
    });

    it("keeps a key the mapper chose or removed", () => {
        const custom = { code: "KeyG", ctrl: true };
        expect(upgraded({ playtestPause: custom })).toEqual(custom);
        expect(upgraded({ playtestPause: null })).toBeNull();
        // Removed after the change, with Shift+P on another action
        const removed = { save: SHIFT_P, playtestPause: null };
        expect(sanitizeShortcutOverrides(removed)).toEqual(removed);
    });
});

describe("shortcuts turned off", () => {
    const custom = { code: "KeyG", ctrl: true };

    it("stop working but keep their default or custom key", () => {
        const overrides = setShortcut({}, "nextBookmark", custom);
        const off = setShortcutDisabled(
            setShortcutDisabled([], "toggleBookmark", true),
            "nextBookmark",
            true,
        );
        const active = activeShortcuts(overrides, off);
        expect(active.toggleBookmark).toBeNull();
        expect(active.nextBookmark).toBeNull();
        expect(formatShortcut(active.prevBookmark)).toBe("Ctrl+←");
        expect(resolveShortcuts(overrides).nextBookmark).toEqual(custom);

        const on = setShortcutDisabled(off, "nextBookmark", false);
        expect(on).toEqual(["toggleBookmark"]);
        expect(activeShortcuts(overrides, on).nextBookmark).toEqual(custom);
    });

    it("lose their key when another action takes it", () => {
        const overrides = setShortcut({}, "save", { code: "KeyB", ctrl: true });
        expect(resolveShortcuts(overrides).toggleBookmark).toBeNull();
        expect(activeShortcuts(overrides, ["toggleBookmark"]).save).toEqual({
            code: "KeyB",
            ctrl: true,
        });
    });

    it("load from settings without unknown or repeated actions", () => {
        expect(sanitizeDisabledShortcuts(undefined)).toEqual([]);
        expect(sanitizeDisabledShortcuts({ save: true })).toEqual([]);
        expect(
            sanitizeDisabledShortcuts(["undo", "bogus", 3, "save", "undo"]),
        ).toEqual(["save", "undo"]);
    });
});
