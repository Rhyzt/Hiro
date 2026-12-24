import { readFile } from "@tauri-apps/plugin-fs";
import {
    parsePreviewChart,
    type ChartPreviewRequest,
} from "../core/chartPreview";
import { mapEntryKey } from "../core/library";
import type { Chart } from "../core/model";
import { statFile } from "../core/saveMap";
import type {
    ChartPreviewWorkerRequest,
    ChartPreviewWorkerResponse,
} from "./chartPreviewWorker";
import { tauriFs } from "./tauriFs";

const MAX_CACHED_CHARTS = 6;

// Most recently used last; `stamp` tells whether the file changed since
const cache = new Map<string, { stamp: string; chart: Chart }>();

// Kept between charts; one that is parsing a chart nobody wants is terminated
let idleWorker: Worker | null = null;

function takeWorker(): Worker | null {
    const idle = idleWorker;
    idleWorker = null;
    if (idle) return idle;
    if (typeof Worker === "undefined") return null;
    try {
        return new Worker(new URL("./chartPreviewWorker.ts", import.meta.url), {
            type: "module",
        });
    } catch {
        return null;
    }
}

function parseInWorker(
    request: ChartPreviewRequest,
    bytes: Uint8Array,
    signal: AbortSignal,
): Promise<Chart> {
    const worker = takeWorker();
    if (!worker) {
        return Promise.resolve().then(() => parsePreviewChart(request, bytes));
    }
    return new Promise<Chart>((resolve, reject) => {
        const onAbort = () => {
            worker.terminate();
            reject(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        worker.onmessage = (e: MessageEvent<ChartPreviewWorkerResponse>) => {
            signal.removeEventListener("abort", onAbort);
            if (idleWorker) worker.terminate();
            else idleWorker = worker;
            if (e.data.chart) resolve(e.data.chart);
            else reject(new Error(e.data.error ?? "Could not read this chart"));
        };
        worker.onerror = (ev) => {
            signal.removeEventListener("abort", onAbort);
            worker.terminate();
            reject(new Error(ev.message || "Could not read this chart"));
        };
        const msg: ChartPreviewWorkerRequest = { request, bytes };
        worker.postMessage(msg, [bytes.buffer]);
    });
}

// Reads one difficulty as it is on disk (osu!lazer files included: they are
// plain .osu files). Rejects when `signal` aborts.
export async function loadChartPreview(
    request: ChartPreviewRequest,
    signal: AbortSignal,
): Promise<Chart> {
    const key = mapEntryKey(request);
    const info = await statFile(tauriFs, request.mapPath);
    signal.throwIfAborted();
    const stamp = info ? `${info.mtimeMs}:${info.size}` : null;
    const cached = cache.get(key);
    cache.delete(key);
    if (cached && cached.stamp === stamp) {
        cache.set(key, cached);
        return cached.chart;
    }

    const bytes = await readFile(request.mapPath);
    signal.throwIfAborted();
    const chart = await parseInWorker(request, bytes, signal);
    if (stamp !== null) {
        cache.set(key, { stamp, chart });
        for (const oldest of cache.keys()) {
            if (cache.size <= MAX_CACHED_CHARTS) break;
            cache.delete(oldest);
        }
    }
    return chart;
}
