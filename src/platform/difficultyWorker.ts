import { getDifficultyCalculator } from "../core/plugins/builtin/difficulty";
import type {
    DifficultyCalcOptions,
    DifficultyReport,
} from "../core/plugins/builtin/difficulty/types";
import type { Chart } from "../core/model";

export interface DifficultyWorkerRequest {
    id: number;
    calcId: string;
    chart: Chart;
    options: DifficultyCalcOptions;
}

export interface DifficultyWorkerResponse {
    id: number;
    report?: DifficultyReport;
    error?: string;
}

// Runs the pure TypeScript difficulty calculators off the main thread
self.onmessage = async (e: MessageEvent<DifficultyWorkerRequest>) => {
    const { id, calcId, chart, options } = e.data;
    try {
        const calc = getDifficultyCalculator(calcId);
        if (!calc || !calc.workerSafe) {
            throw new Error(`Unknown difficulty calculator "${calcId}".`);
        }
        const report = await calc.compute(chart, options);
        const msg: DifficultyWorkerResponse = { id, report };
        self.postMessage(msg);
    } catch (err) {
        const msg: DifficultyWorkerResponse = {
            id,
            error: err instanceof Error ? err.message : String(err),
        };
        self.postMessage(msg);
    }
};
