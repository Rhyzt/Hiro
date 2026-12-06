// Editor dock blocks: two icon strips (left / right) whose buttons toggle
// non-modal floating windows.

export type DockSide = "left" | "right";

export type DockBlockId =
    | "compose"
    | "hitsounds"
    | "timing"
    | "structure"
    | "setup"
    | "checks"
    | "view"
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
    const side = dockBlockDef(id).side;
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
