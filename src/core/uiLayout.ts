// Configurable editor layout: dock strips (buttons), dock zones (docked
// windows with tabs), per-block placement and the playfield position.
// Everything here is pure; persistence lives in Settings.uiLayout.

import {
    cloneDefaultDockLayout,
    DOCK_BLOCKS,
    dockBlockDef,
    restoreDockWindows,
    type DockBlockId,
    type DockLayoutSettings,
    type DockSide,
    type DockViewport,
    type DockWindowState,
} from "./dockLayout";
import {
    clampMinimapPositionFraction,
    clampMinimapWidth,
    defaultMinimapLayout,
    type MinimapLayout,
} from "./minimap";
import { DEFAULT_FIELD_ANCHOR, MAX_HIT_POSITION } from "./view";
import { setHudElement, type HudElementLayout } from "./hudLayout";
import {
    defaultPlaytestHud,
    sanitizePlaytestHud,
    type PlaytestHudElementId,
    type PlaytestHudLayout,
} from "./playtestHud";
import {
    defaultShowcaseLayout,
    sanitizeShowcaseLayout,
    type ShowcaseLayout,
} from "./showcase";

export type DockPlacement = "floating" | DockSide;
export type DockableBlockId = Exclude<DockBlockId, "plugins">;
// "editor": editor pane alone; "editorSplit": editor pane while the
// reference or playtest pane is open beside it
export type FieldPane = "editor" | "editorSplit" | "reference" | "playtest";
// Panes with a minimap (the playtest pane has none)
export type MinimapPane = Exclude<FieldPane, "playtest">;
// A zone column holds up to two stacked tab groups
export type DockSlot = "top" | "bottom";

export type StripItem =
    | { kind: "block"; id: DockBlockId }
    | { kind: "command"; commandId: string; label: string };

export interface DockBlockLayout {
    id: DockableBlockId;
    // Where the block reopens
    placement: DockPlacement;
    // Tab group inside the zone (only meaningful while docked)
    slot: DockSlot;
    open: boolean;
    // Floating position (kept while docked)
    x: number;
    y: number;
    collapsed: boolean;
}

export interface DockStackLayout {
    // Tab order of the blocks docked in this group
    order: DockableBlockId[];
    activeId: DockableBlockId | null;
}

export interface DockZoneLayout {
    width: number;
    // Height of the top group as a fraction of the column
    split: number;
    stacks: Record<DockSlot, DockStackLayout>;
}

export interface UiLayout {
    strips: Record<DockSide, StripItem[]>;
    zones: Record<DockSide, DockZoneLayout>;
    blocks: DockBlockLayout[];
    // Field center as a fraction of the pane width (0.5 = centered)
    fieldAnchor: Record<FieldPane, number>;
    // Playtest judgment line: distance from the edge the notes leave through
    // (bottom, or top with upscroll) as a fraction of the pane height; null
    // keeps the default spot
    playtestHitPosition: number | null;
    // FPS counter top-left corner as fractions of the editor stage;
    // null keeps the default spot (top right of the stage)
    fpsPosition: FpsPosition | null;
    // Minimap position, width and visibility per pane
    minimap: Record<MinimapPane, MinimapLayout>;
    // Playtest HUD: position, size and visibility of each element
    playtestHud: PlaytestHudLayout;
    // Showcase mode (recording): elements, background, map info, stickers
    showcase: ShowcaseLayout;
    // Side of the stage the playtest / reference pane takes (the mapping
    // field takes the other one)
    sidePaneSide: SidePaneSide;
}

export type SidePaneSide = "left" | "right";

export const DEFAULT_SIDE_PANE_SIDE: SidePaneSide = "right";

export interface FpsPosition {
    x: number;
    y: number;
}

export interface LayoutPreset {
    id: string;
    name: string;
    layout: UiLayout;
}

export const DOCK_SIDES: readonly DockSide[] = ["left", "right"];
export const DOCK_SLOTS: readonly DockSlot[] = ["top", "bottom"];
export const FIELD_PANES: readonly FieldPane[] = [
    "editor",
    "editorSplit",
    "reference",
    "playtest",
];
export const MINIMAP_PANES: readonly MinimapPane[] = [
    "editor",
    "editorSplit",
    "reference",
];

export const MIN_ZONE_WIDTH = 240;
export const MAX_ZONE_WIDTH = 560;
export const DEFAULT_ZONE_WIDTH = 300;
export const COLLAPSED_ZONE_WIDTH = 32;
// Stage width that must always stay available for the playfield
export const MIN_STAGE_WIDTH = 360;
// Tool rail (56) + both dock strips (56 each)
export const DOCK_CHROME_WIDTH = 168;
// Pointer distance from a window edge that docks a dragged window while
// customizing the layout
export const DOCK_DROP_EDGE = 160;
// The same outside customize mode: as wide as one button strip, so windows
// moved around the stage do not dock by accident
export const DOCK_DROP_EDGE_NARROW = 56;
// Vertical extent of the work area (top bar above, transport bar below)
export const DOCK_AREA_TOP = 38;
export const DOCK_AREA_BOTTOM_INSET = 44;
export const MIN_ZONE_SPLIT = 0.2;
export const MAX_ZONE_SPLIT = 0.8;
export const DEFAULT_ZONE_SPLIT = 0.5;
// Smallest height each stacked group keeps
export const MIN_STACK_HEIGHT = 120;
export const MAX_QUICK_ACTIONS = 8;
export const MAX_QUICK_LABEL = 12;
export const MAX_LAYOUT_PRESETS = 12;
export const MAX_PRESET_NAME = 32;

