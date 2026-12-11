import { detectChartFormat, parseChartText } from "./formats/chartFormat";
import { parseSmCharts, writeSm, writeSsc } from "./formats/sm";
import {
    chartFormat,
    OSU_ONLY_META_KEYS,
    SM_ONLY_META_KEYS,
    type Chart,
    type ChartFormat,
    type Difficulty,
    type Metadata,
    type OptionalMetaKey,
} from "./model";
import { dirName, joinPath } from "./openMap";
import { ensureOriginal, saveMap, type FileOps } from "./saveMap";
import { readTextStrict } from "./textEncoding";

export const MIN_DIFF_STAT = 0;
export const MAX_DIFF_STAT = 10;

export type MetadataPatch = Partial<Metadata>;
export type DifficultyPatch = Partial<Difficulty>;
export type SharedMetadataField =
    | "title"
    | "artist"
    | "mapper"
    | "source"
    | "tags"
    | OptionalMetaKey;
export type TagsEditMode = "replace" | "add" | "remove";

export const ALL_SHARED_METADATA_FIELDS: readonly SharedMetadataField[] = [
    "title",
    "titleUnicode",
    "subtitle",
    "titleTranslit",
    "subtitleTranslit",
    "artist",
    "artistUnicode",
    "artistTranslit",
    "mapper",
    "source",
    "tags",
];

const OPTIONAL_META_KEYS: readonly OptionalMetaKey[] = [
    ...OSU_ONLY_META_KEYS,
    ...SM_ONLY_META_KEYS,
];

export interface SiblingMapInfo {
    mapPath: string;
    fileName: string;
    format: ChartFormat;
    diffName: string;
    keyCount: number;
    chartCount: number;
    title: string;
    artist: string;
    mapper: string;
}

export interface BatchTarget {
    mapPath: string;
    backupDir: string;
}

export interface BatchApplyOptions {
    tagsMode?: TagsEditMode;
    difficulty?: Difficulty;
    applyHp?: boolean;
    applyOd?: boolean;
}

export interface BatchApplySummary {
    updatedPaths: string[];
    unchangedCount: number;
    errors: string[];
}

export interface LibraryMetadataBatchPatch {
    artist?: string;
    mapper?: string;
    source?: string;
    tags?: readonly string[];
    tagsMode?: TagsEditMode;
}

export interface BatchLibraryTarget {
    mapPath: string;
    backupDir: string;
    libraryId: string;
    readOnly?: boolean;
    skipActiveDirty?: boolean;
}

export interface BatchLibraryUpdatedFile {
    mapPath: string;
    libraryId: string;
    artist?: string;
    mapper?: string;
}

export interface BatchLibraryProgress {
    processed: number;
    total: number;
    currentFile: string;
}

export interface BatchLibrarySummary {
    updatedFiles: BatchLibraryUpdatedFile[];
    unchangedCount: number;
    skippedReadOnly: number;
    skippedActiveDirty: number;
    errors: string[];
}

export function clampDiffStat(value: number): number {
    if (!Number.isFinite(value)) return 5;
    const clamped = Math.min(MAX_DIFF_STAT, Math.max(MIN_DIFF_STAT, value));
    return Math.round(clamped * 10) / 10;
}

export function parseTags(text: string): string[] {
    return text
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 0);
}

export function formatTags(tags: readonly string[]): string {
    return tags.join(" ");
}

