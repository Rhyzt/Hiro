// Default lane keybinds by key count (using physical KeyboardEvent.code values
// so layouts work regardless of keyboard language or Caps Lock).
const PRESETS: Record<number, readonly string[]> = {
    1: ["KeyF"],
    2: ["KeyF", "KeyJ"],
    3: ["KeyD", "KeyF", "KeyJ"],
    4: ["KeyD", "KeyF", "KeyJ", "KeyK"],
    5: ["KeyD", "KeyF", "Space", "KeyJ", "KeyK"],
    6: ["KeyS", "KeyD", "KeyF", "KeyJ", "KeyK", "KeyL"],
    7: ["KeyS", "KeyD", "KeyF", "Space", "KeyJ", "KeyK", "KeyL"],
    8: ["KeyA", "KeyS", "KeyD", "KeyF", "KeyJ", "KeyK", "KeyL", "Semicolon"],
    9: [
        "KeyA",
        "KeyS",
        "KeyD",
        "KeyF",
        "Space",
        "KeyJ",
        "KeyK",
        "KeyL",
        "Semicolon",
    ],
    10: [
        "KeyA",
        "KeyS",
        "KeyD",
        "KeyF",
        "KeyV",
        "KeyN",
        "KeyJ",
        "KeyK",
        "KeyL",
        "Semicolon",
    ],
};

// Symmetric pools used to build defaults for 11K through 18K (18 unique keys)
const LEFT_POOL = [
    "KeyQ",
    "KeyW",
    "KeyE",
    "KeyR",
    "KeyA",
    "KeyS",
    "KeyD",
    "KeyF",
    "KeyV",
];
const RIGHT_POOL = [
    "KeyN",
    "KeyJ",
    "KeyK",
    "KeyL",
    "Semicolon",
    "KeyU",
    "KeyI",
    "KeyO",
    "KeyP",
];

const MODIFIER_CODES = new Set([
    "ControlLeft",
    "ControlRight",
    "ShiftLeft",
    "ShiftRight",
    "AltLeft",
    "AltRight",
    "MetaLeft",
    "MetaRight",
]);

export const MIN_KEYMODE = 1;
export const MAX_KEYMODE = 18;

// Custom lane overrides keyed by keyCount (1..18). Empty string "" = unbound.
export type LaneKeybindMap = Record<number, string[]>;

export function isModifierCode(code: string): boolean {
    return MODIFIER_CODES.has(code);
}

// Returns one KeyboardEvent.code per lane (from lane 0 to keyCount - 1).
export function defaultKeybinds(keyCount: number): string[] {
    const preset = PRESETS[keyCount];
    if (preset) return [...preset];

    const half = Math.floor(keyCount / 2);
    const left = LEFT_POOL.slice(LEFT_POOL.length - half);
    const right = RIGHT_POOL.slice(0, half);
    return keyCount % 2 === 1
        ? [...left, "Space", ...right]
        : [...left, ...right];
}

