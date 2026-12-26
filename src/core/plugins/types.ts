import type { Chart, Note, SVPoint, TimingPoint } from "../model";
import type { ChartSection } from "../sections";
import type { SvScrollTrack } from "../svEdit";
import type { GridPoint } from "../timing";
import type { WaveformData, WaveformSlice } from "../waveform";

export type PluginCategory =
    | "conversion"
    | "timing"
    | "patterns"
    | "analysis"
    | "custom";

// "showcase" plugins add an element to Showcase mode; they run from there,
// not from the Plugins panel
export type PluginKind =
    | "transform"
    | "new-difficulty"
    | "analysis"
    | "showcase";

export type PluginSource = "builtin" | "user";

export interface PluginParamCondition {
    key: string;
    equals?: unknown;
    notEquals?: unknown;
    in?: readonly unknown[];
}

interface PluginParamBase {
    key: string;
    label: string;
    description?: string;
    visibleWhen?: PluginParamCondition;
}

export interface PluginNumberParam extends PluginParamBase {
    type: "number";
    default: number;
    min?: number;
    max?: number;
    step?: number;
    unit?: string;
}

export interface PluginBooleanParam extends PluginParamBase {
    type: "boolean";
    default: boolean;
}

export interface PluginSelectOption {
    value: string;
    label: string;
}

export interface PluginSelectParam extends PluginParamBase {
    type: "select";
    default: string;
    options: readonly PluginSelectOption[];
}

export interface PluginTextParam extends PluginParamBase {
    type: "text";
    default: string;
    placeholder?: string;
}

export interface PluginSnapParam extends PluginParamBase {
    type: "snap";
    default: number;
}

export interface PluginLaneParam extends PluginParamBase {
    type: "lane";
    default: number; // 1-based lane number
}

export type PluginParamDef =
    | PluginNumberParam
    | PluginBooleanParam
    | PluginSelectParam
    | PluginTextParam
    | PluginSnapParam
    | PluginLaneParam;

export interface PluginMeta {
    id: string;
    name: string;
    version: string;
    author: string;
    description: string;
    category: PluginCategory;
    kind: PluginKind;
    source: PluginSource;
    requiresSelection?: boolean;
    respectLockedSections?: boolean;
    fileName?: string;
    requiresWaveform?: boolean;
    params: readonly PluginParamDef[];
}

export interface NoteChordGroup {
    time: number;
    notes: Note[];
}

export interface PluginWaveformData extends WaveformData {
    audioOffsetMs: number;
}

export interface PluginHelpers {
    // Notes & queries
    noteEnd: (note: Note) => number;
    nextNoteId: (notes: readonly Note[]) => number;
    selectedNotes: (chart: Chart, selectedIds: Iterable<number>) => Note[];
    notesInRange: (
        notes: readonly Note[],
        startMs: number,
        endMs: number,
    ) => Note[];
    notesByLane: (notes: readonly Note[], keyCount: number) => Note[][];
    groupByTime: (
        notes: readonly Note[],
        toleranceMs?: number,
    ) => NoteChordGroup[];
    isRangeOccupied: (
        notes: readonly Note[],
        lane: number,
        startMs: number,
        endMs: number,
        ignoreIds?: Iterable<number>,
    ) => boolean;

    // Immutable note editing (respects collisions & locked sections)
    addNote: (
        chart: Chart,
        lane: number,
        startMs: number,
        endMs?: number,
    ) => Chart;
    removeNotes: (chart: Chart, ids: Iterable<number>) => Chart;
    moveNotes: (
        chart: Chart,
        ids: Iterable<number>,
        deltaLane: number,
        deltaTime: number,
    ) => Chart;
    mirrorNotes: (chart: Chart, ids: Iterable<number>) => Chart;
    resizeNote: (chart: Chart, id: number, releaseTime: number) => Chart;

    // Timing & snap grid. Pass gridPoints(chart) to the snap helpers: on a
    // StepMania chart it follows the beats through stops, delays, warps and BPM
    // changes in the middle of a beat (chart.timingPoints starts the grid
    // again at each of them). For .osu / .qua both are the same list.
    gridPoints: (
        chart: Pick<Chart, "timingPoints" | "smTiming">,
    ) => readonly GridPoint[];
    timingPointAt: <T extends { time: number }>(
        points: readonly T[],
        time: number,
    ) => T | undefined;
    snapStep: (bpm: number, divisor: number) => number;
    snapTime: (
        points: readonly GridPoint[],
        time: number,
        divisor: number,
    ) => number;
    stepSnap: (
        points: readonly GridPoint[],
        time: number,
        divisor: number,
        direction: 1 | -1,
    ) => number;
    beatGrid: (
        points: readonly GridPoint[],
        startMs: number,
        endMs: number,
        divisor: number,
    ) => number[];
    addTimingPoint: (
        chart: Chart,
        time: number,
        bpm: number,
        meter?: number,
    ) => Chart;

