import {
    isModifierCode,
    matchesShortcut,
    normalizeCombo,
    resolveShortcuts,
    sameCombo,
    setShortcut,
    SHORTCUT_DEFINITIONS,
    type KeyEventLike,
    type ShortcutAction,
    type ShortcutCombo,
    type ShortcutOverrides,
} from "./keybinds";
import { formatSnapNumber, parseSnapInput } from "./snaps";

// A key that sets the grid snap to 1/divisor (null: no key yet)
export interface SnapKeybind {
    divisor: number;
    combo: ShortcutCombo | null;
}

export const MAX_SNAP_KEYBINDS = 40;

// Shift+1..Shift+9 for 1/1..1/9 and Shift+0 for 1/10
export function defaultSnapKeybinds(): SnapKeybind[] {
    return Array.from({ length: 10 }, (_, i) => ({
        divisor: i + 1,
        combo: { code: `Digit${(i + 1) % 10}`, shift: true },
    }));
}

export function isDefaultSnapKeybinds(binds: readonly SnapKeybind[]): boolean {
    const defaults = defaultSnapKeybinds();
    return (
        binds.length === defaults.length &&
        binds.every(
            (b, i) =>
                b.divisor === defaults[i].divisor &&
                sameCombo(b.combo, defaults[i].combo),
        )
    );
}

function sanitizeCombo(raw: unknown): ShortcutCombo | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    if (
        typeof rec.code !== "string" ||
        rec.code.trim() === "" ||
        isModifierCode(rec.code)
    ) {
        return null;
    }
    return normalizeCombo({
        code: rec.code.trim(),
        ctrl: Boolean(rec.ctrl),
        shift: Boolean(rec.shift),
        alt: Boolean(rec.alt),
    });
}

// An empty list is kept (every snap key removed); anything that is not a list,
// as in settings from before snap keys could change, gives the defaults
export function sanitizeSnapKeybinds(raw: unknown): SnapKeybind[] {
    if (!Array.isArray(raw)) return defaultSnapKeybinds();
    const out: SnapKeybind[] = [];
    for (const item of raw) {
        if (out.length >= MAX_SNAP_KEYBINDS) break;
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.divisor !== "number") continue;
        const divisor = parseSnapInput(String(rec.divisor));
        if (divisor === null) continue;
        const combo = sanitizeCombo(rec.combo);
        const taken = combo && out.some((b) => sameCombo(b.combo, combo));
        out.push({ divisor, combo: taken ? null : combo });
    }
    return out;
}

// Gives `combo` to the snap at `index` (null: no key). Another snap with the
// same combo loses it.
export function setSnapKeybindCombo(
    binds: readonly SnapKeybind[],
    index: number,
    combo: ShortcutCombo | null,
): SnapKeybind[] {
    if (combo && (!combo.code || isModifierCode(combo.code))) return [...binds];
    return binds.map((b, i) => {
        if (i === index) return { ...b, combo: combo && normalizeCombo(combo) };
        return combo && sameCombo(b.combo, combo) ? { ...b, combo: null } : b;
    });
}

// Leaves `combo` free for an editor shortcut
export function releaseSnapCombo(
    binds: readonly SnapKeybind[],
    combo: ShortcutCombo,
): SnapKeybind[] {
    return setSnapKeybindCombo(binds, -1, combo);
}

// The Library Explorer's own keys are free in the editor
const EDITOR_SHORTCUTS = SHORTCUT_DEFINITIONS.filter(
    (d) => d.category !== "library",
);

export function isEditorShortcut(action: ShortcutAction): boolean {
    return EDITOR_SHORTCUTS.some((d) => d.action === action);
}

// Editor shortcut a snap key would be taken from
export function editorShortcutOwner(
    overrides: ShortcutOverrides,
    combo: ShortcutCombo,
): ShortcutAction | null {
    const resolved = resolveShortcuts(overrides);
    return (
        EDITOR_SHORTCUTS.find((d) => sameCombo(resolved[d.action], combo))
            ?.action ?? null
    );
}

// Unbinds the editor shortcut that uses `combo`, if any
export function releaseEditorCombo(
    overrides: ShortcutOverrides,
    combo: ShortcutCombo,
): ShortcutOverrides {
    const owner = editorShortcutOwner(overrides, combo);
    return owner ? setShortcut(overrides, owner, null) : overrides;
}

// The snap keys that work: an editor shortcut with the same key goes first
// (one set to Shift+5 before snap keys could change, for example)
export function activeSnapKeybinds(
    binds: readonly SnapKeybind[],
    shortcuts: Readonly<Record<ShortcutAction, ShortcutCombo | null>>,
): SnapKeybind[] {
    return binds.map((b) =>
        b.combo &&
        EDITOR_SHORTCUTS.some((d) => sameCombo(shortcuts[d.action], b.combo))
            ? { ...b, combo: null }
            : b,
    );
}

// Snap the pressed key sets, or null. Numpad digits also work as the top row
// ones, unless they have a snap of their own.
export function snapForKeyEvent(
    e: KeyEventLike,
    binds: readonly SnapKeybind[],
): number | null {
    const exact = binds.find((b) => matchesShortcut(e, b.combo));
    if (exact) return exact.divisor;
    const digit = /^Numpad([0-9])$/.exec(e.code)?.[1];
    if (digit === undefined) return null;
    const topRow: KeyEventLike = {
        code: `Digit${digit}`,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
    };
    return binds.find((b) => matchesShortcut(topRow, b.combo))?.divisor ?? null;
}

// First key that sets this snap
export function comboForSnap(
    binds: readonly SnapKeybind[],
    divisor: number,
): ShortcutCombo | null {
    const text = formatSnapNumber(divisor);
    return (
        binds.find((b) => b.combo && formatSnapNumber(b.divisor) === text)
            ?.combo ?? null
    );
}