const DOCKABLE_IDS: readonly DockableBlockId[] = DOCK_BLOCKS.filter(
    (b) => b.id !== "plugins",
).map((b) => b.id as DockableBlockId);
const DOCKABLE_ID_SET = new Set<string>(DOCKABLE_IDS);
const ALL_BLOCK_ID_SET = new Set<string>(DOCK_BLOCKS.map((b) => b.id));

function clamp(n: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, n));
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function otherSide(side: DockSide): DockSide {
    return side === "left" ? "right" : "left";
}

function otherSlot(slot: DockSlot): DockSlot {
    return slot === "top" ? "bottom" : "top";
}

function emptyStack(): DockStackLayout {
    return { order: [], activeId: null };
}

function emptyZone(): DockZoneLayout {
    return {
        width: DEFAULT_ZONE_WIDTH,
        split: DEFAULT_ZONE_SPLIT,
        stacks: { top: emptyStack(), bottom: emptyStack() },
    };
}

function defaultBlock(id: DockableBlockId): DockBlockLayout {
    return {
        id,
        placement: "floating",
        slot: "top",
        open: false,
        x: 0,
        y: 0,
        collapsed: false,
    };
}

// Base for reading older data: panels a saved layout does not know, and
// settings from before layouts existed, stay floating as they always were.
// New installs and "Reset layout" use newInstallUiLayout instead.
export function defaultUiLayout(): UiLayout {
    const strips: Record<DockSide, StripItem[]> = { left: [], right: [] };
    for (const block of DOCK_BLOCKS) {
        strips[block.side].push({ kind: "block", id: block.id });
    }
    return {
        strips,
        zones: { left: emptyZone(), right: emptyZone() },
        blocks: DOCKABLE_IDS.map(defaultBlock),
        fieldAnchor: {
            editor: DEFAULT_FIELD_ANCHOR,
            editorSplit: DEFAULT_FIELD_ANCHOR,
            reference: DEFAULT_FIELD_ANCHOR,
            playtest: DEFAULT_FIELD_ANCHOR,
        },
        playtestHitPosition: null,
        fpsPosition: null,
        minimap: {
            editor: defaultMinimapLayout(),
            editorSplit: defaultMinimapLayout(),
            reference: defaultMinimapLayout(),
        },
        playtestHud: defaultPlaytestHud(),
        showcase: defaultShowcaseLayout(),
        sidePaneSide: DEFAULT_SIDE_PANE_SIDE,
    };
}

// Layout of new installs and of "Reset layout": nothing open, and every panel
// opens docked on the side of its strip button
export function newInstallUiLayout(): UiLayout {
    const base = defaultUiLayout();
    return normalizeZones({
        ...base,
        blocks: base.blocks.map((b) => ({
            ...b,
            placement: stripSideOf(base, b.id),
        })),
    });
}

// Applies a showcase change (same layout when nothing changed)
export function updateShowcaseLayout(
    layout: UiLayout,
    change: (prev: ShowcaseLayout) => ShowcaseLayout,
): UiLayout {
    const next = change(layout.showcase);
    return next === layout.showcase ? layout : { ...layout, showcase: next };
}

export function setPlaytestHudElement(
    layout: UiLayout,
    id: PlaytestHudElementId,
    patch: Partial<HudElementLayout> | null,
): UiLayout {
    const next = setHudElement(
        layout.playtestHud,
        id,
        patch,
        defaultPlaytestHud()[id],
    );
    return next === layout.playtestHud
        ? layout
        : { ...layout, playtestHud: next };
}

// Validates a stored minimap layout (missing or invalid fields fall back to
// the default: attached left of the playfield, 54 px wide, visible)
export function sanitizeMinimapLayout(raw: unknown): MinimapLayout {
    const fallback = defaultMinimapLayout();
    if (!isRecord(raw)) return fallback;
    const { position, width, hidden } = raw;
    return {
        position:
            position === "left" || position === "right"
                ? position
                : typeof position === "number" && Number.isFinite(position)
                  ? clampMinimapPositionFraction(position)
                  : fallback.position,
        width:
            typeof width === "number" ? clampMinimapWidth(width) : fallback.width,
        hidden: typeof hidden === "boolean" ? hidden : fallback.hidden,
    };
}

export function setMinimapLayout(
    layout: UiLayout,
    pane: MinimapPane,
    patch: Partial<MinimapLayout>,
): UiLayout {
    const prev = layout.minimap[pane];
    const next = sanitizeMinimapLayout({ ...prev, ...patch });
    if (
        next.position === prev.position &&
        next.width === prev.width &&
        next.hidden === prev.hidden
    ) {
        return layout;
    }
    return { ...layout, minimap: { ...layout.minimap, [pane]: next } };
}

// Keeps a stored FPS position inside the stage (fractions 0…1)
export function sanitizeFpsPosition(raw: unknown): FpsPosition | null {
    if (!isRecord(raw)) return null;
    const { x, y } = raw;
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return {
        x: Math.round(clamp(x, 0, 1) * 1000) / 1000,
        y: Math.round(clamp(y, 0, 1) * 1000) / 1000,
    };
}

export function setFpsPosition(
    layout: UiLayout,
    position: FpsPosition | null,
): UiLayout {
    const next = position === null ? null : sanitizeFpsPosition(position);
    const prev = layout.fpsPosition;
    if (prev === next || (prev && next && prev.x === next.x && prev.y === next.y)) {
        return layout;
    }
    return { ...layout, fpsPosition: next };
}

