import type { Chart, LineSound, Note, SVPoint, TimingPoint } from "./model";
import { filterUnlockedIds, type ChartSection } from "./sections";

export type SampleSetName = "normal" | "soft" | "drum";
export const HITSOUND_WHISTLE = 2;
export const HITSOUND_FINISH = 4;
export const HITSOUND_CLAP = 8;
export const EFFECT_KIAI = 1;

export interface ParsedHitSample {
    normalSet: number; // 0 = inherit, 1 = normal, 2 = soft, 3 = drum
    additionSet: number; // 0 = inherit from normalSet
    index: number; // 0 = inherit from timing line
    volume: number; // 0 = inherit from timing line, 1..100 explicit
    filename: string;
}

export interface ResolvedSampleRef {
    key: string; // normalized lookup key (lowercase, forward slashes)
    volume: number; // 0..1
}

export interface ResolvedNoteHitsound {
    baseSample: ResolvedSampleRef | null;
    additionSamples: ResolvedSampleRef[];
    volume: number; // 0..1
    normalSet: SampleSetName;
    additionSet: SampleSetName;
    sampleIndex: number;
    hitSoundBits: number;
}

export const DEFAULT_LINE_SOUND: LineSound = {
    sampleSet: 1,
    sampleIndex: 0,
    volume: 100,
    effects: 0,
};

// Scales default click amplitude by chord size so a single note is noticeably
// quieter than a jump, hand, or quad (0.25 -> 0.50 -> 0.75 -> 1.00, gently
// capped at 1.30 for 5K+ chords).
export function chordClickGain(chordSize: number): number {
    if (!Number.isFinite(chordSize) || chordSize <= 0) return 0;
    const n = Math.round(chordSize);
    if (n === 1) return 0.2;
    if (n === 2) return 0.4;
    if (n === 3) return 0.85;
    if (n === 4) return 1.0;
    return Math.min(1.3, Math.round((1.0 + (n - 4) * 0.08) * 100) / 100);
}

// Scales the user's custom default hitsound by chord size. Real samples are
// much fuller than the synthesized click, so single notes stay clearly
// audible (0.35 -> 0.55 -> 0.80 -> 1.00, gently capped at 1.30 for 5K+).
export function chordSampleGain(chordSize: number): number {
    if (!Number.isFinite(chordSize) || chordSize <= 0) return 0;
    const n = Math.round(chordSize);
    if (n === 1) return 0.35;
    if (n === 2) return 0.55;
    if (n === 3) return 0.8;
    if (n === 4) return 1.0;
    return Math.min(1.3, Math.round((1.0 + (n - 4) * 0.08) * 100) / 100);
}

// "Same volume for chords": every hit, from a single note to a chord of any
// size, uses the gain a 4-note chord has in the regular curves
export const EQUAL_CHORD_GAIN = 1.0;

export function equalChordGain(chordSize: number): number {
    if (!Number.isFinite(chordSize) || chordSize <= 0) return 0;
    return EQUAL_CHORD_GAIN;
}

// User volume of the default hitsound per chord size, per keymode: a
// multiplier of the built-in chord curve for single, jump, hand, quad, 5+
export type ChordVolumeMap = Record<number, number[]>;
export const CHORD_VOLUME_SLOTS = 5;
export const MAX_CHORD_VOLUME = 3;
export const CHORD_VOLUME_LABELS: readonly string[] = [
    "Single",
    "Jump (2)",
    "Hand (3)",
    "Quad (4)",
    "5+",
];

export function clampChordVolume(v: number): number {
    if (!Number.isFinite(v)) return 1;
    return Math.round(Math.min(MAX_CHORD_VOLUME, Math.max(0, v)) * 100) / 100;
}

// Keeps keymodes 1-18 with exactly CHORD_VOLUME_SLOTS values; keymodes left
// at all 1.0 are dropped (they are the default)
export function sanitizeChordVolumes(raw: unknown): ChordVolumeMap {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return {};
    }
    const out: ChordVolumeMap = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const keys = Number(k);
        if (!Number.isInteger(keys) || keys < 1 || keys > 18) continue;
        if (!Array.isArray(v)) continue;
        const values = Array.from({ length: CHORD_VOLUME_SLOTS }, (_, i) =>
            typeof v[i] === "number" ? clampChordVolume(v[i]) : 1,
        );
        if (values.some((x) => x !== 1)) out[keys] = values;
    }
    return out;
}