// Resolves active lane keybinds for `keyCount`, falling back to defaults.
export function resolveLaneKeybinds(
    overrides: LaneKeybindMap | undefined,
    keyCount: number,
): string[] {
    const custom = overrides?.[keyCount];
    if (custom && custom.length === keyCount) return [...custom];
    return defaultKeybinds(keyCount);
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

// Assigns `code` to `laneIndex` for `keyCount`. If another lane in the same
// keymode already uses `code`, that previous lane becomes unbound ("").
export function setLaneKey(
    overrides: LaneKeybindMap,
    keyCount: number,
    laneIndex: number,
    code: string,
): LaneKeybindMap {
    if (
        keyCount < MIN_KEYMODE ||
        keyCount > MAX_KEYMODE ||
        laneIndex < 0 ||
        laneIndex >= keyCount
    ) {
        return overrides;
    }
    if (code !== "" && isModifierCode(code)) return overrides;

    const next = resolveLaneKeybinds(overrides, keyCount);
    if (code !== "") {
        for (let i = 0; i < next.length; i++) {
            if (i !== laneIndex && next[i] === code) {
                next[i] = "";
            }
        }
    }
    next[laneIndex] = code;

    const defaults = defaultKeybinds(keyCount);
    const updated: LaneKeybindMap = { ...overrides };
    if (sameStringList(next, defaults)) {
        delete updated[keyCount];
    } else {
        updated[keyCount] = next;
    }
    return updated;
}

// Replaces all lane bindings for `keyCount` at once (e.g. after left-to-right
// sequential rebind), ensuring no duplicate non-empty codes remain.
export function setAllLaneKeys(
    overrides: LaneKeybindMap,
    keyCount: number,
    codes: readonly string[],
): LaneKeybindMap {
    if (
        keyCount < MIN_KEYMODE ||
        keyCount > MAX_KEYMODE ||
        codes.length !== keyCount
    ) {
        return overrides;
    }

    // Last lane wins if a key was pressed more than once during the sweep
    const next = new Array<string>(keyCount).fill("");
    const seen = new Set<string>();
    for (let i = keyCount - 1; i >= 0; i--) {
        const code = codes[i];
        if (!code || isModifierCode(code) || seen.has(code)) {
            next[i] = "";
        } else {
            seen.add(code);
            next[i] = code;
        }
    }

    const defaults = defaultKeybinds(keyCount);
    const updated: LaneKeybindMap = { ...overrides };
    if (sameStringList(next, defaults)) {
        delete updated[keyCount];
    } else {
        updated[keyCount] = next;
    }
    return updated;
}

export function resetLaneKeybinds(
    overrides: LaneKeybindMap,
    keyCount: number,
): LaneKeybindMap {
    if (!(keyCount in overrides)) return overrides;
    const updated: LaneKeybindMap = { ...overrides };
    delete updated[keyCount];
    return updated;
}

export function sanitizeLaneKeybinds(raw: unknown): LaneKeybindMap {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: LaneKeybindMap = {};
    for (const [kStr, val] of Object.entries(raw as Record<string, unknown>)) {
        const keyCount = Number(kStr);
        if (
            !Number.isInteger(keyCount) ||
            keyCount < MIN_KEYMODE ||
            keyCount > MAX_KEYMODE ||
            !Array.isArray(val) ||
            val.length !== keyCount
        ) {
            continue;
        }
        const cleaned = val.map((item) =>
            typeof item === "string" && !isModifierCode(item)
                ? item.trim()
                : "",
        );
        // Deduplicate non-empty codes (keep first occurrence)
        const seen = new Set<string>();
        for (let i = 0; i < cleaned.length; i++) {
            const c = cleaned[i];
            if (!c) continue;
            if (seen.has(c)) cleaned[i] = "";
            else seen.add(c);
        }
        if (!sameStringList(cleaned, defaultKeybinds(keyCount))) {
            out[keyCount] = cleaned;
        }
    }
    return out;
}

// Lane index bound to `code`, or -1 if it is unbound or not a lane key.
export function laneForKey(binds: readonly string[], code: string): number {
    if (!code) return -1;
    return binds.indexOf(code);
}

// Short human-readable label to draw below each lane.
export function keyLabel(code: string): string {
    if (!code) return "";
    if (code.startsWith("Key")) return code.slice(3);
    if (code.startsWith("Digit")) return code.slice(5);
    if (code.startsWith("Numpad")) return `N${code.slice(6)}`;
    switch (code) {
        case "Space":
            return "SPC";
        case "Semicolon":
            return ";";
        case "Comma":
            return ",";
        case "Period":
            return ".";
        case "Slash":
            return "/";
        case "Backslash":
            return "\\";
        case "Quote":
            return "'";
        case "BracketLeft":
            return "[";
        case "BracketRight":
            return "]";
        case "Minus":
            return "-";
        case "Equal":
            return "=";
        case "Backquote":
            return "`";
        case "ArrowUp":
            return "↑";
        case "ArrowDown":
            return "↓";
        case "ArrowLeft":
            return "←";
        case "ArrowRight":
            return "→";
        case "Delete":
            return "Del";
        case "PageUp":
            return "PgUp";
        case "PageDown":
            return "PgDn";
        case "Backspace":
            return "Bksp";
        case "Enter":
            return "Ent";
        default:
            return code;
    }
}

// --- Configurable Editor Shortcuts ---

// "library" shortcuts only work in the Library Explorer; the others only in
// the editor, except GLOBAL_SHORTCUTS
export type ShortcutCategory =
    | "file"
    | "library"
    | "playback"
    | "tools"
    | "editing";

export const SHORTCUT_ACTIONS = [
    "commandPalette",
    "openOptions",
    "newChart",
    "save",
    "closeMap",
    "playPause",
    "stepForward",
    "stepBackward",
    "rateDown",
    "rateUp",
    "rateReset",
    "togglePreservePitch",
    "playtestFromCursor",
    "playtestFromStart",
    "playtestPause",
    "toggleReference",
    "toggleReferenceSync",
    "nudgeNotesUp",
    "nudgeNotesDown",
    "toggleBookmark",
    "prevBookmark",
    "nextBookmark",
    "setPreviewPoint",
    "jumpToStart",
    "jumpToEnd",
    "prevTimingPoint",
    "nextTimingPoint",
    "zoomIn",
    "zoomOut",
    "modeEdit",
    "toggleHidePlayfield",
    "toggleMinimap",
    "modeRice",
    "modeLn",
    "modeRoll",
    "modeMine",
    "modeLift",
    "toggleHoldType",
    "toggleFake",
    "toggleKeyboardMode",
    "toggleHideNotes",
    "toggleRiceOnLn",
    "toggleFreeGhost",
    "undo",
    "redo",
    "selectRange",
    "selectAll",
    "deselect",
    "copy",
    "cut",
    "paste",
    "mirror",
    "deleteSelected",
    "collabPing",
    "libraryPreview",
] as const;

export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];

