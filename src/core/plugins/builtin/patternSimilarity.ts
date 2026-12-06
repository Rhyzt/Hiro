import {
    isHoldNote,
    type Chart,
    type Note,
    type TimingPoint,
} from "../../model";
import type {
    AnalysisBlock,
    AnalysisSeriesPoint,
    AnalysisTableRow,
    HiroPlugin,
} from "../types";

export type SimilarityMatchMode = "exact" | "mirror" | "transform" | "rhythm";

export interface PatternSimilarityOptions {
    windowBeats: number;
    stepBeats: number;
    minSimilarityPct: number;
    matchMode: SimilarityMatchMode;
    matchNoteTypes: boolean;
    minNotes: number;
}

export interface PatternWindow {
    index: number;
    startBeat: number;
    endBeat: number;
    startMs: number;
    endMs: number;
    noteCount: number;
    noteIds: number[];
    baseKeys: number[];
    variantKeys: { label: string; keys: number[] }[];
}

export interface SimilarPatternPair {
    aIndex: number;
    bIndex: number;
    aStartMs: number;
    bStartMs: number;
    similarity: number; // 0..1
    transformLabel: string;
    aNoteIds: number[];
    bNoteIds: number[];
}

export interface PatternCluster {
    id: number;
    representativeIndex: number;
    firstStartMs: number;
    occurrences: number;
    avgSimilarity: number; // 0..1
    transforms: string[];
    memberIndices: number[];
    allNoteIds: number[];
}

export interface PatternSimilarityReport {
    windowBeats: number;
    effectiveStepBeats: number;
    totalWindows: number;
    activeWindows: number;
    matchedWindows: number;
    repetitionPct: number;
    clusters: PatternCluster[];
    pairs: SimilarPatternPair[];
    series: AnalysisSeriesPoint[];
    seriesMaxTimeMs: number;
}

interface BeatSegment {
    timeMs: number;
    beat: number;
    msPerBeat: number;
}

interface BeatNote {
    note: Note;
    beat: number;
}

// 48 ticks per beat divides cleanly by 1, 2, 3, 4, 6, 8, 12, and 16.
const TICKS_PER_BEAT = 48;
const WINDOW_BEAT_EPS = 0.01;
const MAX_WINDOWS = 600;
const MAX_CLUSTER_ROWS = 30;
const MAX_PAIR_ROWS = 60;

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

function sortUniqueInts(values: number[]): number[] {
    if (values.length <= 1) return values;
    values.sort((a, b) => a - b);
    const out: number[] = [values[0]];
    for (let i = 1; i < values.length; i++) {
        if (values[i] !== values[i - 1]) out.push(values[i]);
    }
    return out;
}

// Builds sorted quantized integer keys for a window under a lane/rhythm mode.
function buildWindowVariants(
    items: readonly { tick: number; lane: number; kindBit: number }[],
    keyCount: number,
    matchMode: SimilarityMatchMode,
): { baseKeys: number[]; variantKeys: { label: string; keys: number[] }[] } {
    if (matchMode === "rhythm") {
        // Multiset per (tick, kindBit): preserves chord sizes while ignoring columns.
        const counts = new Map<number, number>();
        const keys: number[] = [];
        for (const it of items) {
            const bucket = it.tick * 2 + it.kindBit;
            const occ = counts.get(bucket) ?? 0;
            counts.set(bucket, occ + 1);
            keys.push(it.tick * 64 + occ * 2 + it.kindBit);
        }
        const sorted = sortUniqueInts(keys);
        return {
            baseKeys: sorted,
            variantKeys: [{ label: "Rhythm", keys: sorted }],
        };
    }

    const encodeLaneSet = (mirrored: boolean, shift: number): number[] => {
        const keys = new Array<number>(items.length);
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const rawLane = mirrored ? keyCount - 1 - it.lane : it.lane;
            const lane = (((rawLane + shift) % keyCount) + keyCount) % keyCount;
            keys[i] = it.tick * 64 + lane * 2 + it.kindBit;
        }
        return sortUniqueInts(keys);
    };

    const baseKeys = encodeLaneSet(false, 0);
    const variantKeys: { label: string; keys: number[] }[] = [
        { label: "Exact", keys: baseKeys },
    ];

    if (matchMode === "mirror" || matchMode === "transform") {
        variantKeys.push({
            label: "Mirror",
            keys: encodeLaneSet(true, 0),
        });
    }

    if (matchMode === "transform" && keyCount > 1) {
        for (let shift = 1; shift < keyCount; shift++) {
            variantKeys.push({
                label: `Rot+${shift}`,
                keys: encodeLaneSet(false, shift),
            });
        }
        for (let shift = 1; shift < keyCount; shift++) {
            variantKeys.push({
                label: `Mir+${shift}`,
                keys: encodeLaneSet(true, shift),
            });
        }
    }

    return { baseKeys, variantKeys };
}

