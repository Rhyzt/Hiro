// Editor dock blocks: two icon strips (left / right) whose buttons toggle
// non-modal floating windows.

export type DockSide = "left" | "right";

export type DockBlockId =
    | "compose"
    | "hitsounds"
    | "timing"
    | "structure"
    | "history"
    | "setup"
    | "checks"
    | "view"
    | "collab"
    | "plugins";

export interface DockBlockDef {
    id: DockBlockId;
    name: string;
    side: DockSide;
    label: string;
    icon: string;
    title: string;
}

export const DOCK_BLOCKS: readonly DockBlockDef[] = [
    {
        id: "compose",
        name: "Compose",
        side: "left",
        label: "Compose",
        icon: "✎",
        title: "Compose — column & long note transforms",
    },
    {
        id: "hitsounds",
        name: "Hitsounds",
        side: "left",
        label: "Sounds",
        icon: "♪",
        title: "Hitsounds — additions, keysounds & overrides",
    },
    {
        id: "timing",
        name: "Timing",
        side: "left",
        label: "Timing",
        icon: "♩",
        title: "Timing — BPM, SV / gimmicks & resnap tools",
    },
    {
        id: "structure",
        name: "Structure",
        side: "left",
        label: "Struct",
        icon: "▤",
        title: "Structure — sections & breaks",
    },
    {
        id: "history",
        name: "History",
        side: "left",
        label: "History",
        icon: "↺",
        title: "History — every Undo / Redo step; click one to go back to it",
    },
    {
        id: "setup",
        name: "Setup",
        side: "right",
        label: "Setup",
        icon: "ⓘ",
        title: "Setup — metadata, difficulty, assets & audio sync",
    },
    {
        id: "checks",
        name: "Checks",
        side: "right",
        label: "Checks",
        icon: "✓",
        title: "Checks — chart checker",
    },
    {
        id: "view",
        name: "View",
        side: "right",
        label: "View",
        icon: "◐",
        title: "View — zoom, playfield & audio visual",
    },
    {
        id: "collab",
        name: "Collab",
        side: "right",
        label: "Collab",
        icon: "⇄",
        title: "Collab — map together: session, mappers & chat",
    },
    {
        id: "plugins",
        name: "Plugins",
        side: "right",
        label: "Plugins",
        icon: "⧉",
        title: "Plugins — catalog & plugin windows",
    },
];

export function dockBlocksForSide(side: DockSide): DockBlockDef[] {
    return DOCK_BLOCKS.filter((b) => b.side === side);
}

export function dockBlockDef(id: DockBlockId): DockBlockDef {
    const def = DOCK_BLOCKS.find((b) => b.id === id);
    if (!def) throw new Error(`Unknown dock block: ${id}`);
    return def;
}

export interface DockWindowState {
    id: DockBlockId;
    x: number;
    y: number;
    z: number;
    collapsed: boolean;
}

export interface DockViewport {
    width: number;
    height: number;
}

export const DOCK_WINDOW_WIDTH = 300;
// Tool rail (56) + left strip (48) + gap
const LEFT_WINDOW_X = 112;
// Right strip (48) + gap
const RIGHT_WINDOW_MARGIN = 56;
const WINDOW_TOP = 50;
const CASCADE_STEP = 26;
const CASCADE_LIMIT = 6;

// Initial position for a newly opened dock window, cascading per side
export function initialDockWindowPos(
    side: DockSide,
    openOnSameSide: number,
    viewport: DockViewport,
): { x: number; y: number } {
    const cascade = (openOnSameSide % CASCADE_LIMIT) * CASCADE_STEP;
    const rawX =
        side === "left"
            ? LEFT_WINDOW_X + cascade
            : viewport.width -
              DOCK_WINDOW_WIDTH -
              RIGHT_WINDOW_MARGIN -
              cascade;
    const maxX = Math.max(8, viewport.width - DOCK_WINDOW_WIDTH - 8);
    return {
        x: Math.round(Math.min(maxX, Math.max(8, rawX))),
        y: Math.round(
            Math.min(Math.max(42, viewport.height - 80), WINDOW_TOP + cascade),
        ),
    };
}