export interface ShortcutCombo {
    code: string; // KeyboardEvent.code
    ctrl?: boolean;
    shift?: boolean;
    alt?: boolean;
}

// undefined = use default, null = explicitly unbound
export type ShortcutOverrides = Partial<
    Record<ShortcutAction, ShortcutCombo | null>
>;

export interface ShortcutDefinition {
    action: ShortcutAction;
    label: string;
    category: ShortcutCategory;
    // null: no key until the mapper picks one
    defaultCombo: ShortcutCombo | null;
}

// Order matters inside each category (Options → Controls lists them in order)
export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
    // Playtest & Reference (category "playback")
    {
        action: "playtestFromStart",
        label: "Playtest from start",
        category: "playback",
        defaultCombo: { code: "F5", shift: true },
    },
    {
        action: "playtestPause",
        label: "Pause / resume playtest (only while playtesting)",
        category: "playback",
        defaultCombo: { code: "Space", shift: true },
    },
    {
        action: "toggleReference",
        label: "Toggle reference map",
        category: "playback",
        defaultCombo: { code: "F6" },
    },
    {
        action: "toggleReferenceSync",
        label: "Toggle reference map sync",
        category: "playback",
        defaultCombo: { code: "F6", shift: true },
    },
    // File & Navigation
    {
        action: "openOptions",
        label: "Open Options",
        category: "file",
        defaultCombo: { code: "KeyO", ctrl: true },
    },
    {
        action: "commandPalette",
        label: "Command Palette",
        category: "file",
        defaultCombo: { code: "KeyP", ctrl: true },
    },
    {
        action: "newChart",
        label: "New chart",
        category: "file",
        defaultCombo: { code: "KeyN", ctrl: true },
    },
    {
        action: "save",
        label: "Save map",
        category: "file",
        defaultCombo: { code: "KeyS", ctrl: true },
    },
    {
        action: "closeMap",
        label: "Close map",
        category: "file",
        defaultCombo: { code: "KeyW", ctrl: true },
    },
    // Library Explorer
    {
        action: "libraryPreview",
        label: "Show / hide the map preview",
        category: "library",
        defaultCombo: { code: "Tab" },
    },
    // Playback & Bookmarks
    {
        action: "playPause",
        label: "Play / Pause",
        category: "playback",
        defaultCombo: { code: "Space" },
    },
    {
        action: "stepForward",
        label: "Step forward 1 snap",
        category: "playback",
        defaultCombo: { code: "ArrowUp" },
    },
    {
        action: "stepBackward",
        label: "Step backward 1 snap",
        category: "playback",
        defaultCombo: { code: "ArrowDown" },
    },
    {
        action: "rateDown",
        label: "Decrease rate by one step (Options → Audio)",
        category: "playback",
        defaultCombo: { code: "Minus", ctrl: true },
    },
    {
        action: "rateUp",
        label: "Increase rate by one step (Options → Audio)",
        category: "playback",
        defaultCombo: { code: "Equal", ctrl: true },
    },
    {
        action: "rateReset",
        label: "Reset rate to 1.00x",
        category: "playback",
        defaultCombo: { code: "Digit0", ctrl: true },
    },
    {
        action: "togglePreservePitch",
        label: "Toggle keep pitch (WSOLA)",
        category: "playback",
        defaultCombo: { code: "Digit9", ctrl: true },
    },
    {
        action: "toggleBookmark",
        label: "Toggle bookmark",
        category: "playback",
        defaultCombo: { code: "KeyB", ctrl: true },
    },
    {
        action: "prevBookmark",
        label: "Previous bookmark",
        category: "playback",
        defaultCombo: { code: "ArrowLeft", ctrl: true },
    },
    {
        action: "nextBookmark",
        label: "Next bookmark",
        category: "playback",
        defaultCombo: { code: "ArrowRight", ctrl: true },
    },
    {
        action: "setPreviewPoint",
        label: "Set preview point here",
        category: "playback",
        defaultCombo: null,
    },
    {
        action: "jumpToStart",
        label: "Jump to start",
        category: "playback",
        defaultCombo: { code: "Home" },
    },
    {
        action: "jumpToEnd",
        label: "Jump to end",
        category: "playback",
        defaultCombo: { code: "End" },
    },
    // Up = forward in time, like Arrow Up stepping forward
    {
        action: "nextTimingPoint",
        label: "Next timing point",
        category: "playback",
        defaultCombo: { code: "PageUp", ctrl: true },
    },
    {
        action: "prevTimingPoint",
        label: "Previous timing point",
        category: "playback",
        defaultCombo: { code: "PageDown", ctrl: true },
    },
    {
        action: "playtestFromCursor",
        label: "Playtest from cursor",
        category: "playback",
        defaultCombo: { code: "F5" },
    },
    // Tools
    {
        action: "modeEdit",
        label: "Edit tool",
        category: "tools",
        defaultCombo: { code: "Digit1" },
    },
    {
        action: "modeRice",
        label: "Rice tool",
        category: "tools",
        defaultCombo: { code: "Digit2" },
    },
    {
        action: "modeLn",
        label: "Long Note tool",
        category: "tools",
        defaultCombo: { code: "Digit3" },
    },
    {
        action: "modeRoll",
        label: "Roll tool (.sm/.ssc)",
        category: "tools",
        defaultCombo: { code: "Digit4" },
    },
    {
        action: "modeMine",
        label: "Mine tool (.qua/.sm/.ssc)",
        category: "tools",
        defaultCombo: { code: "Digit5" },
    },
    {
        action: "modeLift",
        label: "Lift tool (.sm/.ssc)",
        category: "tools",
        defaultCombo: { code: "Digit6" },
    },
    {
        action: "toggleKeyboardMode",
        label: "Toggle keyboard placement",
        category: "tools",
        defaultCombo: { code: "Tab", ctrl: true, shift: true },
    },
    {
        action: "toggleHideNotes",
        label: "Hide / show notes",
        category: "tools",
        defaultCombo: { code: "Tab" },
    },
    {
        action: "toggleRiceOnLn",
        label: "Allow / block rice on LN bodies (.osu/.qua)",
        category: "tools",
        defaultCombo: null,
    },
    {
        action: "toggleFreeGhost",
        label: "Free / snapped placement ghost",
        category: "tools",
        defaultCombo: null,
    },
    {
        action: "toggleHidePlayfield",
        label: "Hide / show playfield (clean BG)",
        category: "tools",
        defaultCombo: { code: "Tab", shift: true },
    },
    {
        action: "toggleMinimap",
        label: "Hide / show editor minimap",
        category: "tools",
        defaultCombo: { code: "KeyM", ctrl: true },
    },
    {
        action: "zoomIn",
        label: "Zoom playfield in",
        category: "tools",
        defaultCombo: { code: "PageUp" },
    },
    {
        action: "zoomOut",
        label: "Zoom playfield out",
        category: "tools",
        defaultCombo: { code: "PageDown" },
    },
    {
        action: "collabPing",
        label: "Collab: ping at the mouse",
        category: "tools",
        defaultCombo: null,
    },
    // Editing & Selection
    {
        action: "undo",
        label: "Undo",
        category: "editing",
        defaultCombo: { code: "KeyZ", ctrl: true },
    },
    {
        action: "redo",
        label: "Redo",
        category: "editing",
        defaultCombo: { code: "KeyY", ctrl: true },
    },
    {
        action: "selectRange",
        label: "Two-point range select",
        category: "editing",
        defaultCombo: { code: "KeyA", ctrl: true },
    },
    {
        action: "selectAll",
        label: "Select all notes",
        category: "editing",
        defaultCombo: { code: "KeyA", ctrl: true, shift: true },
    },
    {
        action: "deselect",
        label: "Clear selection",
        category: "editing",
        defaultCombo: { code: "KeyD", ctrl: true },
    },
    {
        action: "copy",
        label: "Copy selection",
        category: "editing",
        defaultCombo: { code: "KeyC", ctrl: true },
    },
    {
        action: "cut",
        label: "Cut selection",
        category: "editing",
        defaultCombo: { code: "KeyX", ctrl: true },
    },
    {
        action: "paste",
        label: "Paste at cursor",
        category: "editing",
        defaultCombo: { code: "KeyV", ctrl: true },
    },
    {
        action: "mirror",
        label: "Mirror selection",
        category: "editing",
        defaultCombo: { code: "KeyH", ctrl: true },
    },
    {
        action: "nudgeNotesUp",
        label: "Move selection up 1 snap",
        category: "editing",
        defaultCombo: { code: "ArrowUp", ctrl: true },
    },
    {
        action: "nudgeNotesDown",
        label: "Move selection down 1 snap",
        category: "editing",
        defaultCombo: { code: "ArrowDown", ctrl: true },
    },
    {
        action: "toggleHoldType",
        label: "Toggle LN / Roll (.sm/.ssc)",
        category: "editing",
        defaultCombo: { code: "KeyR", shift: true },
    },
    {
        action: "toggleFake",
        label: "Toggle Fake tap (.sm/.ssc)",
        category: "editing",
        defaultCombo: { code: "KeyF", shift: true },
    },
    {
        action: "deleteSelected",
        label: "Delete selection",
        category: "editing",
        defaultCombo: { code: "Delete" },
    },
];