function diceSimilarity(a: readonly number[], b: readonly number[]): number {
    const total = a.length + b.length;
    if (total === 0) return 0;
    let i = 0;
    let j = 0;
    let inter = 0;
    while (i < a.length && j < b.length) {
        const av = a[i];
        const bv = b[j];
        if (av === bv) {
            inter++;
            i++;
            j++;
        } else if (av < bv) {
            i++;
        } else {
            j++;
        }
    }
    return (2 * inter) / total;
}

function bestWindowMatch(
    a: PatternWindow,
    b: PatternWindow,
    minSim: number,
): { similarity: number; label: string } | null {
    const aLen = a.baseKeys.length;
    const bLen = b.baseKeys.length;
    const maxPossible = (2 * Math.min(aLen, bLen)) / (aLen + bLen);
    if (maxPossible + 1e-9 < minSim) return null;

    let bestSim = -1;
    let bestLabel = "";

    for (const variant of b.variantKeys) {
        const sim = diceSimilarity(a.baseKeys, variant.keys);
        if (sim > bestSim + 1e-9) {
            bestSim = sim;
            bestLabel = variant.label;
            if (bestSim >= 1 - 1e-9) break;
        }
    }

    if (bestSim + 1e-9 < minSim) return null;
    return { similarity: Math.min(1, bestSim), label: bestLabel };
}

function windowsOverlap(
    a: PatternWindow,
    b: PatternWindow,
    windowBeats: number,
): boolean {
    return Math.abs(a.startBeat - b.startBeat) < windowBeats - WINDOW_BEAT_EPS;
}

