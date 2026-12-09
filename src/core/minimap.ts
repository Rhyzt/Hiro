import { computeFieldLayout, fieldLeft, yToTime } from "./view";

export const MINIMAP_PAD = 8; // px top/bottom margin
export const DEFAULT_MINIMAP_PX_PER_MS = 0.025; // ~24 s visible on a 600 px canvas
const MIN_MINIMAP_PX_PER_MS = 0.004;
const MAX_MINIMAP_PX_PER_MS = 0.08;

export function clampMinimapScale(pxPerMs: number): number {
    return Math.min(
        MAX_MINIMAP_PX_PER_MS,
        Math.max(MIN_MINIMAP_PX_PER_MS, pxPerMs),
    );
}

// How many ms fit in the minimap at the current height and scale.
export function minimapSpanMs(
    height: number,
    pxPerMs: number,
    maxTime: number,
    pad: number = MINIMAP_PAD,
): number {
    const usable = Math.max(1, height - pad * 2);
    const rawSpan = usable / Math.max(MIN_MINIMAP_PX_PER_MS, pxPerMs);
    if (maxTime <= 0) return rawSpan;
    return Math.min(maxTime, rawSpan);
}

export function clampMinimapStart(
    startMs: number,
    maxTime: number,
    spanMs: number,
): number {
    const maxStart = Math.max(0, maxTime - spanMs);
    return Math.min(maxStart, Math.max(0, startMs));
}

// Keeps `currentTime` within a comfortable vertical band (15%..55% from bottom)
// so moving forward always keeps upcoming patterns visible ahead.
export function followMinimapStart(
    viewStartMs: number,
    currentTime: number,
    maxTime: number,
    spanMs: number,
): number {
    const lowBand = viewStartMs + spanMs * 0.15;
    const highBand = viewStartMs + spanMs * 0.55;
    let next = viewStartMs;
    if (currentTime < lowBand) next = currentTime - spanMs * 0.15;
    else if (currentTime > highBand) next = currentTime - spanMs * 0.55;
    return clampMinimapStart(next, maxTime, spanMs);
}

// Converts a song time (ms) to a Y coordinate inside [viewStartMs, viewStartMs + spanMs].
// Downscroll: bottom = viewStartMs, top = viewStartMs + spanMs.
// Upscroll: top = viewStartMs, bottom = viewStartMs + spanMs.
export function minimapTimeToY(
    time: number,
    viewStartMs: number,
    spanMs: number,
    height: number,
    pad: number = MINIMAP_PAD,
    upscroll: boolean = false,
): number {
    const usable = height - pad * 2;
    if (spanMs <= 0 || usable <= 0) return upscroll ? pad : height - pad;
    const ratio = (time - viewStartMs) / spanMs;
    return upscroll ? pad + ratio * usable : height - pad - ratio * usable;
}

// Inverse of minimapTimeToY: converts a Y coordinate to a clamped song time (ms).
export function minimapYToTime(
    y: number,
    viewStartMs: number,
    spanMs: number,
    height: number,
    pad: number = MINIMAP_PAD,
    upscroll: boolean = false,
): number {
    const usable = height - pad * 2;
    if (spanMs <= 0 || usable <= 0) return viewStartMs;
    const raw = upscroll ? (y - pad) / usable : (height - pad - y) / usable;
    const ratio = Math.min(1, Math.max(0, raw));
    return viewStartMs + ratio * spanMs;
}

// Time window [startMs, endMs] currently visible on a Field of the same height.
export function minimapVisibleRange(
    currentTime: number,
    pxPerMs: number,
    height: number,
    upscroll: boolean = false,
): { startMs: number; endMs: number } {
    const { hitY } = computeFieldLayout(600, height, 4, upscroll);
    const t0 = yToTime(0, currentTime, pxPerMs, hitY, upscroll);
    const tH = yToTime(height, currentTime, pxPerMs, hitY, upscroll);
    return { startMs: Math.min(t0, tH), endMs: Math.max(t0, tH) };
}

export type MinimapSide = "left" | "right";

// "left" / "right": attached to that side of the playfield (follows it when
// the playfield moves). A number: free position, the minimap center as a
// fraction of the pane width.
export type MinimapPosition = MinimapSide | number;

export interface MinimapLayout {
    position: MinimapPosition;
    width: number;
    hidden: boolean;
}