const SHORTCUT_DEF_MAP = new Map<ShortcutAction, ShortcutDefinition>(
    SHORTCUT_DEFINITIONS.map((d) => [d.action, d]),
);

// These work on every screen
const GLOBAL_SHORTCUTS: ReadonlySet<ShortcutAction> = new Set<ShortcutAction>([
    "commandPalette",
    "openOptions",
    "newChart",
]);

// Two actions can only clash over a key when some screen listens to both
export function shortcutsShareScreen(
    a: ShortcutAction,
    b: ShortcutAction,
): boolean {
    if (GLOBAL_SHORTCUTS.has(a) || GLOBAL_SHORTCUTS.has(b)) return true;
    const inLibrary = (action: ShortcutAction) =>
        SHORTCUT_DEF_MAP.get(action)?.category === "library";
    return inLibrary(a) === inLibrary(b);
}

function normalizeCombo(combo: ShortcutCombo): ShortcutCombo {
    return {
        code: combo.code,
        ...(combo.ctrl ? { ctrl: true } : {}),
        ...(combo.shift ? { shift: true } : {}),
        ...(combo.alt ? { alt: true } : {}),
    };
}

export function sameCombo(
    a: ShortcutCombo | null | undefined,
    b: ShortcutCombo | null | undefined,
): boolean {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return (
        a.code === b.code &&
        Boolean(a.ctrl) === Boolean(b.ctrl) &&
        Boolean(a.shift) === Boolean(b.shift) &&
        Boolean(a.alt) === Boolean(b.alt)
    );
}