// Opens the block window (or closes it if it is already open and on top)
export function toggleDockWindow(
    windows: readonly DockWindowState[],
    id: DockBlockId,
    topZ: number,
    nextZ: number,
    viewport: DockViewport,
    // Strip side that holds the block button (defaults to the block's own side)
    side: DockSide = dockBlockDef(id).side,
): DockWindowState[] {
    const existing = windows.find((w) => w.id === id);
    if (existing) {
        if (existing.z === topZ && !existing.collapsed) {
            return windows.filter((w) => w.id !== id);
        }
        return windows.map((w) =>
            w.id === id ? { ...w, z: nextZ, collapsed: false } : w,
        );
    }
    const sameSide = windows.filter((w) => dockBlockDef(w.id).side === side);
    const pos = initialDockWindowPos(side, sameSide.length, viewport);
    return [...windows, { id, x: pos.x, y: pos.y, z: nextZ, collapsed: false }];
}

export function closeDockWindow(
    windows: readonly DockWindowState[],
    id: DockBlockId,
): DockWindowState[] {
    return windows.filter((w) => w.id !== id);
}

export function patchDockWindow(
    windows: readonly DockWindowState[],
    id: DockBlockId,
    patch: Partial<Omit<DockWindowState, "id">>,
): DockWindowState[] {
    let changed = false;
    const next = windows.map((w) => {
        if (w.id !== id) return w;
        changed = true;
        return { ...w, ...patch };
    });
    return changed ? next : [...windows];
}

// --- Persistence (Settings.dockLayout) ---

const MIN_WINDOW_X = 8;
const MIN_WINDOW_Y = 42;
// Height kept reachable when clamping (the header must stay on screen)
const VISIBLE_WINDOW_HEIGHT = 72;

export interface SavedWindowPos {
    x: number;
    y: number;
    collapsed: boolean;
}

export interface SavedDockWindow extends SavedWindowPos {
    id: Exclude<DockBlockId, "plugins">;
}

export interface SavedPluginWindow extends SavedWindowPos {
    id: string;
}

export interface SavedPluginsCatalog {
    open: boolean;
    // null = default position next to the right dock strip
    x: number | null;
    y: number | null;
    collapsed: boolean;
}

export interface DockLayoutSettings {
    // "Docks" toggle (both strips + their windows)
    visible: boolean;
    // Open dock block windows, in opening order
    windows: SavedDockWindow[];
    plugins: SavedPluginsCatalog;
    // Open plugin windows, in opening order
    pluginWindows: SavedPluginWindow[];
}

export const DEFAULT_DOCK_LAYOUT: DockLayoutSettings = {
    visible: true,
    windows: [],
    plugins: { open: false, x: null, y: null, collapsed: false },
    pluginWindows: [],
};

export function cloneDefaultDockLayout(): DockLayoutSettings {
    return {
        visible: DEFAULT_DOCK_LAYOUT.visible,
        windows: [],
        plugins: { ...DEFAULT_DOCK_LAYOUT.plugins },
        pluginWindows: [],
    };
}