export function chordVolumeMultiplier(
    map: Readonly<ChordVolumeMap>,
    keyCount: number,
    chordSize: number,
): number {
    if (!Number.isFinite(chordSize) || chordSize <= 0) return 1;
    const slot = Math.min(CHORD_VOLUME_SLOTS, Math.round(chordSize)) - 1;
    return map[keyCount]?.[slot] ?? 1;
}

// Sets one slot; a keymode back at all 1.0 is removed from the map
export function setChordVolume(
    map: Readonly<ChordVolumeMap>,
    keyCount: number,
    slot: number,
    value: number,
): ChordVolumeMap {
    const values = Array.from(
        { length: CHORD_VOLUME_SLOTS },
        (_, i) => map[keyCount]?.[i] ?? 1,
    );
    if (slot < 0 || slot >= CHORD_VOLUME_SLOTS) return { ...map };
    values[slot] = clampChordVolume(value);
    const next: ChordVolumeMap = { ...map };
    if (values.every((x) => x === 1)) delete next[keyCount];
    else next[keyCount] = values;
    return next;
}

// Average resolved volume (0..1) of the notes of one chord: the line volume
// they sit on, or their own sample volume
export function chordLineVolume(chart: Chart, notes: readonly Note[]): number {
    if (notes.length === 0) return 1;
    let sum = 0;
    for (const n of notes) sum += resolveNoteHitsound(chart, n, "normal").volume;
    return sum / notes.length;
}

// "Same volume for chords": a sample used by several notes of one chord
// plays once, at the loudest of their volumes, instead of once per note.
// Different samples (e.g. keysounds) all stay. Keeps first-seen order.
export function collapseChordSamples<T extends { key: string; volume: number }>(
    samples: readonly T[],
): T[] {
    const byKey = new Map<string, T>();
    for (const sample of samples) {
        const kept = byKey.get(sample.key);
        if (!kept || sample.volume > kept.volume) byKey.set(sample.key, sample);
    }
    return [...byKey.values()];
}

// Live hits (Playtest) of the same chord arriving within this window (s)
// after the first one stay silent with "Same volume for chords"
export const LIVE_CHORD_WINDOW_S = 0.08;

export interface LiveChordHit {
    // Song time (ms) of the chord's note heads
    noteTime: number;
    // AudioContext time (s) the chord first sounded
    at: number;
}

// True when a live hit belongs to the chord that already sounded
export function isRepeatedLiveChordHit(
    last: LiveChordHit | null,
    noteTime: number,
    nowS: number,
    chordToleranceMs: number,
): boolean {
    if (!last) return false;
    return (
        Math.abs(noteTime - last.noteTime) < chordToleranceMs &&
        nowS - last.at >= 0 &&
        nowS - last.at < LIVE_CHORD_WINDOW_S
    );
}

// Default click gain for notes that have no map sample while "Use map
// hitsounds" is on. Timing-line volume only scales real map samples and
// synthesized additions, so the fallback is exactly as loud as with map
// hitsounds off, unless every fallback note sits on a muted (0%) line.
export function fallbackClickGain(
    chordSize: number,
    avgLineVolume: number,
): number {
    if (!(avgLineVolume > 0.001)) return 0;
    return chordClickGain(chordSize);
}