export const MIN_MINIMAP_WIDTH = 26;
export const MAX_MINIMAP_WIDTH = 160;
export const DEFAULT_MINIMAP_WIDTH = 54;
// Gap between an attached minimap and the playfield
const MINIMAP_FIELD_GAP = 12;
// Smallest distance kept from the pane edges
const MINIMAP_EDGE_MARGIN = 6;
// Pointer distance that snaps a dragged minimap to a target
export const MINIMAP_SNAP_PX = 16;

export function defaultMinimapLayout(): MinimapLayout {
    return { position: "left", width: DEFAULT_MINIMAP_WIDTH, hidden: false };
}

export function clampMinimapWidth(width: number): number {
    if (!Number.isFinite(width)) return DEFAULT_MINIMAP_WIDTH;
    return Math.round(
        Math.min(MAX_MINIMAP_WIDTH, Math.max(MIN_MINIMAP_WIDTH, width)),
    );
}

export function clampMinimapPositionFraction(fraction: number): number {
    if (!Number.isFinite(fraction)) return 0.5;
    return Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 1000;
}

export interface MinimapPlacement {
    left: number;
    width: number;
    // Side of the playfield the minimap sits on (the other one when the
    // preferred side has no room); decides the inner padding and scrollbar
    side: MinimapSide;
}

function placeMinimapOnSide(
    stageWidth: number,
    x0: number,
    fieldWidth: number,
    side: MinimapSide,
    desiredWidth: number = DEFAULT_MINIMAP_WIDTH,
): MinimapPlacement | null {
    const gap = MINIMAP_FIELD_GAP;
    const edgeMargin = MINIMAP_EDGE_MARGIN;

    if (side === "right") {
        const rightEdge = x0 + fieldWidth;
        const maxAllowed = Math.floor(
            stageWidth - rightEdge - gap - edgeMargin,
        );
        if (maxAllowed < MIN_MINIMAP_WIDTH) return null;
        const width = Math.min(desiredWidth, maxAllowed);
        return { left: Math.ceil(rightEdge + gap), width, side };
    }

    const maxAllowed = Math.floor(x0 - gap - edgeMargin);
    if (maxAllowed < MIN_MINIMAP_WIDTH) return null;
    const width = Math.min(desiredWidth, maxAllowed);
    return { left: Math.floor(x0 - gap - width), width, side };
}

function placeAttached(
    stageWidth: number,
    x0: number,
    fieldWidth: number,
    side: MinimapSide,
    width: number,
): MinimapPlacement | null {
    return (
        placeMinimapOnSide(stageWidth, x0, fieldWidth, side, width) ??
        placeMinimapOnSide(
            stageWidth,
            x0,
            fieldWidth,
            side === "left" ? "right" : "left",
            width,
        )
    );
}

interface FieldSpan {
    x0: number;
    fieldWidth: number;
}

function fieldSpan(
    stageWidth: number,
    stageHeight: number,
    keyCount: number,
    preferredLaneWidth?: number,
    fieldAnchor?: number,
): FieldSpan {
    const { laneWidth } = computeFieldLayout(
        stageWidth,
        stageHeight,
        keyCount,
        false,
        preferredLaneWidth,
    );
    return {
        x0: fieldLeft(stageWidth, keyCount, laneWidth, fieldAnchor),
        fieldWidth: keyCount * laneWidth,
    };
}

function toMinimapLayout(
    layout: MinimapLayout | MinimapSide | undefined,
): MinimapLayout {
    if (layout === undefined) return defaultMinimapLayout();
    if (typeof layout === "string") {
        return { ...defaultMinimapLayout(), position: layout };
    }
    return layout;
}

// Places the minimap next to the playfield (left of lane 0, or right of the
// last lane) or at its free position. An attached minimap whose side has no
// room tries the other side; a free one that would cover the playfield is
// drawn attached to the nearest side instead (its stored position is kept).
// Returns null if nothing fits without overlap.
export function computeMinimapPlacement(
    stageWidth: number,
    stageHeight: number,
    keyCount: number,
    layout: MinimapLayout | MinimapSide = "left",
    preferredLaneWidth?: number,
    fieldAnchor?: number,
): MinimapPlacement | null {
    const mm = toMinimapLayout(layout);
    const width = clampMinimapWidth(mm.width);
    const { x0, fieldWidth } = fieldSpan(
        stageWidth,
        stageHeight,
        keyCount,
        preferredLaneWidth,
        fieldAnchor,
    );

    if (typeof mm.position === "string") {
        return placeAttached(stageWidth, x0, fieldWidth, mm.position, width);
    }

    const fieldCenter = x0 + fieldWidth / 2;
    const center = clampMinimapPositionFraction(mm.position) * stageWidth;
    const nearest: MinimapSide = center < fieldCenter ? "left" : "right";
    const maxWidth = Math.floor(stageWidth - MINIMAP_EDGE_MARGIN * 2);
    if (maxWidth < MIN_MINIMAP_WIDTH) return null;
    const freeWidth = Math.min(width, maxWidth);
    const left = Math.round(
        Math.min(
            stageWidth - MINIMAP_EDGE_MARGIN - freeWidth,
            Math.max(MINIMAP_EDGE_MARGIN, center - freeWidth / 2),
        ),
    );
    const overlapsField = left < x0 + fieldWidth && left + freeWidth > x0;
    if (overlapsField) {
        return placeAttached(stageWidth, x0, fieldWidth, nearest, width);
    }
    return { left, width: freeWidth, side: nearest };
}