function sameTags(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

export function applyTagsOperation(
    existing: readonly string[],
    incoming: readonly string[],
    mode: TagsEditMode,
): string[] {
    if (mode === "replace") {
        return [...incoming];
    }
    if (mode === "add") {
        const seen = new Set(existing.map((t) => t.toLowerCase()));
        const next = [...existing];
        for (const tag of incoming) {
            const key = tag.toLowerCase();
            if (!key || seen.has(key)) continue;
            seen.add(key);
            next.push(tag);
        }
        return next;
    }
    // "remove"
    const toRemove = new Set(incoming.map((t) => t.toLowerCase()));
    if (toRemove.size === 0) return [...existing];
    return existing.filter((t) => !toRemove.has(t.toLowerCase()));
}

export function formatSupportsField(
    format: ChartFormat,
    field: SharedMetadataField | "hp" | "od",
): boolean {
    if (field === "hp" || field === "od") return format === "osu";
    if (field === "source" || field === "tags") {
        return format === "osu" || format === "qua";
    }
    if ((OSU_ONLY_META_KEYS as readonly string[]).includes(field)) {
        return format === "osu";
    }
    if ((SM_ONLY_META_KEYS as readonly string[]).includes(field)) {
        return format === "sm" || format === "ssc";
    }
    return true;
}

// Updates metadata fields immutably. Returns the exact same chart reference
// if nothing changed so undo history ignores no-ops.
export function updateMetadata(chart: Chart, patch: MetadataPatch): Chart {
    const cur = chart.metadata;
    const next: Metadata = {
        ...cur,
        title: patch.title !== undefined ? patch.title.trim() : cur.title,
        artist: patch.artist !== undefined ? patch.artist.trim() : cur.artist,
        mapper: patch.mapper !== undefined ? patch.mapper.trim() : cur.mapper,
        diffName:
            patch.diffName !== undefined ? patch.diffName.trim() : cur.diffName,
        source: patch.source !== undefined ? patch.source.trim() : cur.source,
        tags: patch.tags !== undefined ? [...patch.tags] : cur.tags,
    };
    // Optional fields only change when the patch has them (they are never
    // removed: an empty value is written as an empty tag / line)
    for (const key of OPTIONAL_META_KEYS) {
        const value = patch[key];
        if (value !== undefined) next[key] = value.trim();
    }

    if (
        next.title === cur.title &&
        next.artist === cur.artist &&
        next.mapper === cur.mapper &&
        next.diffName === cur.diffName &&
        next.source === cur.source &&
        sameTags(next.tags, cur.tags) &&
        OPTIONAL_META_KEYS.every((key) => next[key] === cur[key])
    ) {
        return chart;
    }

    return { ...chart, metadata: next };
}

// Updates HP / OD clamped to [0, 10] with 0.1 precision.
export function updateDifficulty(chart: Chart, patch: DifficultyPatch): Chart {
    const curHp = chart.difficulty?.hp ?? 5;
    const curOd = chart.difficulty?.od ?? 5;
    const nextHp = patch.hp !== undefined ? clampDiffStat(patch.hp) : curHp;
    const nextOd = patch.od !== undefined ? clampDiffStat(patch.od) : curOd;

    if (
        chart.difficulty !== undefined &&
        Math.abs(nextHp - curHp) < 1e-6 &&
        Math.abs(nextOd - curOd) < 1e-6
    ) {
        return chart;
    }

    return { ...chart, difficulty: { hp: nextHp, od: nextOd } };
}

// Copies only the chosen shared metadata fields (and optional HP/OD for .osu)
// from `source` onto `target`, ignoring fields unsupported by target's format.
export function applySharedMetadata(
    target: Chart,
    source: Metadata,
    fields: readonly SharedMetadataField[],
    options?: BatchApplyOptions,
): Chart {
    const fmt = chartFormat(target);
    const patch: MetadataPatch = {};
    const tagsMode = options?.tagsMode ?? "replace";

    for (const field of fields) {
        if (!formatSupportsField(fmt, field)) continue;
        if (field === "tags") {
            patch.tags = applyTagsOperation(
                target.metadata.tags,
                source.tags,
                tagsMode,
            );
        } else {
            patch[field] = source[field];
        }
    }

    let next = updateMetadata(target, patch);

    if (fmt === "osu" && options?.difficulty) {
        const diffPatch: DifficultyPatch = {};
        if (options.applyHp) diffPatch.hp = options.difficulty.hp;
        if (options.applyOd) diffPatch.od = options.difficulty.od;
        if (diffPatch.hp !== undefined || diffPatch.od !== undefined) {
            next = updateDifficulty(next, diffPatch);
        }
    }

    return next;
}

function applyLibraryMetadataPatch(
    target: Chart,
    batchPatch: LibraryMetadataBatchPatch,
): Chart {
    const fmt = chartFormat(target);
    const patch: MetadataPatch = {};

    if (batchPatch.artist !== undefined) {
        patch.artist = batchPatch.artist;
    }
    if (batchPatch.mapper !== undefined) {
        patch.mapper = batchPatch.mapper;
    }
    if (batchPatch.source !== undefined && formatSupportsField(fmt, "source")) {
        patch.source = batchPatch.source;
    }
    if (
        batchPatch.tags !== undefined &&
        batchPatch.tagsMode !== undefined &&
        formatSupportsField(fmt, "tags")
    ) {
        patch.tags = applyTagsOperation(
            target.metadata.tags,
            batchPatch.tags,
            batchPatch.tagsMode,
        );
    }

    return updateMetadata(target, patch);
}

function normalizePathKey(path: string): string {
    const norm = path.replace(/\\/g, "/");
    return /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
}

function isSupportedChartFileName(fileName: string): boolean {
    const lower = fileName.toLowerCase();
    return (
        lower.endsWith(".osu") ||
        lower.endsWith(".qua") ||
        lower.endsWith(".sm") ||
        lower.endsWith(".ssc")
    );
}

// Finds all other playable VSRG chart files (.osu, .qua, .sm, .ssc) inside the
// same beatmapset folder.
export async function listSiblingMaps(
    ops: FileOps,
    currentMapPath: string,
    formatsFilter?: readonly ChartFormat[],
): Promise<SiblingMapInfo[]> {
    const dir = dirName(currentMapPath);
    const currentKey = normalizePathKey(currentMapPath);
    const files = await ops.list(dir);
    const siblings: SiblingMapInfo[] = [];

    for (const fileName of files) {
        if (!isSupportedChartFileName(fileName)) continue;
        const format = detectChartFormat(fileName);
        if (formatsFilter && !formatsFilter.includes(format)) continue;

        const mapPath = joinPath(dir, fileName);
        if (normalizePathKey(mapPath) === currentKey) continue;

        try {
            const text = await ops.readText(mapPath);
            if (format === "sm" || format === "ssc") {
                const parsedAll = parseSmCharts(text);
                if (parsedAll.length === 0) continue;
                const first = parsedAll[0].chart;
                siblings.push({
                    mapPath,
                    fileName,
                    format,
                    diffName:
                        parsedAll.length === 1
                            ? first.metadata.diffName || fileName
                            : `${fileName} (${parsedAll.length} diffs)`,
                    keyCount: first.keyCount,
                    chartCount: parsedAll.length,
                    title: first.metadata.title,
                    artist: first.metadata.artist,
                    mapper: first.metadata.mapper,
                });
            } else {
                const parsed = parseChartText(format, text);
                siblings.push({
                    mapPath,
                    fileName,
                    format,
                    diffName: parsed.metadata.diffName || fileName,
                    keyCount: parsed.keyCount,
                    chartCount: 1,
                    title: parsed.metadata.title,
                    artist: parsed.metadata.artist,
                    mapper: parsed.metadata.mapper,
                });
            }
        } catch {
            // Skip non-mania or unreadable files in mixed folders
        }
    }

    siblings.sort(
        (a, b) =>
            a.format.localeCompare(b.format) ||
            a.keyCount - b.keyCount ||
            a.diffName.localeCompare(b.diffName, undefined, {
                numeric: true,
                sensitivity: "base",
            }),
    );
    return siblings;
}

// Finds all other osu!mania .osu files inside the same beatmapset folder.
export async function listSiblingOsuMaps(
    ops: FileOps,
    currentMapPath: string,
): Promise<SiblingMapInfo[]> {
    return listSiblingMaps(ops, currentMapPath, ["osu"]);
}

async function patchChartFileOnDisk(
    ops: FileOps,
    target: BatchTarget,
    transform: (chart: Chart) => Chart,
    now: Date,
): Promise<{ saved: boolean; firstUpdatedChart?: Chart }> {
    const format = detectChartFormat(target.mapPath);
    const initialText = await readTextStrict(ops, target.mapPath);

    if (format === "sm" || format === "ssc") {
        const parsedAll = parseSmCharts(initialText);
        if (parsedAll.length === 0) return { saved: false };

        let workingText = initialText;
        let anyChanged = false;
        let lastChangedIndex = 0;

        if (format === "sm") {
            // Header tags (#TITLE, #ARTIST, #CREDIT) are shared across all diffs in .sm
            const first = parsedAll[0].chart;
            const next = transform(first);
            if (next !== first) {
                workingText = writeSm(next, initialText);
                anyChanged = workingText !== initialText;
                lastChangedIndex = 0;
            }
        } else {
            for (const item of parsedAll) {
                const next = transform(item.chart);
                if (next !== item.chart) {
                    const updated = writeSsc(next, workingText);
                    if (updated !== workingText) {
                        workingText = updated;
                        anyChanged = true;
                        lastChangedIndex = item.chartIndex;
                    }
                }
            }
        }

        if (!anyChanged) return { saved: false };

        const reparsed = parseSmCharts(workingText);
        const verifyChart =
            reparsed.find((r) => r.chartIndex === lastChangedIndex)?.chart ??
            reparsed[0].chart;

        await ensureOriginal(
            ops,
            target.mapPath,
            target.backupDir,
            parsedAll[0].chart,
        );
        const result = await saveMap(
            ops,
            target.mapPath,
            target.backupDir,
            verifyChart,
            now,
            { text: initialText },
            true,
            true,
        );
        return {
            saved: result.status === "saved",
            firstUpdatedChart: reparsed[0].chart,
        };
    }

    const parsed = parseChartText(format, initialText);
    const next = transform(parsed);
    if (next === parsed) return { saved: false };

    await ensureOriginal(ops, target.mapPath, target.backupDir, parsed);
    const result = await saveMap(
        ops,
        target.mapPath,
        target.backupDir,
        next,
        now,
        { text: initialText },
    );
    return {
        saved: result.status === "saved",
        firstUpdatedChart: next,
    };
}

// Applies selected shared metadata fields (and optional HP/OD) to sibling
// charts (.osu, .qua, .sm, .ssc) safely via ensureOriginal + atomic saveMap.
export async function batchApplyMetadata(
    ops: FileOps,
    targets: readonly BatchTarget[],
    source: Metadata,
    fields: readonly SharedMetadataField[],
    now: Date,
    options?: BatchApplyOptions,
): Promise<BatchApplySummary> {
    const updatedPaths: string[] = [];
    const errors: string[] = [];
    let unchangedCount = 0;

    const hasDifficultyOp = Boolean(
        options?.difficulty && (options.applyHp || options.applyOd),
    );
    if (fields.length === 0 && !hasDifficultyOp) {
        return {
            updatedPaths,
            unchangedCount: targets.length,
            errors,
        };
    }

    for (const target of targets) {
        try {
            const res = await patchChartFileOnDisk(
                ops,
                target,
                (parsed) =>
                    applySharedMetadata(parsed, source, fields, options),
                now,
            );
            if (res.saved) {
                updatedPaths.push(target.mapPath);
            } else {
                unchangedCount++;
            }
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            errors.push(`${target.mapPath}: ${msg}`);
        }
    }

    return { updatedPaths, unchangedCount, errors };
}

function fileBaseName(path: string): string {
    const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return idx === -1 ? path : path.slice(idx + 1);
}

// Batch-edits metadata across multiple beatmapsets/files from Library Explorer,
// deduplicating multi-chart .sm/.ssc files and skipping read-only or dirty open maps.
export async function batchEditLibraryMetadata(
    ops: FileOps,
    targets: readonly BatchLibraryTarget[],
    patch: LibraryMetadataBatchPatch,
    now: Date,
    onProgress?: (progress: BatchLibraryProgress) => void | Promise<void>,
): Promise<BatchLibrarySummary> {
    const updatedFiles: BatchLibraryUpdatedFile[] = [];
    const errors: string[] = [];
    let unchangedCount = 0;
    let skippedReadOnly = 0;
    let skippedActiveDirty = 0;

    // Deduplicate by file path so multi-difficulty .sm/.ssc files are processed once
    const uniqueTargets: BatchLibraryTarget[] = [];
    const seen = new Set<string>();
    for (const t of targets) {
        const key = normalizePathKey(t.mapPath);
        if (seen.has(key)) continue;
        seen.add(key);
        if (t.readOnly) {
            skippedReadOnly++;
            continue;
        }
        if (t.skipActiveDirty) {
            skippedActiveDirty++;
            continue;
        }
        uniqueTargets.push(t);
    }

    const total = uniqueTargets.length;
    for (let i = 0; i < total; i++) {
        const target = uniqueTargets[i];
        try {
            const res = await patchChartFileOnDisk(
                ops,
                target,
                (parsed) => applyLibraryMetadataPatch(parsed, patch),
                now,
            );
            if (res.saved) {
                updatedFiles.push({
                    mapPath: target.mapPath,
                    libraryId: target.libraryId,
                    ...(patch.artist !== undefined && res.firstUpdatedChart
                        ? { artist: res.firstUpdatedChart.metadata.artist }
                        : {}),
                    ...(patch.mapper !== undefined && res.firstUpdatedChart
                        ? { mapper: res.firstUpdatedChart.metadata.mapper }
                        : {}),
                });
            } else {
                unchangedCount++;
            }
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            errors.push(`${fileBaseName(target.mapPath)}: ${msg}`);
        }

        if (onProgress) {
            await onProgress({
                processed: i + 1,
                total,
                currentFile: fileBaseName(target.mapPath),
            });
        }
    }

    return {
        updatedFiles,
        unchangedCount,
        skippedReadOnly,
        skippedActiveDirty,
        errors,
    };
}