// Keeps a floating window's header reachable inside the viewport
export function clampFloatingPos(
    x: number,
    y: number,
    viewport: DockViewport,
    width: number = DOCK_WINDOW_WIDTH,
): { x: number; y: number } {
    const maxX = Math.max(
        MIN_WINDOW_X,
        viewport.width - Math.min(width, viewport.width - 16) - 8,
    );
    const maxY = Math.max(
        MIN_WINDOW_Y,
        viewport.height - VISIBLE_WINDOW_HEIGHT - 8,
    );
    return {
        x: Math.round(Math.min(maxX, Math.max(MIN_WINDOW_X, x))),
        y: Math.round(Math.min(maxY, Math.max(MIN_WINDOW_Y, y))),
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteOr<T>(value: unknown, fallback: T): number | T {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.round(value)
        : fallback;
}

function sanitizeWindowPos(
    raw: Record<string, unknown>,
): SavedWindowPos | null {
    const x = finiteOr(raw.x, null);
    const y = finiteOr(raw.y, null);
    if (x === null || y === null) return null;
    return { x, y, collapsed: raw.collapsed === true };
}

const SAVED_DOCK_IDS = new Set<string>(
    DOCK_BLOCKS.filter((b) => b.id !== "plugins").map((b) => b.id),
);

// Validates persisted layout: drops unknown/duplicate ids and invalid positions
export function sanitizeDockLayout(raw: unknown): DockLayoutSettings {
    const out = cloneDefaultDockLayout();
    if (!isRecord(raw)) return out;

    if (typeof raw.visible === "boolean") out.visible = raw.visible;

    if (Array.isArray(raw.windows)) {
        const seen = new Set<string>();
        for (const item of raw.windows) {
            if (!isRecord(item) || typeof item.id !== "string") continue;
            if (!SAVED_DOCK_IDS.has(item.id) || seen.has(item.id)) continue;
            const pos = sanitizeWindowPos(item);
            if (!pos) continue;
            seen.add(item.id);
            out.windows.push({
                id: item.id as SavedDockWindow["id"],
                ...pos,
            });
        }
    }

    if (isRecord(raw.plugins)) {
        out.plugins = {
            open: raw.plugins.open === true,
            x: finiteOr(raw.plugins.x, null),
            y: finiteOr(raw.plugins.y, null),
            collapsed: raw.plugins.collapsed === true,
        };
        if (out.plugins.x === null || out.plugins.y === null) {
            out.plugins.x = null;
            out.plugins.y = null;
        }
    }

    if (Array.isArray(raw.pluginWindows)) {
        const seen = new Set<string>();
        for (const item of raw.pluginWindows) {
            if (!isRecord(item) || typeof item.id !== "string") continue;
            const id = item.id.trim();
            if (!id || seen.has(id)) continue;
            const pos = sanitizeWindowPos(item);
            if (!pos) continue;
            seen.add(id);
            out.pluginWindows.push({ id, ...pos });
        }
    }

    return out;
}

// Rebuilds live dock windows from settings: clamps to the current viewport
// and restacks them in their saved order
export function restoreDockWindows(
    saved: readonly SavedDockWindow[],
    viewport: DockViewport,
    nextZ: () => number,
): DockWindowState[] {
    return saved.map((w) => {
        const pos = clampFloatingPos(w.x, w.y, viewport);
        return {
            id: w.id,
            x: pos.x,
            y: pos.y,
            z: nextZ(),
            collapsed: w.collapsed,
        };
    });
}

// Live windows → persisted shape (stacking order is not persisted)
export function toSavedDockWindows(
    windows: readonly DockWindowState[],
): SavedDockWindow[] {
    const out: SavedDockWindow[] = [];
    for (const w of windows) {
        if (w.id === "plugins") continue;
        out.push({ id: w.id, x: w.x, y: w.y, collapsed: w.collapsed });
    }
    return out;
}

// Re-clamps windows after a viewport resize; returns the same array when
// nothing moved
export function clampDockWindows<T extends { x: number; y: number }>(
    windows: readonly T[],
    viewport: DockViewport,
    width: number = DOCK_WINDOW_WIDTH,
): readonly T[] {
    let changed = false;
    const next = windows.map((w) => {
        const pos = clampFloatingPos(w.x, w.y, viewport, width);
        if (pos.x === w.x && pos.y === w.y) return w;
        changed = true;
        return { ...w, x: pos.x, y: pos.y };
    });
    return changed ? next : windows;
}

export function sameDockLayout(
    a: DockLayoutSettings,
    b: DockLayoutSettings,
): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}