// Position for a minimap dragged so its center sits at `centerX` (px from the
// pane's left edge): snaps to "attached left/right" and to the pane edges, and
// attaches to the nearest side when dropped over the playfield.
export function snapMinimapPosition(
    centerX: number,
    width: number,
    stageWidth: number,
    stageHeight: number,
    keyCount: number,
    preferredLaneWidth?: number,
    fieldAnchor?: number,
    threshold: number = MINIMAP_SNAP_PX,
): MinimapPosition {
    if (stageWidth <= 0) return "left";
    const w = clampMinimapWidth(width);
    const { x0, fieldWidth } = fieldSpan(
        stageWidth,
        stageHeight,
        keyCount,
        preferredLaneWidth,
        fieldAnchor,
    );
    const attachedLeft = x0 - MINIMAP_FIELD_GAP - w / 2;
    const attachedRight = x0 + fieldWidth + MINIMAP_FIELD_GAP + w / 2;
    if (Math.abs(centerX - attachedLeft) <= threshold) return "left";
    if (Math.abs(centerX - attachedRight) <= threshold) return "right";

    const overlapsField =
        centerX + w / 2 > x0 && centerX - w / 2 < x0 + fieldWidth;
    if (overlapsField) {
        return centerX < x0 + fieldWidth / 2 ? "left" : "right";
    }

    const leftEdge = MINIMAP_EDGE_MARGIN + w / 2;
    const rightEdge = stageWidth - MINIMAP_EDGE_MARGIN - w / 2;
    let target = centerX;
    if (Math.abs(centerX - leftEdge) <= threshold) target = leftEdge;
    else if (Math.abs(centerX - rightEdge) <= threshold) target = rightEdge;
    return clampMinimapPositionFraction(target / stageWidth);
}

// Where the customize handle shows a minimap that has no room right now, so
// it can still be dragged somewhere free
export function minimapFallbackCenter(
    layout: MinimapLayout,
    stageWidth: number,
    stageHeight: number,
    keyCount: number,
    preferredLaneWidth?: number,
    fieldAnchor?: number,
): number {
    const w = clampMinimapWidth(layout.width);
    let center: number;
    if (typeof layout.position === "number") {
        center = clampMinimapPositionFraction(layout.position) * stageWidth;
    } else {
        const { x0, fieldWidth } = fieldSpan(
            stageWidth,
            stageHeight,
            keyCount,
            preferredLaneWidth,
            fieldAnchor,
        );
        center =
            layout.position === "left"
                ? x0 - MINIMAP_FIELD_GAP - w / 2
                : x0 + fieldWidth + MINIMAP_FIELD_GAP + w / 2;
    }
    return Math.min(stageWidth - w / 2, Math.max(w / 2, center));
}

// Width and position after dragging the outer resize edge to `pointerX`
// (px from the pane's left edge). The edge facing the playfield stays put; a
// free minimap moves its center so that edge does not shift.
export function resizeMinimapLayout(
    layout: MinimapLayout,
    placement: MinimapPlacement,
    pointerX: number,
    stageWidth: number,
): Pick<MinimapLayout, "position" | "width"> {
    const fixedEdge =
        placement.side === "left"
            ? placement.left + placement.width
            : placement.left;
    const width = clampMinimapWidth(Math.abs(fixedEdge - pointerX));
    if (typeof layout.position !== "number" || stageWidth <= 0) {
        return { position: layout.position, width };
    }
    const center =
        placement.side === "left" ? fixedEdge - width / 2 : fixedEdge + width / 2;
    return {
        position: clampMinimapPositionFraction(center / stageWidth),
        width,
    };
}
