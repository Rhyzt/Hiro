// Converts a time (ms) to a vertical position (px).
// hitY is the y of the judgment line; future notes appear above it.
export function timeToY(
    t: number,
    currentTime: number,
    pxPerMs: number,
    hitY: number,
): number {
    return hitY - (t - currentTime) * pxPerMs;
}

// Inverse of timeToY: converts a vertical position (px) to a time (ms).
export function yToTime(
    y: number,
    currentTime: number,
    pxPerMs: number,
    hitY: number,
): number {
    return (hitY - y) / pxPerMs + currentTime;
}

// X position (px) where the field starts, so it is centered.
export function fieldLeft(
    width: number,
    keyCount: number,
    laneWidth: number,
): number {
    return (width - keyCount * laneWidth) / 2;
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