export function resolveShortcuts(
    overrides: ShortcutOverrides | undefined,
): Record<ShortcutAction, ShortcutCombo | null> {
    const resolved = {} as Record<ShortcutAction, ShortcutCombo | null>;
    for (const def of SHORTCUT_DEFINITIONS) {
        if (overrides && def.action in overrides) {
            const val = overrides[def.action];
            resolved[def.action] = val ? normalizeCombo(val) : null;
        } else {
            resolved[def.action] = def.defaultCombo;
        }
    }
    return resolved;
}

// The shortcuts that work: like resolveShortcuts, without the ones turned off
// (which keep their key in the overrides)
export function activeShortcuts(
    overrides: ShortcutOverrides | undefined,
    disabled: readonly ShortcutAction[],
): Record<ShortcutAction, ShortcutCombo | null> {
    const resolved = resolveShortcuts(overrides);
    for (const action of disabled) resolved[action] = null;
    return resolved;
}

export function setShortcutDisabled(
    disabled: readonly ShortcutAction[],
    action: ShortcutAction,
    off: boolean,
): ShortcutAction[] {
    const rest = disabled.filter((a) => a !== action);
    return off ? [...rest, action] : rest;
}

export function sanitizeDisabledShortcuts(raw: unknown): ShortcutAction[] {
    if (!Array.isArray(raw)) return [];
    return SHORTCUT_ACTIONS.filter((action) => raw.includes(action));
}