export function normalizeSampleKey(raw: string): string {
    return raw.trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function sampleSetIdToName(
    setId: number,
    fallback: SampleSetName = "normal",
): SampleSetName {
    if (setId === 1) return "normal";
    if (setId === 2) return "soft";
    if (setId === 3) return "drum";
    return fallback;
}

// Reads [General] SampleSet from preserved .osu metadata if present.
export function generalSampleSet(chart: Chart): SampleSetName {
    const general =
        chart.original && "sections" in chart.original
            ? chart.original.sections?.General
            : undefined;
    if (!general) return "normal";
    for (const line of general) {
        const idx = line.indexOf(":");
        if (idx === -1) continue;
        if (line.slice(0, idx).trim().toLowerCase() !== "sampleset") continue;
        const val = line
            .slice(idx + 1)
            .trim()
            .toLowerCase();
        if (val === "soft") return "soft";
        if (val === "drum") return "drum";
        return "normal";
    }
    return "normal";
}

// Parses a note's .osu hitSample string ("normalSet:additionSet:index:volume:filename").
export function parseHitSample(raw: string | undefined): ParsedHitSample {
    if (!raw || raw.trim() === "") {
        return {
            normalSet: 0,
            additionSet: 0,
            index: 0,
            volume: 0,
            filename: "",
        };
    }

    const parts = raw.split(":");
    const toInt = (val: string | undefined): number => {
        if (!val) return 0;
        const n = Number(val);
        return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    };

    const normalSet = toInt(parts[0]);
    const additionSet = toInt(parts[1]);
    const index = toInt(parts[2]);
    const volume = Math.min(100, toInt(parts[3]));
    const filename = parts.slice(4).join(":").trim();

    return { normalSet, additionSet, index, volume, filename };
}

// Returns the active LineSound at `time` (ms). Matches osu!mania rules:
// both red and green lines carry sound metadata; on exact ties green wins.
export function activeLineSoundAt(
    timingPoints: readonly TimingPoint[],
    svPoints: readonly SVPoint[],
    time: number,
): LineSound {
    let bestTime = -Infinity;
    let bestIsGreen = false;
    let bestSound: LineSound | undefined;

    for (const tp of timingPoints) {
        if (tp.time <= time + 0.5) {
            if (tp.time >= bestTime - 0.5) {
                bestTime = tp.time;
                bestIsGreen = false;
                bestSound = tp.sound ?? DEFAULT_LINE_SOUND;
            }
        } else {
            break;
        }
    }

    for (const sv of svPoints) {
        if (sv.time <= time + 0.5) {
            if (
                sv.time > bestTime + 0.5 ||
                (Math.abs(sv.time - bestTime) <= 0.5 && !bestIsGreen)
            ) {
                bestTime = sv.time;
                bestIsGreen = true;
                bestSound = sv.sound ?? DEFAULT_LINE_SOUND;
            } else if (Math.abs(sv.time - bestTime) <= 0.5 && bestIsGreen) {
                bestSound = sv.sound ?? DEFAULT_LINE_SOUND;
            }
        } else {
            break;
        }
    }

    if (bestSound) return bestSound;

    // Before the first timing/SV point, osu! inherits the earliest line.
    const firstRed = timingPoints[0];
    const firstGreen = svPoints[0];
    if (firstRed && firstGreen) {
        return firstGreen.time < firstRed.time
            ? (firstGreen.sound ?? DEFAULT_LINE_SOUND)
            : (firstRed.sound ?? DEFAULT_LINE_SOUND);
    }
    return firstRed?.sound ?? firstGreen?.sound ?? DEFAULT_LINE_SOUND;
}

// Resolves which map-folder sample files (if any) a note triggers on its head.
// Only custom filenames or custom sampleIndex >= 1 reference files inside the
// beatmap folder; sampleIndex === 0 uses the default click.
export function resolveNoteHitsound(
    chart: Chart,
    note: Note,
    fallbackSet?: SampleSetName,
): ResolvedNoteHitsound {
    const line = activeLineSoundAt(
        chart.timingPoints,
        chart.svPoints,
        note.time,
    );
    const parsed = parseHitSample(note.sound);
    const defaultSet = fallbackSet ?? generalSampleSet(chart);

    const effectiveVolPct =
        parsed.volume > 0
            ? parsed.volume
            : Math.min(100, Math.max(0, line.volume));
    const volume = effectiveVolPct / 100;

    const normalSetName = sampleSetIdToName(
        parsed.normalSet > 0 ? parsed.normalSet : line.sampleSet,
        defaultSet,
    );
    const additionSetName =
        parsed.additionSet > 0
            ? sampleSetIdToName(parsed.additionSet, normalSetName)
            : normalSetName;

    const sampleIndex = parsed.index > 0 ? parsed.index : line.sampleIndex;
    const indexSuffix = sampleIndex >= 2 ? String(sampleIndex) : "";

    let baseSample: ResolvedSampleRef | null = null;
    if (parsed.filename !== "") {
        baseSample = {
            key: normalizeSampleKey(parsed.filename),
            volume,
        };
    } else if (sampleIndex >= 1) {
        baseSample = {
            key: `${normalSetName}-hitnormal${indexSuffix}`,
            volume,
        };
    }

    const additionSamples: ResolvedSampleRef[] = [];
    const bits = note.hitSound ?? 0;
    if (sampleIndex >= 1 && bits !== 0) {
        if ((bits & 2) !== 0) {
            additionSamples.push({
                key: `${additionSetName}-hitwhistle${indexSuffix}`,
                volume,
            });
        }
        if ((bits & 4) !== 0) {
            additionSamples.push({
                key: `${additionSetName}-hitfinish${indexSuffix}`,
                volume,
            });
        }
        if ((bits & 8) !== 0) {
            additionSamples.push({
                key: `${additionSetName}-hitclap${indexSuffix}`,
                volume,
            });
        }
    }

    return {
        baseSample,
        additionSamples,
        volume,
        normalSet: normalSetName,
        additionSet: additionSetName,
        sampleIndex,
        hitSoundBits: bits,
    };
}

// Returns every unique normalized sample key referenced by the chart's notes,
// so the audio bank only decodes files actually used by the beatmap.
export function collectChartSampleKeys(chart: Chart): string[] {
    const fallbackSet = generalSampleSet(chart);
    const keys = new Set<string>();
    for (const note of chart.notes) {
        const resolved = resolveNoteHitsound(chart, note, fallbackSet);
        if (resolved.baseSample) keys.add(resolved.baseSample.key);
        for (const add of resolved.additionSamples) {
            keys.add(add.key);
        }
    }
    return [...keys];
}

function clampSampleSetId(val: number): number {
    if (!Number.isFinite(val)) return 0;
    return Math.min(3, Math.max(0, Math.floor(val)));
}

function clampSampleIndex(val: number): number {
    if (!Number.isFinite(val)) return 0;
    return Math.min(9999, Math.max(0, Math.floor(val)));
}

function clampSoundVolume(val: number): number {
    if (!Number.isFinite(val)) return 0;
    return Math.min(100, Math.max(0, Math.round(val)));
}

// Serializes a ParsedHitSample to osu!'s "normalSet:additionSet:index:volume:filename".
// Returns "" when every field is default (0:0:0:0:), keeping note objects clean.
export function formatHitSample(sample: ParsedHitSample): string {
    const normalSet = clampSampleSetId(sample.normalSet);
    const additionSet = clampSampleSetId(sample.additionSet);
    const index = clampSampleIndex(sample.index);
    const volume = clampSoundVolume(sample.volume);
    const filename = sample.filename.trim();
    if (
        normalSet === 0 &&
        additionSet === 0 &&
        index === 0 &&
        volume === 0 &&
        filename === ""
    ) {
        return "";
    }
    return `${normalSet}:${additionSet}:${index}:${volume}:${filename}`;
}

export interface NoteHitsoundPatch {
    whistle?: boolean;
    finish?: boolean;
    clap?: boolean;
    normalSet?: number; // 0 = inherit, 1 = normal, 2 = soft, 3 = drum
    additionSet?: number; // 0 = inherit, 1 = normal, 2 = soft, 3 = drum
    index?: number; // 0 = inherit, >=1 custom
    volume?: number; // 0 = inherit, 1..100 explicit
    filename?: string; // "" clears custom keysound
}

function applyNoteHitsoundPatch(
    note: Note,
    patch: NoteHitsoundPatch,
): Note {
    let bits = (note.hitSound ?? 0) & ~1; // normal bit (1) is implied in osu!
    if (patch.whistle !== undefined) {
        bits = patch.whistle
            ? bits | HITSOUND_WHISTLE
            : bits & ~HITSOUND_WHISTLE;
    }
    if (patch.finish !== undefined) {
        bits = patch.finish ? bits | HITSOUND_FINISH : bits & ~HITSOUND_FINISH;
    }
    if (patch.clap !== undefined) {
        bits = patch.clap ? bits | HITSOUND_CLAP : bits & ~HITSOUND_CLAP;
    }

    const prevSample = parseHitSample(note.sound);
    const nextSample: ParsedHitSample = {
        normalSet:
            patch.normalSet !== undefined
                ? clampSampleSetId(patch.normalSet)
                : prevSample.normalSet,
        additionSet:
            patch.additionSet !== undefined
                ? clampSampleSetId(patch.additionSet)
                : prevSample.additionSet,
        index:
            patch.index !== undefined
                ? clampSampleIndex(patch.index)
                : prevSample.index,
        volume:
            patch.volume !== undefined
                ? clampSoundVolume(patch.volume)
                : prevSample.volume,
        filename:
            patch.filename !== undefined
                ? patch.filename.trim()
                : prevSample.filename,
    };

    const nextSoundStr = formatHitSample(nextSample);
    const nextHitSound = bits === 0 ? undefined : bits;
    const prevHitSound =
        note.hitSound === undefined || (note.hitSound & ~1) === 0
            ? undefined
            : note.hitSound & ~1;
    const prevSoundStr = formatHitSample(prevSample);

    if (nextHitSound === prevHitSound && nextSoundStr === prevSoundStr) {
        return note;
    }

    const { hitSound: _oldHs, sound: _oldSound, ...rest } = note;
    return {
        ...rest,
        ...(nextHitSound !== undefined ? { hitSound: nextHitSound } : {}),
        ...(nextSoundStr !== "" ? { sound: nextSoundStr } : {}),
    } as Note;
}

// Updates hitsound additions and/or hitSample metadata on all unlocked selected notes.
export function updateNotesHitsound(
    chart: Chart,
    ids: ReadonlySet<number>,
    patch: NoteHitsoundPatch,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0) return chart;

    let changed = false;
    const notes = chart.notes.map((n) => {
        if (!editable.has(n.id)) return n;
        const updated = applyNoteHitsoundPatch(n, patch);
        if (updated !== n) changed = true;
        return updated;
    });
    return changed ? { ...chart, notes } : chart;
}

