import type { Chart, ChartFormat, Note } from "../../../model";
import { isChartNoteUnjudgeable } from "../../../smTiming";
import type { AnalysisSeriesPoint } from "../../types";

export interface DifficultyCalcOptions {
    rate: number; // playback rate / clockRate (e.g. 0.75, 1.0, 1.5)
    // Overrides the OD used by calculators that depend on it (Sunny's SR)
    odOverride?: number;
    // Format of the source chart (set when the chart is sent without `original`)
    format?: ChartFormat;
    // Requests of one caller (a Showcase element) share this key: a newer
    // one makes MinaCalc skip or stop the older ones still running
    cancelKey?: string;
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

// One stretch of the calculator's own time grid. Its times are those of the
// notes in it (chart ms), not of the grid: a note on a grid line can belong
// to the stretch before it, which would then rate a break.
export interface DifficultyTimelineBin {
    startMs: number;
    endMs: number;
    // In the calculator's rating unit
    value: number;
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
    // Difficulty over time at full resolution (strainCurve is downsampled);
    // absent when the calculator only rates whole charts
    timeline?: DifficultyTimelineBin[];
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

// The notes a player hits: mines and fake notes (see isChartNoteUnjudgeable)
// do not count towards the difficulty
export function playableChartNotes(
    chart: Pick<Chart, "notes" | "smTiming">,
): Note[] {
    return chart.notes.filter(
        (n) => n.type !== "mine" && !isChartNoteUnjudgeable(chart, n),
    );
}

// Timeline of a calculator's grid; stretches without notes are left out
export function buildTimeline(
    notes: readonly Note[],
    stretches: readonly { noteIds: readonly number[]; value: number }[],
): DifficultyTimelineBin[] {
    const timeById = new Map<number, number>();
    for (const n of notes) timeById.set(n.id, n.time);
    const out: DifficultyTimelineBin[] = [];
    for (const { noteIds, value } of stretches) {
        let startMs = Infinity;
        let endMs = -Infinity;
        for (const id of noteIds) {
            const time = timeById.get(id);
            if (time === undefined) continue;
            if (time < startMs) startMs = time;
            if (time > endMs) endMs = time;
        }
        if (startMs <= endMs) out.push({ startMs, endMs, value });
    }
    return out;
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