export function cloneUiLayout(layout: UiLayout): UiLayout {
    return JSON.parse(JSON.stringify(layout)) as UiLayout;
}

// Order-insensitive signature (block order follows window opening order)
function layoutSignature(layout: UiLayout): string {
    return JSON.stringify({
        ...layout,
        blocks: [...layout.blocks].sort((a, b) => a.id.localeCompare(b.id)),
    });
}

export function sameUiLayout(a: UiLayout, b: UiLayout): boolean {
    return layoutSignature(a) === layoutSignature(b);
}

export function clampFieldAnchor(anchor: number): number {
    if (!Number.isFinite(anchor)) return DEFAULT_FIELD_ANCHOR;
    return Math.round(clamp(anchor, 0, 1) * 1000) / 1000;
}

export function sanitizeHitPosition(raw: unknown): number | null {
    if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
    return Math.round(clamp(raw, 0, MAX_HIT_POSITION) * 1000) / 1000;
}

export function clampZoneWidthRaw(width: number): number {
    if (!Number.isFinite(width)) return DEFAULT_ZONE_WIDTH;
    return Math.round(clamp(width, MIN_ZONE_WIDTH, MAX_ZONE_WIDTH));
}

// Top group height fraction; with a known column height both groups keep at
// least MIN_STACK_HEIGHT
export function clampZoneSplit(split: number, columnHeight?: number): number {
    if (!Number.isFinite(split)) return DEFAULT_ZONE_SPLIT;
    let min = MIN_ZONE_SPLIT;
    if (columnHeight !== undefined && columnHeight > 0) {
        min = Math.max(min, MIN_STACK_HEIGHT / columnHeight);
    }
    if (min > DEFAULT_ZONE_SPLIT) return DEFAULT_ZONE_SPLIT;
    const max = Math.min(MAX_ZONE_SPLIT, 1 - min);
    return Math.round(clamp(split, min, max) * 1000) / 1000;
}

// Snaps to the pane center and thirds when the pointer is close to them
export function snapFieldAnchor(anchor: number, threshold = 0.025): number {
    const targets = [DEFAULT_FIELD_ANCHOR, 1 / 3, 2 / 3];
    for (const target of targets) {
        if (Math.abs(anchor - target) <= threshold) {
            return clampFieldAnchor(target);
        }
    }
    return clampFieldAnchor(anchor);
}

export function fieldAnchorFromPointer(
    clientX: number,
    paneLeft: number,
    paneWidth: number,
): number {
    if (paneWidth <= 0) return DEFAULT_FIELD_ANCHOR;
    return clampFieldAnchor((clientX - paneLeft) / paneWidth);
}

// Window edge a dragged window would dock to, or null when it is far from both
export function dockDropSide(
    clientX: number,
    viewportWidth: number,
    edge: number = DOCK_DROP_EDGE,
): DockSide | null {
    if (clientX <= edge) return "left";
    if (clientX >= viewportWidth - edge) return "right";
    return null;
}

export interface DockDropTarget {
    side: DockSide;
    slot: DockSlot;
}

export interface DockDropPreview extends DockDropTarget {
    // Part of the column the dropped window would occupy
    area: "full" | DockSlot;
}

// Group a dragged window would dock to: the edge picks the side and the
// vertical half of the work area picks the group. Null when far from both edges.
export function dockDropTarget(
    clientX: number,
    clientY: number,
    viewport: DockViewport,
    edge: number = DOCK_DROP_EDGE,
): DockDropTarget | null {
    const side = dockDropSide(clientX, viewport.width, edge);
    if (side === null) return null;
    const top = DOCK_AREA_TOP;
    const bottom = viewport.height - DOCK_AREA_BOTTOM_INSET;
    const slot: DockSlot = clientY < (top + bottom) / 2 ? "top" : "bottom";
    return { side, slot };
}

// Drop target plus the column area the window would take: half the column when
// the other group already has open tabs, the whole column otherwise
export function dockDropPreview(
    layout: UiLayout,
    clientX: number,
    clientY: number,
    viewport: DockViewport,
    edge: number = DOCK_DROP_EDGE,
): DockDropPreview | null {
    const target = dockDropTarget(clientX, clientY, viewport, edge);
    if (!target) return null;
    const otherHasTabs =
        dockedTabs(layout, target.side, otherSlot(target.slot)).length > 0;
    return { ...target, area: otherHasTabs ? target.slot : "full" };
}

// Insertion index for a vertical drag over strip items (given their centers)
export function stripDropIndex(centers: readonly number[], y: number): number {
    for (let i = 0; i < centers.length; i++) {
        if (y < centers[i]) return i;
    }
    return centers.length;
}

// --- Normalization ---

// Keeps zones consistent with block placement: every docked block has exactly
// one tab in the group of its placement and the active tab is an open one
function normalizeZones(layout: UiLayout): UiLayout {
    const zones = {} as Record<DockSide, DockZoneLayout>;
    for (const side of DOCK_SIDES) {
        const zone = layout.zones[side];
        const stacks = {} as Record<DockSlot, DockStackLayout>;
        for (const slot of DOCK_SLOTS) {
            const stack = zone.stacks[slot];
            const docked = layout.blocks.filter(
                (b) => b.placement === side && b.slot === slot,
            );
            const validIds = new Set<string>(docked.map((b) => b.id));
            const order: DockableBlockId[] = [];
            for (const id of stack.order) {
                if (validIds.has(id) && !order.includes(id)) order.push(id);
            }
            for (const b of docked) {
                if (!order.includes(b.id)) order.push(b.id);
            }
            const openIds = order.filter(
                (id) => layout.blocks.find((b) => b.id === id)?.open,
            );
            const activeId =
                stack.activeId !== null && openIds.includes(stack.activeId)
                    ? stack.activeId
                    : (openIds[0] ?? null);
            stacks[slot] = { order, activeId };
        }
        zones[side] = {
            width: clampZoneWidthRaw(zone.width),
            split: clampZoneSplit(zone.split),
            stacks,
        };
    }
    return { ...layout, zones };
}

