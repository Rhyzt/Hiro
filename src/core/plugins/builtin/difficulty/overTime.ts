import { snapTimesInRange } from "../../../grid";
import type { Chart } from "../../../model";
import { chartGridPoints } from "../../../smGrid";
import {
    calculateEtternaBlocks,
    calculateEtternaWindows,
    etternaCalculator,
} from "./etterna";
import { computeDifficulty } from "./index";
import type {
    DifficultyCalcOptions,
    DifficultyCalculator,
    DifficultyTimelineBin,
} from "./types";
import { playableChartNotes } from "./types";

export const MIN_BLOCK_MS = 1000;
export const MAX_BLOCK_MS = 30000;
export const DEFAULT_BLOCK_MS = 4000;

// Sliding windows: a window starts every step (ms or beat snap)
export const MIN_STEP_MS = 50;
export const DEFAULT_STEP_MS = 250;
export const MAX_STEP_SNAP = 64;
// Most windows one run may rate (the showcase keeps at most 20 000 frames;
// Etterna rates every window in the backend, which takes at most 5 000)
export const MAX_STEP_WINDOWS = 20000;
export const MAX_ETTERNA_WINDOWS = 5000;

export function clampBlockMs(blockMs: number): number {
    if (!Number.isFinite(blockMs)) return DEFAULT_BLOCK_MS;
    return Math.min(MAX_BLOCK_MS, Math.max(MIN_BLOCK_MS, Math.round(blockMs)));
}

export function clampStepMs(stepMs: number): number {
    if (!Number.isFinite(stepMs)) return DEFAULT_STEP_MS;
    return Math.min(MAX_BLOCK_MS, Math.max(MIN_STEP_MS, Math.round(stepMs)));
}

// How often a new window starts: every `stepMs` of chart time, or on every
// 1/`stepSnap` beat line (absent: back-to-back blocks)
export interface OverTimeStep {
    stepMs?: number;
    stepSnap?: number;
}

// Start times of the windows covering the chart's notes, or null for
// back-to-back blocks. Throws when there would be too many windows.
export function overTimeWindowStarts(
    chart: Chart,
    windowMs: number,
    step: OverTimeStep,
): number[] | null {
    if (step.stepSnap === undefined && step.stepMs === undefined) return null;
    let first = Infinity;
    let last = -Infinity;
    for (const note of playableChartNotes(chart)) {
        if (note.time < first) first = note.time;
        if (note.time > last) last = note.time;
    }
    if (!(first <= last)) return [];
    // The first window that still reaches the first note
    const lo = first - windowMs;
    let starts: number[];
    if (step.stepSnap !== undefined) {
        starts = snapTimesInRange(
            chartGridPoints(chart),
            lo,
            last,
            step.stepSnap,
        ).filter((t) => t > lo && t <= last);
    } else {
        const stepMs = clampStepMs(step.stepMs ?? DEFAULT_STEP_MS);
        starts = [];
        const count = Math.floor((last - lo) / stepMs) + 1;
        if (count > MAX_STEP_WINDOWS) throw tooManyWindows(count);
        for (let t = Math.ceil(lo / stepMs) * stepMs; t <= last; t += stepMs) {
            if (t > lo) starts.push(t);
        }
    }
    if (starts.length > MAX_STEP_WINDOWS) throw tooManyWindows(starts.length);
    return starts;
}

function tooManyWindows(count: number): Error {
    return new Error(
        `Too many windows (${count}); use a longer update interval.`,
    );
}

// Difficulty of [start, start + windowMs) for every start: the mean of the
// calculator's grid stretches centered inside it. Each result lasts until
// the next start; windows without notes are left out.
export function slideTimelineBins(
    bins: readonly DifficultyTimelineBin[],
    starts: readonly number[],
    windowMs: number,
): DifficultyTimelineBin[] {
    const points = bins
        .filter((b) => Number.isFinite(b.value))
        .map((b) => ({ mid: (b.startMs + b.endMs) / 2, value: b.value }))
        .sort((a, b) => a.mid - b.mid);
    const out: DifficultyTimelineBin[] = [];
    let lo = 0;
    let hi = 0;
    let total = 0;
    for (let i = 0; i < starts.length; i++) {
        const start = starts[i];
        const end = start + windowMs;
        // Starts only grow, so both edges only move forward
        while (hi < points.length && points[hi].mid < end) {
            total += points[hi].value;
            hi++;
        }
        while (lo < hi && points[lo].mid < start) {
            total -= points[lo].value;
            lo++;
        }
        const count = hi - lo;
        if (count === 0) continue;
        out.push({
            startMs: start,
            endMs: i + 1 < starts.length ? starts[i + 1] : end,
            value: total / count,
        });
    }
    return out;
}

// Averages a calculator's own time grid into blocks of `blockMs`. Blocks
// without notes are left out.
export function mergeTimelineBins(
    bins: readonly DifficultyTimelineBin[],
    blockMs: number,
): DifficultyTimelineBin[] {
    const sums = new Map<number, { total: number; count: number }>();
    for (const bin of bins) {
        if (!Number.isFinite(bin.value)) continue;
        const block = Math.floor((bin.startMs + bin.endMs) / 2 / blockMs);
        const sum = sums.get(block);
        if (sum) {
            sum.total += bin.value;
            sum.count++;
        } else {
            sums.set(block, { total: bin.value, count: 1 });
        }
    }
    return [...sums.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([block, { total, count }]) => ({
            startMs: block * blockMs,
            endMs: (block + 1) * blockMs,
            value: total / count,
        }));
}

// Difficulty of every `blockMs` of the chart (chart time), in the
// calculator's unit: osu!mania strain as star rating, Quaver's 1 s bins, or
// Etterna's MSD of each block. With `step`, a window of `blockMs` starts at
// every step instead (see overTimeWindowStarts). Throws when the chart
// cannot be rated.
export async function computeDifficultyOverTime(
    calc: DifficultyCalculator,
    chart: Chart,
    options: DifficultyCalcOptions,
    blockMs: number,
    step: OverTimeStep = {},
): Promise<DifficultyTimelineBin[]> {
    const block = clampBlockMs(blockMs);
    const starts = overTimeWindowStarts(chart, block, step);
    if (calc.id === etternaCalculator.id) {
        if (starts === null) {
            return calculateEtternaBlocks(
                chart,
                options.rate,
                block,
                options.cancelKey,
            );
        }
        if (starts.length > MAX_ETTERNA_WINDOWS) {
            throw tooManyWindows(starts.length);
        }
        return calculateEtternaWindows(
            chart,
            options.rate,
            starts,
            block,
            options.cancelKey,
        );
    }
    const report = await computeDifficulty(calc, chart, options);
    if (report.unsupported) throw new Error(report.unsupported);
    if (!report.timeline) {
        // A chart without enough notes has no bins either
        if (report.rating === 0) return [];
        throw new Error(`${calc.shortName} cannot rate parts of a chart.`);
    }
    return starts === null
        ? mergeTimelineBins(report.timeline, block)
        : slideTimelineBins(report.timeline, starts, block);
}
