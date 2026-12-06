import type { Chart } from "../../../model";
import type { AnalysisSeriesPoint } from "../../types";

export interface DifficultyCalcOptions {
    rate: number; // playback rate / clockRate (e.g. 0.75, 1.0, 1.5)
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
}

export interface DifficultyCalculator {
    readonly id: string;
    readonly name: string;
    readonly shortName: string;
    readonly unit: string;
    readonly description: string;
    compute(chart: Chart, options: DifficultyCalcOptions): DifficultyReport;
}
