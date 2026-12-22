import {
    noteEnd,
    type BreakPeriod,
    type Chart,
    type Difficulty,
    type LineSound,
    type Note,
    type SVPoint,
    type TimingPoint,
} from "../model";
import { isNoteLocked, type ChartSection } from "../sections";
import {
    getCachedSmBeatClock,
    noteBeatOn,
    type SmBeatClock,
} from "../smTiming";
import { clampSv } from "../svEdit";
import { createPluginDifficultyApi } from "./difficultyApi";
import { createPluginHelpers } from "./helpers";
import { sanitizeShowcaseFrames } from "./showcaseFrames";
import type {
    AnalysisBlock,
    HiroPlugin,
    PluginContext,
    PluginMeta,
    PluginParamDef,
    PluginResult,
    PluginRunInput,
} from "./types";

const MAX_PLUGIN_NOTES = 200_000;
// Caps for everything else a plugin can return: the result arrives on the
// main thread, so unbounded arrays or strings could freeze or exhaust it
const MAX_PLUGIN_TIMING_POINTS = 50_000;
const MAX_PLUGIN_SV_POINTS = 200_000;
const MAX_PLUGIN_BREAKS = 10_000;
const MAX_PLUGIN_BOOKMARKS = 10_000;
const MAX_PLUGIN_SECTIONS = 1_000;
const MAX_PLUGIN_TAGS = 500;
const MAX_PLUGIN_BLOCKS = 64;
const MAX_BLOCK_ENTRIES = 10_000;
const MAX_BLOCK_COLUMNS = 64;
const MAX_BLOCK_NOTE_IDS = 10_000;
const MAX_TEXT_LENGTH = 4_000;
const MAX_SOUND_LENGTH = 512;
const EPS = 0.5;

function capArray<T>(arr: readonly T[], max: number): readonly T[] {
    return arr.length > max ? arr.slice(0, max) : arr;
}

// Display text from a plugin (rendered as React text): only bounded
function capText(s: string): string {
    return s.length > MAX_TEXT_LENGTH ? s.slice(0, MAX_TEXT_LENGTH) : s;
}

// Text that ends up inside a chart file: control characters (CR/LF above
// all) would let a value inject extra lines or sections into the file
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export function cleanFileText(s: string, max: number = MAX_TEXT_LENGTH): string {
    const clean = s.replace(CONTROL_CHARS, "");
    return clean.length > max ? clean.slice(0, max) : clean;
}

function cleanNoteIds(raw: unknown[]): number[] {
    const out: number[] = [];
    for (const id of capArray(raw, MAX_BLOCK_NOTE_IDS)) {
        if (typeof id === "number") out.push(id);
    }
    return out;
}