// --- Migration & sanitizing ---

type FloatingBlockState = Pick<
    DockWindowState,
    "id" | "x" | "y" | "collapsed"
>;

// Mirrors live floating windows into the block list (windows first, in
// opening order); floating blocks without a window are marked closed
export function syncFloatingBlocks(
    layout: UiLayout,
    windows: readonly FloatingBlockState[],
): UiLayout {
    const byId = new Map(layout.blocks.map((b) => [b.id, b]));
    const next: DockBlockLayout[] = [];
    for (const win of windows) {
        if (win.id === "plugins") continue;
        const prev = byId.get(win.id);
        if (!prev) continue;
        byId.delete(win.id);
        next.push({
            id: win.id,
            placement: "floating",
            slot: prev.slot,
            open: true,
            x: win.x,
            y: win.y,
            collapsed: win.collapsed,
        });
    }
    for (const block of layout.blocks) {
        if (!byId.has(block.id)) continue;
        next.push(
            block.placement === "floating" ? { ...block, open: false } : block,
        );
    }
    return normalizeZones({ ...layout, blocks: next });
}

export function migrateFromDockLayout(dock: DockLayoutSettings): UiLayout {
    return syncFloatingBlocks(defaultUiLayout(), dock.windows);
}

export function sanitizeQuickLabel(label: unknown, fallback: string): string {
    const text = typeof label === "string" ? label.trim() : "";
    return (text || fallback).slice(0, MAX_QUICK_LABEL);
}

function finiteOr(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.round(value)
        : fallback;
}

function sanitizeStack(raw: unknown): DockStackLayout {
    const stack = isRecord(raw) ? raw : {};
    return {
        order: Array.isArray(stack.order)
            ? stack.order.filter(
                  (id): id is DockableBlockId =>
                      typeof id === "string" && DOCKABLE_ID_SET.has(id),
              )
            : [],
        activeId:
            typeof stack.activeId === "string" &&
            DOCKABLE_ID_SET.has(stack.activeId)
                ? (stack.activeId as DockableBlockId)
                : null,
    };
}

function sanitizeBlocks(raw: unknown): DockBlockLayout[] {
    const blocks: DockBlockLayout[] = [];
    const seen = new Set<string>();
    if (Array.isArray(raw)) {
        for (const item of raw) {
            if (!isRecord(item) || typeof item.id !== "string") continue;
            if (!DOCKABLE_ID_SET.has(item.id) || seen.has(item.id)) continue;
            seen.add(item.id);
            const placement =
                item.placement === "left" || item.placement === "right"
                    ? item.placement
                    : "floating";
            blocks.push({
                id: item.id as DockableBlockId,
                placement,
                slot: item.slot === "bottom" ? "bottom" : "top",
                open: item.open === true,
                x: finiteOr(item.x, 0),
                y: finiteOr(item.y, 0),
                collapsed: item.collapsed === true,
            });
        }
    }
    for (const id of DOCKABLE_IDS) {
        if (!seen.has(id)) blocks.push(defaultBlock(id));
    }
    return blocks;
}

function sanitizeStrips(raw: unknown): Record<DockSide, StripItem[]> {
    const strips: Record<DockSide, StripItem[]> = { left: [], right: [] };
    const seenBlocks = new Set<string>();
    const seenCommands = new Set<string>();
    const source = isRecord(raw) ? raw : {};
    let quickCount = 0;

    for (const side of DOCK_SIDES) {
        const list = source[side];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
            if (!isRecord(item)) continue;
            if (item.kind === "block") {
                if (
                    typeof item.id !== "string" ||
                    !ALL_BLOCK_ID_SET.has(item.id) ||
                    seenBlocks.has(item.id)
                ) {
                    continue;
                }
                seenBlocks.add(item.id);
                strips[side].push({
                    kind: "block",
                    id: item.id as DockBlockId,
                });
            } else if (item.kind === "command") {
                const commandId =
                    typeof item.commandId === "string"
                        ? item.commandId.trim()
                        : "";
                if (
                    !commandId ||
                    seenCommands.has(commandId) ||
                    quickCount >= MAX_QUICK_ACTIONS
                ) {
                    continue;
                }
                seenCommands.add(commandId);
                quickCount++;
                strips[side].push({
                    kind: "command",
                    commandId,
                    label: sanitizeQuickLabel(item.label, commandId),
                });
            }
        }
    }
    for (const block of DOCK_BLOCKS) {
        if (!seenBlocks.has(block.id)) {
            strips[block.side].push({ kind: "block", id: block.id });
        }
    }
    return strips;
}