    // StepMania beats (.sm / .ssc charts; undefined, or the chart as it was,
    // for the others). The rows of a warp share one time: only the beat tells
    // them apart, and `smBeat` / `smEndBeat` on a returned note keep it there.
    beatToMs: (chart: Chart, beat: number) => number | undefined;
    msToBeat: (chart: Chart, ms: number) => number | undefined;
    noteBeats: (
        chart: Chart,
        note: Note,
    ) => { head: number; tail: number } | undefined;
    addNoteAtBeat: (
        chart: Chart,
        lane: number,
        beat: number,
        endBeat?: number,
    ) => Chart;

    // Scroll velocity (SV)
    dominantBpm: (points: readonly TimingPoint[], songEndMs: number) => number;
    activeSvAt: (
        timingPoints: readonly TimingPoint[],
        svPoints: readonly SVPoint[],
        time: number,
    ) => number;
    roundSv: (multiplier: number) => number;
    clampSv: (multiplier: number) => number;
    buildSvTrack: (
        timingPoints: readonly TimingPoint[],
        svPoints: readonly SVPoint[],
        songEndMs: number,
    ) => SvScrollTrack;
    svTimeToPos: (track: SvScrollTrack, time: number) => number;
    svPosToTime: (track: SvScrollTrack, pos: number) => number;
    addSvPoint: (chart: Chart, time: number, multiplier?: number) => Chart;
    setSvRange: (
        chart: Chart,
        points: readonly Pick<SVPoint, "time" | "multiplier" | "sound">[],
        replaceStartMs?: number,
        replaceEndMs?: number,
    ) => Chart;

    // Bookmarks, breaks & locked sections
    addBookmark: (chart: Chart, time: number) => Chart;
    addBreak: (chart: Chart, start: number, end: number) => Chart;
    isNoteLocked: (
        sections: readonly ChartSection[] | undefined,
        note: Note,
    ) => boolean;
    isRangeLocked: (
        sections: readonly ChartSection[] | undefined,
        start: number,
        end: number,
    ) => boolean;
    isTimeLocked: (
        sections: readonly ChartSection[] | undefined,
        time: number,
    ) => boolean;
    filterUnlockedNotes: (
        notes: readonly Note[],
        sections: readonly ChartSection[] | undefined,
    ) => Note[];

    // Audio waveform & spectral bands (read-only snapshot when audio is loaded)
    sampleWaveformAt: (
        waveform: PluginWaveformData | undefined,
        timeMs: number,
        windowMs?: number,
    ) => WaveformSlice;
    spectralPositionFromBands: (
        low: number,
        mid: number,
        high: number,
    ) => number;
    spectralPositionAt: (
        waveform: PluginWaveformData | undefined,
        timeMs: number,
        windowMs?: number,
    ) => number;
}

export interface PluginDifficultyOptions {
    // "auto" (default: the map's own game), "osu-mania", "quaver", "sunny"
    // or "etterna"
    calculator?: string;
    // Playback rate (default: the editor's)
    rate?: number;
}

export interface PluginDifficultyOverTimeOptions
    extends PluginDifficultyOptions {
    // Length of each block, 1000-30000 ms of the chart (default 4000)
    blockMs?: number;
    // Sliding windows: a block of `blockMs` starts on every 1/stepSnap beat
    // line (1-64), or every `stepMs` of the chart (50-30000); each result
    // lasts until the next start. Neither: back-to-back blocks.
    stepSnap?: number;
    stepMs?: number;
}

// Hiro's difficulty calculators, always on the open chart. Both reject with
// the reason when the chart cannot be rated.
export interface PluginDifficultyApi {
    rating: (options?: PluginDifficultyOptions) => Promise<{
        calculator: string;
        unit: string;
        rate: number;
        rating: number;
    }>;
    // Blocks without notes are left out
    overTime: (options?: PluginDifficultyOverTimeOptions) => Promise<{
        calculator: string;
        unit: string;
        rate: number;
        blockMs: number;
        blocks: { startMs: number; endMs: number; value: number }[];
    }>;
}

