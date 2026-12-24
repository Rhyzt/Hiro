import { detectChartFormat, parseChartText } from "./formats/chartFormat";
import { noteEnd, type Chart } from "./model";

// Map preview of the Library Explorer: the chart plays by itself along the
// audio preview, or on its own clock when there is no audio.

export interface ChartPreviewRequest {
    mapPath: string;
    chartIndex?: number;
    keyCount?: number;
    diffName?: string;
}

// The chart without format-specific raw data (`original` can hold every line
// of the source file): the preview only draws it
export function parsePreviewChart(
    request: ChartPreviewRequest,
    bytes: Uint8Array,
): Chart {
    const { original: _original, ...chart } = parseChartText(
        detectChartFormat(request.mapPath),
        new TextDecoder().decode(bytes),
        {
            chartIndex: request.chartIndex,
            keyCount: request.keyCount,
            diffName: request.diffName,
        },
    );
    return chart;
}

// Kept scrolling after the last note before starting over
export const CHART_PREVIEW_TAIL_MS = 1500;

export interface ChartPreviewSpan {
    startMs: number;
    endMs: number;
}

// Starts at the map's preview point; without a usable one, at 40% of the
// chart, like the audio preview
export function chartPreviewSpan(
    chart: Pick<Chart, "notes" | "previewTimeMs">,
): ChartPreviewSpan {
    let lastMs = 0;
    for (const note of chart.notes) lastMs = Math.max(lastMs, noteEnd(note));
    const point = chart.previewTimeMs;
    const usable = point !== undefined && point >= 0 && point < lastMs;
    return {
        startMs: usable ? point : lastMs * 0.4,
        endMs: lastMs + CHART_PREVIEW_TAIL_MS,
    };
}

// Song position one frame later without audio, starting over at the end
export function advanceSilentPreview(
    songMs: number,
    elapsedMs: number,
    span: ChartPreviewSpan,
): number {
    const next = songMs + Math.max(0, elapsedMs);
    return next >= span.endMs ? span.startMs : next;
}
