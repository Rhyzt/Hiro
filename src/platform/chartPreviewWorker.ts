import {
    parsePreviewChart,
    type ChartPreviewRequest,
} from "../core/chartPreview";
import type { Chart } from "../core/model";

export interface ChartPreviewWorkerRequest {
    request: ChartPreviewRequest;
    bytes: Uint8Array;
}

export interface ChartPreviewWorkerResponse {
    chart?: Chart;
    error?: string;
}

// Decodes and parses a chart file off the main thread
self.onmessage = (e: MessageEvent<ChartPreviewWorkerRequest>) => {
    let msg: ChartPreviewWorkerResponse;
    try {
        msg = { chart: parsePreviewChart(e.data.request, e.data.bytes) };
    } catch (err) {
        msg = { error: err instanceof Error ? err.message : String(err) };
    }
    self.postMessage(msg);
};
