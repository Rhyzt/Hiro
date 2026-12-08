import type { Chart, ChartFormat } from "../model";
import { parseOsu, writeOsu } from "./osu";
import { parseQua, writeQua } from "./qua";
import {
    parseSmChartAt,
    writeSm,
    writeSsc,
    type SmChartMatchHint,
    type SmWriteReport,
} from "./sm";

export interface ChartParseOptions extends SmChartMatchHint {
    chartIndex?: number;
}

export function detectChartFormat(filePath: string): ChartFormat {
    const lower = filePath.trim().toLowerCase();
    if (lower.endsWith(".qua")) return "qua";
    if (lower.endsWith(".sm")) return "sm";
    if (lower.endsWith(".ssc")) return "ssc";
    return "osu";
}

export function extensionForFormat(format: ChartFormat): string {
    return `.${format}`;
}

export function resolvedChartIndex(chart: Chart): number | undefined {
    if (chart.original?.format === "sm" || chart.original?.format === "ssc") {
        return chart.original.chartIndex;
    }
    return undefined;
}

export function parseChartText(
    format: ChartFormat,
    text: string,
    options?: ChartParseOptions,
): Chart {
    switch (format) {
        case "qua":
            return parseQua(text);
        case "sm":
        case "ssc":
            return parseSmChartAt(text, options?.chartIndex ?? 0, {
                keyCount: options?.keyCount,
                diffName: options?.diffName,
            }).chart;
        case "osu":
        default:
            return parseOsu(text);
    }
}

export function serializeChartText(
    format: ChartFormat,
    chart: Chart,
    baseTextOnDisk?: string,
    smReport?: SmWriteReport,
): string {
    switch (format) {
        case "osu":
            return writeOsu(chart);
        case "qua":
            return writeQua(chart);
        case "sm":
            return writeSm(chart, baseTextOnDisk, smReport);
        case "ssc":
            return writeSsc(chart, baseTextOnDisk, smReport);
    }
}
