import { describe, expect, it } from "vitest";
import {
    activeShortcuts,
    formatShortcut,
    resolveShortcuts,
    type KeyEventLike,
} from "./keybinds";
import {
    activeSnapKeybinds,
    comboForSnap,
    defaultSnapKeybinds,
    editorShortcutOwner,
    isDefaultSnapKeybinds,
    MAX_SNAP_KEYBINDS,
    releaseEditorCombo,
    releaseSnapCombo,
    sanitizeSnapKeybinds,
    setSnapKeybindCombo,
    snapForKeyEvent,
    type SnapKeybind,
} from "./snapKeybinds";

function press(
    code: string,
    mods: Partial<Omit<KeyEventLike, "code">> = {},
): KeyEventLike {
    return {
        code,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        ...mods,
    };
}
const shift = { shiftKey: true };

describe("snap keys", () => {
    it("sets 1/1..1/9 with Shift+1..9 and 1/10 with Shift+0 by default", () => {
        const binds = defaultSnapKeybinds();
        for (let d = 1; d <= 9; d++) {
            expect(snapForKeyEvent(press(`Digit${d}`, shift), binds)).toBe(d);
        }
        expect(snapForKeyEvent(press("Digit0", shift), binds)).toBe(10);
        expect(snapForKeyEvent(press("Numpad5", shift), binds)).toBe(5);
        expect(snapForKeyEvent(press("Digit5"), binds)).toBeNull();
        expect(
            snapForKeyEvent(press("Digit5", { ...shift, ctrlKey: true }), binds),
        ).toBeNull();
        expect(snapForKeyEvent(press("KeyA", shift), binds)).toBeNull();
        // None of them clashes with a default shortcut
        expect(activeSnapKeybinds(binds, resolveShortcuts({}))).toEqual(binds);
    });

    it("uses the snaps and keys the mapper chose", () => {
        const binds: SnapKeybind[] = [
            { divisor: 24, combo: { code: "Digit5", shift: true } },
            { divisor: 5.5, combo: { code: "KeyQ" } },
            { divisor: 32, combo: { code: "Numpad5", shift: true } },
            { divisor: 7, combo: null },
        ];
        expect(snapForKeyEvent(press("Digit5", shift), binds)).toBe(24);
        expect(snapForKeyEvent(press("KeyQ"), binds)).toBe(5.5);
        // A numpad digit with its own snap no longer copies the top row
        expect(snapForKeyEvent(press("Numpad5", shift), binds)).toBe(32);
        expect(formatShortcut(comboForSnap(binds, 5.5))).toBe("Q");
        expect(comboForSnap(binds, 7)).toBeNull();
        expect(comboForSnap(binds, 4)).toBeNull();
    });

    it("moves a key from one snap to another", () => {
        const next = setSnapKeybindCombo(defaultSnapKeybinds(), 5, {
            code: "Digit4",
            shift: true,
        });
        expect(next[5].combo).toEqual({ code: "Digit4", shift: true });
        expect(next[3]).toEqual({ divisor: 4, combo: null });
        expect(setSnapKeybindCombo(next, 5, null)[5].combo).toBeNull();
        // A modifier alone is not a key
        expect(setSnapKeybindCombo(next, 5, { code: "ShiftLeft" })).toEqual(next);
    });

    it("shares no key with the editor shortcuts", () => {
        const ctrlH = { code: "KeyH", ctrl: true };
        expect(editorShortcutOwner({}, ctrlH)).toBe("mirror");
        const freed = releaseEditorCombo({}, ctrlH);
        expect(resolveShortcuts(freed).mirror).toBeNull();
        const none = { code: "KeyQ", alt: true };
        expect(releaseEditorCombo(freed, none)).toBe(freed);

        const shift5 = { code: "Digit5", shift: true };
        const left = releaseSnapCombo(defaultSnapKeybinds(), shift5);
        expect(left.filter((b) => b.combo === null)).toEqual([
            { divisor: 5, combo: null },
        ]);
    });

    it("lets a shortcut already set to Shift+5 keep working", () => {
        const overrides = { mirror: { code: "Digit5", shift: true } };
        const binds = defaultSnapKeybinds();
        const active = activeSnapKeybinds(binds, activeShortcuts(overrides, []));
        expect(snapForKeyEvent(press("Digit5", shift), active)).toBeNull();
        expect(snapForKeyEvent(press("Digit6", shift), active)).toBe(6);
        // Turned off, that shortcut leaves the key to the snap
        expect(
            activeSnapKeybinds(binds, activeShortcuts(overrides, ["mirror"])),
        ).toEqual(binds);
    });

    it("loads saved snap keys, and the defaults when there are none", () => {
        expect(sanitizeSnapKeybinds(undefined)).toEqual(defaultSnapKeybinds());
        expect(sanitizeSnapKeybinds("x")).toEqual(defaultSnapKeybinds());
        expect(sanitizeSnapKeybinds([])).toEqual([]);
        expect(
            sanitizeSnapKeybinds([
                { divisor: 5.5, combo: { code: "KeyQ", alt: true } },
                { divisor: 6, combo: { code: "KeyQ", alt: true } },
                { divisor: 7, combo: { code: "ShiftLeft" } },
                { divisor: -1, combo: null },
                { divisor: "4", combo: null },
                null,
            ]),
        ).toEqual([
            { divisor: 5.5, combo: { code: "KeyQ", alt: true } },
            { divisor: 6, combo: null },
            { divisor: 7, combo: null },
        ]);
        const many = Array.from({ length: 100 }, () => ({
            divisor: 4,
            combo: null,
        }));
        expect(sanitizeSnapKeybinds(many)).toHaveLength(MAX_SNAP_KEYBINDS);
        expect(isDefaultSnapKeybinds(defaultSnapKeybinds())).toBe(true);
        expect(isDefaultSnapKeybinds([])).toBe(false);
    });
});
