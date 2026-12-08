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

export interface MinimapPlacement {
    left: number;
    width: number;
    // Side actually used (the other one when the preferred side has no room)
    side: MinimapSide;
}

function placeMinimapOnSide(
    stageWidth: number,
    x0: number,
    fieldWidth: number,
    side: MinimapSide,
): MinimapPlacement | null {
    const gap = 12;
    const edgeMargin = 6;

    if (side === "right") {
        const rightEdge = x0 + fieldWidth;
        const maxAllowed = Math.floor(
            stageWidth - rightEdge - gap - edgeMargin,
        );
        if (maxAllowed < 26) return null;
        const width = Math.min(54, maxAllowed);
        return { left: Math.ceil(rightEdge + gap), width, side };
    }

    const maxAllowed = Math.floor(x0 - gap - edgeMargin);
    if (maxAllowed < 26) return null;
    const width = Math.min(54, maxAllowed);
    return { left: Math.floor(x0 - gap - width), width, side };
}

// Places the minimap directly next to the playfield (left of lane 0, or right of the last lane).
// When the playfield was moved off-center and the preferred side has no room,
// the other side is tried. Returns null if neither side fits without overlap.
export function computeMinimapPlacement(
    stageWidth: number,
    stageHeight: number,
    keyCount: number,
    side: MinimapSide = "left",
    preferredLaneWidth?: number,
    fieldAnchor?: number,
): MinimapPlacement | null {
    const { laneWidth } = computeFieldLayout(
        stageWidth,
        stageHeight,
        keyCount,
        false,
        preferredLaneWidth,
    );
    const x0 = fieldLeft(stageWidth, keyCount, laneWidth, fieldAnchor);
    const fieldWidth = keyCount * laneWidth;

    return (
        placeMinimapOnSide(stageWidth, x0, fieldWidth, side) ??
        placeMinimapOnSide(
            stageWidth,
            x0,
            fieldWidth,
            side === "left" ? "right" : "left",
        )
    );
}
