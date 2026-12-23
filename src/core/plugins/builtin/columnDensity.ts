import {
    isHoldNote,
    noteEnd,
    type Chart,
    type Note,
    type TimingPoint,
} from "../../model";
import { isChartNoteUnjudgeable } from "../../smTiming";
import type {
    AnalysisBlock,
    AnalysisTableRow,
    AnalysisWindowFrame,
    HiroPlugin,
} from "../types";

export type DensityScope = "all" | "selection";
export type DensityNoteMode = "all" | "rice" | "ln" | "lnEvents";
export type DensityMetricMode = "perWindow" | "perBeat" | "nps";

export interface ColumnDensityOptions {
    windowBeats: number;
    stepBeats?: number;
    scope: DensityScope;
    noteMode: DensityNoteMode;
    metric: DensityMetricMode;
    selectedIds?: readonly number[];
}

export interface ColumnStats {
    lane: number;
    eventCount: number;
    sharePct: number;
    peakCount: number;
    peakPerBeat: number;
    peakNps: number;
    peakTimeMs: number;
    peakNoteIds: number[];
    avgPerWindow: number;
    avgPerBeat: number;
    avgNps: number;
}

export interface ColumnDensityReport {
    windowBeats: number;
    effectiveStepBeats: number;
    totalEvents: number;
    activeBeats: number;
    activeDurationSec: number;
    balancePct: number;
    hottestLane: number;
    globalMaxValue: number;
    columns: ColumnStats[];
    windows: AnalysisWindowFrame[];
}

interface BeatSegment {
    timeMs: number;
    beat: number;
    msPerBeat: number;
}

interface LaneEvent {
    timeMs: number;
    beat: number;
    noteId: number;
}

// Excludes a note landing exactly W beats later even with +-1 ms .osu rounding,
// while still capturing subdivisions up to 1/32 (0.03125 beats).
const WINDOW_BEAT_EPS = 0.01;
const MAX_WINDOW_FRAMES = 4000;

