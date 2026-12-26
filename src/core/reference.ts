import { copyNotes, type ClipboardNote } from "./edit";
import {
    detectChartFormat,
    parseChartText,
    resolvedChartIndex,
    type ChartParseOptions,
} from "./formats/chartFormat";
import { parseSmCharts } from "./formats/sm";
import { mapEntryKey, type LibraryMapEntry } from "./library";
import { noteEnd, type Chart, type ChartFormat } from "./model";
import { dirName, joinPath } from "./openMap";
import type { FileOps } from "./saveMap";
import { chartGridPoints } from "./smGrid";
import { stepSnap } from "./timing";

export const MIN_REF_OFFSET_MS = -600_000;
export const MAX_REF_OFFSET_MS = 600_000;
export const MIN_REF_OPACITY = 0.25;
export const MAX_REF_OPACITY = 1;
export const DEFAULT_REF_OPACITY = 1;

export interface ReferenceSyncState {
    synced: boolean;
    offsetMs: number;
    independentTimeMs: number;
}

export interface LoadedReferenceMap {
    mapPath: string;
    format: ChartFormat;
    chartIndex?: number;
    entryKey: string;
    chart: Chart;
    maxTimeMs: number;
    // Audio compensation of the reference's own MP3 (-priming ms), see detectAudioPrimingMs.
    autoAudioOffsetMs?: number;
}

export interface ReferenceSiblingInfo {
    mapPath: string;
    fileName: string;
    format: ChartFormat;
    chartIndex?: number;
    entryKey: string;
    diffName: string;
    keyCount: number;
    title: string;
    artist: string;
    mapper: string;
}

export function createReferenceSyncState(
    offsetMs: number = 0,
): ReferenceSyncState {
    return {
        synced: true,
        offsetMs: clampRefOffset(offsetMs),
        independentTimeMs: 0,
    };
}

export function clampRefOffset(ms: number): number {
    if (!Number.isFinite(ms)) return 0;
    return Math.min(
        MAX_REF_OFFSET_MS,
        Math.max(MIN_REF_OFFSET_MS, Math.round(ms)),
    );
}

export function clampRefOpacity(value: number): number {
    if (!Number.isFinite(value)) return DEFAULT_REF_OPACITY;
    const clamped = Math.min(MAX_REF_OPACITY, Math.max(MIN_REF_OPACITY, value));
    return Math.round(clamped * 100) / 100;
}

// Automatic offset (ms) between the active chart's audio and the reference's audio:
// both are compensated against StepMania, so only the difference moves the reference.
export function referenceAutoOffsetMs(
    mainAutoOffsetMs: number,
    refMap: Pick<LoadedReferenceMap, "autoAudioOffsetMs"> | null,
): number {
    return mainAutoOffsetMs - (refMap?.autoAudioOffsetMs ?? 0);
}

// Returns the timestamp (ms) that the reference playfield should render.
export function effectiveReferenceTime(
    state: ReferenceSyncState,
    editorTimeMs: number,
    autoOffsetMs: number = 0,
): number {
    if (state.synced) {
        return editorTimeMs + state.offsetMs + autoOffsetMs;
    }
    return state.independentTimeMs;
}

// Toggles sync between the mapping field and the reference field.
// - Turning sync OFF freezes the reference at its current visible time so it can scroll independently.
// - Turning sync ON immediately snaps the reference back to the mapping field (editorTimeMs + offsetMs).
export function toggleReferenceSyncState(
    state: ReferenceSyncState,
    editorTimeMs: number,
    autoOffsetMs: number = 0,
): ReferenceSyncState {
    if (state.synced) {
        return {
            ...state,
            synced: false,
            independentTimeMs: Math.max(
                0,
                editorTimeMs + state.offsetMs + autoOffsetMs,
            ),
        };
    }
    return {
        ...state,
        synced: true,
    };
}

export function setReferenceOffset(
    state: ReferenceSyncState,
    offsetMs: number,
): ReferenceSyncState {
    const next = clampRefOffset(offsetMs);
    return next === state.offsetMs ? state : { ...state, offsetMs: next };
}

