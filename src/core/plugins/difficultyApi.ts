import type { Chart } from "../model";
import {
    computeDifficulty,
    defaultCalculatorId,
    getDifficultyCalculator,
} from "./builtin/difficulty";
import {
    clampBlockMs,
    clampStepMs,
    computeDifficultyOverTime,
    DEFAULT_BLOCK_MS,
    MAX_STEP_SNAP,
    type OverTimeStep,
} from "./builtin/difficulty/overTime";
import type { DifficultyCalculator } from "./builtin/difficulty/types";
import type { PluginDifficultyApi } from "./types";

// ctx.difficulty: Hiro's star rating calculators for plugins. Always rates
// the open chart, so a plugin only sends a few options (checked here) and
// never a chart of its own.

// Window step of overTime: a snap divisor wins over ms; neither (or invalid
// values) keeps back-to-back blocks
function readStep(opts: Record<string, unknown>): OverTimeStep {
    const snap = opts.stepSnap;
    if (typeof snap === "number" && Number.isFinite(snap)) {
        const divisor = Math.round(snap);
        if (divisor >= 1 && divisor <= MAX_STEP_SNAP) {
            return { stepSnap: divisor };
        }
    }
    const ms = opts.stepMs;
    if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) {
        return { stepMs: clampStepMs(ms) };
    }
    return {};
}

function readOptions(
    chart: Chart,
    editorRate: number,
    raw: unknown,
): {
    calc: DifficultyCalculator;
    rate: number;
    blockMs: number;
    step: OverTimeStep;
} {
    const opts =
        raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const wanted =
        typeof opts.calculator === "string" ? opts.calculator : "auto";
    const id = wanted === "auto" ? defaultCalculatorId(chart) : wanted;
    const calc = getDifficultyCalculator(id);
    if (!calc) {
        throw new Error(`Unknown difficulty calculator "${id.slice(0, 60)}".`);
    }
    const rate = typeof opts.rate === "number" ? opts.rate : editorRate;
    return {
        calc,
        rate: Number.isFinite(rate) ? Math.min(3, Math.max(0.1, rate)) : 1,
        blockMs: clampBlockMs(
            typeof opts.blockMs === "number" ? opts.blockMs : DEFAULT_BLOCK_MS,
        ),
        step: readStep(opts),
    };
}

// `cancelKey`: the run's MinaCalc requests share it (a newer run of the same
// Showcase element supersedes them, see DifficultyCalcOptions)
export function createPluginDifficultyApi(
    chart: Chart,
    editorRate: number,
    cancelKey?: string,
): PluginDifficultyApi {
    const format = {
        ...(chart.original ? { format: chart.original.format } : {}),
        ...(cancelKey !== undefined ? { cancelKey } : {}),
    };
    return {
        async rating(options) {
            const { calc, rate } = readOptions(chart, editorRate, options);
            const report = await computeDifficulty(calc, chart, {
                ...format,
                rate,
            });
            if (report.unsupported) throw new Error(report.unsupported);
            return {
                calculator: calc.id,
                unit: calc.unit,
                rate,
                rating: report.rating,
            };
        },
        async overTime(options) {
            const { calc, rate, blockMs, step } = readOptions(
                chart,
                editorRate,
                options,
            );
            return {
                calculator: calc.id,
                unit: calc.unit,
                rate,
                blockMs,
                blocks: await computeDifficultyOverTime(
                    calc,
                    chart,
                    { ...format, rate },
                    blockMs,
                    step,
                ),
            };
        },
    };
}

// A call that came from a user plugin's worker: only these two methods exist
export async function callPluginDifficultyApi(
    api: PluginDifficultyApi,
    method: unknown,
    options: unknown,
): Promise<unknown> {
    const opts = (options ?? undefined) as Parameters<
        PluginDifficultyApi["overTime"]
    >[0];
    if (method === "difficulty.rating") return api.rating(opts);
    if (method === "difficulty.overTime") return api.overTime(opts);
    throw new Error("Unknown plugin API call.");
}