// Validates a persisted layout. Without a layout (settings saved before the
// configurable UI existed) it is migrated from the legacy dock windows.
export function sanitizeUiLayout(
    raw: unknown,
    legacy: DockLayoutSettings = cloneDefaultDockLayout(),
): UiLayout {
    if (!isRecord(raw)) return migrateFromDockLayout(legacy);

    const zonesRaw = isRecord(raw.zones) ? raw.zones : {};
    const zones = {} as Record<DockSide, DockZoneLayout>;
    for (const side of DOCK_SIDES) {
        const z = isRecord(zonesRaw[side]) ? zonesRaw[side] : {};
        // Layouts saved before stacked groups kept one tab list per zone
        // (order/activeId): it becomes the top group
        const stacksRaw = isRecord(z.stacks) ? z.stacks : { top: z };
        const stacks = {} as Record<DockSlot, DockStackLayout>;
        for (const slot of DOCK_SLOTS) {
            stacks[slot] = sanitizeStack(stacksRaw[slot]);
        }
        zones[side] = {
            width: clampZoneWidthRaw(
                typeof z.width === "number" ? z.width : DEFAULT_ZONE_WIDTH,
            ),
            split: clampZoneSplit(
                typeof z.split === "number" ? z.split : DEFAULT_ZONE_SPLIT,
            ),
            stacks,
        };
    }

    const anchorRaw = isRecord(raw.fieldAnchor) ? raw.fieldAnchor : {};
    const fieldAnchor = {} as Record<FieldPane, number>;
    for (const pane of FIELD_PANES) {
        const v = anchorRaw[pane];
        fieldAnchor[pane] = clampFieldAnchor(
            typeof v === "number" ? v : DEFAULT_FIELD_ANCHOR,
        );
    }

    // Layouts saved before the minimap was movable keep the default
    const minimapRaw = isRecord(raw.minimap) ? raw.minimap : {};
    const minimap = {} as Record<MinimapPane, MinimapLayout>;
    for (const pane of MINIMAP_PANES) {
        minimap[pane] = sanitizeMinimapLayout(minimapRaw[pane]);
    }

    return normalizeZones({
        strips: sanitizeStrips(raw.strips),
        zones,
        blocks: sanitizeBlocks(raw.blocks),
        fieldAnchor,
        // Layouts saved before it was movable keep the default spot
        playtestHitPosition: sanitizeHitPosition(raw.playtestHitPosition),
        fpsPosition: sanitizeFpsPosition(raw.fpsPosition),
        minimap,
        // Layouts saved before the HUD was editable keep the default HUD
        playtestHud: sanitizePlaytestHud(raw.playtestHud),
        showcase: sanitizeShowcaseLayout(raw.showcase),
        // Layouts saved before the panes could swap keep the side pane right
        sidePaneSide:
            raw.sidePaneSide === "left" ? "left" : DEFAULT_SIDE_PANE_SIDE,
    });
}

// --- Dock block placement ---

export function blockLayout(
    layout: UiLayout,
    id: DockBlockId,
): DockBlockLayout | undefined {
    return layout.blocks.find((b) => b.id === id);
}

export function isBlockDocked(layout: UiLayout, id: DockBlockId): boolean {
    const block = blockLayout(layout, id);
    return block !== undefined && block.placement !== "floating";
}

// Strip side that currently holds the block's button
export function stripSideOf(layout: UiLayout, id: DockBlockId): DockSide {
    for (const side of DOCK_SIDES) {
        if (
            layout.strips[side].some((i) => i.kind === "block" && i.id === id)
        ) {
            return side;
        }
    }
    return dockBlockDef(id).side;
}

function patchBlock(
    layout: UiLayout,
    id: DockableBlockId,
    patch: Partial<Omit<DockBlockLayout, "id">>,
): UiLayout {
    return {
        ...layout,
        blocks: layout.blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    };
}

function withoutBlock(zone: DockZoneLayout, id: DockableBlockId): DockZoneLayout {
    return {
        ...zone,
        stacks: {
            top: {
                ...zone.stacks.top,
                order: zone.stacks.top.order.filter((i) => i !== id),
            },
            bottom: {
                ...zone.stacks.bottom,
                order: zone.stacks.bottom.order.filter((i) => i !== id),
            },
        },
    };
}

// Docks a block as the active tab of the given group (top by default)
export function dockBlock(
    layout: UiLayout,
    id: DockableBlockId,
    side: DockSide,
    slot: DockSlot = "top",
): UiLayout {
    if (!blockLayout(layout, id)) return layout;
    const moved = patchBlock(layout, id, {
        placement: side,
        slot,
        open: true,
        collapsed: false,
    });
    const zones = {
        left: withoutBlock(moved.zones.left, id),
        right: withoutBlock(moved.zones.right, id),
    };
    const stack = zones[side].stacks[slot];
    zones[side] = {
        ...zones[side],
        stacks: {
            ...zones[side].stacks,
            [slot]: { order: [...stack.order, id], activeId: id },
        },
    };
    return normalizeZones({ ...moved, zones });
}

export function undockBlock(
    layout: UiLayout,
    id: DockableBlockId,
    pos?: { x: number; y: number },
): UiLayout {
    if (!isBlockDocked(layout, id)) return layout;
    return normalizeZones(
        patchBlock(layout, id, {
            placement: "floating",
            open: true,
            collapsed: false,
            ...(pos ? { x: Math.round(pos.x), y: Math.round(pos.y) } : {}),
        }),
    );
}

export function closeDockedBlock(
    layout: UiLayout,
    id: DockableBlockId,
): UiLayout {
    if (!isBlockDocked(layout, id)) return layout;
    return normalizeZones(patchBlock(layout, id, { open: false }));
}

export function activateDockedBlock(
    layout: UiLayout,
    id: DockableBlockId,
): UiLayout {
    const block = blockLayout(layout, id);
    if (!block || block.placement === "floating") return layout;
    const side = block.placement;
    const opened = patchBlock(layout, id, { open: true });
    const zone = opened.zones[side];
    return normalizeZones({
        ...opened,
        zones: {
            ...opened.zones,
            [side]: {
                ...zone,
                stacks: {
                    ...zone.stacks,
                    [block.slot]: { ...zone.stacks[block.slot], activeId: id },
                },
            },
        },
    });
}