export function setIndependentReferenceTime(
    state: ReferenceSyncState,
    timeMs: number,
    maxTimeMs: number,
): ReferenceSyncState {
    const upper = Math.max(0, maxTimeMs);
    const clamped = Math.min(upper, Math.max(0, timeMs));
    return clamped === state.independentTimeMs
        ? state
        : { ...state, independentTimeMs: clamped };
}

// Steps the unsynced reference playfield by one snap line using the reference chart's own grid.
export function stepIndependentReferenceTime(
    state: ReferenceSyncState,
    refChart: Chart,
    divisor: number,
    direction: 1 | -1,
    maxTimeMs: number,
): ReferenceSyncState {
    if (state.synced) return state;
    const target = stepSnap(
        chartGridPoints(refChart),
        state.independentTimeMs,
        divisor,
        direction,
    );
    return setIndependentReferenceTime(state, target, maxTimeMs);
}

function firstRedLineTime(chart: Chart): number | null {
    if (chart.timingPoints.length === 0) return null;
    let earliest = chart.timingPoints[0].time;
    for (let i = 1; i < chart.timingPoints.length; i++) {
        if (chart.timingPoints[i].time < earliest) {
            earliest = chart.timingPoints[i].time;
        }
    }
    return earliest;
}

// Computes offsetMs such that editorFirstRedLine + offsetMs === refFirstRedLine.
export function computeRedLineAlignOffset(
    editorChart: Chart,
    refChart: Chart,
): number {
    const editorFirst = firstRedLineTime(editorChart);
    const refFirst = firstRedLineTime(refChart);
    if (editorFirst === null || refFirst === null) return 0;
    return clampRefOffset(refFirst - editorFirst);
}

// Computes a practical upper timeline bound (ms) for a read-only reference chart.
export function referenceChartMaxTime(chart: Chart): number {
    const last = chart.notes.reduce((max, n) => Math.max(max, noteEnd(n)), 0);
    return Math.max(5000, Math.ceil(last) + 5000);
}

// Loads a .osu file purely for read-only reference display (no audio, no backups).
// Parses chart text purely for read-only reference display (no audio, no backups).
export function loadReferenceChartFromText(
    mapPath: string,
    text: string,
    options?: ChartParseOptions,
): LoadedReferenceMap {
    const format = detectChartFormat(mapPath);
    const chart = parseChartText(format, text, options);
    const chartIndex = resolvedChartIndex(chart);
    const entryKey = mapEntryKey({ mapPath, chartIndex });
    return {
        mapPath,
        format,
        ...(chartIndex !== undefined ? { chartIndex } : {}),
        entryKey,
        chart,
        maxTimeMs: referenceChartMaxTime(chart),
    };
}

// Loads a supported chart file (.osu, .qua, .sm, .ssc) in read-only reference mode.
export async function loadReferenceChart(
    ops: Pick<FileOps, "readText">,
    mapPath: string,
    options?: ChartParseOptions,
): Promise<LoadedReferenceMap> {
    const text = await ops.readText(mapPath);
    return loadReferenceChartFromText(mapPath, text, options);
}

// Extracts selected notes from the read-only reference chart into standard ClipboardNote items.
export function copyReferenceSelection(
    refChart: Chart,
    selectedIds: ReadonlySet<number>,
): ClipboardNote[] {
    if (selectedIds.size === 0) return [];
    return copyNotes(refChart.notes, selectedIds, refChart.smTiming);
}

function isSupportedReferenceFile(fileName: string): boolean {
    const lower = fileName.toLowerCase();
    return (
        lower.endsWith(".osu") ||
        lower.endsWith(".qua") ||
        lower.endsWith(".sm") ||
        lower.endsWith(".ssc")
    );
}

function fileBaseName(filePath: string): string {
    const parts = filePath.replace(/\\/g, "/").split("/");
    return parts[parts.length - 1] || filePath;
}

function normalizePathCompare(path: string): string {
    const norm = path.replace(/\\/g, "/");
    return /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
}

function normalizeEntryKeyCompare(entryKey: string): string {
    const hashIdx = entryKey.lastIndexOf("#");
    if (hashIdx === -1) return normalizePathCompare(entryKey);
    const pathPart = entryKey.slice(0, hashIdx);
    const suffix = entryKey.slice(hashIdx);
    return `${normalizePathCompare(pathPart)}${suffix}`;
}