// Assigns `combo` (or null to unbind) to `action`. Any other action of the
// same screen currently bound to the same combo becomes unbound (null).
export function setShortcut(
    overrides: ShortcutOverrides,
    action: ShortcutAction,
    combo: ShortcutCombo | null,
): ShortcutOverrides {
    const def = SHORTCUT_DEF_MAP.get(action);
    if (!def) return overrides;
    if (combo && (!combo.code || isModifierCode(combo.code))) return overrides;

    const normalized = combo ? normalizeCombo(combo) : null;
    const resolved = resolveShortcuts(overrides);
    const next: ShortcutOverrides = { ...overrides };

    if (normalized) {
        for (const other of SHORTCUT_DEFINITIONS) {
            if (other.action === action) continue;
            if (!shortcutsShareScreen(other.action, action)) continue;
            if (sameCombo(resolved[other.action], normalized)) {
                next[other.action] = null;
            }
        }
    }

    // The default (unbound included, for actions without a default key) is
    // not stored
    if (sameCombo(normalized, def.defaultCombo)) {
        delete next[action];
    } else {
        next[action] = normalized;
    }
    return next;
}

export function shortcutLabel(action: ShortcutAction): string {
    return SHORTCUT_DEF_MAP.get(action)?.label ?? action;
}

// Action other than `except` currently bound to `combo` (the one setShortcut
// would unbind when `combo` is assigned to `except`)
export function shortcutOwner(
    overrides: ShortcutOverrides,
    combo: ShortcutCombo,
    except?: ShortcutAction,
): ShortcutAction | null {
    const resolved = resolveShortcuts(overrides);
    for (const def of SHORTCUT_DEFINITIONS) {
        if (def.action === except) continue;
        if (except && !shortcutsShareScreen(def.action, except)) continue;
        if (sameCombo(resolved[def.action], normalizeCombo(combo))) {
            return def.action;
        }
    }
    return null;
}

