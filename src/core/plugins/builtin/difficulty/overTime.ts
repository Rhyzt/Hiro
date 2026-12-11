import type { Chart } from "../../../model";
import { calculateEtternaBlocks, etternaCalculator } from "./etterna";
import { computeDifficulty } from "./index";
import type {
    DifficultyCalcOptions,
    DifficultyCalculator,
    DifficultyTimelineBin,
} from "./types";

export const MIN_BLOCK_MS = 1000;
export const MAX_BLOCK_MS = 30000;
export const DEFAULT_BLOCK_MS = 4000;

export function clampBlockMs(blockMs: number): number {
    if (!Number.isFinite(blockMs)) return DEFAULT_BLOCK_MS;
    return Math.min(MAX_BLOCK_MS, Math.max(MIN_BLOCK_MS, Math.round(blockMs)));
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
// Etterna's MSD of each block. Throws when the chart cannot be rated.
export async function computeDifficultyOverTime(
    calc: DifficultyCalculator,
    chart: Chart,
    options: DifficultyCalcOptions,
    blockMs: number,
): Promise<DifficultyTimelineBin[]> {
    const block = clampBlockMs(blockMs);
    if (calc.id === etternaCalculator.id) {
        return calculateEtternaBlocks(chart, options.rate, block);
    }
    const report = await computeDifficulty(calc, chart, options);
    if (report.unsupported) throw new Error(report.unsupported);
    if (!report.timeline) {
        // A chart without enough notes has no bins either
        if (report.rating === 0) return [];
        throw new Error(`${calc.shortName} cannot rate parts of a chart.`);
    }
    return mergeTimelineBins(report.timeline, block);
}
