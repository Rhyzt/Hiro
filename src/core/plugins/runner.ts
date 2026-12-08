import {
    noteEnd,
    type BreakPeriod,
    type Chart,
    type Difficulty,
    type Note,
    type SVPoint,
    type TimingPoint,
} from "../model";
import { isNoteLocked, type ChartSection } from "../sections";
import { clampSv } from "../svEdit";
import { createPluginHelpers } from "./helpers";
import type {
    AnalysisBlock,
    HiroPlugin,
    PluginContext,
    PluginMeta,
    PluginParamDef,
    PluginResult,
} from "./types";

const MAX_PLUGIN_NOTES = 200_000;
const EPS = 0.5;

export function defaultParamValues(
    defs: readonly PluginParamDef[],
    keyCount: number,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const def of defs) {
        if (def.type === "lane") {
            out[def.key] = Math.min(
                Math.max(1, Math.round(def.default)),
                Math.max(1, keyCount),
            );
        } else {
            out[def.key] = def.default;
        }
    }
    return out;
}

export function areParamsAtDefaults(
    defs: readonly PluginParamDef[],
    values: Record<string, unknown>,
    keyCount: number,
): boolean {
    const defaults = defaultParamValues(defs, keyCount);
    return defs.every((def) => values[def.key] === defaults[def.key]);
}

export function isParamVisible(
    def: PluginParamDef,
    values: Record<string, unknown>,
): boolean {
    const cond = def.visibleWhen;
    if (!cond) return true;
    const current = values[cond.key];
    if (cond.equals !== undefined && current !== cond.equals) return false;
    if (cond.notEquals !== undefined && current === cond.notEquals)
        return false;
    if (cond.in !== undefined && !cond.in.includes(current)) return false;
    return true;
}

export function sanitizeParamValues(
    defs: readonly PluginParamDef[],
    raw: Record<string, unknown> | undefined,
    keyCount: number,
): Record<string, unknown> {
    const source = raw ?? {};
    const out: Record<string, unknown> = {};
    const maxLane = Math.max(1, Math.min(18, Math.round(keyCount)));

    for (const def of defs) {
        const val = source[def.key];
        switch (def.type) {
            case "number": {
                let num =
                    typeof val === "number" && Number.isFinite(val)
                        ? val
                        : def.default;
                if (def.min !== undefined) num = Math.max(def.min, num);
                if (def.max !== undefined) num = Math.min(def.max, num);
                out[def.key] = num;
                break;
            }
            case "boolean": {
                out[def.key] = typeof val === "boolean" ? val : def.default;
                break;
            }
            case "select": {
                const str = typeof val === "string" ? val : def.default;
                const valid = def.options.some((o) => o.value === str);
                out[def.key] = valid ? str : def.default;
                break;
            }
            case "text": {
                out[def.key] = typeof val === "string" ? val : def.default;
                break;
            }
            case "snap": {
                const num =
                    typeof val === "number" && Number.isFinite(val)
                        ? val
                        : def.default;
                out[def.key] = Math.min(
                    64,
                    Math.max(1, Math.round(num * 100) / 100),
                );
                break;
            }
            case "lane": {
                const num =
                    typeof val === "number" && Number.isFinite(val)
                        ? val
                        : def.default;
                out[def.key] = Math.min(maxLane, Math.max(1, Math.round(num)));
                break;
            }
        }
    }

    return out;
}

function notesOverlapInLane(a: Note, b: Note): boolean {
    if (a.lane !== b.lane) return false;
    const aStart = a.time;
    const aEnd = noteEnd(a);
    const bStart = b.time;
    const bEnd = noteEnd(b);
    return aStart <= bEnd + EPS && bStart <= aEnd + EPS;
}