export interface LaneShortcutConflict {
    lane: number;
    action: ShortcutAction;
}

// Shortcuts without modifiers whose key is also a lane key: while keyboard
// placement is on, the lane key wins and the shortcut never fires
export function laneShortcutConflicts(
    laneKeys: readonly string[],
    shortcuts: Readonly<Record<ShortcutAction, ShortcutCombo | null>>,
): LaneShortcutConflict[] {
    const out: LaneShortcutConflict[] = [];
    for (const def of SHORTCUT_DEFINITIONS) {
        // Lane keys place notes in the editor only
        if (def.category === "library") continue;
        const combo = shortcuts[def.action];
        if (!combo || combo.ctrl || combo.alt || combo.shift) continue;
        const lane = laneKeys.indexOf(combo.code);
        if (lane !== -1) out.push({ lane, action: def.action });
    }
    return out.sort((a, b) => a.lane - b.lane);
}

// Built-in shortcuts that cannot be rebound (listed read-only in Options)
export const FIXED_SHORTCUTS: readonly { keys: string; label: string }[] = [
    {
        keys: "Shift+Space",
        label: "Play / Pause in the editor (while Space is a lane key)",
    },
    { keys: "Backspace", label: "Delete selection (while Delete is its key)" },
    { keys: "Ctrl+Shift+Z", label: "Redo (while Redo is Ctrl+Y)" },
    { keys: "Shift+1 – Shift+0", label: "Snap 1/1 – 1/10" },
    { keys: "Shift+Wheel", label: "Cycle common snaps" },
    { keys: "Ctrl+Wheel", label: "Zoom playfield" },
    { keys: "Alt+Wheel", label: "Volume mixer" },
    { keys: "Ctrl+Numpad + / −", label: "Change playback rate" },
    {
        keys: "Esc",
        label: "Leave layout editing, close the selection toolbar, show the playfield, cancel range select, clear the selection, then go to Library Explorer",
    },
    {
        keys: "Esc",
        label: "In the Library Explorer: close the map preview, clear the search box, clear the multi-selection, then go to Home",
    },
    {
        keys: "↑ / ↓",
        label: "In the Library Explorer: previous / next set; with the map preview open, previous / next difficulty (Shift: set)",
    },
];

export function resetShortcut(
    overrides: ShortcutOverrides,
    action: ShortcutAction,
): ShortcutOverrides {
    const def = SHORTCUT_DEF_MAP.get(action);
    if (!def) return overrides;
    return setShortcut(overrides, action, def.defaultCombo);
}

export interface KeyEventLike {
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
}

export function eventToCombo(e: KeyEventLike): ShortcutCombo | null {
    if (!e.code || isModifierCode(e.code)) return null;
    return normalizeCombo({
        code: e.code,
        ctrl: e.ctrlKey || e.metaKey,
        shift: e.shiftKey,
        alt: e.altKey,
    });
}