// Strip button on a docked block: hides it when its tab is the active one,
// otherwise shows it and makes it the active tab of its group
export function toggleDockedBlock(
    layout: UiLayout,
    id: DockableBlockId,
): UiLayout {
    const block = blockLayout(layout, id);
    if (!block || block.placement === "floating") return layout;
    const stack = layout.zones[block.placement].stacks[block.slot];
    if (block.open && stack.activeId === id) {
        return closeDockedBlock(layout, id);
    }
    return activateDockedBlock(layout, id);
}

// Open docked blocks of a group, in tab order
export function dockedTabs(
    layout: UiLayout,
    side: DockSide,
    slot: DockSlot,
): DockableBlockId[] {
    return layout.zones[side].stacks[slot].order.filter(
        (id) => blockLayout(layout, id)?.open,
    );
}

// Open blocks whose content is on screen: the active tab of each group (not
// while its zone is folded into a tab bar) and the expanded floating windows
export function visibleDockBlocks(
    layout: UiLayout,
    windows: readonly Pick<DockWindowState, "id" | "collapsed">[],
    foldedZones: Readonly<Record<DockSide, boolean>>,
): Set<DockBlockId> {
    const ids = new Set<DockBlockId>();
    for (const win of windows) {
        if (!win.collapsed) ids.add(win.id);
    }
    for (const side of DOCK_SIDES) {
        if (foldedZones[side]) continue;
        for (const slot of DOCK_SLOTS) {
            const { activeId } = layout.zones[side].stacks[slot];
            if (activeId !== null) ids.add(activeId);
        }
    }
    return ids;
}

// True when any group of the column has an open tab
export function zoneHasTabs(layout: UiLayout, side: DockSide): boolean {
    return DOCK_SLOTS.some(
        (slot) => layout.zones[side].stacks[slot].activeId !== null,
    );
}

// --- Zone widths ---

export function setZoneWidth(
    layout: UiLayout,
    side: DockSide,
    width: number,
): UiLayout {
    const next = clampZoneWidthRaw(width);
    if (layout.zones[side].width === next) return layout;
    return {
        ...layout,
        zones: {
            ...layout.zones,
            [side]: { ...layout.zones[side], width: next },
        },
    };
}

// Height fraction of the top group (clamped; pass the column height to keep
// both groups at least MIN_STACK_HEIGHT tall)
export function setZoneSplit(
    layout: UiLayout,
    side: DockSide,
    split: number,
    columnHeight?: number,
): UiLayout {
    const next = clampZoneSplit(split, columnHeight);
    if (layout.zones[side].split === next) return layout;
    return {
        ...layout,
        zones: {
            ...layout.zones,
            [side]: { ...layout.zones[side], split: next },
        },
    };
}

// Swaps the top and bottom groups of a column (blocks keep their tab order)
export function swapZoneStacks(layout: UiLayout, side: DockSide): UiLayout {
    const zone = layout.zones[side];
    const swapped: DockZoneLayout = {
        ...zone,
        split: clampZoneSplit(1 - zone.split),
        stacks: { top: zone.stacks.bottom, bottom: zone.stacks.top },
    };
    return normalizeZones({
        ...layout,
        blocks: layout.blocks.map((b) =>
            b.placement === side ? { ...b, slot: otherSlot(b.slot) } : b,
        ),
        zones: { ...layout.zones, [side]: swapped },
    });
}

export interface ResolvedZoneWidths {
    left: number;
    right: number;
    collapsed: Record<DockSide, boolean>;
}

// Widths actually rendered: zones without open tabs take no space and open
// zones shrink (or fold into a tab bar) so the stage keeps MIN_STAGE_WIDTH.
// When only one of the two fits, `keepSide` is the one that stays unfolded.
export function resolveZoneWidths(
    layout: UiLayout,
    viewportWidth: number,
    keepSide: DockSide = "left",
): ResolvedZoneWidths {
    const has = {
        left: zoneHasTabs(layout, "left"),
        right: zoneHasTabs(layout, "right"),
    };
    let left = has.left ? layout.zones.left.width : 0;
    let right = has.right ? layout.zones.right.width : 0;
    const collapsed = { left: false, right: false };
    const budget = Math.max(
        0,
        viewportWidth - DOCK_CHROME_WIDTH - MIN_STAGE_WIDTH,
    );

    let excess = left + right - budget;
    if (excess > 0) {
        const take = (width: number, floor: number, by: number) =>
            Math.min(by, Math.max(0, width - floor));
        if (left >= right) {
            const t = take(left, Math.max(right, MIN_ZONE_WIDTH), excess);
            left -= t;
            excess -= t;
        } else {
            const t = take(right, Math.max(left, MIN_ZONE_WIDTH), excess);
            right -= t;
            excess -= t;
        }
        if (excess > 0) {
            const tl = take(left, MIN_ZONE_WIDTH, Math.ceil(excess / 2));
            left -= tl;
            excess -= tl;
            const tr = take(right, MIN_ZONE_WIDTH, excess);
            right -= tr;
            excess -= tr;
            const tl2 = take(left, MIN_ZONE_WIDTH, excess);
            left -= tl2;
            excess -= tl2;
        }
        if (excess > 0) {
            // Even minimum widths do not fit: fold one zone into its tab bar
            const fold: DockSide =
                has.left && has.right
                    ? otherSide(keepSide)
                    : has.right
                      ? "right"
                      : "left";
            const kept = otherSide(fold);
            const keptWidth = has[kept]
                ? Math.min(
                      layout.zones[kept].width,
                      Math.max(MIN_ZONE_WIDTH, budget - COLLAPSED_ZONE_WIDTH),
                  )
                : 0;
            collapsed[fold] = true;
            left = fold === "left" ? COLLAPSED_ZONE_WIDTH : keptWidth;
            right = fold === "right" ? COLLAPSED_ZONE_WIDTH : keptWidth;
        }
    }
    return { left, right, collapsed };
}

