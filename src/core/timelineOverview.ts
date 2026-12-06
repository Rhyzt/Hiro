import type { Chart, Note } from "./model";

export const OVERVIEW_PAD_X = 6;
export const BOOKMARK_MATCH_MS = 20;
export const PREV_BOOKMARK_GRACE_MS = 500;

export interface DensityPoint {
    timeMs: number;
    riceNps: number;
    lnNps: number;
    totalNps: number;
}

export interface DensityGraph {
    points: DensityPoint[];
    maxNps: number;
    avgNps: number;
}

// Computes true notes-per-second (NPS) across `bucketCount` evenly spaced
// sample positions using a 1000 ms sliding window centered on each sample.
// Assumes `notes` are sorted by ascending `time`.
export function buildDensityGraph(
    notes: readonly Note[],
    maxTime: number,
    bucketCount: number,
): DensityGraph {
    if (maxTime <= 0 || bucketCount <= 0) {
        return { points: [], maxNps: 0, avgNps: 0 };
    }

    const halfWindow = 500; // 1000 ms window -> count equals notes per second
    const points: DensityPoint[] = new Array(bucketCount);
    let left = 0;
    let right = 0;
    let riceInWindow = 0;
    let lnInWindow = 0;
    let maxNps = 0;
    let sumActive = 0;
    let activeCount = 0;

    for (let i = 0; i < bucketCount; i++) {
        const center = ((i + 0.5) / bucketCount) * maxTime;
        const winStart = center - halfWindow;
        const winEnd = center + halfWindow;

        while (right < notes.length && notes[right].time <= winEnd) {
            if (notes[right].type === "ln") lnInWindow++;
            else riceInWindow++;
            right++;
        }
        while (left < right && notes[left].time < winStart) {
            if (notes[left].type === "ln") lnInWindow--;
            else riceInWindow--;
            left++;
        }

        const totalNps = riceInWindow + lnInWindow;
        if (totalNps > maxNps) maxNps = totalNps;
        if (totalNps > 0) {
            sumActive += totalNps;
            activeCount++;
        }

        points[i] = {
            timeMs: center,
            riceNps: riceInWindow,
            lnNps: lnInWindow,
            totalNps,
        };
    }

    const avgNps =
        activeCount > 0 ? Math.round((sumActive / activeCount) * 10) / 10 : 0;
    return { points, maxNps, avgNps };
}

export function overviewTimeToX(
    time: number,
    maxTime: number,
    width: number,
    padX: number = OVERVIEW_PAD_X,
): number {
    const usable = width - padX * 2;
    if (maxTime <= 0 || usable <= 0) return padX;
    const ratio = Math.min(1, Math.max(0, time / maxTime));
    return padX + ratio * usable;
}

export function overviewXToTime(
    x: number,
    maxTime: number,
    width: number,
    padX: number = OVERVIEW_PAD_X,
): number {
    const usable = width - padX * 2;
    if (maxTime <= 0 || usable <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (x - padX) / usable));
    return ratio * maxTime;
}

// Returns the index of the closest bookmark within `toleranceMs`, or -1.
export function findBookmarkNear(
    bookmarks: readonly number[] | undefined,
    time: number,
    toleranceMs: number = BOOKMARK_MATCH_MS,
): number {
    if (!bookmarks || bookmarks.length === 0) return -1;
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < bookmarks.length; i++) {
        const dist = Math.abs(bookmarks[i] - time);
        if (dist <= toleranceMs && dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
        }
    }
    return bestIdx;
}

// Toggles a bookmark at `time` (ms): removes an existing nearby bookmark,
// or inserts a new sorted one.
export function toggleBookmark(
    chart: Chart,
    time: number,
    toleranceMs: number = BOOKMARK_MATCH_MS,
): Chart {
    if (!Number.isFinite(time) || time < 0) return chart;
    const rounded = Math.round(time);
    const current = chart.bookmarks ?? [];
    const nearIdx = findBookmarkNear(current, rounded, toleranceMs);

    if (nearIdx !== -1) {
        const next = current.filter((_, i) => i !== nearIdx);
        return { ...chart, bookmarks: next };
    }

    const next = [...current, rounded].sort((a, b) => a - b);
    return { ...chart, bookmarks: next };
}

export function nextBookmark(
    bookmarks: readonly number[] | undefined,
    currentTime: number,
): number | null {
    if (!bookmarks || bookmarks.length === 0) return null;
    for (const bm of bookmarks) {
        if (bm > currentTime + 2) return bm;
    }
    return null;
}

export function prevBookmark(
    bookmarks: readonly number[] | undefined,
    currentTime: number,
    graceMs: number = PREV_BOOKMARK_GRACE_MS,
): number | null {
    if (!bookmarks || bookmarks.length === 0) return null;
    for (let i = bookmarks.length - 1; i >= 0; i--) {
        if (bookmarks[i] < currentTime - graceMs) return bookmarks[i];
    }
    return null;
}