export function matchesShortcut(
    e: KeyEventLike,
    combo: ShortcutCombo | null | undefined,
): boolean {
    if (!combo) return false;
    return (
        e.code === combo.code &&
        (e.ctrlKey || e.metaKey) === Boolean(combo.ctrl) &&
        e.shiftKey === Boolean(combo.shift) &&
        e.altKey === Boolean(combo.alt)
    );
}

// Formats a ShortcutCombo for tooltips, menus, and the settings modal.
export function formatShortcut(
    combo: ShortcutCombo | null | undefined,
): string {
    if (!combo) return "";
    const parts: string[] = [];
    if (combo.ctrl) parts.push("Ctrl");
    if (combo.shift) parts.push("Shift");
    if (combo.alt) parts.push("Alt");
    parts.push(combo.code === "Space" ? "Space" : keyLabel(combo.code));
    return parts.join("+");
}

// Key that pauses / resumes a playtest with these lane keys (null = none: it
// is unbound, or a lane uses it)
export function playtestPauseCombo(
    laneKeys: readonly string[],
    shortcuts: Readonly<Record<ShortcutAction, ShortcutCombo | null>>,
): ShortcutCombo | null {
    const combo = shortcuts.playtestPause;
    if (!combo) return null;
    const plain = !combo.ctrl && !combo.shift && !combo.alt;
    return plain && laneForKey(laneKeys, combo.code) !== -1 ? null : combo;
}

// Default of playtestPause up to 1.1.2
const OLD_PLAYTEST_PAUSE: ShortcutCombo = { code: "KeyP", shift: true };

// `oldPlaytestPause`: saved while Shift+P was the default of playtestPause
export function sanitizeShortcutOverrides(
    raw: unknown,
    oldPlaytestPause = false,
): ShortcutOverrides {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: ShortcutOverrides = {};
    for (const [actionKey, val] of Object.entries(
        raw as Record<string, unknown>,
    )) {
        const def = SHORTCUT_DEF_MAP.get(actionKey as ShortcutAction);
        if (!def) continue;
        if (val === null) {
            out[def.action] = null;
            continue;
        }
        if (!val || typeof val !== "object" || Array.isArray(val)) continue;
        const rec = val as Record<string, unknown>;
        if (
            typeof rec.code !== "string" ||
            rec.code.trim() === "" ||
            isModifierCode(rec.code)
        ) {
            continue;
        }
        const normalized = normalizeCombo({
            code: rec.code.trim(),
            ctrl: Boolean(rec.ctrl),
            shift: Boolean(rec.shift),
            alt: Boolean(rec.alt),
        });
        if (!sameCombo(normalized, def.defaultCombo)) {
            out[def.action] = normalized;
        }
    }
    // The playtest pause was left without a key because another action uses
    // Shift+P: that no longer clashes, so it gets the new default
    if (
        oldPlaytestPause &&
        out.playtestPause === null &&
        Object.values(out).some((c) => sameCombo(c, OLD_PLAYTEST_PAUSE))
    ) {
        delete out.playtestPause;
    }
    // An action that kept its default key loses it when the user already gave
    // that key to another action (e.g. a default added in a later version
    // that an older custom binding already uses), as setShortcut would. The
    // playtest pause had Shift+P before: it stays there if it can.
    const usedBy = (action: ShortcutAction, combo: ShortcutCombo) =>
        SHORTCUT_DEFINITIONS.some(
            (other) =>
                other.action !== action &&
                shortcutsShareScreen(other.action, action) &&
                sameCombo(out[other.action], combo),
        );
    for (const def of SHORTCUT_DEFINITIONS) {
        if (def.action in out || def.defaultCombo === null) continue;
        if (!usedBy(def.action, def.defaultCombo)) continue;
        out[def.action] =
            oldPlaytestPause &&
            def.action === "playtestPause" &&
            !usedBy(def.action, OLD_PLAYTEST_PAUSE)
                ? { ...OLD_PLAYTEST_PAUSE }
                : null;
    }
    return out;
}