// --- Dock strips ---

export interface StripSlot {
    side: DockSide;
    index: number;
}

// A panel docked on the side of its button follows it to the other strip, so
// it keeps opening next to it
function followStripButton(
    layout: UiLayout,
    id: DockBlockId,
    from: DockSide,
    to: DockSide,
): UiLayout {
    const block = blockLayout(layout, id);
    if (!block || from === to || block.placement !== from) return layout;
    return normalizeZones(patchBlock(layout, block.id, { placement: to }));
}

export function moveStripItem(
    layout: UiLayout,
    from: StripSlot,
    to: StripSlot,
): UiLayout {
    const item = layout.strips[from.side][from.index];
    if (!item) return layout;
    const strips: Record<DockSide, StripItem[]> = {
        left: [...layout.strips.left],
        right: [...layout.strips.right],
    };
    strips[from.side].splice(from.index, 1);
    let index = to.index;
    if (from.side === to.side && from.index < index) index -= 1;
    index = clamp(index, 0, strips[to.side].length);
    if (from.side === to.side && index === from.index) return layout;
    strips[to.side].splice(index, 0, item);
    const moved = { ...layout, strips };
    return item.kind === "block"
        ? followStripButton(moved, item.id, from.side, to.side)
        : moved;
}

export function moveStripItemToOtherSide(
    layout: UiLayout,
    side: DockSide,
    index: number,
): UiLayout {
    const target = otherSide(side);
    return moveStripItem(
        layout,
        { side, index },
        { side: target, index: layout.strips[target].length },
    );
}

export function quickActionCount(layout: UiLayout): number {
    let count = 0;
    for (const side of DOCK_SIDES) {
        for (const item of layout.strips[side]) {
            if (item.kind === "command") count++;
        }
    }
    return count;
}

export function hasQuickActions(layout: UiLayout): boolean {
    return quickActionCount(layout) > 0;
}

export function addQuickAction(
    layout: UiLayout,
    side: DockSide,
    commandId: string,
    label: string,
): UiLayout {
    const id = commandId.trim();
    if (!id || quickActionCount(layout) >= MAX_QUICK_ACTIONS) return layout;
    for (const s of DOCK_SIDES) {
        if (
            layout.strips[s].some(
                (i) => i.kind === "command" && i.commandId === id,
            )
        ) {
            return layout;
        }
    }
    return {
        ...layout,
        strips: {
            ...layout.strips,
            [side]: [
                ...layout.strips[side],
                {
                    kind: "command",
                    commandId: id,
                    label: sanitizeQuickLabel(label, id),
                },
            ],
        },
    };
}

// Only quick actions can be removed; dock block buttons can only be moved
export function removeStripItem(
    layout: UiLayout,
    side: DockSide,
    index: number,
): UiLayout {
    const item = layout.strips[side][index];
    if (!item || item.kind !== "command") return layout;
    return {
        ...layout,
        strips: {
            ...layout.strips,
            [side]: layout.strips[side].filter((_, i) => i !== index),
        },
    };
}

export function renameQuickAction(
    layout: UiLayout,
    commandId: string,
    label: string,
): UiLayout {
    const strips: Record<DockSide, StripItem[]> = {
        left: layout.strips.left,
        right: layout.strips.right,
    };
    for (const side of DOCK_SIDES) {
        strips[side] = layout.strips[side].map((item) =>
            item.kind === "command" && item.commandId === commandId
                ? {
                      ...item,
                      label: sanitizeQuickLabel(label, item.label),
                  }
                : item,
        );
    }
    return { ...layout, strips };
}

const LABEL_VERBS = /^(toggle|show|open|reset|add|run|manage|change)\s+/i;

// Short strip label from a palette command title
export function suggestQuickLabel(title: string): string {
    const stripped = title
        .replace(LABEL_VERBS, "")
        .replace(/\(.*?\)/g, "")
        .replace(/[….]+$/g, "")
        .trim();
    const word = stripped.split(/\s+/)[0] ?? "";
    return sanitizeQuickLabel(word, title.trim());
}

// --- Playfield position ---

export function setFieldAnchor(
    layout: UiLayout,
    pane: FieldPane,
    anchor: number,
): UiLayout {
    const next = clampFieldAnchor(anchor);
    if (layout.fieldAnchor[pane] === next) return layout;
    return { ...layout, fieldAnchor: { ...layout.fieldAnchor, [pane]: next } };
}

// null: back to the default spot
export function setPlaytestHitPosition(
    layout: UiLayout,
    position: number | null,
): UiLayout {
    const next = sanitizeHitPosition(position);
    if (layout.playtestHitPosition === next) return layout;
    return { ...layout, playtestHitPosition: next };
}

// --- Mapping field / side pane order ---

export function setSidePaneSide(
    layout: UiLayout,
    side: SidePaneSide,
): UiLayout {
    if (layout.sidePaneSide === side) return layout;
    return { ...layout, sidePaneSide: side };
}

// --- Live windows <-> layout ---