export function analyzePatternSimilarity(
    chart: Chart,
    opts: PatternSimilarityOptions,
): PatternSimilarityReport {
    const keyCount = Math.max(1, chart.keyCount);
    const windowBeats = Math.max(1, Math.min(16, Math.round(opts.windowBeats)));
    const requestedStep = Math.max(1, Math.min(16, Math.round(opts.stepBeats)));
    const minSim = Math.min(1, Math.max(0.5, opts.minSimilarityPct / 100));
    const minNotes = Math.max(2, Math.min(64, Math.round(opts.minNotes)));
    const segments = buildBeatSegments(chart.timingPoints);

    const beatNotes: BeatNote[] = [];
    let minBeat = Infinity;
    let maxBeat = -Infinity;
    let maxTimeMs = 0;

    for (const n of chart.notes) {
        if (n.lane < 0 || n.lane >= keyCount) continue;
        if (n.type === "mine") continue;
        const b = timeToBeat(segments, n.time);
        beatNotes.push({ note: n, beat: b });
        if (b < minBeat) minBeat = b;
        if (b > maxBeat) maxBeat = b;
        if (n.time > maxTimeMs) maxTimeMs = n.time;
    }

    if (beatNotes.length < minNotes * 2) {
        return {
            windowBeats,
            effectiveStepBeats: requestedStep,
            totalWindows: 0,
            activeWindows: 0,
            matchedWindows: 0,
            repetitionPct: 0,
            clusters: [],
            pairs: [],
            series: [],
            seriesMaxTimeMs: Math.max(1, maxTimeMs),
        };
    }

    beatNotes.sort((a, b) => a.beat - b.beat || a.note.lane - b.note.lane);

    const startBeat = Math.floor(minBeat);
    const endBeatLimit = Math.ceil(maxBeat + WINDOW_BEAT_EPS);
    const lastWindowStart = Math.max(startBeat, endBeatLimit - windowBeats);
    const totalSpan = Math.max(0, lastWindowStart - startBeat);
    const minStepForCap = Math.max(1, Math.ceil((totalSpan + 1) / MAX_WINDOWS));
    const effectiveStepBeats = Math.max(requestedStep, minStepForCap);

    // 1. Slice the chart into quantized beat windows.
    const activeWindows: PatternWindow[] = [];
    let totalWindows = 0;
    let left = 0;
    let right = 0;

    for (
        let b = startBeat;
        b === startBeat || b - effectiveStepBeats + windowBeats < endBeatLimit;
        b += effectiveStepBeats
    ) {
        totalWindows++;
        const limitBeat = b + windowBeats - WINDOW_BEAT_EPS;
        while (left < beatNotes.length && beatNotes[left].beat < b - 1e-6) {
            left++;
        }
        if (right < left) right = left;
        while (right < beatNotes.length && beatNotes[right].beat < limitBeat) {
            right++;
        }

        const count = right - left;
        if (count < minNotes) continue;

        const items: { tick: number; lane: number; kindBit: number }[] = [];
        const noteIds: number[] = [];
        for (let i = left; i < right; i++) {
            const bn = beatNotes[i];
            const tick = Math.max(
                0,
                Math.round((bn.beat - b) * TICKS_PER_BEAT),
            );
            items.push({
                tick,
                lane: bn.note.lane,
                kindBit: opts.matchNoteTypes && isHoldNote(bn.note) ? 1 : 0,
            });
            noteIds.push(bn.note.id);
        }

        const { baseKeys, variantKeys } = buildWindowVariants(
            items,
            keyCount,
            opts.matchMode,
        );
        const startMs = Math.max(0, Math.round(beatToTime(segments, b)));
        const endMs = Math.max(
            startMs,
            Math.round(beatToTime(segments, b + windowBeats)),
        );

        activeWindows.push({
            index: activeWindows.length,
            startBeat: b,
            endBeat: b + windowBeats,
            startMs,
            endMs,
            noteCount: count,
            noteIds,
            baseKeys,
            variantKeys,
        });
    }

    const n = activeWindows.length;
    if (n < 2) {
        return {
            windowBeats,
            effectiveStepBeats,
            totalWindows,
            activeWindows: n,
            matchedWindows: 0,
            repetitionPct: 0,
            clusters: [],
            pairs: [],
            series: activeWindows.map((w) => ({
                timeMs: w.startMs,
                value: 0,
                label: "0%",
            })),
            seriesMaxTimeMs: Math.max(1, maxTimeMs),
        };
    }

    // 2. Pairwise comparison between non-overlapping windows.
    const bestSimPerWindow = new Array<number>(n).fill(0);
    const adjacency: {
        other: number;
        similarity: number;
        label: string;
    }[][] = Array.from({ length: n }, () => []);
    const rawPairs: SimilarPatternPair[] = [];

    for (let i = 0; i < n; i++) {
        const wa = activeWindows[i];
        for (let j = i + 1; j < n; j++) {
            const wb = activeWindows[j];
            if (windowsOverlap(wa, wb, windowBeats)) continue;

            const match = bestWindowMatch(wa, wb, minSim);
            if (!match) continue;

            if (match.similarity > bestSimPerWindow[i]) {
                bestSimPerWindow[i] = match.similarity;
            }
            if (match.similarity > bestSimPerWindow[j]) {
                bestSimPerWindow[j] = match.similarity;
            }
            adjacency[i].push({
                other: j,
                similarity: match.similarity,
                label: match.label,
            });
            adjacency[j].push({
                other: i,
                similarity: match.similarity,
                label: match.label,
            });

            rawPairs.push({
                aIndex: i,
                bIndex: j,
                aStartMs: wa.startMs,
                bStartMs: wb.startMs,
                similarity: match.similarity,
                transformLabel: match.label,
                aNoteIds: wa.noteIds,
                bNoteIds: wb.noteIds,
            });
        }
    }

    // 3. Deduplicate sliding-window pairs (non-maximum suppression) so step < window
    // does not report the same repeated phrase multiple times shifted by 1 beat.
    rawPairs.sort(
        (a, b) =>
            b.similarity - a.similarity ||
            a.aStartMs - b.aStartMs ||
            a.bStartMs - b.bStartMs,
    );

    const pairs: SimilarPatternPair[] = [];
    for (const cand of rawPairs) {
        const wa = activeWindows[cand.aIndex];
        const wb = activeWindows[cand.bIndex];
        const redundant = pairs.some(
            (kept) =>
                windowsOverlap(wa, activeWindows[kept.aIndex], windowBeats) &&
                windowsOverlap(wb, activeWindows[kept.bIndex], windowBeats),
        );
        if (!redundant) pairs.push(cand);
    }

    // 4. Greedy non-overlapping clustering to count distinct recurring patterns.
    const order = activeWindows
        .map((w) => w.index)
        .filter((idx) => adjacency[idx].length > 0)
        .sort(
            (a, b) =>
                adjacency[b].length - adjacency[a].length ||
                bestSimPerWindow[b] - bestSimPerWindow[a] ||
                activeWindows[a].startMs - activeWindows[b].startMs,
        );

    const claimed = new Set<number>();
    const clusters: PatternCluster[] = [];

    for (const seed of order) {
        if (claimed.has(seed)) continue;
        const seedWin = activeWindows[seed];
        const neighbors = [...adjacency[seed]].sort(
            (a, b) =>
                b.similarity - a.similarity ||
                activeWindows[a.other].startMs - activeWindows[b.other].startMs,
        );

        const members: number[] = [seed];
        const memberWins: PatternWindow[] = [seedWin];
        const transformSet = new Set<string>();
        let simSum = 0;

        for (const edge of neighbors) {
            if (claimed.has(edge.other)) continue;
            const candWin = activeWindows[edge.other];
            if (
                memberWins.some((mw) =>
                    windowsOverlap(mw, candWin, windowBeats),
                )
            ) {
                continue;
            }
            members.push(edge.other);
            memberWins.push(candWin);
            transformSet.add(edge.label);
            simSum += edge.similarity;
        }

        if (members.length < 2) continue;

        for (const m of members) claimed.add(m);
        members.sort(
            (a, b) => activeWindows[a].startMs - activeWindows[b].startMs,
        );

        const allNoteIdSet = new Set<number>();
        for (const m of members) {
            for (const id of activeWindows[m].noteIds) allNoteIdSet.add(id);
        }

        clusters.push({
            id: clusters.length + 1,
            representativeIndex: members[0],
            firstStartMs: activeWindows[members[0]].startMs,
            occurrences: members.length,
            avgSimilarity: simSum / (members.length - 1),
            transforms: [...transformSet],
            memberIndices: members,
            allNoteIds: [...allNoteIdSet],
        });
    }

    clusters.sort(
        (a, b) =>
            b.occurrences - a.occurrences ||
            b.avgSimilarity - a.avgSimilarity ||
            a.firstStartMs - b.firstStartMs,
    );
    clusters.forEach((c, idx) => {
        c.id = idx + 1;
    });

    const matchedWindows = bestSimPerWindow.filter(
        (s) => s >= minSim - 1e-9,
    ).length;
    const repetitionPct = (matchedWindows / n) * 100;

    const series: AnalysisSeriesPoint[] = activeWindows.map((w, i) => {
        const pct = Math.round(bestSimPerWindow[i] * 100);
        return {
            timeMs: w.startMs,
            value: pct,
            label: `${pct}% max match`,
        };
    });

    return {
        windowBeats,
        effectiveStepBeats,
        totalWindows,
        activeWindows: n,
        matchedWindows,
        repetitionPct,
        clusters,
        pairs,
        series,
        seriesMaxTimeMs: Math.max(1, maxTimeMs),
    };
}

