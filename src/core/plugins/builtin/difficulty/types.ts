import type { Chart, ChartFormat } from "../../../model";
import type { AnalysisSeriesPoint } from "../../types";

export interface DifficultyCalcOptions {
    rate: number; // playback rate / clockRate (e.g. 0.75, 1.0, 1.5)
    // Overrides the OD used by calculators that depend on it (Sunny's SR)
    odOverride?: number;
    // Format of the source chart (set when the chart is sent without `original`)
    format?: ChartFormat;
}

export interface DifficultyBreakdownItem {
    label: string;
    value: number;
    valueLabel: string;
    color?: string;
    timeMs?: number;
    noteIds?: number[];
}

export interface HardestSection {
    startMs: number;
    endMs: number;
    strain: number;
    noteCount: number;
    noteIds: number[];
}

export interface DifficultyMetric {
    label: string;
    value: string;
    hint?: string;
    accent?: "default" | "accent" | "ok" | "warn" | "danger";
}

export interface DifficultyReport {
    calculatorId: string;
    calculatorName: string;
    rating: number;
    unit: string;
    rate: number;
    overallNps: number;
    peakStrain: number;
    avgStrain: number;
    metrics: DifficultyMetric[];
    breakdownTitle: string;
    breakdown: DifficultyBreakdownItem[];
    strainCurve: AnalysisSeriesPoint[];
    strainMaxTimeMs: number;
    hardestSections: HardestSection[];
    warnings?: string[];
    // Set when the calculator can't rate this chart (keymode, rate, backend…)
    unsupported?: string;
}

export interface DifficultyCalculator {
    readonly id: string;
    readonly name: string;
    readonly shortName: string;
    readonly unit: string;
    readonly description: string;
    // Human-readable keymode range, e.g. "1K–10K"
    readonly supportedKeysLabel?: string;
    // False when the chart's keymode can't be rated (absent = all keymodes)
    supports?(chart: Chart): boolean;
    // Pure TypeScript calculators can run in the difficulty Web Worker
    readonly workerSafe?: boolean;
    compute(
        chart: Chart,
        options: DifficultyCalcOptions,
    ): DifficultyReport | Promise<DifficultyReport>;
}

// Empty report carrying the reason a calculator can't rate the chart
export function unsupportedDifficultyReport(
    calc: Pick<DifficultyCalculator, "id" | "name" | "unit">,
    rate: number,
    reason: string,
): DifficultyReport {
    return {
        calculatorId: calc.id,
        calculatorName: calc.name,
        rating: 0,
        unit: calc.unit,
        rate,
        overallNps: 0,
        peakStrain: 0,
        avgStrain: 0,
        metrics: [],
        breakdownTitle: "",
        breakdown: [],
        strainCurve: [],
        strainMaxTimeMs: 1,
        hardestSections: [],
        unsupported: reason,
    };
}