function sanitizeLineSound(raw: unknown): LineSound | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const s = raw as Partial<Record<keyof LineSound, unknown>>;
    const int = (v: unknown, max: number): number =>
        typeof v === "number" && Number.isFinite(v)
            ? Math.min(max, Math.max(0, Math.round(v)))
            : 0;
    return {
        sampleSet: int(s.sampleSet, 3),
        sampleIndex: int(s.sampleIndex, 2 ** 31 - 1),
        volume: int(s.volume, 100),
        effects: int(s.effects, 255),
    };
}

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
    for (const item of capArray(raw, MAX_PLUGIN_TIMING_POINTS)) {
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
        const sound = sanitizeLineSound(tp.sound);
        clean.push({
            time: Math.round(tp.time * 1000) / 1000,
            bpm: Math.round(tp.bpm * 1000) / 1000,
            meter,
            ...(sound ? { sound } : {}),
            // Quaver: keep lines hidden in the playfield hidden
            ...(tp.hidden === true ? { hidden: true } : {}),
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
    for (const item of capArray(raw, MAX_PLUGIN_SV_POINTS)) {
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
        const sound = sanitizeLineSound(sv.sound);
        clean.push({
            time: Math.round(sv.time * 1000) / 1000,
            multiplier: clampSv(sv.multiplier),
            ...(sound ? { sound } : {}),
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
    for (const item of capArray(raw, MAX_PLUGIN_BREAKS)) {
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
    for (const item of capArray(raw, MAX_PLUGIN_BOOKMARKS)) {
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

    for (const item of capArray(raw, MAX_PLUGIN_SECTIONS)) {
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
                ? cleanFileText(s.id.trim(), 200)
                : `sec-plugin-${seq++}`;
        while (usedIds.has(id)) id = `sec-plugin-${seq++}`;
        usedIds.add(id);

        clean.push({
            id,
            name:
                typeof s.name === "string" && s.name.trim() !== ""
                    ? cleanFileText(s.name.trim(), 200)
                    : "Section",
            start: Math.round(s.start),
            end: Math.round(s.end),
            locked: Boolean(s.locked),
            color:
                typeof s.color === "string" && s.color.trim() !== ""
                    ? cleanFileText(s.color.trim(), 64)
                    : "#5a7bd8",
        });
    }

    clean.sort((a, b) => a.start - b.start || a.end - b.end);
    return clean.length > 0 ? clean : undefined;
}

// Format-specific fields a plugin never sees a reason to keep, but the
// writers need: StepMania beats as read (warped rows) and Quaver editor
// layers. Copied from the original note with the same id.
type PreservedNoteFields = Partial<
    Pick<
        Note,
        "warped" | "smBeat" | "smEndBeat" | "quaEditorLayer" | "quaKeySounds"
    >
>;

function preservedNoteFields(
    orig: Note | undefined,
    isHold: boolean,
): PreservedNoteFields {
    if (!orig) return {};
    return {
        ...(orig.warped ? { warped: true } : {}),
        ...(orig.smBeat !== undefined ? { smBeat: orig.smBeat } : {}),
        ...(isHold && orig.smEndBeat !== undefined
            ? { smEndBeat: orig.smEndBeat }
            : {}),
        ...(orig.quaEditorLayer !== undefined
            ? { quaEditorLayer: orig.quaEditorLayer }
            : {}),
        // Written back only while the note's sound is unchanged
        ...(orig.quaKeySounds !== undefined
            ? { quaKeySounds: orig.quaKeySounds }
            : {}),
    };
}

// StepMania beats of a note a plugin returned: its own, or the ones it had
// before when the plugin does not mention them, as long as they match its times
// (a note moved by time leaves its beats behind)
function pluginNoteBeats(
    clock: SmBeatClock,
    n: { smBeat?: unknown; smEndBeat?: unknown },
    orig: Note | undefined,
    time: number,
    release: number | undefined,
): PreservedNoteFields {
    const pick = (key: "smBeat" | "smEndBeat", ms: number | undefined) => {
        const beat: unknown = key in n ? n[key] : orig?.[key];
        if (
            typeof beat !== "number" ||
            !Number.isFinite(beat) ||
            ms === undefined
        ) {
            return undefined;
        }
        const beatMs = clock.beatToMs(beat);
        // Read before 0 ms and clamped to it: still that beat
        return Math.abs(beatMs - ms) <= 1 || (ms <= 0 && beatMs < 0)
            ? beat
            : undefined;
    };
    const smBeat = pick("smBeat", time);
    const smEndBeat = pick("smEndBeat", release);
    return {
        ...(clock.isBeatWarped(noteBeatOn(clock, smBeat, time))
            ? { warped: true }
            : {}),
        ...(smBeat !== undefined ? { smBeat } : {}),
        ...(smEndBeat !== undefined ? { smEndBeat } : {}),
    };
}

// A time the plugin left untouched keeps its exact (float) original value;
// anything new is rounded to whole ms as before
function keepOrRound(value: number, original: number | undefined): number {
    return original !== undefined && Math.abs(value - original) < 1e-6
        ? original
        : Math.round(value);
}

function sanitizeHitSound(v: unknown): number | undefined {
    return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 15
        ? v
        : undefined;
}

function sanitizeNotes(
    raw: unknown,
    keyCount: number,
    warnings: string[],
    originals: readonly Note[] = [],
    clock?: SmBeatClock,
): Note[] {
    if (!Array.isArray(raw)) return [];
    const byId = new Map<number, Note>();
    for (const n of originals) byId.set(n.id, n);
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

        // Same id as an input note (and not a duplicate): its fields that the
        // plugin did not mention survive, as if the plugin had copied the note
        const orig = id === n.id ? byId.get(id) : undefined;
        const hitSound =
            "hitSound" in n ? sanitizeHitSound(n.hitSound) : orig?.hitSound;
        const sound =
            "sound" in n
                ? typeof n.sound === "string"
                    ? cleanFileText(n.sound, MAX_SOUND_LENGTH)
                    : undefined
                : orig?.sound;
        const fake = "fake" in n ? Boolean(n.fake) : Boolean(orig?.fake);
        const isHold = n.type === "ln" || n.type === "roll";

        const time = keepOrRound(n.time, orig?.time);
        const origRelease =
            orig && (orig.type === "ln" || orig.type === "roll")
                ? orig.release
                : undefined;
        const rel =
            isHold && typeof n.release === "number"
                ? keepOrRound(n.release, origRelease)
                : undefined;
        const { warped, smBeat, smEndBeat, ...otherFields } =
            preservedNoteFields(orig, isHold);
        const beats: PreservedNoteFields = clock
            ? pluginNoteBeats(clock, n, orig, time, rel)
            : {
                  ...(warped ? { warped } : {}),
                  ...(smBeat !== undefined ? { smBeat } : {}),
                  ...(smEndBeat !== undefined ? { smEndBeat } : {}),
              };
        const base = {
            ...otherFields,
            ...beats,
            id,
            time,
            lane: n.lane,
            ...(fake ? { fake: true } : {}),
            ...(hitSound !== undefined ? { hitSound } : {}),
            ...(sound ? { sound } : {}),
        };

        if (n.type === "ln" || n.type === "roll") {
            if (rel === undefined || !Number.isFinite(rel)) {
                dropped++;
                continue;
            }
            // A StepMania hold inside a warp takes beats but no time: one that
            // already was like that, or comes with its beats, is still a hold
            const takesBeats = clock
                ? beats.smBeat !== undefined &&
                  beats.smEndBeat !== undefined &&
                  beats.smEndBeat > beats.smBeat
                : orig !== undefined &&
                  origRelease === orig.time &&
                  orig.smBeat !== undefined &&
                  orig.smEndBeat !== undefined &&
                  orig.smEndBeat > orig.smBeat;
            if (rel < base.time || (rel === base.time && !takesBeats)) {
                // Collapsed to a tap: a tail beat no longer applies
                const { smEndBeat: _tail, ...head } = base;
                clean.push({ ...head, type: "rice" });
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
            ? sanitizeNotes(
                  raw.notes,
                  keyCount,
                  warnings,
                  fallback.notes,
                  fallback.smTiming
                      ? getCachedSmBeatClock(fallback.smTiming)
                      : undefined,
              )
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
        // A loop, not Math.max(...ids): spreading 100k+ ids throws RangeError
        let maxId = 0;
        for (const n of preservedLocked) if (n.id > maxId) maxId = n.id;
        for (const n of notes) if (n.id > maxId) maxId = n.id;
        let nextId = maxId + 1;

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

    // Metadata is written into the chart file: strip control characters
    const metaText = (v: unknown, fb: string): string =>
        typeof v === "string" ? cleanFileText(v, 1_000) : fb;
    const nextMeta =
        raw.metadata && typeof raw.metadata === "object"
            ? {
                  title: metaText(raw.metadata.title, fallback.metadata.title),
                  artist: metaText(
                      raw.metadata.artist,
                      fallback.metadata.artist,
                  ),
                  mapper: metaText(
                      raw.metadata.mapper,
                      fallback.metadata.mapper,
                  ),
                  diffName: metaText(
                      raw.metadata.diffName,
                      fallback.metadata.diffName,
                  ),
                  source: metaText(
                      raw.metadata.source,
                      fallback.metadata.source,
                  ),
                  tags: Array.isArray(raw.metadata.tags)
                      ? capArray(raw.metadata.tags, MAX_PLUGIN_TAGS)
                            .filter((t): t is string => typeof t === "string")
                            .map((t) => cleanFileText(t, 200))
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
    for (const item of capArray(raw, MAX_PLUGIN_BLOCKS)) {
        if (!item || typeof item !== "object") continue;
        const b = item as Partial<AnalysisBlock>;
        if (b.type === "metrics" && Array.isArray(b.items)) {
            blocks.push({
                type: "metrics",
                ...(typeof b.title === "string"
                    ? { title: capText(b.title) }
                    : {}),
                items: capArray(b.items, MAX_BLOCK_ENTRIES)
                    .filter(
                        (it) =>
                            it &&
                            typeof it.label === "string" &&
                            typeof it.value === "string",
                    )
                    .map((it) => ({
                        label: capText(it.label),
                        value: capText(it.value),
                        ...(typeof it.hint === "string"
                            ? { hint: capText(it.hint) }
                            : {}),
                        ...(it.accent ? { accent: it.accent } : {}),
                    })),
            });
        } else if (b.type === "bars" && Array.isArray(b.items)) {
            blocks.push({
                type: "bars",
                ...(typeof b.title === "string"
                    ? { title: capText(b.title) }
                    : {}),
                ...(typeof b.unit === "string" ? { unit: capText(b.unit) } : {}),
                ...(typeof b.maxValue === "number" &&
                Number.isFinite(b.maxValue)
                    ? { maxValue: b.maxValue }
                    : {}),
                items: capArray(b.items, MAX_BLOCK_ENTRIES)
                    .filter(
                        (it) =>
                            it &&
                            typeof it.label === "string" &&
                            typeof it.value === "number" &&
                            Number.isFinite(it.value),
                    )
                    .map((it) => ({
                        label: capText(it.label),
                        value: it.value,
                        ...(typeof it.valueLabel === "string"
                            ? { valueLabel: capText(it.valueLabel) }
                            : {}),
                        ...(typeof it.color === "string"
                            ? { color: it.color.slice(0, 64) }
                            : {}),
                        ...(typeof it.timeMs === "number" &&
                        Number.isFinite(it.timeMs)
                            ? { timeMs: it.timeMs }
                            : {}),
                        ...(Array.isArray(it.noteIds)
                            ? { noteIds: cleanNoteIds(it.noteIds) }
                            : {}),
                    })),
            });
        } else if (b.type === "series" && Array.isArray(b.points)) {
            blocks.push({
                type: "series",
                ...(typeof b.title === "string"
                    ? { title: capText(b.title) }
                    : {}),
                ...(typeof b.yLabel === "string"
                    ? { yLabel: capText(b.yLabel) }
                    : {}),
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
                points: capArray(b.points, MAX_BLOCK_ENTRIES)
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
                            ? { label: capText(pt.label) }
                            : {}),
                    })),
            });
        } else if (
            b.type === "window-bars" &&
            Array.isArray(b.seriesLabels) &&
            Array.isArray(b.frames)
        ) {
            // Columns × frames is what the renderer allocates: cap both
            const seriesLabels = capArray(b.seriesLabels, MAX_BLOCK_COLUMNS).map(
                (s) => capText(String(s)),
            );
            const colCount = seriesLabels.length;
            const frames = capArray(b.frames, MAX_BLOCK_ENTRIES)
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
                        ? capArray(
                              f.valueLabels as unknown[],
                              colCount + 1,
                          ).map((s) => capText(String(s)))
                        : undefined;
                    const noteIds = Array.isArray(f.noteIds)
                        ? cleanNoteIds(f.noteIds as unknown[])
                        : undefined;
                    return {
                        startMs: Math.max(0, f.startMs as number),
                        endMs: Math.max(f.startMs as number, f.endMs as number),
                        label:
                            typeof f.label === "string" ? capText(f.label) : "",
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
                    ...(typeof b.title === "string"
                        ? { title: capText(b.title) }
                        : {}),
                    seriesLabels,
                    ...(typeof b.unit === "string"
                        ? { unit: capText(b.unit) }
                        : {}),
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
            const columns = capArray(b.columns, MAX_BLOCK_COLUMNS).map((s) =>
                capText(String(s)),
            );
            blocks.push({
                type: "table",
                ...(typeof b.title === "string"
                    ? { title: capText(b.title) }
                    : {}),
                columns,
                ...(typeof b.emptyText === "string"
                    ? { emptyText: capText(b.emptyText) }
                    : {}),
                rows: capArray(b.rows, MAX_BLOCK_ENTRIES)
                    .filter((r) => r && Array.isArray(r.cells))
                    .map((r) => ({
                        cells: capArray(r.cells, MAX_BLOCK_COLUMNS).map((s) =>
                            capText(String(s)),
                        ),
                        ...(typeof r.timeMs === "number" &&
                        Number.isFinite(r.timeMs)
                            ? { timeMs: r.timeMs }
                            : {}),
                        ...(Array.isArray(r.noteIds)
                            ? { noteIds: cleanNoteIds(r.noteIds) }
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
            blocks.push({ type: "notice", tone, text: capText(b.text) });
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
        ? capArray(res.warnings, 100)
              .filter((w): w is string => typeof w === "string")
              .map(capText)
        : [];
    const summaryText = (fallback: string): string =>
        typeof res.summary === "string" ? capText(res.summary) : fallback;

    if (type === "error") {
        return {
            type: "error",
            message:
                typeof res.message === "string" && res.message.trim()
                    ? capText(res.message)
                    : "Plugin failed with an unknown error.",
        };
    }

    // Showcase elements only take a timeline, and only they can return one
    if ((type === "showcase") !== (meta.kind === "showcase")) {
        return {
            type: "error",
            message:
                meta.kind === "showcase"
                    ? 'A showcase plugin must return { type: "showcase", frames: [...] }.'
                    : `This plugin is declared as '${meta.kind}' and cannot return showcase frames.`,
        };
    }

    if (type === "showcase") {
        return {
            type: "showcase",
            summary: summaryText(`${meta.name} ready.`),
            frames: sanitizeShowcaseFrames(res.frames),
            ...(rawWarnings.length > 0 ? { warnings: rawWarnings } : {}),
        };
    }

    if (type === "analysis") {
        return {
            type: "analysis",
            summary: summaryText(`${meta.name} complete.`),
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
                cleanFileText(res.suggestedDiffName, 1_000).trim() !== ""
                    ? cleanFileText(res.suggestedDiffName, 1_000).trim()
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
                summary: summaryText(
                    `Generated ${finalChart.keyCount}K difficulty [${suggestedDiffName}].`,
                ),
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
        // Only transform plugins may rewrite the open chart: an analysis
        // (read-only) or new-difficulty plugin returning one is refused
        if (meta.kind !== "transform") {
            return {
                type: "error",
                message: `This plugin is declared as '${meta.kind}' and cannot overwrite the active chart.`,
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
                summary: summaryText(`${meta.name} applied.`),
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

// `cancelKey`: shared by the MinaCalc requests of this run (ctx.difficulty),
// so a newer run of the same Showcase element supersedes them
export async function runBuiltinPlugin(
    plugin: HiroPlugin,
    input: PluginRunInput,
    rawParams: Record<string, unknown>,
    cancelKey?: string,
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
        difficulty: createPluginDifficultyApi(
            input.chart,
            input.playbackRate,
            cancelKey,
        ),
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
