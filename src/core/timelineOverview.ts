import type { Chart } from "./model";
import { isChartNoteUnjudgeable } from "./smTiming";

export const OVERVIEW_PAD_X = 6;
const BOOKMARK_MATCH_MS = 20;
export const PREV_BOOKMARK_GRACE_MS = 500;

// How the density bars are colored: by intensity (NPS tiers) or by note
// type (rice vs long notes)
export type DensityColorMode = "nps" | "type";
export const DENSITY_COLOR_MODES: readonly DensityColorMode[] = ["nps", "type"];

// One color tier every 10 NPS; every density from 70 NPS up shares the last
export const DENSITY_TIER_STEP_NPS = 10;
export const DENSITY_TIER_CAP_NPS = 70;

// RGB per tier: 0–10, 10–20, …, 60–70, 70+ NPS
export const DENSITY_TIER_RGB: readonly (readonly [number, number, number])[] =
    [
        [90, 123, 216], // blue
        [64, 182, 196], // teal
        [86, 196, 120], // green
        [226, 206, 84], // yellow
        [240, 150, 64], // orange
        [232, 82, 82], // red
        [214, 92, 206], // magenta
        [242, 236, 250], // near white
    ];

// Smooth color for a notes-per-second value: each tier color sits at the
// start of its 10 NPS step and the colors in between are blended, so the
// bars fade from one tier to the next; 70 NPS and up use the last color
export function densityColorAt(nps: number): [number, number, number] {
    const last = DENSITY_TIER_RGB.length - 1;
    if (!Number.isFinite(nps) || nps <= 0) {
        const [r, g, b] = DENSITY_TIER_RGB[0];
        return [r, g, b];
    }
    const pos = Math.min(nps, DENSITY_TIER_CAP_NPS) / DENSITY_TIER_STEP_NPS;
    const lo = Math.min(Math.floor(pos), last);
    const hi = Math.min(lo + 1, last);
    const t = lo === hi ? 0 : pos - lo;
    const a = DENSITY_TIER_RGB[lo];
    const b = DENSITY_TIER_RGB[hi];
    return [
        Math.round(a[0] + (b[0] - a[0]) * t),
        Math.round(a[1] + (b[1] - a[1]) * t),
        Math.round(a[2] + (b[2] - a[2]) * t),
    ];
}

// Tier index (0 … DENSITY_TIER_RGB.length - 1) for a notes-per-second value
export function densityTierIndex(nps: number): number {
    if (!Number.isFinite(nps) || nps <= 0) return 0;
    const capped = Math.min(nps, DENSITY_TIER_CAP_NPS);
    return Math.min(
        Math.floor(capped / DENSITY_TIER_STEP_NPS),
        DENSITY_TIER_RGB.length - 1,
    );
}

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
// Assumes the notes are sorted by ascending `time`. Mines and fake notes are
// not played, so they do not count.
export function buildDensityGraph(
    chart: Pick<Chart, "notes" | "smTiming">,
    maxTime: number,
    bucketCount: number,
): DensityGraph {
    if (maxTime <= 0 || bucketCount <= 0) {
        return { points: [], maxNps: 0, avgNps: 0 };
    }

    const notes = chart.notes.filter(
        (n) => n.type !== "mine" && !isChartNoteUnjudgeable(chart, n),
    );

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

// Red lines sorted by time (same jump tolerances as bookmarks)
function timingPointTimes(points: readonly { time: number }[]): number[] {
    return points.map((p) => p.time).sort((a, b) => a - b);
}

export function nextTimingPointTime(
    points: readonly { time: number }[],
    currentTime: number,
): number | null {
    return nextBookmark(timingPointTimes(points), currentTime);
}

export function prevTimingPointTime(
    points: readonly { time: number }[],
    currentTime: number,
): number | null {
    return prevBookmark(timingPointTimes(points), currentTime);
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
