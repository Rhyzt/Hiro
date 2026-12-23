export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 2.5;
export const DEFAULT_ZOOM = 0.5;

const MAX_AUTO_LANE_WIDTH = 70; // px

export interface FieldLayout {
    laneWidth: number; // px
    hitY: number; // y of the judgment line
    noteHeight: number; // px
}

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

// Clamps scroll speed (px/ms) to a sensible editor range.
export function clampZoom(pxPerMs: number): number {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pxPerMs));
}

// Scroll speed (px per chart ms) drawn at a playback rate. Rate-independent:
// notes move as fast on screen as at 1.00x (closer together at faster
// rates), as when playing a rate in game. The stored speed is unchanged.
export function rateScrollSpeed(
    pxPerMs: number,
    playbackRate: number,
    rateIndependent: boolean,
): number {
    if (!rateIndependent || !(playbackRate > 0)) return pxPerMs;
    return pxPerMs / playbackRate;
}

// Closest the judgment line gets to the edge the notes leave through (px)
const MIN_HIT_EDGE_PX = 40;
// Farthest a custom hit position gets from that edge (fraction of the height)
export const MAX_HIT_POSITION = 0.6;

// Computes lane width, note height and judgment line position so any keymode
// (1K to 18K) fits comfortably inside the current canvas size.
// `hitPosition`: distance of the judgment line from the edge the notes leave
// through (bottom, or top with upscroll) as a fraction of the height; null
// keeps the default spot.
export function computeFieldLayout(
    width: number,
    height: number,
    keyCount: number,
    upscroll: boolean = false,
    preferredLaneWidth?: number,
    hitPosition: number | null = null,
): FieldLayout {
    const safeKeys = Math.max(1, keyCount);
    const margin = Math.min(32, Math.floor(width * 0.08));
    const available = Math.max(safeKeys * 8, width - margin);
    const maxFit = Math.max(8, Math.floor(available / safeKeys));
    const autoWidth = Math.max(8, Math.min(MAX_AUTO_LANE_WIDTH, maxFit));
    const laneWidth =
        preferredLaneWidth !== undefined &&
        Number.isFinite(preferredLaneWidth) &&
        preferredLaneWidth > 0
            ? Math.max(8, Math.min(maxFit, Math.round(preferredLaneWidth)))
            : autoWidth;

    const edgeSpace =
        hitPosition === null
            ? Math.max(64, Math.round(height * 0.14))
            : Math.max(
                  MIN_HIT_EDGE_PX,
                  Math.round(height * Math.min(MAX_HIT_POSITION, hitPosition)),
              );
    const hitY = upscroll
        ? Math.min(height - 40, edgeSpace)
        : Math.max(40, height - edgeSpace);
    const noteHeight = Math.max(10, Math.min(20, Math.round(laneWidth * 0.4)));

    return { laneWidth, hitY, noteHeight };
}

// Lane width of a keymode with no width set, in a pane `paneWidth` px wide
// (undefined: no pane has been shown yet)
export function autoLaneWidth(
    paneWidth: number | undefined,
    keyCount: number,
): number {
    if (paneWidth === undefined) return MAX_AUTO_LANE_WIDTH;
    return computeFieldLayout(paneWidth, 0, keyCount).laneWidth;
}

// Destination rectangle that fills [dstW, dstH] while keeping the image aspect
// ratio (CSS "object-fit: cover" behavior).
export function coverRect(
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
): Rect {
    if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) {
        return { x: 0, y: 0, width: 0, height: 0 };
    }
    const scale = Math.max(dstW / srcW, dstH / srcH);
    const width = srcW * scale;
    const height = srcH * scale;
    return {
        x: (dstW - width) / 2,
        y: (dstH - height) / 2,
        width,
        height,
    };
}

// Converts a time (ms) to a vertical position (px).
// Downscroll: future notes appear above hitY. Upscroll: future notes appear below hitY.
export function timeToY(
    t: number,
    currentTime: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    const dir = upscroll ? 1 : -1;
    return hitY + dir * (t - currentTime) * pxPerMs;
}

// Inverse of timeToY: converts a vertical position (px) to a time (ms).
export function yToTime(
    y: number,
    currentTime: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    const dir = upscroll ? 1 : -1;
    return ((y - hitY) * dir) / pxPerMs + currentTime;
}

export const DEFAULT_FIELD_ANCHOR = 0.5;

// X position (px) where the field starts. `anchor` is the field center as a
// fraction of the pane width (0.5 = centered); the field never leaves the pane.
export function fieldLeft(
    width: number,
    keyCount: number,
    laneWidth: number,
    anchor: number = DEFAULT_FIELD_ANCHOR,
): number {
    const fieldWidth = keyCount * laneWidth;
    const centered = (width - fieldWidth) / 2;
    if (anchor === DEFAULT_FIELD_ANCHOR || fieldWidth >= width) return centered;
    const wanted = anchor * width - fieldWidth / 2;
    return Math.min(width - fieldWidth, Math.max(0, wanted));
}

// Lane under the horizontal position x, or -1 if outside the field.
export function xToLane(
    x: number,
    x0: number,
    laneWidth: number,
    keyCount: number,
): number {
    const lane = Math.floor((x - x0) / laneWidth);
    return lane >= 0 && lane < keyCount ? lane : -1;
}