function summarizeTransforms(transforms: readonly string[]): string {
    if (transforms.length === 0) return "Exact";
    const compact = transforms.slice(0, 2).join("/");
    return transforms.length > 2 ? `${compact}+` : compact;
}

export const patternSimilarityPlugin: HiroPlugin = {
    meta: {
        id: "builtin.pattern-similarity",
        name: "Pattern Similarity Detector",
        version: "1.0.0",
        author: "Hiro",
        description:
            "Detects and counts repeated or similar note patterns across the chart (exact, mirrored, rotated, or rhythm-only).",
        category: "analysis",
        kind: "analysis",
        source: "builtin",
        params: [
            {
                key: "windowBeats",
                label: "Pattern length",
                type: "number",
                default: 4,
                min: 1,
                max: 16,
                step: 1,
                unit: "beats",
                description:
                    "Length of each pattern window in 1/1 beats (4 = one 4/4 measure).",
            },
            {
                key: "stepBeats",
                label: "Scan step",
                type: "number",
                default: 4,
                min: 1,
                max: 16,
                step: 1,
                unit: "beats",
                description:
                    "How many beats to advance between windows (4 = measure-aligned, 1–2 = catches off-phrase repeats).",
            },
            {
                key: "minSimilarityPct",
                label: "Min similarity",
                type: "number",
                default: 85,
                min: 50,
                max: 100,
                step: 5,
                unit: "%",
                description:
                    "100% finds exact repeats; lower values also catch slightly varied patterns.",
            },
            {
                key: "matchMode",
                label: "Match mode",
                type: "select",
                default: "mirror",
                options: [
                    { value: "exact", label: "Exact lanes only" },
                    { value: "mirror", label: "Exact + Mirror" },
                    { value: "transform", label: "Exact + Mirror + Rotate" },
                    { value: "rhythm", label: "Rhythm & chords only" },
                ],
            },
            {
                key: "matchNoteTypes",
                label: "Distinguish Rice vs LN",
                type: "boolean",
                default: false,
                description:
                    "When enabled, rice notes only match rice notes and LNs only match LNs.",
            },
            {
                key: "minNotes",
                label: "Min notes per window",
                type: "number",
                default: 4,
                min: 2,
                max: 32,
                step: 1,
                description:
                    "Ignores sparse windows with fewer notes than this threshold.",
            },
        ],
    },
    run(ctx, params) {
        const windowBeats =
            typeof params.windowBeats === "number" ? params.windowBeats : 4;
        const stepBeats =
            typeof params.stepBeats === "number" ? params.stepBeats : 4;
        const minSimilarityPct =
            typeof params.minSimilarityPct === "number"
                ? params.minSimilarityPct
                : 80;
        const matchMode = (params.matchMode as SimilarityMatchMode) ?? "mirror";
        const matchNoteTypes = Boolean(params.matchNoteTypes);
        const minNotes =
            typeof params.minNotes === "number" ? params.minNotes : 4;

        const report = analyzePatternSimilarity(ctx.chart, {
            windowBeats,
            stepBeats,
            minSimilarityPct,
            matchMode,
            matchNoteTypes,
            minNotes,
        });

        if (report.activeWindows < 2) {
            return {
                type: "analysis",
                summary: "Not enough active windows to compare patterns.",
                blocks: [
                    {
                        type: "notice",
                        tone: "info",
                        text: `Need at least 2 windows with ≥ ${minNotes} notes each. Try lowering Min notes per window or Pattern length.`,
                    },
                ],
            };
        }

        const repAccent =
            report.repetitionPct >= 60
                ? "warn"
                : report.repetitionPct >= 25
                  ? "accent"
                  : "ok";

        const topCluster = report.clusters[0];

        const clusterRows: AnalysisTableRow[] = report.clusters
            .slice(0, MAX_CLUSTER_ROWS)
            .map((c) => ({
                cells: [
                    `#${c.id}`,
                    `×${c.occurrences}`,
                    `${Math.round(c.avgSimilarity * 100)}% ${summarizeTransforms(c.transforms)}`,
                    formatMsShort(c.firstStartMs),
                ],
                timeMs: c.firstStartMs,
                noteIds: c.allNoteIds,
            }));

        const pairRows: AnalysisTableRow[] = report.pairs
            .slice(0, MAX_PAIR_ROWS)
            .map((p) => ({
                cells: [
                    formatMsShort(p.aStartMs),
                    formatMsShort(p.bStartMs),
                    `${Math.round(p.similarity * 100)}%`,
                    p.transformLabel,
                ],
                timeMs: p.bStartMs,
                noteIds: p.bNoteIds,
            }));

        const blocks: AnalysisBlock[] = [
            {
                type: "metrics",
                title: "Summary",
                items: [
                    {
                        label: "Repetition",
                        value: `${report.repetitionPct.toFixed(0)}%`,
                        hint: `${report.matchedWindows} of ${report.activeWindows} active windows match another window at ≥ ${minSimilarityPct}%.`,
                        accent: repAccent,
                    },
                    {
                        label: "Pattern Groups",
                        value: String(report.clusters.length),
                        accent: "accent",
                    },
                    {
                        label: "Similar Pairs",
                        value: String(report.pairs.length),
                    },
                    {
                        label: "Most Repeated",
                        value: topCluster
                            ? `×${topCluster.occurrences}`
                            : "None",
                        hint: topCluster
                            ? `First seen at ${formatMsShort(topCluster.firstStartMs)}`
                            : undefined,
                    },
                ],
            },
        ];

        if (report.pairs.length === 0) {
            blocks.push({
                type: "notice",
                tone: "ok",
                text: `No repeated patterns found at ≥ ${minSimilarityPct}% similarity across ${report.activeWindows} active windows.`,
            });
        } else {
            blocks.push(
                {
                    type: "series",
                    title: "Max similarity across chart (click to seek)",
                    yLabel: "%",
                    xMaxMs: Math.max(ctx.maxTime, report.seriesMaxTimeMs),
                    points: report.series,
                    threshold: minSimilarityPct,
                },
                {
                    type: "table",
                    title: "Repeated groups (click to highlight all copies)",
                    columns: ["Pat", "Count", "Match", "First @"],
                    rows: clusterRows,
                    emptyText: "No multi-occurrence pattern groups found.",
                },
                {
                    type: "table",
                    title: "Top similar matches (click to inspect copy)",
                    columns: ["Original", "Copy", "Sim", "Type"],
                    rows: pairRows,
                    emptyText: "No similar pairs found.",
                },
            );
        }

        const warnings =
            report.effectiveStepBeats > stepBeats
                ? [
                      `Long chart: scan step widened to ${report.effectiveStepBeats} beats to stay within ${MAX_WINDOWS} windows.`,
                  ]
                : undefined;

        return {
            type: "analysis",
            summary:
                report.pairs.length === 0
                    ? `0 repeated patterns found (≥ ${minSimilarityPct}%).`
                    : `${report.clusters.length} repeated group${report.clusters.length === 1 ? "" : "s"} · ${report.pairs.length} pair${report.pairs.length === 1 ? "" : "s"} (${report.repetitionPct.toFixed(0)}% repetition).`,
            blocks,
            ...(warnings ? { warnings } : {}),
        };
    },
};
