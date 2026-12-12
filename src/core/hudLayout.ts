// Movable, scalable overlay elements drawn over a pane (playtest HUD,
// showcase overlay). Positions are the element's center as fractions of the
// pane, so they survive pane resizes; null keeps the element's default spot
// (which may follow the playfield, scroll direction...).

export interface HudElementLayout {
    x: number | null;
    y: number | null;
    scale: number;
    visible: boolean;
}

export type HudLayout<Id extends string> = Record<Id, HudElementLayout>;

export const MIN_HUD_SCALE = 0.4;
export const MAX_HUD_SCALE = 4;

export interface HudPoint {
    x: number;
    y: number;
}

// Unscaled size (px) of an element's box, around its center
export interface HudSize {
    w: number;
    h: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function round3(n: number): number {
    return Math.round(n * 1000) / 1000;
}

export function clampHudScale(scale: number): number {
    if (!Number.isFinite(scale)) return 1;
    return (
        Math.round(Math.min(MAX_HUD_SCALE, Math.max(MIN_HUD_SCALE, scale)) * 100) /
        100
    );
}

function sanitizeFraction(raw: unknown): number | null {
    if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
    return round3(Math.min(1, Math.max(0, raw)));
}

export function defaultHudElement(visible = true): HudElementLayout {
    return { x: null, y: null, scale: 1, visible };
}

export function sanitizeHudElement(
    raw: unknown,
    fallback: HudElementLayout,
): HudElementLayout {
    if (!isRecord(raw)) return { ...fallback };
    const x = sanitizeFraction(raw.x);
    const y = sanitizeFraction(raw.y);
    // A position needs both coordinates
    const hasPos = x !== null && y !== null;
    return {
        x: hasPos ? x : null,
        y: hasPos ? y : null,
        scale:
            typeof raw.scale === "number"
                ? clampHudScale(raw.scale)
                : fallback.scale,
        visible:
            typeof raw.visible === "boolean" ? raw.visible : fallback.visible,
    };
}

export function sanitizeHudLayout<Id extends string>(
    raw: unknown,
    ids: readonly Id[],
    defaults: HudLayout<Id>,
): HudLayout<Id> {
    const src = isRecord(raw) ? raw : {};
    const out = {} as HudLayout<Id>;
    for (const id of ids) out[id] = sanitizeHudElement(src[id], defaults[id]);
    return out;
}

// Patches one element; null resets it to `fallback`. Returns the same
// object when nothing changed.
export function setHudElement<Id extends string>(
    layout: HudLayout<Id>,
    id: Id,
    patch: Partial<HudElementLayout> | null,
    fallback: HudElementLayout,
): HudLayout<Id> {
    const prev = layout[id];
    const next =
        patch === null
            ? { ...fallback }
            : sanitizeHudElement({ ...prev, ...patch }, prev);
    if (
        next.x === prev.x &&
        next.y === prev.y &&
        next.scale === prev.scale &&
        next.visible === prev.visible
    ) {
        return layout;
    }
    return { ...layout, [id]: next };
}

// An element's unscaled box and scale, to keep all of it inside the pane
export interface HudExtent extends HudSize {
    scale: number;
}

function clampAxis(center: number, half: number, size: number): number {
    // Larger than the pane: centered (both edges overflow the same)
    if (half * 2 >= size) return size / 2;
    return Math.min(size - half, Math.max(half, center));
}

// Moves a center (px) so the whole scaled box stays inside the pane
export function clampHudCenter(
    center: HudPoint,
    extent: HudExtent,
    width: number,
    height: number,
): HudPoint {
    const scale = Number.isFinite(extent.scale) ? extent.scale : 1;
    return {
        x: clampAxis(center.x, (extent.w * scale) / 2, width),
        y: clampAxis(center.y, (extent.h * scale) / 2, height),
    };
}

// Center (px) of an element: its stored position or its default spot.
// With `extent`, a stored position is moved so the box is not cut by the
// pane edges (a smaller pane or a larger scale than when it was placed).
export function resolveHudCenter(
    el: HudElementLayout,
    defaultCenter: HudPoint,
    width: number,
    height: number,
    extent?: HudExtent,
): HudPoint {
    if (el.x === null || el.y === null) return defaultCenter;
    const center = { x: el.x * width, y: el.y * height };
    return extent ? clampHudCenter(center, extent, width, height) : center;
}

// Stored position for a center dragged to (px), kept inside the pane (the
// whole box when `extent` is given)
export function hudFractionFromPoint(
    point: HudPoint,
    width: number,
    height: number,
    extent?: HudExtent,
): { x: number; y: number } {
    const p = extent ? clampHudCenter(point, extent, width, height) : point;
    return {
        x: round3(Math.min(1, Math.max(0, width > 0 ? p.x / width : 0.5))),
        y: round3(Math.min(1, Math.max(0, height > 0 ? p.y / height : 0.5))),
    };
}
