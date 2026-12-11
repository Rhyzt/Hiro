import { invoke } from "@tauri-apps/api/core";
import type { Chart } from "../core/model";
import {
    getDifficultyCalculator,
    setDifficultyWorkerExecutor,
} from "../core/plugins/builtin/difficulty";
import {
    setMinaCalcBackend,
    setMinaCalcBlocksBackend,
    type MinaCalcRow,
    type MinaCalcScores,
} from "../core/plugins/builtin/difficulty/etterna";
import type {
    DifficultyCalcOptions,
    DifficultyReport,
} from "../core/plugins/builtin/difficulty/types";
import type {
    DifficultyWorkerRequest,
    DifficultyWorkerResponse,
} from "./difficultyWorker";

let workerInstance: Worker | null = null;
let workerBroken = false;
let nextReqId = 1;
const pendingRequests = new Map<
    number,
    {
        resolve: (report: DifficultyReport) => void;
        reject: (err: Error) => void;
    }
>();

function getWorker(): Worker | null {
    if (workerBroken || typeof Worker === "undefined") return null;
    if (workerInstance) return workerInstance;
    try {
        const w = new Worker(new URL("./difficultyWorker.ts", import.meta.url), {
            type: "module",
        });
        w.onmessage = (e: MessageEvent<DifficultyWorkerResponse>) => {
            const pending = pendingRequests.get(e.data.id);
            if (!pending) return;
            pendingRequests.delete(e.data.id);
            if (e.data.report) pending.resolve(e.data.report);
            else
                pending.reject(
                    new Error(e.data.error ?? "Difficulty calculation failed"),
                );
        };
        w.onerror = (ev) => {
            const err = new Error(ev.message || "Difficulty worker error");
            for (const p of pendingRequests.values()) p.reject(err);
            pendingRequests.clear();
            w.terminate();
            workerInstance = null;
            workerBroken = true;
        };
        workerInstance = w;
        return w;
    } catch {
        workerBroken = true;
        return null;
    }
}

// The chart without format-specific raw data (`original` can hold every line
// of the source file); its format travels in the options instead
function toWorkerChart(chart: Chart): Chart {
    const { original: _original, ...rest } = chart;
    return rest;
}

async function runInWorker(
    calcId: string,
    chart: Chart,
    options: DifficultyCalcOptions,
): Promise<DifficultyReport> {
    const worker = getWorker();
    const calc = getDifficultyCalculator(calcId);
    if (!worker) {
        if (!calc) throw new Error(`Unknown difficulty calculator "${calcId}".`);
        // Worker unavailable: compute inline as before
        return calc.compute(chart, options);
    }
    const request: DifficultyWorkerRequest = {
        id: nextReqId++,
        calcId,
        chart: toWorkerChart(chart),
        options: chart.original
            ? { format: chart.original.format, ...options }
            : options,
    };
    return new Promise<DifficultyReport>((resolve, reject) => {
        pendingRequests.set(request.id, { resolve, reject });
        worker.postMessage(request);
    });
}

async function computeMinaCalc(
    rows: MinaCalcRow[],
    keyCount: number,
    rates: number[],
): Promise<MinaCalcScores[]> {
    return invoke<MinaCalcScores[]>("compute_minacalc", {
        rows,
        keyCount,
        rates,
    });
}

async function computeMinaCalcBlocks(
    blocks: MinaCalcRow[][],
    keyCount: number,
    rate: number,
): Promise<(MinaCalcScores | null)[]> {
    return invoke<(MinaCalcScores | null)[]>("compute_minacalc_blocks", {
        blocks,
        keyCount,
        rate,
    });
}

let installed = false;

// Wires the difficulty plugin to its off-thread worker and native MinaCalc
export function installDifficultyBackends(): void {
    if (installed) return;
    installed = true;
    setDifficultyWorkerExecutor(runInWorker);
    setMinaCalcBackend(computeMinaCalc);
    setMinaCalcBlocksBackend(computeMinaCalcBlocks);
}