export interface PluginContext {
    chart: Chart;
    selectedIds: readonly number[];
    currentTime: number;
    snapDivisor: number;
    maxTime: number;
    playbackRate: number;
    waveform?: PluginWaveformData;
    helpers: PluginHelpers;
    difficulty: PluginDifficultyApi;
}

// What the editor provides for a run; the rest of the context is built by
// the runner (built-in) or inside the worker (user plugins)
export type PluginRunInput = Omit<PluginContext, "helpers" | "difficulty">;

export interface AnalysisMetricItem {
    label: string;
    value: string;
    hint?: string;
    accent?: "default" | "accent" | "ok" | "warn" | "danger";
}

export interface AnalysisMetricsBlock {
    type: "metrics";
    title?: string;
    items: readonly AnalysisMetricItem[];
}

export interface AnalysisBarItem {
    label: string;
    value: number;
    valueLabel?: string;
    color?: string;
    timeMs?: number;
    noteIds?: readonly number[];
}

export interface AnalysisBarsBlock {
    type: "bars";
    title?: string;
    unit?: string;
    maxValue?: number;
    items: readonly AnalysisBarItem[];
}

export interface AnalysisSeriesPoint {
    timeMs: number;
    value: number;
    label?: string;
}

export interface AnalysisSeriesBlock {
    type: "series";
    title?: string;
    yLabel?: string;
    xMaxMs: number;
    points: readonly AnalysisSeriesPoint[];
    threshold?: number;
}

export interface AnalysisTableRow {
    cells: readonly string[];
    timeMs?: number;
    noteIds?: readonly number[];
}

export interface AnalysisTableBlock {
    type: "table";
    title?: string;
    columns: readonly string[];
    rows: readonly AnalysisTableRow[];
    emptyText?: string;
}

export interface AnalysisNoticeBlock {
    type: "notice";
    tone: "info" | "ok" | "warn" | "error";
    text: string;
}

export interface AnalysisWindowFrame {
    startMs: number;
    endMs: number;
    label: string;
    values: readonly number[];
    valueLabels?: readonly string[];
    noteIds?: readonly number[];
}

export interface AnalysisWindowBarsBlock {
    type: "window-bars";
    title?: string;
    seriesLabels: readonly string[];
    unit?: string;
    maxValue?: number;
    frames: readonly AnalysisWindowFrame[];
}

export type AnalysisBlock =
    | AnalysisMetricsBlock
    | AnalysisBarsBlock
    | AnalysisSeriesBlock
    | AnalysisWindowBarsBlock
    | AnalysisTableBlock
    | AnalysisNoticeBlock;

export interface PluginChartResult {
    type: "chart";
    chart: Chart;
    summary: string;
    selectedIds?: number[];
    seekTo?: number;
    blocks?: readonly AnalysisBlock[];
    warnings?: string[];
}

export interface PluginNewDifficultyResult {
    type: "new-difficulty";
    chart: Chart;
    suggestedDiffName: string;
    summary: string;
    blocks?: readonly AnalysisBlock[];
    warnings?: string[];
}

export interface PluginAnalysisResult {
    type: "analysis";
    summary: string;
    blocks: readonly AnalysisBlock[];
    warnings?: string[];
}

// What a showcase element shows between two times of the chart
export interface ShowcaseFrame {
    startMs: number;
    endMs: number;
    text: string;
    // Small line under the text
    label?: string;
    // "#rgb", "#rrggbb" or "#rrggbbaa"
    color?: string;
}

export interface PluginShowcaseResult {
    type: "showcase";
    summary: string;
    frames: readonly ShowcaseFrame[];
    warnings?: string[];
}

export interface PluginErrorResult {
    type: "error";
    message: string;
}

export type PluginResult =
    | PluginChartResult
    | PluginNewDifficultyResult
    | PluginAnalysisResult
    | PluginShowcaseResult
    | PluginErrorResult;

export interface HiroPlugin {
    meta: PluginMeta;
    run: (
        ctx: PluginContext,
        params: Record<string, unknown>,
    ) => PluginResult | Promise<PluginResult>;
}

export interface LoadedUserPlugin {
    fileName: string;
    path: string;
    code: string;
    modifiedMs: number;
    // SHA-256 of `code` (plugin trust is tied to it)
    codeHash: string;
    meta?: PluginMeta;
    loadError?: string;
    // Not approved by the user yet (or changed since): its code never ran
    pendingApproval?: boolean;
}

export interface PluginCatalogEntry {
    meta: PluginMeta;
    enabled: boolean;
    builtin?: HiroPlugin;
    user?: LoadedUserPlugin;
    // Placeholder meta; opening it asks the user to trust the plugin first
    pendingApproval?: boolean;
}