function sanitizeTimingPoints(
    raw: unknown,
    fallback: readonly TimingPoint[],
): TimingPoint[] {
    if (!Array.isArray(raw)) return [...fallback];
    const clean: TimingPoint[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const tp = item as Partial<TimingPoint>;
        if (
            typeof tp.time !== "number" ||
            !Number.isFinite(tp.time) ||
            typeof tp.bpm !== "number" ||
            !Number.isFinite(tp.bpm) ||
            tp.bpm <= 0
        ) {
            continue;
        }
        const meter =
            typeof tp.meter === "number" && Number.isFinite(tp.meter)
                ? Math.min(16, Math.max(1, Math.round(tp.meter)))
                : 4;
        clean.push({
            time: Math.round(tp.time * 1000) / 1000,
            bpm: Math.round(tp.bpm * 1000) / 1000,
            meter,
            ...(tp.sound ? { sound: { ...tp.sound } } : {}),
        });
    }
    if (clean.length === 0) return [...fallback];
    clean.sort((a, b) => a.time - b.time);
    return clean;
}

function sanitizeSvPoints(
    raw: unknown,
    fallback: readonly SVPoint[],
): SVPoint[] {
    if (!Array.isArray(raw)) return [...fallback];
    const clean: SVPoint[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const sv = item as Partial<SVPoint>;
        if (
            typeof sv.time !== "number" ||
            !Number.isFinite(sv.time) ||
            typeof sv.multiplier !== "number" ||
            !Number.isFinite(sv.multiplier)
        ) {
            continue;
        }
        clean.push({
            time: Math.round(sv.time * 1000) / 1000,
            multiplier: clampSv(sv.multiplier),
            ...(sv.sound ? { sound: { ...sv.sound } } : {}),
        });
    }
    clean.sort((a, b) => a.time - b.time);
    return clean;
}

function sanitizeBreaks(
    raw: unknown,
    fallback: readonly BreakPeriod[],
): BreakPeriod[] {
    if (!Array.isArray(raw)) return [...fallback];
    const clean: BreakPeriod[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const br = item as Partial<BreakPeriod>;
        if (
            typeof br.start !== "number" ||
            !Number.isFinite(br.start) ||
            typeof br.end !== "number" ||
            !Number.isFinite(br.end) ||
            br.start < 0 ||
            br.end <= br.start
        ) {
            continue;
        }
        clean.push({ start: Math.round(br.start), end: Math.round(br.end) });
    }
    clean.sort((a, b) => a.start - b.start);
    return clean;
}

function clampStat(val: number, fallback: number): number {
    if (!Number.isFinite(val)) return fallback;
    return Math.round(Math.min(10, Math.max(0, val)) * 10) / 10;
}

function sanitizeDifficulty(
    raw: unknown,
    fallback: Difficulty | undefined,
): Difficulty | undefined {
    if (raw === undefined) return fallback;
    if (!raw || typeof raw !== "object") return fallback;
    const d = raw as Partial<Difficulty>;
    const hp =
        typeof d.hp === "number"
            ? clampStat(d.hp, fallback?.hp ?? 5)
            : (fallback?.hp ?? 5);
    const od =
        typeof d.od === "number"
            ? clampStat(d.od, fallback?.od ?? 5)
            : (fallback?.od ?? 5);
    return { hp, od };
}

function sanitizeBookmarks(
    raw: unknown,
    fallback: readonly number[] | undefined,
): number[] | undefined {
    if (raw === undefined) return fallback ? [...fallback] : undefined;
    if (!Array.isArray(raw)) return fallback ? [...fallback] : undefined;
    const set = new Set<number>();
    for (const item of raw) {
        if (typeof item === "number" && Number.isFinite(item) && item >= 0) {
            set.add(Math.round(item));
        }
    }
    return [...set].sort((a, b) => a - b);
}