// Clears all hitsound additions and custom hitSample overrides on unlocked selected notes.
export function clearNotesHitsound(
    chart: Chart,
    ids: ReadonlySet<number>,
    sections?: readonly ChartSection[],
): Chart {
    return updateNotesHitsound(
        chart,
        ids,
        {
            whistle: false,
            finish: false,
            clap: false,
            normalSet: 0,
            additionSet: 0,
            index: 0,
            volume: 0,
            filename: "",
        },
        sections,
    );
}

export type TriState = "off" | "on" | "mixed";

export interface SelectedHitsoundSummary {
    count: number;
    whistle: TriState;
    finish: TriState;
    clap: TriState;
    normalSet: number | "mixed";
    additionSet: number | "mixed";
    index: number | "mixed";
    volume: number | "mixed";
    filename: string | "mixed";
}

function triStateFromCounts(onCount: number, total: number): TriState {
    if (total === 0 || onCount === 0) return "off";
    return onCount === total ? "on" : "mixed";
}

export function summarizeNotesHitsound(
    notes: readonly Note[],
    ids: ReadonlySet<number>,
): SelectedHitsoundSummary {
    let count = 0;
    let whistleOn = 0;
    let finishOn = 0;
    let clapOn = 0;
    let normalSet: number | "mixed" | null = null;
    let additionSet: number | "mixed" | null = null;
    let index: number | "mixed" | null = null;
    let volume: number | "mixed" | null = null;
    let filename: string | "mixed" | null = null;

    for (const n of notes) {
        if (!ids.has(n.id)) continue;
        count++;
        const bits = n.hitSound ?? 0;
        if ((bits & HITSOUND_WHISTLE) !== 0) whistleOn++;
        if ((bits & HITSOUND_FINISH) !== 0) finishOn++;
        if ((bits & HITSOUND_CLAP) !== 0) clapOn++;

        const s = parseHitSample(n.sound);
        normalSet =
            normalSet === null
                ? s.normalSet
                : normalSet === s.normalSet
                  ? normalSet
                  : "mixed";
        additionSet =
            additionSet === null
                ? s.additionSet
                : additionSet === s.additionSet
                  ? additionSet
                  : "mixed";
        index = index === null ? s.index : index === s.index ? index : "mixed";
        volume =
            volume === null ? s.volume : volume === s.volume ? volume : "mixed";
        filename =
            filename === null
                ? s.filename
                : filename === s.filename
                  ? filename
                  : "mixed";
    }

    return {
        count,
        whistle: triStateFromCounts(whistleOn, count),
        finish: triStateFromCounts(finishOn, count),
        clap: triStateFromCounts(clapOn, count),
        normalSet: normalSet ?? 0,
        additionSet: additionSet ?? 0,
        index: index ?? 0,
        volume: volume ?? 0,
        filename: filename ?? "",
    };
}

export interface LineSoundPatch {
    sampleSet?: number; // 1 = normal, 2 = soft, 3 = drum (0 = map default)
    sampleIndex?: number; // 0 = default, >=1 custom
    volume?: number; // 0..100
    kiai?: boolean;
}

export function isKiaiEffect(effects: number | undefined): boolean {
    return ((effects ?? 0) & EFFECT_KIAI) !== 0;
}

export function mergeLineSound(
    current: LineSound | undefined,
    patch: LineSoundPatch,
): LineSound {
    const base = current ?? DEFAULT_LINE_SOUND;
    const sampleSet =
        patch.sampleSet !== undefined
            ? clampSampleSetId(patch.sampleSet)
            : base.sampleSet;
    const sampleIndex =
        patch.sampleIndex !== undefined
            ? clampSampleIndex(patch.sampleIndex)
            : base.sampleIndex;
    const volume =
        patch.volume !== undefined
            ? clampSoundVolume(patch.volume)
            : base.volume;
    const effects =
        patch.kiai !== undefined
            ? patch.kiai
                ? base.effects | EFFECT_KIAI
                : base.effects & ~EFFECT_KIAI
            : base.effects;

    return { sampleSet, sampleIndex, volume, effects };
}