function formatMsShort(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const m = Math.floor(safe / 60000);
    const s = Math.floor((safe % 60000) / 1000);
    const tenths = Math.floor((safe % 1000) / 100);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

function buildBeatSegments(
    timingPoints: readonly TimingPoint[],
): BeatSegment[] {
    const valid = timingPoints
        .filter(
            (tp) =>
                Number.isFinite(tp.time) &&
                Number.isFinite(tp.bpm) &&
                tp.bpm > 0,
        )
        .sort((a, b) => a.time - b.time);

    if (valid.length === 0) {
        return [{ timeMs: 0, beat: 0, msPerBeat: 500 }];
    }

    const collapsed: TimingPoint[] = [];
    for (const tp of valid) {
        const prev = collapsed[collapsed.length - 1];
        if (prev && Math.abs(tp.time - prev.time) < 0.05) {
            collapsed[collapsed.length - 1] = tp;
        } else {
            collapsed.push(tp);
        }
    }

    const segments: BeatSegment[] = [];
    let accBeat = 0;
    for (let i = 0; i < collapsed.length; i++) {
        const tp = collapsed[i];
        if (i > 0) {
            const prev = segments[i - 1];
            accBeat = prev.beat + (tp.time - prev.timeMs) / prev.msPerBeat;
        }
        segments.push({
            timeMs: tp.time,
            beat: accBeat,
            msPerBeat: 60000 / tp.bpm,
        });
    }
    return segments;
}

function timeToBeat(segments: readonly BeatSegment[], timeMs: number): number {
    let lo = 0;
    let hi = segments.length - 1;
    let idx = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (segments[mid].timeMs <= timeMs) {
            idx = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    const seg = segments[idx];
    return seg.beat + (timeMs - seg.timeMs) / seg.msPerBeat;
}

function beatToTime(segments: readonly BeatSegment[], beat: number): number {
    let lo = 0;
    let hi = segments.length - 1;
    let idx = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (segments[mid].beat <= beat) {
            idx = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    const seg = segments[idx];
    return seg.timeMs + (beat - seg.beat) * seg.msPerBeat;
}

function metricValueFor(
    count: number,
    windowBeats: number,
    durationSec: number,
    metric: DensityMetricMode,
): number {
    if (metric === "perBeat") return count / windowBeats;
    if (metric === "nps") return durationSec > 0 ? count / durationSec : 0;
    return count;
}

function formatMetric(value: number, metric: DensityMetricMode): string {
    if (metric === "perWindow") return `${Math.round(value)}`;
    if (metric === "perBeat") return `${value.toFixed(2)}/b`;
    return `${value.toFixed(1)} NPS`;
}

function uniqueIds(
    events: readonly LaneEvent[],
    start: number,
    end: number,
): number[] {
    const seen = new Set<number>();
    const out: number[] = [];
    for (let i = start; i < end; i++) {
        const id = events[i].noteId;
        if (!seen.has(id)) {
            seen.add(id);
            out.push(id);
        }
    }
    return out;
}

export function analyzeColumnDensity(
    chart: Chart,
    opts: ColumnDensityOptions,
): ColumnDensityReport {
    const keyCount = Math.max(1, chart.keyCount);
    const windowBeats = Math.max(1, Math.min(64, Math.round(opts.windowBeats)));
    const requestedStep = Math.max(
        1,
        Math.min(32, Math.round(opts.stepBeats ?? 1)),
    );
    const segments = buildBeatSegments(chart.timingPoints);

    let sourceNotes: readonly Note[] = chart.notes;
    if (opts.scope === "selection") {
        const sel = new Set(opts.selectedIds ?? []);
        sourceNotes = chart.notes.filter((n) => sel.has(n.id));
    }

    const laneEvents: LaneEvent[][] = Array.from(
        { length: keyCount },
        () => [],
    );
    let minBeat = Infinity;
    let maxBeat = -Infinity;
    let minTimeMs = Infinity;
    let maxTimeMs = 0;

    for (const n of sourceNotes) {
        if (n.lane < 0 || n.lane >= keyCount) continue;
        if (n.type === "mine" || isChartNoteUnjudgeable(chart, n)) continue;
        if (opts.noteMode === "rice" && isHoldNote(n)) continue;
        if (opts.noteMode === "ln" && !isHoldNote(n)) continue;

        const headBeat = timeToBeat(segments, n.time);
        laneEvents[n.lane].push({
            timeMs: n.time,
            beat: headBeat,
            noteId: n.id,
        });
        if (headBeat < minBeat) minBeat = headBeat;
        if (headBeat > maxBeat) maxBeat = headBeat;
        if (n.time < minTimeMs) minTimeMs = n.time;
        if (n.time > maxTimeMs) maxTimeMs = n.time;

        if (opts.noteMode === "lnEvents" && isHoldNote(n)) {
            const rel = noteEnd(n);
            const tailBeat = timeToBeat(segments, rel);
            laneEvents[n.lane].push({
                timeMs: rel,
                beat: tailBeat,
                noteId: n.id,
            });
            if (tailBeat > maxBeat) maxBeat = tailBeat;
            if (rel > maxTimeMs) maxTimeMs = rel;
        }
    }

    const totalEvents = laneEvents.reduce((sum, col) => sum + col.length, 0);
    if (totalEvents === 0) {
        return {
            windowBeats,
            effectiveStepBeats: requestedStep,
            totalEvents: 0,
            activeBeats: 0,
            activeDurationSec: 0,
            balancePct: 100,
            hottestLane: 0,
            globalMaxValue: 0,
            columns: Array.from({ length: keyCount }, (_, lane) => ({
                lane,
                eventCount: 0,
                sharePct: 0,
                peakCount: 0,
                peakPerBeat: 0,
                peakNps: 0,
                peakTimeMs: 0,
                peakNoteIds: [],
                avgPerWindow: 0,
                avgPerBeat: 0,
                avgNps: 0,
            })),
            windows: [],
        };
    }

    for (const col of laneEvents) {
        col.sort((a, b) => a.beat - b.beat || a.timeMs - b.timeMs);
    }

    const activeBeats = Math.max(windowBeats, maxBeat - minBeat);
    const activeDurationSec = Math.max(
        (beatToTime(segments, minBeat + windowBeats) -
            beatToTime(segments, minBeat)) /
            1000,
        (maxTimeMs - minTimeMs) / 1000,
        0.001,
    );

    // 1. Exact per-column peak via O(N) sliding window in beat space.
    const columns: ColumnStats[] = [];
    let hottestLane = 0;
    let hottestScore = -1;

    for (let lane = 0; lane < keyCount; lane++) {
        const events = laneEvents[lane];
        let bestCount = 0;
        let bestNps = 0;
        let bestScore = -1;
        let bestStart = 0;
        let bestEnd = 0;
        let bestTimeMs = events[0]?.timeMs ?? 0;

        let right = 0;
        for (let left = 0; left < events.length; left++) {
            const startBeat = events[left].beat;
            const limitBeat = startBeat + windowBeats - WINDOW_BEAT_EPS;
            while (right < events.length && events[right].beat < limitBeat) {
                right++;
            }
            const count = right - left;
            const winEndMs = beatToTime(segments, startBeat + windowBeats);
            const durSec = Math.max(
                0.001,
                (winEndMs - events[left].timeMs) / 1000,
            );
            const nps = count / durSec;
            const score = metricValueFor(
                count,
                windowBeats,
                durSec,
                opts.metric,
            );

            if (
                score > bestScore + 1e-9 ||
                (Math.abs(score - bestScore) <= 1e-9 && count > bestCount)
            ) {
                bestScore = score;
                bestCount = count;
                bestNps = nps;
                bestStart = left;
                bestEnd = right;
                bestTimeMs = events[left].timeMs;
            }
        }

        const eventCount = events.length;
        const sharePct = (eventCount / totalEvents) * 100;
        const stats: ColumnStats = {
            lane,
            eventCount,
            sharePct,
            peakCount: bestCount,
            peakPerBeat: bestCount / windowBeats,
            peakNps: bestNps,
            peakTimeMs: bestTimeMs,
            peakNoteIds:
                bestCount > 0 ? uniqueIds(events, bestStart, bestEnd) : [],
            avgPerWindow: (eventCount / activeBeats) * windowBeats,
            avgPerBeat: eventCount / activeBeats,
            avgNps: eventCount / activeDurationSec,
        };
        columns.push(stats);

        const colMetric =
            opts.metric === "perWindow"
                ? stats.peakCount
                : opts.metric === "perBeat"
                  ? stats.peakPerBeat
                  : stats.peakNps;
        if (colMetric > hottestScore) {
            hottestScore = colMetric;
            hottestLane = lane;
        }
    }

    const idealShare = 1 / keyCount;
    let absDeviation = 0;
    for (const c of columns) {
        absDeviation += Math.abs(c.eventCount / totalEvents - idealShare);
    }
    const maxDeviation = 2 * (1 - idealShare);
    const balancePct =
        maxDeviation > 0
            ? Math.max(
                  0,
                  Math.min(100, (1 - absDeviation / maxDeviation) * 100),
              )
            : 100;

    // 2. Per-window column comparison covering all windows across the map.
    const startBeat = Math.floor(minBeat);
    const endBeatLimit = Math.ceil(maxBeat + WINDOW_BEAT_EPS);
    const lastWindowStart = Math.max(startBeat, endBeatLimit - windowBeats);
    const totalSpan = Math.max(0, lastWindowStart - startBeat);
    const minStepForCap = Math.max(
        1,
        Math.ceil((totalSpan + 1) / MAX_WINDOW_FRAMES),
    );
    const effectiveStepBeats = Math.max(requestedStep, minStepForCap);

    const leftPtr = new Array<number>(keyCount).fill(0);
    const rightPtr = new Array<number>(keyCount).fill(0);
    const windows: AnalysisWindowFrame[] = [];
    let globalMaxValue = 0;

    for (
        let b = startBeat;
        b === startBeat || b - effectiveStepBeats + windowBeats < endBeatLimit;
        b += effectiveStepBeats
    ) {
        const winStartMs = Math.max(0, beatToTime(segments, b));
        const winEndMs = Math.max(
            winStartMs,
            beatToTime(segments, b + windowBeats),
        );
        const durSec = Math.max(0.001, (winEndMs - winStartMs) / 1000);
        const limitBeat = b + windowBeats - WINDOW_BEAT_EPS;

        const values: number[] = new Array(keyCount);
        const valueLabels: string[] = new Array(keyCount);
        const idSet = new Set<number>();

        for (let lane = 0; lane < keyCount; lane++) {
            const events = laneEvents[lane];
            while (
                leftPtr[lane] < events.length &&
                events[leftPtr[lane]].beat < b - 1e-6
            ) {
                leftPtr[lane]++;
            }
            if (rightPtr[lane] < leftPtr[lane]) rightPtr[lane] = leftPtr[lane];
            while (
                rightPtr[lane] < events.length &&
                events[rightPtr[lane]].beat < limitBeat
            ) {
                rightPtr[lane]++;
            }

            const count = rightPtr[lane] - leftPtr[lane];
            const val = metricValueFor(count, windowBeats, durSec, opts.metric);
            values[lane] = val;
            valueLabels[lane] = formatMetric(val, opts.metric);
            if (val > globalMaxValue) globalMaxValue = val;

            for (let idx = leftPtr[lane]; idx < rightPtr[lane]; idx++) {
                idSet.add(events[idx].noteId);
            }
        }

        const relStart = b - startBeat;
        const relEnd = relStart + windowBeats;
        windows.push({
            startMs: Math.round(winStartMs),
            endMs: Math.round(winEndMs),
            label: `${formatMsShort(winStartMs)}–${formatMsShort(winEndMs)} (b${relStart}–${relEnd})`,
            values,
            valueLabels,
            ...(idSet.size > 0 ? { noteIds: [...idSet] } : {}),
        });
    }

    return {
        windowBeats,
        effectiveStepBeats,
        totalEvents,
        activeBeats,
        activeDurationSec,
        balancePct,
        hottestLane,
        globalMaxValue,
        columns,
        windows,
    };
}

function metricHeaderLabel(
    metric: DensityMetricMode,
    windowBeats: number,
): string {
    if (metric === "perWindow") return `Peak (${windowBeats}b)`;
    if (metric === "perBeat") return "Peak (/b)";
    return "Peak NPS";
}

export const columnDensityPlugin: HiroPlugin = {
    meta: {
        id: "builtin.column-density",
        name: "Per-Column Density",
        version: "1.1.0",
        author: "Hiro",
        description:
            "Compares column density across every movable window of 1/1 snaps (beats) in the map and highlights peak spikes and lane balance.",
        category: "analysis",
        kind: "analysis",
        source: "builtin",
        params: [
            {
                key: "windowBeats",
                label: "Window (1/1 snaps)",
                type: "number",
                default: 4,
                min: 1,
                max: 64,
                step: 1,
                unit: "beats",
                description:
                    "Width of each analysis window in 1/1 beats, adapting automatically to BPM changes.",
            },
            {
                key: "stepBeats",
                label: "Window step",
                type: "number",
                default: 1,
                min: 1,
                max: 32,
                step: 1,
                unit: "beats",
                description:
                    "How many 1/1 beats the movable window advances per step (e.g. 1 = every beat, 4 = every measure).",
            },
            {
                key: "metric",
                label: "Density metric",
                type: "select",
                default: "perWindow",
                options: [
                    { value: "perWindow", label: "Notes per window" },
                    { value: "perBeat", label: "Notes per 1/1 beat" },
                    { value: "nps", label: "NPS in window" },
                ],
            },
            {
                key: "noteMode",
                label: "Notes to count",
                type: "select",
                default: "all",
                options: [
                    { value: "all", label: "Rice + LN heads" },
                    { value: "rice", label: "Rice only" },
                    { value: "ln", label: "Long Notes only" },
                    { value: "lnEvents", label: "Rice + LN heads & tails" },
                ],
            },
            {
                key: "scope",
                label: "Scope",
                type: "select",
                default: "all",
                options: [
                    { value: "all", label: "Full chart" },
                    { value: "selection", label: "Selected notes" },
                ],
            },
        ],
    },
    run(ctx, params) {
        const scope = (params.scope as DensityScope) ?? "all";
        if (scope === "selection" && ctx.selectedIds.length === 0) {
            return {
                type: "error",
                message:
                    "Select at least one note, or switch Scope to Full chart.",
            };
        }

        const windowBeats =
            typeof params.windowBeats === "number" ? params.windowBeats : 4;
        const stepBeats =
            typeof params.stepBeats === "number" ? params.stepBeats : 1;
        const noteMode = (params.noteMode as DensityNoteMode) ?? "all";
        const metric = (params.metric as DensityMetricMode) ?? "perWindow";

        const report = analyzeColumnDensity(ctx.chart, {
            windowBeats,
            stepBeats,
            scope,
            noteMode,
            metric,
            selectedIds: ctx.selectedIds,
        });

        if (report.totalEvents === 0) {
            return {
                type: "analysis",
                summary: "No matching notes found for density analysis.",
                blocks: [
                    {
                        type: "notice",
                        tone: "info",
                        text:
                            ctx.chart.notes.length === 0
                                ? "This chart has no notes yet."
                                : "No notes match the active Note filter / Scope.",
                    },
                ],
            };
        }

        const hottest = report.columns[report.hottestLane];
        const hottestVal =
            metric === "perWindow"
                ? hottest.peakCount
                : metric === "perBeat"
                  ? hottest.peakPerBeat
                  : hottest.peakNps;

        const balanceAccent =
            report.balancePct >= 88
                ? "ok"
                : report.balancePct >= 75
                  ? "warn"
                  : "danger";

        const seriesLabels = report.columns.map((c) => `K${c.lane + 1}`);

        const rows: AnalysisTableRow[] = report.columns.map((c) => {
            const peakVal =
                metric === "perWindow"
                    ? c.peakCount
                    : metric === "perBeat"
                      ? c.peakPerBeat
                      : c.peakNps;
            return {
                cells: [
                    `K${c.lane + 1}`,
                    `${c.eventCount} (${c.sharePct.toFixed(0)}%)`,
                    formatMetric(peakVal, metric),
                    c.peakCount > 0 ? formatMsShort(c.peakTimeMs) : "—",
                ],
                ...(c.peakCount > 0 ? { timeMs: c.peakTimeMs } : {}),
                ...(c.peakNoteIds.length > 0 ? { noteIds: c.peakNoteIds } : {}),
            };
        });

        const blocks: AnalysisBlock[] = [
            {
                type: "metrics",
                title: "Summary",
                items: [
                    {
                        label: "Peak Column",
                        value: `K${hottest.lane + 1} · ${formatMetric(hottestVal, metric)}`,
                        hint: `Occurs at ${formatMsShort(hottest.peakTimeMs)}`,
                        accent: "accent",
                    },
                    {
                        label: "Lane Balance",
                        value: `${report.balancePct.toFixed(0)}%`,
                        hint: "100% means every column carries an equal share of notes.",
                        accent: balanceAccent,
                    },
                    {
                        label: "Counted",
                        value: String(report.totalEvents),
                    },
                    {
                        label: "Windows",
                        value: `${report.windows.length} (${report.windowBeats}b)`,
                    },
                ],
            },
            {
                type: "window-bars",
                title: `Column comparison (${report.windowBeats}b window, step ${report.effectiveStepBeats}b)`,
                seriesLabels,
                maxValue: Math.max(report.globalMaxValue, hottestVal, 0.001),
                frames: report.windows,
            },
            {
                type: "table",
                title: "Column peaks & totals (click to jump)",
                columns: [
                    "Col",
                    "Total",
                    metricHeaderLabel(metric, report.windowBeats),
                    "Peak @",
                ],
                rows,
            },
        ];

        const warnings =
            report.effectiveStepBeats > stepBeats
                ? [
                      `Long chart: window step widened to ${report.effectiveStepBeats} beats to stay within ${MAX_WINDOW_FRAMES} windows.`,
                  ]
                : undefined;

        return {
            type: "analysis",
            summary: `Peak in K${hottest.lane + 1} (${formatMetric(hottestVal, metric)} in ${report.windowBeats}b) · Balance ${report.balancePct.toFixed(0)}%.`,
            blocks,
            ...(warnings ? { warnings } : {}),
        };
    },
};