export function floatingWindowsFromLayout(
    layout: UiLayout,
    viewport: DockViewport,
    nextZ: () => number,
): DockWindowState[] {
    return restoreDockWindows(
        layout.blocks
            .filter((b) => b.placement === "floating" && b.open)
            .map((b) => ({
                id: b.id,
                x: b.x,
                y: b.y,
                collapsed: b.collapsed,
            })),
        viewport,
        nextZ,
    );
}

// --- Presets ---

export function normalizePresetName(name: string): string {
    return name.replace(/\s+/g, " ").trim().slice(0, MAX_PRESET_NAME);
}

function uniquePresetName(
    presets: readonly LayoutPreset[],
    name: string,
    ignoreId?: string,
): string {
    const taken = new Set(
        presets
            .filter((p) => p.id !== ignoreId)
            .map((p) => p.name.toLowerCase()),
    );
    if (!taken.has(name.toLowerCase())) return name;
    for (let n = 2; n < 100; n++) {
        const suffix = ` (${n})`;
        const candidate = name.slice(0, MAX_PRESET_NAME - suffix.length) + suffix;
        if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return name;
}

function nextPresetId(presets: readonly LayoutPreset[]): string {
    let max = 0;
    for (const p of presets) {
        const match = /^preset-(\d+)$/.exec(p.id);
        if (match) max = Math.max(max, Number(match[1]));
    }
    return `preset-${max + 1}`;
}

export function sanitizeLayoutPresets(raw: unknown): LayoutPreset[] {
    if (!Array.isArray(raw)) return [];
    const out: LayoutPreset[] = [];
    const ids = new Set<string>();
    for (const item of raw) {
        if (out.length >= MAX_LAYOUT_PRESETS) break;
        if (
            !isRecord(item) ||
            typeof item.id !== "string" ||
            typeof item.name !== "string" ||
            !isRecord(item.layout)
        ) {
            continue;
        }
        const id = item.id.trim();
        const name = normalizePresetName(item.name);
        if (!id || !name || ids.has(id)) continue;
        ids.add(id);
        out.push({
            id,
            name: uniquePresetName(out, name),
            layout: sanitizeUiLayout(item.layout),
        });
    }
    return out;
}

export function sanitizeActivePresetId(
    raw: unknown,
    presets: readonly LayoutPreset[],
): string | null {
    return typeof raw === "string" && presets.some((p) => p.id === raw)
        ? raw
        : null;
}

// Returns null when the name is empty or the preset limit is reached
export function savePreset(
    presets: readonly LayoutPreset[],
    name: string,
    layout: UiLayout,
): { presets: LayoutPreset[]; id: string } | null {
    const clean = normalizePresetName(name);
    if (!clean || presets.length >= MAX_LAYOUT_PRESETS) return null;
    const id = nextPresetId(presets);
    return {
        id,
        presets: [
            ...presets,
            {
                id,
                name: uniquePresetName(presets, clean),
                layout: cloneUiLayout(layout),
            },
        ],
    };
}

export function updatePreset(
    presets: readonly LayoutPreset[],
    id: string,
    layout: UiLayout,
): LayoutPreset[] {
    return presets.map((p) =>
        p.id === id ? { ...p, layout: cloneUiLayout(layout) } : p,
    );
}

export function renamePreset(
    presets: readonly LayoutPreset[],
    id: string,
    name: string,
): LayoutPreset[] {
    const clean = normalizePresetName(name);
    if (!clean) return [...presets];
    return presets.map((p) =>
        p.id === id
            ? { ...p, name: uniquePresetName(presets, clean, id) }
            : p,
    );
}

export function deletePreset(
    presets: readonly LayoutPreset[],
    id: string,
): LayoutPreset[] {
    return presets.filter((p) => p.id !== id);
}

// --- Sharing presets (.hirolayout.json file or clipboard text) ---

export const SHARED_LAYOUT_FORMAT = "hiro-layout";
export const SHARED_LAYOUT_VERSION = 1;
export const SHARED_LAYOUT_EXTENSION = "hirolayout.json";

export function exportLayoutPreset(preset: LayoutPreset): string {
    return JSON.stringify(
        {
            format: SHARED_LAYOUT_FORMAT,
            version: SHARED_LAYOUT_VERSION,
            name: preset.name,
            layout: preset.layout,
        },
        null,
        4,
    );
}

// Validates a shared preset (unknown or damaged data is dropped exactly as
// when settings load); null when the text is not a Hiro layout
export function parseSharedLayout(
    text: string,
): { name: string; layout: UiLayout } | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text.trim());
    } catch {
        return null;
    }
    if (
        !isRecord(raw) ||
        raw.format !== SHARED_LAYOUT_FORMAT ||
        typeof raw.version !== "number" ||
        raw.version > SHARED_LAYOUT_VERSION ||
        !isRecord(raw.layout)
    ) {
        return null;
    }
    const name =
        typeof raw.name === "string"
            ? normalizePresetName(raw.name)
            : "";
    return {
        name: name || "Imported layout",
        layout: sanitizeUiLayout(raw.layout),
    };
}

// Safe file name for an exported preset
export function sharedLayoutFileName(name: string): string {
    const base =
        name
            .replace(/[\\/:*?"<>|]+/g, " ")
            .replace(/\s+/g, " ")
            .trim() || "layout";
    return `${base}.${SHARED_LAYOUT_EXTENSION}`;
}

export function findPreset(
    presets: readonly LayoutPreset[],
    id: string | null,
): LayoutPreset | undefined {
    return id === null ? undefined : presets.find((p) => p.id === id);
}