function sanitizeSections(
    raw: unknown,
    fallback: readonly ChartSection[] | undefined,
    respectLocked: boolean,
): ChartSection[] | undefined {
    if (raw === undefined) return fallback ? [...fallback] : undefined;
    if (!Array.isArray(raw)) return fallback ? [...fallback] : undefined;

    const lockedPrev = respectLocked
        ? (fallback ?? []).filter((s) => s.locked)
        : [];
    const lockedIds = new Set(lockedPrev.map((s) => s.id));

    const clean: ChartSection[] = [...lockedPrev];
    const usedIds = new Set(lockedIds);
    let seq = 1;

    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const s = item as Partial<ChartSection>;
        if (
            typeof s.start !== "number" ||
            !Number.isFinite(s.start) ||
            typeof s.end !== "number" ||
            !Number.isFinite(s.end) ||
            s.start < 0 ||
            s.end <= s.start
        ) {
            continue;
        }
        if (typeof s.id === "string" && lockedIds.has(s.id)) continue;

        let id =
            typeof s.id === "string" && s.id.trim() !== ""
                ? s.id.trim()
                : `sec-plugin-${seq++}`;
        while (usedIds.has(id)) id = `sec-plugin-${seq++}`;
        usedIds.add(id);

        clean.push({
            id,
            name:
                typeof s.name === "string" && s.name.trim() !== ""
                    ? s.name.trim()
                    : "Section",
            start: Math.round(s.start),
            end: Math.round(s.end),
            locked: Boolean(s.locked),
            color:
                typeof s.color === "string" && s.color.trim() !== ""
                    ? s.color.trim()
                    : "#5a7bd8",
        });
    }

    clean.sort((a, b) => a.start - b.start || a.end - b.end);
    return clean.length > 0 ? clean : undefined;
}