// Lists all playable difficulties contained in a single chart file (.osu, .qua, .sm, .ssc).
export function listExternalFileCharts(
    mapPath: string,
    text: string,
): ReferenceSiblingInfo[] {
    const format = detectChartFormat(mapPath);
    const fileName = fileBaseName(mapPath);

    if (format === "sm" || format === "ssc") {
        const parsedAll = parseSmCharts(text);
        return parsedAll.map((item) => ({
            mapPath,
            fileName,
            format,
            chartIndex: item.chartIndex,
            entryKey: mapEntryKey({ mapPath, chartIndex: item.chartIndex }),
            diffName:
                item.chart.metadata.diffName || `Chart #${item.chartIndex + 1}`,
            keyCount: item.chart.keyCount,
            title: item.chart.metadata.title,
            artist: item.chart.metadata.artist,
            mapper: item.chart.metadata.mapper,
        }));
    }

    const parsed = parseChartText(format, text);
    return [
        {
            mapPath,
            fileName,
            format,
            entryKey: mapEntryKey({ mapPath }),
            diffName: parsed.metadata.diffName || fileName,
            keyCount: parsed.keyCount,
            title: parsed.metadata.title,
            artist: parsed.metadata.artist,
            mapper: parsed.metadata.mapper,
        },
    ];
}

// Finds all other supported VSRG difficulties in the same song folder, including
// sibling difficulties inside the same .sm / .ssc file.
export async function listSiblingReferenceMaps(
    ops: Pick<FileOps, "list" | "readText">,
    currentMapPath: string,
    currentChartIndex?: number,
): Promise<ReferenceSiblingInfo[]> {
    const dir = dirName(currentMapPath);
    const excludeKey = normalizeEntryKeyCompare(
        mapEntryKey({ mapPath: currentMapPath, chartIndex: currentChartIndex }),
    );
    const files = await ops.list(dir);
    const siblings: ReferenceSiblingInfo[] = [];

    for (const fileName of files) {
        if (!isSupportedReferenceFile(fileName)) continue;
        const mapPath = joinPath(dir, fileName);
        try {
            const text = await ops.readText(mapPath);
            const entries = listExternalFileCharts(mapPath, text);
            for (const entry of entries) {
                if (normalizeEntryKeyCompare(entry.entryKey) === excludeKey) {
                    continue;
                }
                siblings.push(entry);
            }
        } catch {
            // Skip non-mania or unreadable files in mixed song folders
        }
    }

    siblings.sort(
        (a, b) =>
            a.keyCount - b.keyCount ||
            a.diffName.localeCompare(b.diffName, undefined, {
                numeric: true,
                sensitivity: "base",
            }) ||
            a.format.localeCompare(b.format),
    );
    return siblings;
}

// Filters library maps for the Reference quick-picker using multi-token search.
// `excludeEntryKey` can be either a plain map path or a `mapPath#chartIndex` key.
export function filterReferenceCandidates(
    maps: readonly LibraryMapEntry[],
    query: string,
    excludeEntryKey?: string,
    limit: number = 40,
): LibraryMapEntry[] {
    const excludeKey = excludeEntryKey
        ? normalizeEntryKeyCompare(excludeEntryKey)
        : null;
    const tokens = query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 0);

    const out: LibraryMapEntry[] = [];
    for (const entry of maps) {
        if (
            excludeKey !== null &&
            normalizeEntryKeyCompare(mapEntryKey(entry)) === excludeKey
        ) {
            continue;
        }
        if (tokens.length > 0) {
            const fmt = detectChartFormat(entry.mapPath);
            const haystack =
                `${entry.artist} ${entry.title} ${entry.diffName} ${entry.mapper} ${entry.packName ?? ""} ${entry.keyCount}k .${fmt} ${fmt}`.toLowerCase();
            if (!tokens.every((tok) => haystack.includes(tok))) continue;
        }
        out.push(entry);
        if (out.length >= limit) break;
    }
    return out;
}