function sanitizeNotes(
    raw: unknown,
    keyCount: number,
    warnings: string[],
): Note[] {
    if (!Array.isArray(raw)) return [];
    const seenIds = new Set<number>();
    let nextId = 1;
    const clean: Note[] = [];
    let dropped = 0;

    for (const item of raw) {
        if (clean.length >= MAX_PLUGIN_NOTES) {
            warnings.push(`Output truncated at ${MAX_PLUGIN_NOTES} notes.`);
            break;
        }
        if (!item || typeof item !== "object") {
            dropped++;
            continue;
        }
        const n = item as Partial<Note> & { release?: number };
        if (
            typeof n.time !== "number" ||
            !Number.isFinite(n.time) ||
            n.time < 0 ||
            typeof n.lane !== "number" ||
            !Number.isInteger(n.lane) ||
            n.lane < 0 ||
            n.lane >= keyCount
        ) {
            dropped++;
            continue;
        }

        let id =
            typeof n.id === "number" && Number.isInteger(n.id) && n.id > 0
                ? n.id
                : 0;
        if (id === 0 || seenIds.has(id)) {
            while (seenIds.has(nextId)) nextId++;
            id = nextId++;
        }
        seenIds.add(id);

        const base = {
            id,
            time: Math.round(n.time),
            lane: n.lane,
            ...(n.fake ? { fake: true } : {}),
            ...(typeof n.hitSound === "number" ? { hitSound: n.hitSound } : {}),
            ...(typeof n.sound === "string" ? { sound: n.sound } : {}),
        };

        if (n.type === "ln" || n.type === "roll") {
            if (typeof n.release !== "number" || !Number.isFinite(n.release)) {
                dropped++;
                continue;
            }
            const rel = Math.round(n.release);
            if (rel <= base.time) {
                clean.push({ ...base, type: "rice" });
            } else {
                clean.push({ ...base, type: n.type, release: rel });
            }
        } else if (n.type === "mine" || n.type === "lift") {
            clean.push({ ...base, type: n.type });
        } else {
            clean.push({ ...base, type: "rice" });
        }
    }

    if (dropped > 0) {
        warnings.push(`Skipped ${dropped} invalid note(s) returned by plugin.`);
    }

    clean.sort((a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id);
    return clean;
}

export interface SanitizeChartOptions {
    allowKeyCountChange: boolean;
    respectLockedSections: boolean;
}

export function sanitizePluginChart(
    candidate: unknown,
    fallback: Chart,
    opts: SanitizeChartOptions,
): { chart: Chart; warnings: string[] } {
    if (!candidate || typeof candidate !== "object") {
        throw new Error("Plugin returned an invalid chart object.");
    }
    const raw = candidate as Partial<Chart>;
    const warnings: string[] = [];

    let keyCount = fallback.keyCount;
    if (
        opts.allowKeyCountChange &&
        typeof raw.keyCount === "number" &&
        Number.isFinite(raw.keyCount)
    ) {
        keyCount = Math.min(18, Math.max(1, Math.round(raw.keyCount)));
    } else if (
        !opts.allowKeyCountChange &&
        typeof raw.keyCount === "number" &&
        raw.keyCount !== fallback.keyCount
    ) {
        warnings.push(
            `Ignored keyCount change (${raw.keyCount}K): transform plugins keep the active keymode.`,
        );
    }

    const timingPoints = sanitizeTimingPoints(
        raw.timingPoints,
        fallback.timingPoints,
    );
    const svPoints = sanitizeSvPoints(raw.svPoints, fallback.svPoints);
    const breaks = sanitizeBreaks(raw.breaks, fallback.breaks);

    let notes =
        raw.notes !== undefined
            ? sanitizeNotes(raw.notes, keyCount, warnings)
            : [...fallback.notes];

    const sections = opts.allowKeyCountChange ? undefined : fallback.sections;
    const hasLocked =
        opts.respectLockedSections &&
        sections !== undefined &&
        sections.some((s) => s.locked);

    if (hasLocked && sections) {
        const preservedLocked = fallback.notes.filter((n) =>
            isNoteLocked(sections, n),
        );
        const usedIds = new Set(preservedLocked.map((n) => n.id));
        let nextId =
            Math.max(
                0,
                ...preservedLocked.map((n) => n.id),
                ...notes.map((n) => n.id),
            ) + 1;

        let blockedCount = 0;
        const unlockedAccepted: Note[] = [];
        for (const n of notes) {
            if (
                isNoteLocked(sections, n) ||
                preservedLocked.some((locked) => notesOverlapInLane(locked, n))
            ) {
                // Only count as blocked if it wasn't already an identical locked note
                const identical = preservedLocked.some(
                    (l) =>
                        l.lane === n.lane &&
                        l.time === n.time &&
                        l.type === n.type &&
                        noteEnd(l) === noteEnd(n),
                );
                if (!identical) blockedCount++;
                continue;
            }
            const id = usedIds.has(n.id) ? nextId++ : n.id;
            usedIds.add(id);
            unlockedAccepted.push(id === n.id ? n : { ...n, id });
        }

        if (blockedCount > 0) {
            warnings.push(
                `Protected locked sections: skipped ${blockedCount} note edit(s) inside locked ranges.`,
            );
        }

        notes = [...preservedLocked, ...unlockedAccepted].sort(
            (a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id,
        );
    }

    const nextMeta =
        raw.metadata && typeof raw.metadata === "object"
            ? {
                  title:
                      typeof raw.metadata.title === "string"
                          ? raw.metadata.title
                          : fallback.metadata.title,
                  artist:
                      typeof raw.metadata.artist === "string"
                          ? raw.metadata.artist
                          : fallback.metadata.artist,
                  mapper:
                      typeof raw.metadata.mapper === "string"
                          ? raw.metadata.mapper
                          : fallback.metadata.mapper,
                  diffName:
                      typeof raw.metadata.diffName === "string"
                          ? raw.metadata.diffName
                          : fallback.metadata.diffName,
                  source:
                      typeof raw.metadata.source === "string"
                          ? raw.metadata.source
                          : fallback.metadata.source,
                  tags: Array.isArray(raw.metadata.tags)
                      ? raw.metadata.tags.filter(
                            (t): t is string => typeof t === "string",
                        )
                      : fallback.metadata.tags,
              }
            : fallback.metadata;

    const difficulty = sanitizeDifficulty(raw.difficulty, fallback.difficulty);
    const bookmarks = sanitizeBookmarks(raw.bookmarks, fallback.bookmarks);
    const nextSections = opts.allowKeyCountChange
        ? undefined
        : sanitizeSections(
              raw.sections,
              fallback.sections,
              opts.respectLockedSections,
          );

    const chart: Chart = {
        ...fallback,
        keyCount,
        metadata: nextMeta,
        ...(difficulty ? { difficulty } : {}),
        timingPoints,
        svPoints,
        breaks,
        ...(bookmarks !== undefined ? { bookmarks } : {}),
        notes,
        ...(nextSections && nextSections.length > 0
            ? { sections: nextSections }
            : {}),
    };
    if (
        opts.allowKeyCountChange ||
        !nextSections ||
        nextSections.length === 0
    ) {
        delete chart.sections;
    }

    return { chart, warnings };
}

function sanitizeAnalysisBlocks(raw: unknown): AnalysisBlock[] {
    if (!Array.isArray(raw)) return [];
    const blocks: AnalysisBlock[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const b = item as Partial<AnalysisBlock>;
        if (b.type === "metrics" && Array.isArray(b.items)) {
            blocks.push({
                type: "metrics",
                ...(typeof b.title === "string" ? { title: b.title } : {}),
                items: b.items
                    .filter(
                        (it) =>
                            it &&
                            typeof it.label === "string" &&
                            typeof it.value === "string",
                    )
                    .map((it) => ({
                        label: it.label,
                        value: it.value,
                        ...(typeof it.hint === "string"
                            ? { hint: it.hint }
                            : {}),
                        ...(it.accent ? { accent: it.accent } : {}),
                    })),
            });
        } else if (b.type === "bars" && Array.isArray(b.items)) {
            blocks.push({
                type: "bars",
                ...(typeof b.title === "string" ? { title: b.title } : {}),
                ...(typeof b.unit === "string" ? { unit: b.unit } : {}),
                ...(typeof b.maxValue === "number" &&
                Number.isFinite(b.maxValue)
                    ? { maxValue: b.maxValue }
                    : {}),
                items: b.items
                    .filter(
                        (it) =>
                            it &&
                            typeof it.label === "string" &&
                            typeof it.value === "number" &&
                            Number.isFinite(it.value),
                    )
                    .map((it) => ({
                        label: it.label,
                        value: it.value,
                        ...(typeof it.valueLabel === "string"
                            ? { valueLabel: it.valueLabel }
                            : {}),
                        ...(typeof it.color === "string"
                            ? { color: it.color }
                            : {}),
                        ...(typeof it.timeMs === "number" &&
                        Number.isFinite(it.timeMs)
                            ? { timeMs: it.timeMs }
                            : {}),
                        ...(Array.isArray(it.noteIds)
                            ? {
                                  noteIds: it.noteIds.filter(
                                      (id: unknown): id is number =>
                                          typeof id === "number",
                                  ),
                              }
                            : {}),
                    })),
            });
        } else if (b.type === "series" && Array.isArray(b.points)) {
            blocks.push({
                type: "series",
                ...(typeof b.title === "string" ? { title: b.title } : {}),
                ...(typeof b.yLabel === "string" ? { yLabel: b.yLabel } : {}),
                xMaxMs:
                    typeof b.xMaxMs === "number" &&
                    Number.isFinite(b.xMaxMs) &&
                    b.xMaxMs > 0
                        ? b.xMaxMs
                        : 1,
                ...(typeof b.threshold === "number" &&
                Number.isFinite(b.threshold)
                    ? { threshold: b.threshold }
                    : {}),
                points: b.points
                    .filter(
                        (pt) =>
                            pt &&
                            typeof pt.timeMs === "number" &&
                            Number.isFinite(pt.timeMs) &&
                            typeof pt.value === "number" &&
                            Number.isFinite(pt.value),
                    )
                    .map((pt) => ({
                        timeMs: pt.timeMs,
                        value: pt.value,
                        ...(typeof pt.label === "string"
                            ? { label: pt.label }
                            : {}),
                    })),
            });
        } else if (
            b.type === "window-bars" &&
            Array.isArray(b.seriesLabels) &&
            Array.isArray(b.frames)
        ) {
            const seriesLabels = b.seriesLabels.map(String);
            const colCount = seriesLabels.length;
            const frames = b.frames
                .filter(
                    (f: unknown): f is Record<string, unknown> =>
                        Boolean(f) &&
                        typeof f === "object" &&
                        typeof (f as Record<string, unknown>).startMs ===
                            "number" &&
                        typeof (f as Record<string, unknown>).endMs ===
                            "number" &&
                        Array.isArray((f as Record<string, unknown>).values),
                )
                .map((f: Record<string, unknown>) => {
                    const rawVals = f.values as unknown[];
                    const values = Array.from({ length: colCount }, (_, i) => {
                        const v = rawVals[i];
                        return typeof v === "number" && Number.isFinite(v)
                            ? v
                            : 0;
                    });
                    const rawLabels = Array.isArray(f.valueLabels)
                        ? (f.valueLabels as unknown[]).map(String)
                        : undefined;
                    const noteIds = Array.isArray(f.noteIds)
                        ? (f.noteIds as unknown[]).filter(
                              (id: unknown): id is number =>
                                  typeof id === "number",
                          )
                        : undefined;
                    return {
                        startMs: Math.max(0, f.startMs as number),
                        endMs: Math.max(f.startMs as number, f.endMs as number),
                        label: typeof f.label === "string" ? f.label : "",
                        values,
                        ...(rawLabels && rawLabels.length === colCount
                            ? { valueLabels: rawLabels }
                            : {}),
                        ...(noteIds && noteIds.length > 0 ? { noteIds } : {}),
                    };
                });

            if (colCount > 0) {
                blocks.push({
                    type: "window-bars",
                    ...(typeof b.title === "string" ? { title: b.title } : {}),
                    seriesLabels,
                    ...(typeof b.unit === "string" ? { unit: b.unit } : {}),
                    ...(typeof b.maxValue === "number" &&
                    Number.isFinite(b.maxValue)
                        ? { maxValue: b.maxValue }
                        : {}),
                    frames,
                });
            }
        } else if (
            b.type === "table" &&
            Array.isArray(b.columns) &&
            Array.isArray(b.rows)
        ) {
            blocks.push({
                type: "table",
                ...(typeof b.title === "string" ? { title: b.title } : {}),
                columns: b.columns.map(String),
                ...(typeof b.emptyText === "string"
                    ? { emptyText: b.emptyText }
                    : {}),
                rows: b.rows
                    .filter((r) => r && Array.isArray(r.cells))
                    .map((r) => ({
                        cells: r.cells.map(String),
                        ...(typeof r.timeMs === "number" &&
                        Number.isFinite(r.timeMs)
                            ? { timeMs: r.timeMs }
                            : {}),
                        ...(Array.isArray(r.noteIds)
                            ? {
                                  noteIds: r.noteIds.filter(
                                      (id: unknown): id is number =>
                                          typeof id === "number",
                                  ),
                              }
                            : {}),
                    })),
            });
        } else if (b.type === "notice" && typeof b.text === "string") {
            const tone =
                b.tone === "ok" ||
                b.tone === "warn" ||
                b.tone === "error" ||
                b.tone === "info"
                    ? b.tone
                    : "info";
            blocks.push({ type: "notice", tone, text: b.text });
        }
    }
    return blocks;
}

export function validatePluginResult(
    meta: PluginMeta,
    originalChart: Chart,
    raw: unknown,
): PluginResult {
    if (!raw || typeof raw !== "object") {
        return {
            type: "error",
            message: "Plugin did not return a valid result object.",
        };
    }

    const res = raw as Record<string, unknown>;
    const type = res.type;
    const rawWarnings = Array.isArray(res.warnings)
        ? res.warnings.filter((w): w is string => typeof w === "string")
        : [];

    if (type === "error") {
        return {
            type: "error",
            message:
                typeof res.message === "string" && res.message.trim()
                    ? res.message
                    : "Plugin failed with an unknown error.",
        };
    }

    if (type === "analysis") {
        return {
            type: "analysis",
            summary:
                typeof res.summary === "string"
                    ? res.summary
                    : `${meta.name} complete.`,
            blocks: sanitizeAnalysisBlocks(res.blocks),
            ...(rawWarnings.length > 0 ? { warnings: rawWarnings } : {}),
        };
    }

    if (type === "new-difficulty") {
        try {
            const { chart, warnings } = sanitizePluginChart(
                res.chart,
                originalChart,
                {
                    allowKeyCountChange: true,
                    respectLockedSections: false,
                },
            );
            const suggestedDiffName =
                typeof res.suggestedDiffName === "string" &&
                res.suggestedDiffName.trim() !== ""
                    ? res.suggestedDiffName.trim()
                    : chart.metadata.diffName.trim() ||
                      `${originalChart.metadata.diffName || "Diff"} (${chart.keyCount}K)`;
            const finalChart: Chart = {
                ...chart,
                metadata: { ...chart.metadata, diffName: suggestedDiffName },
            };
            const allWarnings = [...rawWarnings, ...warnings];
            const blocks =
                res.blocks !== undefined
                    ? sanitizeAnalysisBlocks(res.blocks)
                    : undefined;
            return {
                type: "new-difficulty",
                chart: finalChart,
                suggestedDiffName,
                summary:
                    typeof res.summary === "string"
                        ? res.summary
                        : `Generated ${finalChart.keyCount}K difficulty [${suggestedDiffName}].`,
                ...(blocks && blocks.length > 0 ? { blocks } : {}),
                ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
            };
        } catch (e) {
            return {
                type: "error",
                message: e instanceof Error ? e.message : String(e),
            };
        }
    }

    if (type === "chart") {
        if (meta.kind === "new-difficulty") {
            return {
                type: "error",
                message:
                    "This plugin is declared as 'new-difficulty' and cannot overwrite the active chart.",
            };
        }
        try {
            const { chart, warnings } = sanitizePluginChart(
                res.chart,
                originalChart,
                {
                    allowKeyCountChange: false,
                    respectLockedSections: meta.respectLockedSections !== false,
                },
            );
            const validIds = new Set(chart.notes.map((n) => n.id));
            const selectedIds = Array.isArray(res.selectedIds)
                ? res.selectedIds.filter(
                      (id): id is number =>
                          typeof id === "number" && validIds.has(id),
                  )
                : undefined;
            const allWarnings = [...rawWarnings, ...warnings];
            const seekTo =
                typeof res.seekTo === "number" &&
                Number.isFinite(res.seekTo) &&
                res.seekTo >= 0
                    ? res.seekTo
                    : undefined;
            const blocks =
                res.blocks !== undefined
                    ? sanitizeAnalysisBlocks(res.blocks)
                    : undefined;
            return {
                type: "chart",
                chart,
                summary:
                    typeof res.summary === "string"
                        ? res.summary
                        : `${meta.name} applied.`,
                ...(selectedIds ? { selectedIds } : {}),
                ...(seekTo !== undefined ? { seekTo } : {}),
                ...(blocks && blocks.length > 0 ? { blocks } : {}),
                ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
            };
        } catch (e) {
            return {
                type: "error",
                message: e instanceof Error ? e.message : String(e),
            };
        }
    }

    return {
        type: "error",
        message: `Unsupported plugin result type: "${String(type)}".`,
    };
}

export async function runBuiltinPlugin(
    plugin: HiroPlugin,
    input: Omit<PluginContext, "helpers">,
    rawParams: Record<string, unknown>,
): Promise<PluginResult> {
    if (plugin.meta.requiresSelection && input.selectedIds.length === 0) {
        return {
            type: "error",
            message: "Select at least one note before running this plugin.",
        };
    }
    if (plugin.meta.requiresWaveform && !input.waveform) {
        return {
            type: "error",
            message:
                "Open a chart with loaded audio before running this plugin.",
        };
    }

    const params = sanitizeParamValues(
        plugin.meta.params,
        rawParams,
        input.chart.keyCount,
    );
    const ctx: PluginContext = {
        ...input,
        helpers: createPluginHelpers(),
    };

    try {
        const raw = await plugin.run(ctx, params);
        return validatePluginResult(plugin.meta, input.chart, raw);
    } catch (e) {
        return {
            type: "error",
            message: e instanceof Error ? e.message : String(e),
        };
    }
}
