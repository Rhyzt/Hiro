import type {
    Chart,
    Note,
    OriginalData,
    SmBeatValue,
    SmTimingData,
} from "../model";
import {
    buildSmBeatClock,
    cloneSmTiming,
    createEmptySmTiming,
    formatSmBeatValueList,
    formatSmCombos,
    formatSmSpeeds,
    formatSmTimeSignatures,
    hasImplicitSmWarps,
    parseSmBeatValueList,
    parseSmCombos,
    parseSmSpeeds,
    parseSmTimeSignatures,
    resolveSmImplicitWarps,
    type SmBeatClock,
} from "../smTiming";
import { truncateUtf16 } from "../textEncoding";
import { sameTimingPoints } from "../timing";
import { singleLine } from "./fileText";

const DEFAULT_SM_OFFSET_MS = 0;

export interface SmParseOptions {
    offsetMs?: number;
}

export interface SmChartMatchHint {
    keyCount?: number;
    diffName?: string;
}

export interface SmParsedChart {
    chart: Chart;
    chartIndex: number;
    format: "sm" | "ssc";
    stepType: string;
    difficultySlot: string;
    meter: number;
    skippedMines: number;
    skippedLifts: number;
    description: string;
}

interface RawTag {
    name: string;
    value: string;
}

interface SmTagSpan {
    name: string;
    start: number;
    end: number;
    value: string;
    // The ";" is missing: the next tag ended the value
    unterminated?: true;
}

interface SongHeader {
    title: string;
    subtitle: string;
    titleTranslit: string;
    subtitleTranslit: string;
    artistTranslit: string;
    artist: string;
    credit: string;
    music: string;
    background: string;
    previewTimeMs?: number;
    previewLengthMs?: number;
    version: number;
    timing: SmTimingData;
    videoChange?: { file: string; beat: number };
}

// StepMania 5 and Etterna ignore the timing tags of a chart in .ssc files
// older than this #VERSION; a file without the tag counts as current
const SSC_SPLIT_TIMING_VERSION = 0.7;
const SSC_CURRENT_VERSION = 0.83;

const STEPTYPE_KEY_COUNT: Record<string, number> = {
    "dance-single": 4,
    "dance-double": 8,
    "dance-couple": 8,
    "dance-solo": 6,
    "dance-threepanel": 3,
    "pump-single": 5,
    "pump-halfdouble": 6,
    "pump-double": 10,
    "pump-couple": 10,
    "kb7-single": 7,
    "popn-five": 5,
    "popn-nine": 9,
    "bm-single5": 6,
    "bm-single7": 8,
};

const DEFAULT_STEPTYPE_BY_KEYS: Record<number, string> = {
    3: "dance-threepanel",
    4: "dance-single",
    5: "pump-single",
    6: "dance-solo",
    7: "kb7-single",
    8: "dance-double",
    9: "popn-nine",
    10: "pump-double",
};

const SM_VIDEO_EXTENSIONS = [
    ".mp4",
    ".m4v",
    ".webm",
    ".ogv",
    ".mov",
    ".mkv",
    ".avi",
    ".flv",
    ".mpg",
    ".mpeg",
    ".wmv",
];

const TICKS_PER_BEAT = 48; // 192 ticks per 4-beat measure (LCM of 4,8,12,16,24,32,48,64,192)
const TICKS_PER_MEASURE = TICKS_PER_BEAT * 4;
const SM_SAVED_BEAT_TOLERANCE_MS = 1; // parsed times are rounded to whole ms

// Filled by the .sm / .ssc writers when notes could not keep their position
export interface SmWriteReport {
    // Notes moved to the next free row of their lane (or LN tails stretched)
    movedNotes: number;
}
const STANDARD_MEASURE_ROWS = [4, 8, 12, 16, 24, 32, 48, 64, 192] as const;

export function defaultSmStepTypeForKeys(keyCount: number): string {
    return DEFAULT_STEPTYPE_BY_KEYS[keyCount] || "dance-single";
}

// True when only spaces come before `pos` on its line
function isFirstOnSmLine(text: string, pos: number): boolean {
    let i = pos - 1;
    while (i >= 0 && (text[i] === " " || text[i] === "\t")) i--;
    return i >= 0 && (text[i] === "\n" || text[i] === "\r");
}

// Scans #TAG:VALUE; spans directly on raw text so edits preserve untouched blocks & comments.
// Like StepMania, a "#" that starts a line inside a value means the ";" before
// it is missing: the value (and its span) ends at its last visible character.
function findSmTagSpans(text: string): SmTagSpan[] {
    const spans: SmTagSpan[] = [];
    const len = text.length;
    let i = text.startsWith("\uFEFF") ? 1 : 0;

    while (i < len) {
        if (text[i] === "/" && text[i + 1] === "/") {
            i += 2;
            while (i < len && text[i] !== "\n") i++;
            continue;
        }
        if (text[i] !== "#") {
            i++;
            continue;
        }

        const start = i;
        i++;
        const nameStart = i;
        let foundColon = false;
        while (i < len) {
            const ch = text[i];
            if (ch === ":") {
                foundColon = true;
                break;
            }
            if (ch === ";" || ch === "#") break;
            if (ch === "/" && text[i + 1] === "/") break;
            i++;
        }

        const name = text.slice(nameStart, i).trim().toUpperCase();
        if (!foundColon) {
            if (i < len && text[i] === ";") {
                i++;
                if (name) spans.push({ name, start, end: i, value: "" });
            }
            continue;
        }

        i++; // skip ':'
        let value = "";
        let visibleEnd = i;
        let unterminated = false;
        while (i < len) {
            const ch = text[i];
            if (ch === "/" && text[i + 1] === "/") {
                i += 2;
                while (i < len && text[i] !== "\n") i++;
                continue;
            }
            if (ch === "\\" && i + 1 < len) {
                const next = text[i + 1];
                if (next === ":" || next === ";" || next === "\\") {
                    value += next;
                    i += 2;
                    visibleEnd = i;
                    continue;
                }
            }
            if (ch === ";") {
                i++;
                break;
            }
            if (ch === "#" && isFirstOnSmLine(text, i)) {
                unterminated = true;
                break;
            }
            value += ch;
            i++;
            if (ch.trim() !== "") visibleEnd = i;
        }

        if (name) {
            spans.push(
                unterminated
                    ? {
                          name,
                          start,
                          end: visibleEnd,
                          value: value.trimEnd(),
                          unterminated,
                      }
                    : { name, start, end: i, value },
            );
        }
    }

    return spans;
}

function parseSmTags(text: string): RawTag[] {
    return findSmTagSpans(text).map(({ name, value }) => ({ name, value }));
}

function escapeSmValue(value: string): string {
    // Control characters out first: a line break must not split the value
    return singleLine(value)
        .replace(/\\/g, "\\\\")
        .replace(/:/g, "\\:")
        .replace(/;/g, "\\;");
}

function inferKeyCount(
    stepType: string,
    measures: readonly string[][],
): number {
    const mapped = STEPTYPE_KEY_COUNT[stepType.trim().toLowerCase()];
    if (mapped) return mapped;

    for (const rows of measures) {
        for (const row of rows) {
            if (row.length >= 1 && row.length <= 18) {
                return row.length;
            }
        }
    }
    return 4;
}

function parseMeasures(noteData: string): string[][] {
    const rawMeasures = noteData.split(",");
    return rawMeasures.map((block) =>
        block
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && !line.startsWith("//")),
    );
}

function parseNotesBlock(
    noteData: string,
    stepType: string,
    clock: SmBeatClock,
): {
    keyCount: number;
    notes: Note[];
    skippedMines: number;
    skippedLifts: number;
} {
    const measures = parseMeasures(noteData);
    const keyCount = inferKeyCount(stepType, measures);
    const notes: Note[] = [];
    const openHolds = new Array<{
        time: number;
        type: "ln" | "roll";
        warped: boolean;
        beat: number;
    } | null>(keyCount).fill(null);

    let nextId = 1;

    for (let m = 0; m < measures.length; m++) {
        const rows = measures[m];
        const rowCount = rows.length;
        if (rowCount === 0) continue;

        for (let r = 0; r < rowCount; r++) {
            const row = rows[r];
            const beat = m * 4 + (r / rowCount) * 4;
            const time = Math.max(0, Math.round(clock.beatToMs(beat)));
            const warped = clock.isBeatWarped(beat);
            // Every note keeps the beat it was read at: the writer reuses it
            // while the note still sits at that time, so rounded (or clamped
            // to 0 ms) times never move an untouched note to another row
            const warpFlag = warped
                ? { warped: true as const, smBeat: beat }
                : { smBeat: beat };
            const cols = Math.min(keyCount, row.length);

            for (let lane = 0; lane < cols; lane++) {
                const ch = row[lane].toUpperCase();
                if (ch === "0") continue;

                if (ch === "1") {
                    notes.push({
                        id: nextId++,
                        type: "rice",
                        lane,
                        time,
                        ...warpFlag,
                    });
                } else if (ch === "2" || ch === "4") {
                    if (openHolds[lane] !== null) {
                        notes.push({
                            id: nextId++,
                            type: "rice",
                            lane,
                            time: openHolds[lane]!.time,
                            ...(openHolds[lane]!.warped
                                ? { warped: true }
                                : {}),
                            smBeat: openHolds[lane]!.beat,
                        });
                    }
                    openHolds[lane] = {
                        time,
                        type: ch === "4" ? "roll" : "ln",
                        warped,
                        beat,
                    };
                } else if (ch === "3") {
                    const open = openHolds[lane];
                    openHolds[lane] = null;
                    if (open === null) continue;
                    const openWarp = open.warped
                        ? { warped: true as const, smBeat: open.beat }
                        : { smBeat: open.beat };
                    // Both ends may share one ms (inside a warp, or before
                    // 0 ms): the beats still tell it is a hold
                    if (time >= open.time) {
                        notes.push({
                            id: nextId++,
                            type: open.type,
                            lane,
                            time: open.time,
                            release: time,
                            ...openWarp,
                            smEndBeat: beat,
                        });
                    } else {
                        notes.push({
                            id: nextId++,
                            type: "rice",
                            lane,
                            time: open.time,
                            ...openWarp,
                        });
                    }
                } else if (ch === "M") {
                    notes.push({
                        id: nextId++,
                        type: "mine",
                        lane,
                        time,
                        ...warpFlag,
                    });
                } else if (ch === "L") {
                    notes.push({
                        id: nextId++,
                        type: "lift",
                        lane,
                        time,
                        ...warpFlag,
                    });
                } else if (ch === "F") {
                    notes.push({
                        id: nextId++,
                        type: "rice",
                        lane,
                        time,
                        fake: true,
                        ...warpFlag,
                    });
                }
            }
        }
    }

    for (let lane = 0; lane < keyCount; lane++) {
        if (openHolds[lane] !== null) {
            notes.push({
                id: nextId++,
                type: "rice",
                lane,
                time: openHolds[lane]!.time,
                smBeat: openHolds[lane]!.beat,
            });
        }
    }

    notes.sort((a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id);
    return { keyCount, notes, skippedMines: 0, skippedLifts: 0 };
}

function buildDiffName(
    difficultySlot: string,
    meter: number,
    description: string,
    keyCount: number,
    usedNames: Set<string>,
): string {
    const slot = difficultySlot.trim();
    const desc = description.trim();
    let base: string;
    if (slot && slot.toLowerCase() !== "edit") {
        base = meter > 0 ? `${slot} ${meter}` : slot;
        if (desc && desc.toLowerCase() !== slot.toLowerCase()) {
            base = `${base} - ${desc}`;
        }
    } else if (desc) {
        base = meter > 0 ? `${desc} (${meter})` : desc;
    } else {
        base = meter > 0 ? `${keyCount}K Lv.${meter}` : `${keyCount}K`;
    }

    const clean = truncateUtf16(base, 64).trim() || `${keyCount}K`;
    const key = clean.toLowerCase();
    if (!usedNames.has(key)) {
        usedNames.add(key);
        return clean;
    }
    for (let i = 2; i <= 100; i++) {
        const candidate = `${clean} (${i})`;
        if (!usedNames.has(candidate.toLowerCase())) {
            usedNames.add(candidate.toLowerCase());
            return candidate;
        }
    }
    return clean;
}

// Quickly extracts the #MUSIC filename from a .sm / .ssc file.
export function peekSmMusicFile(text: string): string {
    for (const tag of parseSmTags(text)) {
        if (tag.name === "MUSIC") return tag.value.trim();
        if (tag.name === "NOTES" || tag.name === "NOTEDATA") break;
    }
    return "";
}

function parseSmBgVideo(
    raw: string,
): { file: string; beat: number } | undefined {
    let best: { file: string; beat: number } | undefined;
    for (const entry of raw.split(",")) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        const parts = trimmed.split("=");
        if (parts.length < 2) continue;
        const beat = Number(parts[0].trim());
        const file = parts[1].trim().replace(/^"|"$/g, "");
        if (!Number.isFinite(beat) || !file) continue;
        const lower = file.toLowerCase();
        if (
            lower === "-nosongbg-" ||
            !SM_VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext))
        ) {
            continue;
        }
        if (!best || beat < best.beat) {
            best = { file, beat };
        }
    }
    return best;
}

// Timing tags StepMania and Etterna only read in .ssc files. In a .sm they are
// ignored and keep their text.
const SSC_ONLY_TIMING_TAGS = [
    ["WARPS", "warps"],
    ["SCROLLS", "scrolls"],
    ["SPEEDS", "speeds"],
    ["FAKES", "fakes"],
    ["COMBOS", "combos"],
] as const;

// StepMania ignores negative BPMs and stops in .ssc files (they are warps only
// in .sm, see resolveSmImplicitWarps)
function dropNegativeValues(items: readonly SmBeatValue[]): SmBeatValue[] {
    return items.filter((x) => x.value >= 0);
}

// #SAMPLESTART in whole ms (undefined: no preview point, StepMania uses -1)
function parseSmSampleStart(value: string): number | undefined {
    const sec = Number(value.trim());
    return Number.isFinite(sec) && sec >= 0 ? Math.round(sec * 1000) : undefined;
}

// #SAMPLELENGTH in whole ms. 0 or less is the game's default (undefined)
function parseSmSampleLength(value: string): number | undefined {
    const ms = Math.round(Number(value.trim()) * 1000);
    return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

function parseSongHeaderFromTags(tags: readonly RawTag[]): SongHeader {
    const header: SongHeader = {
        title: "",
        subtitle: "",
        titleTranslit: "",
        subtitleTranslit: "",
        artistTranslit: "",
        artist: "",
        credit: "",
        music: "",
        background: "",
        version: SSC_CURRENT_VERSION,
        timing: createEmptySmTiming(0, 120),
    };
    header.timing.bpms = [];

    for (const tag of tags) {
        if (tag.name === "NOTEDATA") {
            // A .ssc file: its negative BPMs and stops mean nothing
            header.timing.bpms = dropNegativeValues(header.timing.bpms);
            header.timing.stops = dropNegativeValues(header.timing.stops);
            break;
        }
        if (tag.name === "NOTES" || tag.name === "NOTES2") {
            // A .sm file: the .ssc tags in it mean nothing
            for (const [, key] of SSC_ONLY_TIMING_TAGS) header.timing[key] = [];
            break;
        }
        switch (tag.name) {
            case "VERSION":
                // An unreadable version is 0, as in StepMania
                header.version = Number.parseFloat(tag.value) || 0;
                break;
            case "TITLE":
                header.title = tag.value.trim();
                break;
            case "SUBTITLE":
                header.subtitle = tag.value.trim();
                break;
            case "TITLETRANSLIT":
                header.titleTranslit = tag.value.trim();
                break;
            case "SUBTITLETRANSLIT":
                header.subtitleTranslit = tag.value.trim();
                break;
            case "ARTISTTRANSLIT":
                header.artistTranslit = tag.value.trim();
                break;
            case "ARTIST":
                header.artist = tag.value.trim();
                break;
            case "CREDIT":
                header.credit = tag.value.trim();
                break;
            case "MUSIC":
                header.music = tag.value.trim();
                break;
            case "BACKGROUND":
                header.background = tag.value.trim();
                break;
            case "BGCHANGES":
            case "ANIMATIONS": {
                const parsedVideo = parseSmBgVideo(tag.value);
                if (parsedVideo) header.videoChange = parsedVideo;
                break;
            }
            case "SAMPLESTART":
                header.previewTimeMs =
                    parseSmSampleStart(tag.value) ?? header.previewTimeMs;
                break;
            case "SAMPLELENGTH":
                header.previewLengthMs =
                    parseSmSampleLength(tag.value) ?? header.previewLengthMs;
                break;
            case "OFFSET": {
                const o = Number(tag.value.trim());
                if (Number.isFinite(o)) header.timing.offsetSec = o;
                break;
            }
            case "BPMS":
                header.timing.bpms = parseSmBeatValueList(tag.value);
                break;
            case "STOPS":
            case "FREEZES":
                header.timing.stops = parseSmBeatValueList(tag.value);
                break;
            case "DELAYS":
                header.timing.delays = parseSmBeatValueList(tag.value);
                break;
            case "WARPS":
                header.timing.warps = parseSmBeatValueList(tag.value);
                break;
            case "SCROLLS":
                header.timing.scrolls = parseSmBeatValueList(tag.value);
                break;
            case "SPEEDS":
                header.timing.speeds = parseSmSpeeds(tag.value);
                break;
            case "FAKES":
                header.timing.fakes = parseSmBeatValueList(tag.value);
                break;
            case "TICKCOUNTS":
                header.timing.tickcounts = parseSmBeatValueList(tag.value);
                break;
            case "COMBOS":
                header.timing.combos = parseSmCombos(tag.value);
                break;
            case "TIMESIGNATURES":
                header.timing.timeSignatures = parseSmTimeSignatures(tag.value);
                break;
        }
    }

    return header;
}

function supportsSscSplitTiming(header: SongHeader): boolean {
    return header.version >= SSC_SPLIT_TIMING_VERSION;
}

// Throws when per-chart timing would be written into a .ssc file whose
// #VERSION makes the game (and Hiro) ignore it on the next read
export function assertSscSplitTimingSupported(baseText: string): void {
    const header = parseSongHeaderFromTags(findSmTagSpans(baseText));
    if (supportsSscSplitTiming(header)) return;
    throw new Error(
        "This .ssc file declares a #VERSION older than 0.70, and StepMania ignores per-chart timing in those files. Turn off split timing to use the song timing instead. Nothing was saved.",
    );
}

// True when the file already declares a #DISPLAYBPM (song header or any
// chart): Hiro then never writes its own
export function smTextHasDisplayBpm(text: string | undefined): boolean {
    if (!text) return false;
    return findSmTagSpans(text).some(
        (sp) => sp.name === "DISPLAYBPM" && sp.value.trim() !== "",
    );
}

// Number of playable charts in a .sm / .ssc text (0 when unreadable)
export function countSmFileCharts(text: string | undefined): number {
    if (!text) return 0;
    try {
        return parseSmCharts(text).length;
    } catch {
        return 0;
    }
}

export function parseSmCharts(
    text: string,
    options?: SmParseOptions,
): SmParsedChart[] {
    const tags = parseSmTags(text);
    const header = parseSongHeaderFromTags(tags);

    interface RawChartEntry {
        chartIndex: number;
        format: "sm" | "ssc";
        stepType: string;
        description: string;
        difficultySlot: string;
        meter: number;
        radar: string;
        credit: string;
        timing: SmTimingData;
        hasSplitTiming: boolean;
        noteData: string;
    }

    const rawCharts: RawChartEntry[] = [];
    let currentSsc: RawChartEntry | null = null;
    // Timing tags seen in the current #NOTEDATA block
    let sscTimingTags = new Set<string>();
    let nextIndex = 0;
    const chartTimingAllowed = supportsSscSplitTiming(header);

    const commitSsc = () => {
        if (currentSsc && currentSsc.noteData.trim() !== "") {
            // A chart with its own timing starts from an empty one, as in
            // StepMania: only #OFFSET and #BPMS fall back to the song's
            if (currentSsc.hasSplitTiming) {
                for (const [tagName, key] of SSC_TIMING_LIST_TAGS) {
                    if (!sscTimingTags.has(tagName)) {
                        currentSsc.timing[key] = [];
                    }
                }
            }
            rawCharts.push(currentSsc);
        }
        currentSsc = null;
        sscTimingTags = new Set();
    };

    for (const tag of tags) {
        if (tag.name === "NOTEDATA") {
            commitSsc();
            currentSsc = {
                chartIndex: nextIndex++,
                format: "ssc",
                stepType: "dance-single",
                description: "",
                difficultySlot: "",
                meter: 0,
                radar: "0,0,0,0,0",
                credit: header.credit,
                timing: cloneSmTiming(header.timing),
                hasSplitTiming: false,
                noteData: "",
            };
            continue;
        }

        if (currentSsc) {
            if (
                (SSC_SPLIT_TIMING_TAGS as readonly string[]).includes(tag.name)
            ) {
                if (!chartTimingAllowed) continue;
                sscTimingTags.add(
                    tag.name === "FREEZES" ? "STOPS" : tag.name,
                );
            }
            switch (tag.name) {
                case "STEPSTYPE":
                    currentSsc.stepType = tag.value.trim();
                    break;
                case "DESCRIPTION":
                    currentSsc.description = tag.value.trim();
                    break;
                case "CHARTNAME":
                    if (!currentSsc.description) {
                        currentSsc.description = tag.value.trim();
                    }
                    break;
                case "DIFFICULTY":
                    currentSsc.difficultySlot = tag.value.trim();
                    break;
                case "METER": {
                    const m = Number(tag.value.trim());
                    if (Number.isFinite(m) && m >= 0) {
                        currentSsc.meter = Math.round(m);
                    }
                    break;
                }
                case "CREDIT": {
                    if (tag.value.trim()) currentSsc.credit = tag.value.trim();
                    break;
                }
                case "OFFSET": {
                    // An empty "#OFFSET:;" means "use the song offset":
                    // Number("") is 0, which would fake split timing
                    const rawOffset = tag.value.trim();
                    const o = rawOffset === "" ? NaN : Number(rawOffset);
                    if (Number.isFinite(o)) {
                        currentSsc.timing.offsetSec = o;
                        currentSsc.hasSplitTiming = true;
                    }
                    break;
                }
                case "BPMS": {
                    const b = dropNegativeValues(
                        parseSmBeatValueList(tag.value),
                    );
                    if (b.length > 0) {
                        currentSsc.timing.bpms = b;
                        currentSsc.hasSplitTiming = true;
                    }
                    break;
                }
                case "STOPS":
                case "FREEZES":
                    currentSsc.timing.stops = dropNegativeValues(
                        parseSmBeatValueList(tag.value),
                    );
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "DELAYS":
                    currentSsc.timing.delays = parseSmBeatValueList(tag.value);
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "WARPS":
                    currentSsc.timing.warps = parseSmBeatValueList(tag.value);
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "SCROLLS":
                    currentSsc.timing.scrolls = parseSmBeatValueList(tag.value);
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "SPEEDS":
                    currentSsc.timing.speeds = parseSmSpeeds(tag.value);
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "FAKES":
                    currentSsc.timing.fakes = parseSmBeatValueList(tag.value);
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "TICKCOUNTS":
                    currentSsc.timing.tickcounts = parseSmBeatValueList(
                        tag.value,
                    );
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "COMBOS":
                    currentSsc.timing.combos = parseSmCombos(tag.value);
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "TIMESIGNATURES":
                    currentSsc.timing.timeSignatures = parseSmTimeSignatures(
                        tag.value,
                    );
                    if (tag.value.trim()) currentSsc.hasSplitTiming = true;
                    break;
                case "RADARVALUES":
                    if (tag.value.trim()) currentSsc.radar = tag.value.trim();
                    break;
                case "NOTES":
                case "NOTES2":
                    currentSsc.noteData = tag.value;
                    break;
            }
            continue;
        }

        if (tag.name === "NOTES" || tag.name === "NOTES2") {
            const idx = nextIndex++;
            const parts = tag.value.split(":");
            if (parts.length >= 6) {
                const meterNum = Number(parts[3].trim());
                rawCharts.push({
                    chartIndex: idx,
                    format: "sm",
                    stepType: parts[0].trim(),
                    description: parts[1].trim(),
                    difficultySlot: parts[2].trim(),
                    meter:
                        Number.isFinite(meterNum) && meterNum >= 0
                            ? Math.round(meterNum)
                            : 0,
                    radar: parts[4].trim() || "0,0,0,0,0",
                    credit: header.credit,
                    timing: cloneSmTiming(header.timing),
                    hasSplitTiming: false,
                    noteData: parts.slice(5).join(":"),
                });
            }
        }
    }

    commitSsc();

    if (rawCharts.length === 0) {
        throw new Error(
            "No playable stepcharts were found in this .sm / .ssc file.",
        );
    }

    // #SUBTITLE is kept apart from #TITLE (metadata.subtitle)
    const title = header.title || "Untitled";

    const usedNames = new Set<string>();
    const results: SmParsedChart[] = [];

    const offsetMs =
        options?.offsetMs !== undefined && Number.isFinite(options.offsetMs)
            ? options.offsetMs
            : DEFAULT_SM_OFFSET_MS;

    for (const entry of rawCharts) {
        const clock = buildSmBeatClock(entry.timing, offsetMs);
        const { keyCount, notes, skippedMines, skippedLifts } = parseNotesBlock(
            entry.noteData,
            entry.stepType,
            clock,
        );
        const smTiming: SmTimingData = {
            ...cloneSmTiming(entry.timing),
            ...(entry.timing.bpms.length === 0
                ? { bpms: [{ beat: 0, value: 120 }] }
                : {}),
            ...(entry.format === "ssc"
                ? { splitTiming: entry.hasSplitTiming }
                : {}),
        };
        const diffName = buildDiffName(
            entry.difficultySlot,
            entry.meter,
            entry.description,
            keyCount,
            usedNames,
        );

        const hasStopsOrDelays =
            entry.timing.stops.length > 0 ||
            entry.timing.delays.length > 0 ||
            entry.timing.warps.length > 0;

        const original: OriginalData =
            entry.format === "sm"
                ? {
                      format: "sm",
                      rawText: text,
                      chartIndex: entry.chartIndex,
                      stepType: entry.stepType,
                      description: entry.description,
                      difficultySlot: entry.difficultySlot,
                      meter: entry.meter,
                      radar: entry.radar,
                      hasStopsOrDelays,
                      initialTimingPoints: clock.timingPoints.map((tp) => ({
                          ...tp,
                      })),
                  }
                : {
                      format: "ssc",
                      rawText: text,
                      chartIndex: entry.chartIndex,
                      stepType: entry.stepType,
                      description: entry.description,
                      difficultySlot: entry.difficultySlot,
                      meter: entry.meter,
                      radar: entry.radar,
                      hasSplitTiming: entry.hasSplitTiming,
                  };

        const chart: Chart = {
            keyCount,
            metadata: {
                title,
                artist: header.artist || "Unknown",
                mapper: entry.credit || header.credit || "Unknown",
                diffName,
                source: "",
                tags: [],
                subtitle: header.subtitle,
                titleTranslit: header.titleTranslit,
                subtitleTranslit: header.subtitleTranslit,
                artistTranslit: header.artistTranslit,
            },
            difficulty: { hp: 8, od: 8 },
            audioFile: header.music,
            ...(header.background ? { backgroundFile: header.background } : {}),
            ...(header.videoChange
                ? {
                      videoFile: header.videoChange.file,
                      videoOffsetMs: Math.round(
                          clock.beatToMs(header.videoChange.beat),
                      ),
                  }
                : {}),
            ...(header.previewTimeMs !== undefined
                ? { previewTimeMs: header.previewTimeMs }
                : {}),
            ...(header.previewLengthMs !== undefined
                ? { previewLengthMs: header.previewLengthMs }
                : {}),
            original,
            timingPoints: clock.timingPoints,
            smTiming,
            svPoints: [],
            breaks: [],
            notes,
        };

        results.push({
            chart,
            chartIndex: entry.chartIndex,
            format: entry.format,
            stepType: entry.stepType,
            difficultySlot: entry.difficultySlot,
            meter: entry.meter,
            skippedMines,
            skippedLifts,
            description: entry.description,
        });
    }

    return results;
}

const KNOWN_SM_SLOTS = new Set([
    "beginner",
    "novice",
    "easy",
    "basic",
    "light",
    "medium",
    "another",
    "trick",
    "standard",
    "hard",
    "ssr",
    "maniac",
    "heavy",
    "challenge",
    "smaniac",
    "oni",
    "expert",
    "edit",
]);

function canonicalSmDifficulty(slot: string): string {
    switch (slot.trim().toLowerCase()) {
        case "beginner":
        case "novice":
            return "beginner";
        case "easy":
        case "basic":
        case "light":
            return "easy";
        case "medium":
        case "another":
        case "trick":
        case "standard":
            return "medium";
        case "hard":
        case "ssr":
        case "maniac":
        case "heavy":
            return "hard";
        case "challenge":
        case "smaniac":
        case "oni":
        case "expert":
            return "challenge";
        case "edit":
            return "edit";
        default:
            return slot.trim().toLowerCase();
    }
}

function normalizeDiffForMatch(s: string): string {
    return s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

interface DiffHintClues {
    norm: string;
    canonSlot: string | null;
    meter: number | null;
    extra: string;
}

function extractHintClues(diffName: string): DiffHintClues {
    const norm = normalizeDiffForMatch(diffName);
    if (!norm) {
        return { norm: "", canonSlot: null, meter: null, extra: "" };
    }

    const tokens = norm.split(" ");
    let canonSlot: string | null = null;
    let meter: number | null = null;
    let restStart = 0;

    if (KNOWN_SM_SLOTS.has(tokens[0])) {
        canonSlot = canonicalSmDifficulty(tokens[0]);
        restStart = 1;
        if (restStart < tokens.length && /^\d+$/.test(tokens[restStart])) {
            meter = Number(tokens[restStart]);
            restStart++;
        }
    } else if (
        tokens[0] === "lv" &&
        tokens.length >= 2 &&
        /^\d+$/.test(tokens[1])
    ) {
        meter = Number(tokens[1]);
        restStart = 2;
    } else if (/^lv\d+$/.test(tokens[0])) {
        meter = Number(tokens[0].slice(2));
        restStart = 1;
    }

    const extraTokens = tokens.slice(restStart);
    if (meter === null) {
        const numTokens = extraTokens.filter((t) => /^\d+$/.test(t));
        if (numTokens.length === 1) {
            meter = Number(numTokens[0]);
        }
    }

    return {
        norm,
        canonSlot,
        meter,
        extra: extraTokens.join(" "),
    };
}

function smDiffCandidates(item: SmParsedChart): {
    full: string[];
    slotMeters: string[];
    canonSlot: string;
} {
    const rawSlot = item.difficultySlot.trim();
    const canonSlot = canonicalSmDifficulty(rawSlot);
    const meter = item.meter > 0 ? String(item.meter) : "";
    const desc = item.description.trim();
    const mapper = item.chart.metadata.mapper.trim();

    const makeBase = (slot: string) =>
        slot && meter
            ? `${slot} ${meter}`
            : slot || (meter ? `Lv.${meter}` : "Chart");

    const fullRaw: string[] = [
        normalizeDiffForMatch(item.chart.metadata.diffName),
    ];
    const slotMetersRaw: string[] = [];

    const addSlotVariants = (slot: string) => {
        const base = makeBase(slot);
        slotMetersRaw.push(normalizeDiffForMatch(base));

        const includeDesc =
            desc !== "" &&
            desc.toLowerCase() !== rawSlot.toLowerCase() &&
            desc.toLowerCase() !== canonSlot &&
            !/^\d+$/.test(desc);

        if (includeDesc) {
            fullRaw.push(normalizeDiffForMatch(`${base} (${desc})`));
            if (desc.toLowerCase() === mapper.toLowerCase()) {
                fullRaw.push(normalizeDiffForMatch(base));
            }
        } else {
            fullRaw.push(normalizeDiffForMatch(base));
        }
    };

    addSlotVariants(rawSlot);
    if (canonSlot && canonSlot !== rawSlot.toLowerCase()) {
        addSlotVariants(canonSlot);
    }

    const dedup = (arr: string[]) =>
        arr.filter((v, i) => v !== "" && arr.indexOf(v) === i);

    return {
        full: dedup(fullRaw),
        slotMeters: dedup(slotMetersRaw),
        canonSlot,
    };
}

function pickMatch(
    matches: readonly SmParsedChart[],
    chartIndex: number,
    extra: string,
): SmParsedChart {
    if (matches.length === 1) return matches[0];
    if (extra) {
        const byExtra = matches.filter((m) => {
            const d = normalizeDiffForMatch(m.description);
            return (
                d !== "" &&
                (d === extra || d.includes(extra) || extra.includes(d))
            );
        });
        if (byExtra.length === 1) return byExtra[0];
        if (byExtra.length > 1) {
            return (
                byExtra.find((m) => m.chartIndex === chartIndex) ?? byExtra[0]
            );
        }
    }
    return matches.find((m) => m.chartIndex === chartIndex) ?? matches[0];
}

// Selects a single difficulty from a .sm/.ssc file. Matches canonical slot,
// meter, and description before falling back to chartIndex because Etterna's
// cache.db row order often differs from #NOTES order in the .sm file.
export function parseSmChartAt(
    text: string,
    chartIndex: number = 0,
    hint?: SmChartMatchHint,
    options?: SmParseOptions,
): SmParsedChart {
    const parsed = parseSmCharts(text, options);
    const keyPool =
        hint?.keyCount !== undefined
            ? parsed.filter((p) => p.chart.keyCount === hint.keyCount)
            : parsed;
    const pool = keyPool.length > 0 ? keyPool : parsed;
    if (pool.length === 1) return pool[0];

    const clues = hint?.diffName ? extractHintClues(hint.diffName) : null;
    if (clues && clues.norm) {
        const decorated = pool.map((item) => ({
            item,
            cand: smDiffCandidates(item),
        }));

        // 1. Exact full diff name match (including canonical StepMania aliases)
        const fullMatches = decorated
            .filter((d) => d.cand.full.includes(clues.norm))
            .map((d) => d.item);
        if (fullMatches.length > 0) {
            return pickMatch(fullMatches, chartIndex, clues.extra);
        }

        // 2. Structured canonical slot + meter match
        if (clues.canonSlot !== null && clues.meter !== null) {
            const slotMeterMatches = decorated
                .filter(
                    (d) =>
                        d.cand.canonSlot === clues.canonSlot &&
                        d.item.meter === clues.meter,
                )
                .map((d) => d.item);
            if (slotMeterMatches.length > 0) {
                return pickMatch(slotMeterMatches, chartIndex, clues.extra);
            }
        }

        // 3. Base slot + meter string match
        const baseMatches = decorated
            .filter((d) => d.cand.slotMeters.includes(clues.norm))
            .map((d) => d.item);
        if (baseMatches.length > 0) {
            return pickMatch(baseMatches, chartIndex, clues.extra);
        }

        // 4. Meter match (prevents clicking 15 from opening 16)
        if (clues.meter !== null) {
            const meterMatches = pool.filter((p) => p.meter === clues.meter);
            if (meterMatches.length > 0) {
                return pickMatch(meterMatches, chartIndex, clues.extra);
            }
        }

        // 5. Canonical slot match
        if (clues.canonSlot !== null) {
            const slotMatches = decorated
                .filter((d) => d.cand.canonSlot === clues.canonSlot)
                .map((d) => d.item);
            if (slotMatches.length > 0) {
                return pickMatch(slotMatches, chartIndex, clues.extra);
            }
        }
    }

    return pool.find((p) => p.chartIndex === chartIndex) ?? pool[0];
}

// The chart a library lists at `chartIndex`, for edits that must not touch
// another one. Where the file has a different chart there (Etterna's cache.db
// order), it is the only one with that name; null when none or several have it.
export function findListedSmChart(
    text: string,
    chartIndex: number,
    listed: SmChartMatchHint,
): SmParsedChart | null {
    const found = parseSmChartAt(text, chartIndex, listed);
    if (found.chartIndex === chartIndex) return found;
    const name = normalizeDiffForMatch(listed.diffName ?? "");
    if (name === "") return null;
    const named = parseSmCharts(text).filter(
        (c) =>
            (listed.keyCount === undefined ||
                c.chart.keyCount === listed.keyCount) &&
            smDiffCandidates(c).full.includes(name),
    );
    return named.length === 1 ? named[0] : null;
}

// ---------------------------------------------------------------------------
// In-place .sm / .ssc writers
// ---------------------------------------------------------------------------

function buildSmTimingFromChart(chart: Chart): SmTimingData {
    const valid = chart.timingPoints
        .filter((tp) => Number.isFinite(tp.bpm) && tp.bpm > 0)
        .sort((a, b) => a.time - b.time);
    const reds = valid.length > 0 ? valid : [{ time: 0, bpm: 120, meter: 4 }];

    let originMs = reds[0].time;
    const minNoteMs = chart.notes.length > 0 ? chart.notes[0].time : Infinity;
    let leadBeats = 0;

    // Shift beat 0 backward in whole 4-beat measures if notes precede the first red line
    if (minNoteMs < originMs - 0.5) {
        const measureMs = (60000 / reds[0].bpm) * 4;
        if (measureMs > 0 && Number.isFinite(measureMs)) {
            const extraMeasures = Math.ceil((originMs - minNoteMs) / measureMs);
            originMs -= extraMeasures * measureMs;
            leadBeats = extraMeasures * 4;
        }
    }

    const bpms: SmBeatValue[] = [{ beat: 0, value: reds[0].bpm }];
    let curBeat = leadBeats;
    for (let i = 1; i < reds.length; i++) {
        const dtMs = Math.max(0, reds[i].time - reds[i - 1].time);
        curBeat += (dtMs / 60000) * reds[i - 1].bpm;
        const beat = Math.round(curBeat * 1000) / 1000;
        const last = bpms[bpms.length - 1];
        if (Math.abs(beat - last.beat) < 1e-4) {
            last.value = reds[i].bpm;
        } else {
            bpms.push({ beat, value: reds[i].bpm });
        }
    }

    const offsetSec = Math.round((-originMs / 1000) * 1_000_000) / 1_000_000;
    return {
        ...createEmptySmTiming(Object.is(offsetSec, -0) ? 0 : offsetSec, 120),
        bpms,
    };
}

// Prefers chart.smTiming (exact beat representation). Falls back to rebuilding
// BPMs from chart.timingPoints only if timingPoints were mutated directly
// outside SmTimingPanel on a non-stop chart.
function resolveWritableSmTiming(chart: Chart): SmTimingData {
    if (!chart.smTiming) return buildSmTimingFromChart(chart);
    const smClock = buildSmBeatClock(chart.smTiming, 0);
    if (sameTimingPoints(chart.timingPoints, smClock.timingPoints)) {
        return chart.smTiming;
    }
    const hasBeatEvents =
        chart.smTiming.stops.length > 0 ||
        chart.smTiming.delays.length > 0 ||
        chart.smTiming.warps.length > 0 ||
        hasImplicitSmWarps(chart.smTiming);
    if (hasBeatEvents) {
        return chart.smTiming;
    }
    const rebuilt = buildSmTimingFromChart(chart);
    return {
        ...cloneSmTiming(chart.smTiming),
        offsetSec: rebuilt.offsetSec,
        bpms: rebuilt.bpms,
    };
}

// 6 decimals, like StepMania 5 itself: 3 would round long BPM values and
// drift every later beat
function formatSmBpms(bpms: readonly SmBeatValue[]): string {
    return bpms
        .map((b) => `${b.beat.toFixed(6)}=${b.value.toFixed(6)}`)
        .join(",");
}

function formatSmOffset(offsetSec: number): string {
    const clean = Object.is(offsetSec, -0) ? 0 : offsetSec;
    return clean.toFixed(6).replace(/0+$/, "").replace(/\.$/, ".000");
}

// A beat read from disk is reused only while it still maps to the note time.
// Rows inside a #WARPS range all share one time, so msToBeat alone would
// collapse and shift them; rounded ms would also move rows at high BPM.
function smNoteTick(
    savedBeat: number | undefined,
    ms: number,
    msToBeat: (ms: number) => number,
    beatToMs: (beat: number) => number,
): number {
    if (savedBeat !== undefined) {
        const savedMs = beatToMs(savedBeat);
        // Still where it was read, or read before 0 ms and clamped to 0
        // (positive #OFFSET) and not moved since
        if (
            Math.abs(savedMs - ms) <= SM_SAVED_BEAT_TOLERANCE_MS ||
            (ms <= 0 && savedMs < 0)
        ) {
            return Math.max(0, Math.round(savedBeat * TICKS_PER_BEAT));
        }
    }
    return Math.max(0, Math.round(msToBeat(ms) * TICKS_PER_BEAT));
}

// Head times the .sm / .ssc writers will produce for `chart` (each note
// snapped to its 1/192 row), as a re-read would report them. Lets the save
// read-back compare times exactly instead of skipping the check. Notes moved
// off an occupied row are not modeled: callers skip the check when the
// writer reports any.
export function smExpectedNoteTimes(chart: Chart): number[] {
    const timing = resolveWritableSmTiming(chart);
    const clock = buildSmBeatClock(timing, 0);
    return chart.notes.map((n) => {
        const tick = smNoteTick(n.smBeat, n.time, clock.msToBeat, clock.beatToMs);
        return Math.max(0, Math.round(clock.beatToMs(tick / TICKS_PER_BEAT)));
    });
}

function formatSmMeasures(
    notes: readonly Note[],
    keyCount: number,
    msToBeat: (ms: number) => number,
    beatToMs: (beat: number) => number,
    eol: string,
    report?: SmWriteReport,
): string {
    const toTick = (savedBeat: number | undefined, ms: number): number =>
        smNoteTick(savedBeat, ms, msToBeat, beatToMs);

    const byLane: Note[][] = Array.from({ length: keyCount }, () => []);
    for (const n of notes) {
        if (n.lane >= 0 && n.lane < keyCount) {
            byLane[n.lane].push(n);
        }
    }

    // Map (measureIndex -> Map<tickInMeasure, string[]>)
    const measureRows = new Map<number, Map<number, string[]>>();
    let maxMeasure = 0;

    const setCell = (tick: number, lane: number, ch: string) => {
        const safeTick = Math.max(0, tick);
        const measure = Math.floor(safeTick / TICKS_PER_MEASURE);
        const inMeasure = safeTick - measure * TICKS_PER_MEASURE;
        if (measure > maxMeasure) maxMeasure = measure;

        let map = measureRows.get(measure);
        if (!map) {
            map = new Map();
            measureRows.set(measure, map);
        }
        let row = map.get(inMeasure);
        if (!row) {
            row = new Array<string>(keyCount).fill("0");
            map.set(inMeasure, row);
        }
        row[lane] = ch;
    };

    for (let lane = 0; lane < keyCount; lane++) {
        const laneNotes = byLane[lane]
            .map((n) => ({ n, tick: toTick(n.smBeat, n.time) }))
            // By row: the rounded times of a warp's notes may not be in order
            .sort((a, b) => a.tick - b.tick || a.n.time - b.n.time);
        let prevEndTick = -1;

        for (const { n, tick } of laneNotes) {
            let headTick = tick;
            let moved = false;
            // Two notes on one row of a lane cannot exist in StepMania: the
            // later one goes to the next free row and the caller is told
            if (headTick <= prevEndTick) {
                headTick = prevEndTick + 1;
                moved = true;
            }

            if (n.type === "ln" || n.type === "roll") {
                const rawTailTick = toTick(n.smEndBeat, n.release);
                const tailTick = Math.max(headTick + 1, rawTailTick);
                if (tailTick !== rawTailTick) moved = true;
                if (moved && report) report.movedNotes++;
                setCell(headTick, lane, n.type === "roll" ? "4" : "2");
                setCell(tailTick, lane, "3");
                prevEndTick = tailTick;
            } else {
                if (moved && report) report.movedNotes++;
                if (n.type === "mine") {
                    setCell(headTick, lane, "M");
                } else if (n.type === "lift") {
                    setCell(headTick, lane, "L");
                } else {
                    setCell(headTick, lane, n.fake ? "F" : "1");
                }
                prevEndTick = headTick;
            }
        }
    }

    const emptyRow = "0".repeat(keyCount);
    const outMeasures: string[] = [];

    for (let m = 0; m <= maxMeasure; m++) {
        const ticksMap = measureRows.get(m);
        if (!ticksMap || ticksMap.size === 0) {
            outMeasures.push(
                `${emptyRow}${eol}${emptyRow}${eol}${emptyRow}${eol}${emptyRow}`,
            );
            continue;
        }

        let rowCount: number = 192;
        for (const candidate of STANDARD_MEASURE_ROWS) {
            const stride = TICKS_PER_MEASURE / candidate;
            let fits = true;
            for (const tick of ticksMap.keys()) {
                if (tick % stride !== 0) {
                    fits = false;
                    break;
                }
            }
            if (fits) {
                rowCount = candidate;
                break;
            }
        }

        const stride = TICKS_PER_MEASURE / rowCount;
        const lines: string[] = [];
        for (let r = 0; r < rowCount; r++) {
            const row = ticksMap.get(r * stride);
            lines.push(row ? row.join("") : emptyRow);
        }
        outMeasures.push(lines.join(eol));
    }

    return outMeasures.join(`${eol},${eol}`);
}

function formatSmNotesBlock(
    stepType: string,
    description: string,
    difficultySlot: string,
    meter: number,
    radar: string,
    measuresText: string,
    eol: string,
): string {
    return [
        "#NOTES:",
        `     ${escapeSmValue(stepType)}:`,
        `     ${escapeSmValue(description)}:`,
        `     ${escapeSmValue(difficultySlot)}:`,
        `     ${Math.max(1, Math.round(meter) || 1)}:`,
        `     ${radar || "0,0,0,0,0"}:`,
        measuresText,
        ";",
    ].join(eol);
}

interface RangeEdit {
    start: number;
    end: number;
    replacement: string;
}

interface SmChartIdentity {
    stepType: string;
    description: string;
    difficultySlot: string;
}

function normId(s: string): string {
    return s.trim().toLowerCase();
}

// Picks the block to patch. The disk text may differ from the one the chart
// was read from (forced overwrite after an external edit, a restored
// backup), so the stored index alone could point at a sibling difficulty.
// The block at that index is used only while its step type, slot and
// description still match; otherwise the one block that does is used, and
// anything ambiguous refuses to write.
function pickSmTargetBlock<T extends { idx: number; identity: SmChartIdentity }>(
    blocks: readonly T[],
    targetIndex: number,
    expected: SmChartIdentity | undefined,
): T | undefined {
    const atIndex = blocks.find((b) => b.idx === targetIndex);
    if (!expected) return atIndex;
    const weak = (b: T) =>
        normId(b.identity.stepType) === normId(expected.stepType) &&
        normId(b.identity.difficultySlot) === normId(expected.difficultySlot);
    const full = (b: T) =>
        weak(b) &&
        normId(b.identity.description) === normId(expected.description);

    const fullMatches = blocks.filter(full);
    if (atIndex && full(atIndex)) return atIndex;
    if (fullMatches.length === 1) return fullMatches[0];
    if (fullMatches.length > 1) return undefined;
    // Description written differently (escapes): fall back to step type + slot
    const weakMatches = blocks.filter(weak);
    if (atIndex && weak(atIndex)) return atIndex;
    if (weakMatches.length === 1) return weakMatches[0];
    return undefined;
}

interface ScopeTagPatcher {
    hasTag: (name: string) => boolean;
    getTagValue: (name: string) => string | undefined;
    // `isEquivalent` gets the tag's current value on disk: when it already
    // means the same thing, the original text is kept byte for byte
    setTag: (
        name: string,
        rawValue: string,
        omitIfEmpty?: boolean,
        isEquivalent?: (existingValue: string) => boolean,
    ) => void;
    removeTag: (name: string) => void;
    flush: () => void;
}

function createScopePatcher(
    baseText: string,
    scopeSpans: readonly SmTagSpan[],
    insertPos: number,
    eol: string,
    edits: RangeEdit[],
): ScopeTagPatcher {
    const inserts: string[] = [];

    const hasTag = (name: string) => scopeSpans.some((sp) => sp.name === name);
    const getTagValue = (name: string) =>
        scopeSpans.find((sp) => sp.name === name)?.value;

    const setTag = (
        name: string,
        rawValue: string,
        omitIfEmpty = false,
        isEquivalent?: (existingValue: string) => boolean,
    ) => {
        const existing = scopeSpans.find((sp) => sp.name === name);
        const formatted = `#${name}:${rawValue};`;
        if (existing) {
            if (isEquivalent?.(existing.value)) {
                if (existing.unterminated) {
                    edits.push({
                        start: existing.end,
                        end: existing.end,
                        replacement: ";",
                    });
                }
                return;
            }
            if (baseText.slice(existing.start, existing.end) !== formatted) {
                edits.push({
                    start: existing.start,
                    end: existing.end,
                    replacement: formatted,
                });
            }
        } else if (!omitIfEmpty || rawValue !== "") {
            inserts.push(formatted);
        }
    };

    const removeTag = (name: string) => {
        for (const sp of scopeSpans) {
            if (sp.name !== name) continue;
            let end = sp.end;
            if (baseText[end] === "\r" && baseText[end + 1] === "\n") {
                end += 2;
            } else if (baseText[end] === "\n") {
                end += 1;
            }
            edits.push({ start: sp.start, end, replacement: "" });
        }
    };

    const flush = () => {
        if (inserts.length > 0) {
            edits.push({
                start: insertPos,
                end: insertPos,
                replacement: inserts.join(eol) + eol,
            });
        }
    };

    return { hasTag, getTagValue, setTag, removeTag, flush };
}

// #TITLE, #SUBTITLE and the *TRANSLIT tags. A tag whose value did not change
// keeps its original text; empty optional tags are not added.
function patchSmTitleTags(
    patcher: ScopeTagPatcher,
    chart: Chart,
    legacy: { initialTitle?: string; hasSubtitle?: boolean } | undefined,
): void {
    const m = chart.metadata;
    const same = (value: string) => (existing: string) =>
        existing.trim() === value;

    if (m.subtitle === undefined && legacy?.hasSubtitle) {
        // Chart from before metadata.subtitle: its title is "Title Subtitle".
        // Keep the split while the title is unchanged, otherwise the merged
        // title replaces #TITLE and #SUBTITLE is cleared.
        if (m.title !== legacy.initialTitle) {
            patcher.setTag("TITLE", escapeSmValue(m.title));
            if (patcher.hasTag("SUBTITLE")) patcher.setTag("SUBTITLE", "");
        }
    } else {
        patcher.setTag("TITLE", escapeSmValue(m.title), false, same(m.title));
    }

    const optional: [string, string | undefined][] = [
        ["SUBTITLE", m.subtitle],
        ["TITLETRANSLIT", m.titleTranslit],
        ["SUBTITLETRANSLIT", m.subtitleTranslit],
        ["ARTISTTRANSLIT", m.artistTranslit],
    ];
    for (const [tag, value] of optional) {
        if (value === undefined) continue;
        patcher.setTag(tag, escapeSmValue(value), true, same(value));
    }
}

// Header lines of the optional title tags for files written from scratch
function smOptionalTitleLines(m: Chart["metadata"]): string[] {
    const out: string[] = [];
    const add = (tag: string, value: string | undefined) => {
        if (value) out.push(`#${tag}:${escapeSmValue(value)};`);
    };
    add("SUBTITLE", m.subtitle);
    add("TITLETRANSLIT", m.titleTranslit);
    add("SUBTITLETRANSLIT", m.subtitleTranslit);
    add("ARTISTTRANSLIT", m.artistTranslit);
    return out;
}

// #SAMPLESTART and #SAMPLELENGTH of the song header. A tag that still means
// the same keeps its text, also one the reader takes as "not set" (-1).
function patchSmPreviewTags(patcher: ScopeTagPatcher, chart: Chart): void {
    const patch = (
        tag: string,
        valueMs: number | undefined,
        read: (value: string) => number | undefined,
    ) => {
        if (valueMs !== undefined) {
            patcher.setTag(
                tag,
                formatSmSeconds(valueMs),
                false,
                (existing) => read(existing) === valueMs,
            );
            return;
        }
        const existing = patcher.getTagValue(tag);
        if (existing !== undefined && read(existing) !== undefined) {
            patcher.removeTag(tag);
        }
    };
    patch("SAMPLESTART", chart.previewTimeMs, parseSmSampleStart);
    patch("SAMPLELENGTH", chart.previewLengthMs, parseSmSampleLength);
}

function formatSmSeconds(ms: number): string {
    return (ms / 1000).toFixed(3);
}

// The same tags for files written from scratch
function smPreviewLines(chart: Chart): string[] {
    return [
        ...(chart.previewTimeMs !== undefined
            ? [`#SAMPLESTART:${formatSmSeconds(chart.previewTimeMs)};`]
            : []),
        ...(chart.previewLengthMs !== undefined
            ? [`#SAMPLELENGTH:${formatSmSeconds(chart.previewLengthMs)};`]
            : []),
    ];
}

// Timing values parsed back from disk equal the in-memory ones exactly when
// untouched; the epsilon only absorbs float noise
const SM_TIMING_EPS = 1e-9;

function near(a: number, b: number): boolean {
    return Math.abs(a - b) <= SM_TIMING_EPS;
}

function sameList<T>(
    a: readonly T[],
    b: readonly T[],
    same: (x: T, y: T) => boolean,
): boolean {
    return a.length === b.length && a.every((x, i) => same(x, b[i]));
}

function sameBeatValues(existing: string, items: readonly SmBeatValue[]): boolean {
    return sameBeatLists(parseSmBeatValueList(existing), items);
}

function sameBeatLists(
    a: readonly SmBeatValue[],
    b: readonly SmBeatValue[],
): boolean {
    return sameList(
        a,
        b,
        (x, y) => near(x.beat, y.beat) && near(x.value, y.value),
    );
}

// Rewrites a timing tag only when its meaning changed: an untouched tag keeps
// its original text (precision, spacing, comments), so saving never drifts
// timing. Changed tags are written with 6 decimals.
function applySmTimingToPatcher(
    patcher: ScopeTagPatcher,
    timing: SmTimingData,
    includeSscTags: boolean,
    // Song timing around a chart-local scope: a list the chart leaves empty but
    // the song has is written as an empty tag, so no reader inherits it
    songTiming?: SmTimingData,
): void {
    const omitIfEmpty = (key: (typeof SSC_TIMING_LIST_TAGS)[number][1]) =>
        !songTiming || songTiming[key].length === 0;
    // #BPMS and #STOPS as the reader of this format takes them: the negative
    // values of an untouched .ssc tag are ignored, not a change to write
    const sameClockValues = (v: string, items: readonly SmBeatValue[]) =>
        sameBeatLists(
            includeSscTags
                ? dropNegativeValues(parseSmBeatValueList(v))
                : parseSmBeatValueList(v),
            items,
        );

    patcher.setTag("OFFSET", formatSmOffset(timing.offsetSec), false, (v) => {
        const raw = v.trim();
        return raw !== "" && near(Number(raw), timing.offsetSec);
    });
    patcher.setTag("BPMS", formatSmBpms(timing.bpms), false, (v) =>
        sameClockValues(v, timing.bpms),
    );
    // Only written when Hiro set it (e.g. after a snap BPM segment); an
    // untouched file keeps whatever it had
    if (timing.displayBpm !== undefined) {
        const display = cleanDisplayBpm(timing.displayBpm);
        patcher.setTag(
            "DISPLAYBPM",
            display,
            true,
            (v) => v.trim() === display,
        );
    }
    // Old files may still say #FREEZES: keep it when it is the only stops tag
    // and nothing changed
    const freezesValue = patcher.hasTag("STOPS")
        ? undefined
        : patcher.getTagValue("FREEZES");
    const keepFreezes =
        freezesValue !== undefined &&
        sameClockValues(freezesValue, timing.stops);
    if (!keepFreezes) {
        patcher.setTag(
            "STOPS",
            formatSmBeatValueList(timing.stops),
            omitIfEmpty("stops"),
            (v) => sameClockValues(v, timing.stops),
        );
        if (patcher.hasTag("FREEZES")) {
            patcher.removeTag("FREEZES");
        }
    }
    patcher.setTag(
        "DELAYS",
        formatSmBeatValueList(timing.delays),
        omitIfEmpty("delays"),
        (v) => sameBeatValues(v, timing.delays),
    );
    patcher.setTag(
        "TIMESIGNATURES",
        formatSmTimeSignatures(timing.timeSignatures),
        omitIfEmpty("timeSignatures"),
        (v) =>
            sameList(
                parseSmTimeSignatures(v),
                timing.timeSignatures,
                (x, y) =>
                    near(x.beat, y.beat) &&
                    x.numerator === y.numerator &&
                    x.denominator === y.denominator,
            ),
    );

    if (includeSscTags) {
        patcher.setTag(
            "WARPS",
            formatSmBeatValueList(timing.warps),
            omitIfEmpty("warps"),
            (v) => sameBeatValues(v, timing.warps),
        );
        patcher.setTag(
            "SCROLLS",
            formatSmBeatValueList(timing.scrolls),
            omitIfEmpty("scrolls"),
            (v) => sameBeatValues(v, timing.scrolls),
        );
        patcher.setTag(
            "SPEEDS",
            formatSmSpeeds(timing.speeds),
            omitIfEmpty("speeds"),
            (v) =>
                sameList(
                    parseSmSpeeds(v),
                    timing.speeds,
                    (x, y) =>
                        near(x.beat, y.beat) &&
                        near(x.ratio, y.ratio) &&
                        near(x.duration, y.duration) &&
                        x.unit === y.unit,
                ),
        );
        patcher.setTag(
            "FAKES",
            formatSmBeatValueList(timing.fakes),
            omitIfEmpty("fakes"),
            (v) => sameBeatValues(v, timing.fakes),
        );
        patcher.setTag(
            "TICKCOUNTS",
            formatSmBeatValueList(timing.tickcounts, 0),
            omitIfEmpty("tickcounts"),
            (v) => sameBeatValues(v, timing.tickcounts),
        );
        patcher.setTag(
            "COMBOS",
            formatSmCombos(timing.combos),
            omitIfEmpty("combos"),
            (v) =>
                sameList(
                    parseSmCombos(v),
                    timing.combos,
                    (x, y) =>
                        near(x.beat, y.beat) &&
                        x.hit === y.hit &&
                        x.miss === y.miss,
                ),
        );
    }
}

const SSC_SPLIT_TIMING_TAGS = [
    "OFFSET",
    "BPMS",
    "STOPS",
    "FREEZES",
    "DELAYS",
    "WARPS",
    "SCROLLS",
    "SPEEDS",
    "FAKES",
    "TICKCOUNTS",
    "COMBOS",
    "TIMESIGNATURES",
] as const;

// The timing tags that hold a list a chart may leave empty
const SSC_TIMING_LIST_TAGS = [
    ["STOPS", "stops"],
    ["DELAYS", "delays"],
    ["WARPS", "warps"],
    ["SCROLLS", "scrolls"],
    ["SPEEDS", "speeds"],
    ["FAKES", "fakes"],
    ["TICKCOUNTS", "tickcounts"],
    ["COMBOS", "combos"],
    ["TIMESIGNATURES", "timeSignatures"],
] as const;

function applyRangeEdits(baseText: string, edits: RangeEdit[]): string {
    edits.sort((a, b) => b.start - a.start || b.end - a.end);
    let out = baseText;
    for (const edit of edits) {
        out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
    }
    return out;
}

// Serializes a Hiro Chart back to StepMania .sm format.
// When updating an existing .sm file, patches ONLY the edited #NOTES block and
// changed header/timing tags, leaving sibling difficulties and unknown tags untouched.
export function writeSm(
    chart: Chart,
    baseTextOverride?: string,
    report?: SmWriteReport,
): string {
    const smOrig = chart.original?.format === "sm" ? chart.original : undefined;
    const baseText = baseTextOverride ?? smOrig?.rawText;

    const eol = baseText && baseText.includes("\r\n") ? "\r\n" : "\n";
    const stepType =
        smOrig?.stepType ||
        DEFAULT_STEPTYPE_BY_KEYS[chart.keyCount] ||
        "dance-single";
    const description = smOrig?.description ?? "";
    const difficultySlot =
        smOrig?.difficultySlot || chart.metadata.diffName || "Challenge";
    const meter = smOrig?.meter ?? 1;
    const radar = smOrig?.radar || "0,0,0,0,0";

    const writeTiming = resolveWritableSmTiming(chart);
    const clock = buildSmBeatClock(writeTiming, 0);
    const measures = formatSmMeasures(
        chart.notes,
        chart.keyCount,
        clock.msToBeat,
        clock.beatToMs,
        eol,
        report,
    );
    const notesBlock = formatSmNotesBlock(
        stepType,
        description,
        difficultySlot,
        meter,
        radar,
        measures,
        eol,
    );

    if (!baseText) {
        const lines = [
            `#TITLE:${escapeSmValue(chart.metadata.title)};`,
            ...smOptionalTitleLines(chart.metadata),
            `#ARTIST:${escapeSmValue(chart.metadata.artist)};`,
            `#CREDIT:${escapeSmValue(chart.metadata.mapper)};`,
            `#MUSIC:${escapeSmValue(chart.audioFile)};`,
            ...(chart.backgroundFile
                ? [`#BACKGROUND:${escapeSmValue(chart.backgroundFile)};`]
                : []),
            ...smPreviewLines(chart),
            `#OFFSET:${formatSmOffset(writeTiming.offsetSec)};`,
            `#BPMS:${formatSmBpms(writeTiming.bpms)};`,
            ...formatSmDisplayBpmLines(writeTiming),
            ...(writeTiming.stops.length > 0
                ? [`#STOPS:${formatSmBeatValueList(writeTiming.stops)};`]
                : []),
            ...(writeTiming.timeSignatures.length > 0
                ? [
                      `#TIMESIGNATURES:${formatSmTimeSignatures(writeTiming.timeSignatures)};`,
                  ]
                : []),
            notesBlock,
            "",
        ];
        return lines.join(eol);
    }

    const spans = findSmTagSpans(baseText);
    const targetIndex = smOrig?.chartIndex ?? 0;
    const notesSpans: {
        span: SmTagSpan;
        idx: number;
        identity: SmChartIdentity;
    }[] = [];
    let nextIdx = 0;
    for (const sp of spans) {
        if (sp.name === "NOTES" || sp.name === "NOTES2") {
            const idx = nextIdx++;
            const parts = sp.value.split(":");
            if (parts.length >= 6) {
                notesSpans.push({
                    span: sp,
                    idx,
                    identity: {
                        stepType: parts[0],
                        description: parts[1],
                        difficultySlot: parts[2],
                    },
                });
            }
        }
    }

    const targetNoteEntry = pickSmTargetBlock(
        notesSpans,
        targetIndex,
        smOrig
            ? {
                  stepType: smOrig.stepType,
                  description: smOrig.description,
                  difficultySlot: smOrig.difficultySlot,
              }
            : undefined,
    );
    if (!targetNoteEntry) {
        throw new Error(
            `The difficulty being saved (#${targetIndex + 1}) could not be found in the .sm file anymore. Nothing was saved.`,
        );
    }

    const edits: RangeEdit[] = [
        {
            start: targetNoteEntry.span.start,
            end: targetNoteEntry.span.end,
            replacement: notesBlock,
        },
    ];

    const firstNotesStart = notesSpans[0].span.start;
    const headerSpans = spans.filter((sp) => sp.start < firstNotesStart);
    const headerPatcher = createScopePatcher(
        baseText,
        headerSpans,
        firstNotesStart,
        eol,
        edits,
    );

    patchSmTitleTags(headerPatcher, chart, smOrig);

    headerPatcher.setTag("ARTIST", escapeSmValue(chart.metadata.artist));
    headerPatcher.setTag("CREDIT", escapeSmValue(chart.metadata.mapper), true);
    headerPatcher.setTag("MUSIC", escapeSmValue(chart.audioFile));
    headerPatcher.setTag(
        "BACKGROUND",
        escapeSmValue(chart.backgroundFile?.trim() ?? ""),
        true,
    );
    patchSmPreviewTags(headerPatcher, chart);

    applySmTimingToPatcher(headerPatcher, writeTiming, false);
    headerPatcher.flush();

    return applyRangeEdits(baseText, edits);
}

// #DISPLAYBPM uses ":" as its range separator ("120:180"), so it is not
// escaped like other values; only line breaks and ";" are removed
function cleanDisplayBpm(value: string): string {
    return singleLine(value).replace(/;/g, "").trim();
}

function formatSmDisplayBpmLines(timing: SmTimingData): string[] {
    const display =
        timing.displayBpm !== undefined ? cleanDisplayBpm(timing.displayBpm) : "";
    return display !== "" ? [`#DISPLAYBPM:${display};`] : [];
}

// With `songTiming` (the header around a chart-local block), a list only the
// song has is written as an empty tag, so no reader inherits it.
function formatSscTimingLines(
    timing: SmTimingData,
    songTiming?: SmTimingData,
): string[] {
    const writes = (key: (typeof SSC_TIMING_LIST_TAGS)[number][1]) =>
        timing[key].length > 0 || (songTiming?.[key].length ?? 0) > 0;
    const lines: string[] = [
        `#OFFSET:${formatSmOffset(timing.offsetSec)};`,
        `#BPMS:${formatSmBpms(timing.bpms)};`,
        ...formatSmDisplayBpmLines(timing),
    ];
    if (writes("stops")) {
        lines.push(`#STOPS:${formatSmBeatValueList(timing.stops)};`);
    }
    if (writes("delays")) {
        lines.push(`#DELAYS:${formatSmBeatValueList(timing.delays)};`);
    }
    if (writes("warps")) {
        lines.push(`#WARPS:${formatSmBeatValueList(timing.warps)};`);
    }
    if (writes("scrolls")) {
        lines.push(`#SCROLLS:${formatSmBeatValueList(timing.scrolls)};`);
    }
    if (writes("speeds")) {
        lines.push(`#SPEEDS:${formatSmSpeeds(timing.speeds)};`);
    }
    if (writes("fakes")) {
        lines.push(`#FAKES:${formatSmBeatValueList(timing.fakes)};`);
    }
    if (writes("tickcounts")) {
        lines.push(
            `#TICKCOUNTS:${formatSmBeatValueList(timing.tickcounts, 0)};`,
        );
    }
    if (writes("combos")) {
        lines.push(`#COMBOS:${formatSmCombos(timing.combos)};`);
    }
    if (writes("timeSignatures")) {
        lines.push(
            `#TIMESIGNATURES:${formatSmTimeSignatures(timing.timeSignatures)};`,
        );
    }
    return lines;
}

// Serializes a Hiro Chart back to StepMania 5 / Etterna .ssc format.
// When updating an existing .ssc file, patches ONLY the edited #NOTEDATA block
// (respecting song timing vs. chart split-timing) and changed header tags,
// preserving #BGCHANGES, #FGCHANGES, #ATTACKS, #LABELS, comments, and sibling charts.
export function writeSsc(
    chart: Chart,
    baseTextOverride?: string,
    report?: SmWriteReport,
): string {
    const sscOrig =
        chart.original?.format === "ssc" ? chart.original : undefined;
    const baseText = baseTextOverride ?? sscOrig?.rawText;

    const eol = baseText && baseText.includes("\r\n") ? "\r\n" : "\n";
    const stepType =
        sscOrig?.stepType ||
        DEFAULT_STEPTYPE_BY_KEYS[chart.keyCount] ||
        "dance-single";
    const description = sscOrig?.description ?? "";
    const difficultySlot =
        sscOrig?.difficultySlot || chart.metadata.diffName || "Challenge";
    const meter = sscOrig?.meter ?? 1;
    const radar = sscOrig?.radar || "0,0,0,0,0";

    const writeTiming = resolveWritableSmTiming(chart);
    const clock = buildSmBeatClock(writeTiming, 0);
    const measures = formatSmMeasures(
        chart.notes,
        chart.keyCount,
        clock.msToBeat,
        clock.beatToMs,
        eol,
        report,
    );

    if (!baseText) {
        const useSplit = Boolean(writeTiming.splitTiming);
        const timingLines = formatSscTimingLines(writeTiming);
        const lines = [
            "#VERSION:0.83;",
            `#TITLE:${escapeSmValue(chart.metadata.title)};`,
            ...smOptionalTitleLines(chart.metadata),
            `#ARTIST:${escapeSmValue(chart.metadata.artist)};`,
            `#CREDIT:${escapeSmValue(chart.metadata.mapper)};`,
            `#MUSIC:${escapeSmValue(chart.audioFile)};`,
            ...(chart.backgroundFile
                ? [`#BACKGROUND:${escapeSmValue(chart.backgroundFile)};`]
                : []),
            ...smPreviewLines(chart),
            ...(useSplit
                ? ["#OFFSET:0.000;", "#BPMS:0.000=120.000;"]
                : timingLines),
            "",
            "#NOTEDATA:;",
            `#STEPSTYPE:${escapeSmValue(stepType)};`,
            `#DESCRIPTION:${escapeSmValue(description)};`,
            `#DIFFICULTY:${escapeSmValue(difficultySlot)};`,
            `#METER:${Math.max(1, Math.round(meter) || 1)};`,
            `#RADARVALUES:${radar};`,
            ...(useSplit ? timingLines : []),
            "#NOTES:",
            measures,
            ";",
            "",
        ];
        return lines.join(eol);
    }

    const spans = findSmTagSpans(baseText);
    const header = parseSongHeaderFromTags(spans);

    // Group #NOTEDATA blocks using the exact same chartIndex numbering as parseSmCharts
    const notedataIndices: number[] = [];
    for (let i = 0; i < spans.length; i++) {
        if (spans[i].name === "NOTEDATA") notedataIndices.push(i);
    }

    interface SscBlockSpan {
        idx: number;
        blockSpans: SmTagSpan[];
        notesSpan: SmTagSpan;
        identity: SmChartIdentity;
    }

    const blocks: SscBlockSpan[] = [];
    for (let k = 0; k < notedataIndices.length; k++) {
        const startIdx = notedataIndices[k];
        const endIdx =
            k + 1 < notedataIndices.length
                ? notedataIndices[k + 1]
                : spans.length;
        const blockSpans = spans.slice(startIdx + 1, endIdx);
        let notesSpan: SmTagSpan | undefined;
        for (const sp of blockSpans) {
            if (sp.name === "NOTES" || sp.name === "NOTES2") {
                notesSpan = sp;
            }
        }
        if (notesSpan && notesSpan.value.trim() !== "") {
            // Same reading as parseSmCharts (DESCRIPTION, else CHARTNAME)
            const tagValue = (name: string) =>
                blockSpans.find((sp) => sp.name === name)?.value.trim() ?? "";
            blocks.push({
                idx: k,
                blockSpans,
                notesSpan,
                identity: {
                    stepType: tagValue("STEPSTYPE") || "dance-single",
                    description:
                        tagValue("DESCRIPTION") || tagValue("CHARTNAME"),
                    difficultySlot: tagValue("DIFFICULTY"),
                },
            });
        }
    }

    const targetIndex = sscOrig?.chartIndex ?? 0;
    const targetBlock = pickSmTargetBlock(
        blocks,
        targetIndex,
        sscOrig
            ? {
                  stepType: sscOrig.stepType,
                  description: sscOrig.description ?? "",
                  difficultySlot: sscOrig.difficultySlot,
              }
            : undefined,
    );
    if (!targetBlock) {
        throw new Error(
            `The difficulty being saved (#${targetIndex + 1}) could not be found in the .ssc file anymore. Nothing was saved.`,
        );
    }

    const edits: RangeEdit[] = [
        {
            start: targetBlock.notesSpan.start,
            end: targetBlock.notesSpan.end,
            replacement: `#${targetBlock.notesSpan.name}:${eol}${measures}${eol};`,
        },
    ];

    const firstNotedataStart = spans[notedataIndices[0]].start;
    const headerSpans = spans.filter((sp) => sp.start < firstNotedataStart);
    const headerPatcher = createScopePatcher(
        baseText,
        headerSpans,
        firstNotedataStart,
        eol,
        edits,
    );

    const blockMetaSpans = targetBlock.blockSpans.filter(
        (sp) => sp !== targetBlock.notesSpan,
    );
    const blockPatcher = createScopePatcher(
        baseText,
        blockMetaSpans,
        targetBlock.notesSpan.start,
        eol,
        edits,
    );

    patchSmTitleTags(headerPatcher, chart, sscOrig);

    headerPatcher.setTag("ARTIST", escapeSmValue(chart.metadata.artist));
    headerPatcher.setTag("MUSIC", escapeSmValue(chart.audioFile));
    headerPatcher.setTag(
        "BACKGROUND",
        escapeSmValue(chart.backgroundFile?.trim() ?? ""),
        true,
    );
    patchSmPreviewTags(headerPatcher, chart);

    // Keep per-chart #CREDIT isolated so sibling difficulties retain theirs
    if (blockPatcher.hasTag("CREDIT")) {
        blockPatcher.setTag("CREDIT", escapeSmValue(chart.metadata.mapper));
    } else if (chart.metadata.mapper !== header.credit) {
        if (blocks.length <= 1) {
            headerPatcher.setTag(
                "CREDIT",
                escapeSmValue(chart.metadata.mapper),
                true,
            );
        } else {
            blockPatcher.setTag(
                "CREDIT",
                escapeSmValue(chart.metadata.mapper),
                true,
            );
        }
    }

    if (writeTiming.splitTiming) {
        // Chart-local split-timing: update only inside #NOTEDATA, leaving song header intact
        applySmTimingToPatcher(blockPatcher, writeTiming, true, header.timing);
    } else {
        // Song-level timing: update header and strip any stale chart-local overrides
        applySmTimingToPatcher(headerPatcher, writeTiming, true);
        for (const tagName of SSC_SPLIT_TIMING_TAGS) {
            if (blockPatcher.hasTag(tagName)) {
                blockPatcher.removeTag(tagName);
            }
        }
    }

    headerPatcher.flush();
    blockPatcher.flush();

    return applyRangeEdits(baseText, edits);
}

// Converts a raw .sm file text into an equivalent .ssc file text, turning every
// #NOTES block into a #NOTEDATA block while keeping comments and unknown tags.
// Negative BPMs and stops become real #WARPS: .ssc files cannot warp with them.
// The .ssc tags the .sm had are removed: they did nothing there and would start
// to move notes and scroll.
function convertSmTextToSsc(smText: string): string {
    const eol = smText.includes("\r\n") ? "\r\n" : "\n";
    const isIgnoredTag = (sp: SmTagSpan) =>
        SSC_ONLY_TIMING_TAGS.some(([name]) => name === sp.name);
    const allSpans = findSmTagSpans(smText);
    const spans = allSpans.filter((sp) => !isIgnoredTag(sp));
    const edits: RangeEdit[] = [];

    const ignoredPatcher = createScopePatcher(
        smText,
        allSpans.filter(isIgnoredTag),
        0,
        eol,
        edits,
    );
    for (const [name] of SSC_ONLY_TIMING_TAGS) ignoredPatcher.removeTag(name);

    const songTiming = parseSongHeaderFromTags(spans).timing;
    const firstNotes = spans.findIndex(
        (sp) => sp.name === "NOTES" || sp.name === "NOTES2",
    );
    if (hasImplicitSmWarps(songTiming) && firstNotes !== -1) {
        const headerPatcher = createScopePatcher(
            smText,
            spans.slice(0, firstNotes),
            spans[firstNotes].start,
            eol,
            edits,
        );
        applySmTimingToPatcher(
            headerPatcher,
            resolveSmImplicitWarps(songTiming),
            true,
        );
        headerPatcher.flush();
    }

    if (!spans.some((sp) => sp.name === "VERSION")) {
        const bomOffset = smText.startsWith("\uFEFF") ? 1 : 0;
        edits.push({
            start: bomOffset,
            end: bomOffset,
            replacement: `#VERSION:0.83;${eol}`,
        });
    }

    for (const sp of spans) {
        if (sp.name !== "NOTES" && sp.name !== "NOTES2") continue;
        const parts = sp.value.split(":");
        if (parts.length < 6) continue;

        const stepType = parts[0].trim() || "dance-single";
        const description = parts[1].trim();
        const difficultySlot = parts[2].trim() || "Challenge";
        const meterNum = Number(parts[3].trim());
        const meter =
            Number.isFinite(meterNum) && meterNum >= 0
                ? Math.round(meterNum)
                : 1;
        const radar = parts[4].trim() || "0,0,0,0,0";
        const noteData = parts.slice(5).join(":").trim();

        const replacement = [
            "#NOTEDATA:;",
            `#STEPSTYPE:${escapeSmValue(stepType)};`,
            `#DESCRIPTION:${escapeSmValue(description)};`,
            `#DIFFICULTY:${escapeSmValue(difficultySlot)};`,
            `#METER:${meter};`,
            `#RADARVALUES:${radar};`,
            "#NOTES:",
            noteData,
            ";",
        ].join(eol);

        edits.push({ start: sp.start, end: sp.end, replacement });
    }

    return applyRangeEdits(smText, edits);
}

export function replaceSmExtensionWithSsc(mapPath: string): string {
    if (/\.sm$/i.test(mapPath)) {
        return mapPath.replace(/\.sm$/i, ".ssc");
    }
    return `${mapPath}.ssc`;
}

// Upgrades an in-memory .sm Chart into .ssc without writing to disk yet.
// Preserves all sibling charts and header tags from the original .sm.
export function convertSmChartToSsc(chart: Chart): Chart {
    if (chart.original?.format === "ssc") return chart;
    const smOrig = chart.original?.format === "sm" ? chart.original : undefined;
    const sscBaseText = smOrig?.rawText
        ? convertSmTextToSsc(smOrig.rawText)
        : undefined;

    const baseTiming = chart.smTiming
        ? cloneSmTiming(resolveSmImplicitWarps(chart.smTiming))
        : buildSmTimingFromChart(chart);
    const smTiming: SmTimingData = {
        ...baseTiming,
        splitTiming: Boolean(baseTiming.splitTiming),
    };

    const original: OriginalData = {
        format: "ssc",
        ...(sscBaseText ? { rawText: sscBaseText } : {}),
        chartIndex: smOrig?.chartIndex ?? 0,
        stepType: smOrig?.stepType || defaultSmStepTypeForKeys(chart.keyCount),
        description: smOrig?.description ?? "",
        difficultySlot:
            smOrig?.difficultySlot || chart.metadata.diffName || "Challenge",
        meter: smOrig?.meter ?? 1,
        radar: smOrig?.radar || "0,0,0,0,0",
        ...(smOrig?.hasSubtitle
            ? {
                  initialTitle: smOrig.initialTitle,
                  hasSubtitle: true,
              }
            : {}),
        hasSplitTiming: false,
    };

    return {
        ...chart,
        original,
        smTiming,
    };
}

const AUTO_SM_SLOTS = [
    "Beginner",
    "Easy",
    "Medium",
    "Hard",
    "Challenge",
    "Edit",
] as const;

function resolveExportSmMeta(
    chart: Chart,
    index: number,
    totalCount: number,
): {
    stepType: string;
    description: string;
    difficultySlot: string;
    meter: number;
    radar: string;
} {
    const orig =
        chart.original?.format === "sm" || chart.original?.format === "ssc"
            ? chart.original
            : undefined;
    if (orig) {
        return {
            stepType: orig.stepType || defaultSmStepTypeForKeys(chart.keyCount),
            description: orig.description ?? "",
            difficultySlot: orig.difficultySlot || "Challenge",
            meter: Math.max(1, Math.round(orig.meter) || 1),
            radar: orig.radar || "0,0,0,0,0",
        };
    }

    const slot =
        totalCount <= 1
            ? "Challenge"
            : AUTO_SM_SLOTS[Math.min(index, AUTO_SM_SLOTS.length - 1)];
    return {
        stepType: defaultSmStepTypeForKeys(chart.keyCount),
        description: chart.metadata.diffName.trim(),
        difficultySlot: slot,
        meter: Math.max(1, index + 1),
        radar: "0,0,0,0,0",
    };
}

// #BGCHANGES for the chart's background video, starting at the beat of its
// offset (read back by parseSmBgVideo). A name with "," or "=" cannot be
// written in that list, and is left out.
function smVideoLines(
    chart: Chart,
    msToBeat: (ms: number) => number,
): string[] {
    const file = chart.videoFile?.trim();
    if (!file || /[,=]/.test(file)) return [];
    const beat = msToBeat(chart.videoOffsetMs ?? 0);
    if (!Number.isFinite(beat)) return [];
    return [
        `#BGCHANGES:${beat.toFixed(3)}=${escapeSmValue(file)}=1.000=0=0=1;`,
    ];
}

// Exports one or more Hiro Charts into a single standalone StepMania .sm file.
export function exportSmCharts(charts: readonly Chart[]): string {
    if (charts.length === 0) {
        throw new Error("At least one chart is required to export a .sm file.");
    }
    const eol = "\n";
    const first = charts[0];
    const headerTiming = resolveWritableSmTiming(first);
    const headerClock = buildSmBeatClock(headerTiming, 0);

    const lines: string[] = [
        `#TITLE:${escapeSmValue(first.metadata.title)};`,
        ...smOptionalTitleLines(first.metadata),
        `#ARTIST:${escapeSmValue(first.metadata.artist)};`,
        `#CREDIT:${escapeSmValue(first.metadata.mapper)};`,
        `#MUSIC:${escapeSmValue(first.audioFile)};`,
        ...(first.backgroundFile
            ? [`#BACKGROUND:${escapeSmValue(first.backgroundFile)};`]
            : []),
        ...smVideoLines(first, headerClock.msToBeat),
        ...smPreviewLines(first),
        `#OFFSET:${formatSmOffset(headerTiming.offsetSec)};`,
        `#BPMS:${formatSmBpms(headerTiming.bpms)};`,
        ...formatSmDisplayBpmLines(headerTiming),
        ...(headerTiming.stops.length > 0
            ? [`#STOPS:${formatSmBeatValueList(headerTiming.stops)};`]
            : []),
        ...(headerTiming.delays.length > 0
            ? [`#DELAYS:${formatSmBeatValueList(headerTiming.delays)};`]
            : []),
        ...(headerTiming.timeSignatures.length > 0
            ? [
                  `#TIMESIGNATURES:${formatSmTimeSignatures(headerTiming.timeSignatures)};`,
              ]
            : []),
        "",
    ];

    charts.forEach((chart, idx) => {
        const meta = resolveExportSmMeta(chart, idx, charts.length);
        const measures = formatSmMeasures(
            chart.notes,
            chart.keyCount,
            headerClock.msToBeat,
            headerClock.beatToMs,
            eol,
        );
        lines.push(
            formatSmNotesBlock(
                meta.stepType,
                meta.description,
                meta.difficultySlot,
                meta.meter,
                meta.radar,
                measures,
                eol,
            ),
            "",
        );
    });

    return lines.join(eol);
}

// Exports one or more Hiro Charts into a single standalone .ssc file,
// emitting chart-local split-timing whenever a difficulty differs from song timing.
export function exportSscCharts(charts: readonly Chart[]): string {
    if (charts.length === 0) {
        throw new Error(
            "At least one chart is required to export a .ssc file.",
        );
    }
    const eol = "\n";
    const first = charts[0];
    const headerTiming = resolveSmImplicitWarps(resolveWritableSmTiming(first));
    const headerTimingLines = formatSscTimingLines(headerTiming);
    const headerTimingSig = headerTimingLines.join("\n");

    const lines: string[] = [
        "#VERSION:0.83;",
        `#TITLE:${escapeSmValue(first.metadata.title)};`,
        ...smOptionalTitleLines(first.metadata),
        `#ARTIST:${escapeSmValue(first.metadata.artist)};`,
        `#CREDIT:${escapeSmValue(first.metadata.mapper)};`,
        `#MUSIC:${escapeSmValue(first.audioFile)};`,
        ...(first.backgroundFile
            ? [`#BACKGROUND:${escapeSmValue(first.backgroundFile)};`]
            : []),
        ...smVideoLines(first, buildSmBeatClock(headerTiming, 0).msToBeat),
        ...smPreviewLines(first),
        ...headerTimingLines,
        "",
    ];

    charts.forEach((chart, idx) => {
        const meta = resolveExportSmMeta(chart, idx, charts.length);
        const chartTiming = resolveSmImplicitWarps(
            resolveWritableSmTiming(chart),
        );
        const chartTimingLines = formatSscTimingLines(
            chartTiming,
            headerTiming,
        );
        const needsSplit =
            Boolean(chartTiming.splitTiming) ||
            chartTimingLines.join("\n") !== headerTimingSig;
        const clock = buildSmBeatClock(
            needsSplit ? chartTiming : headerTiming,
            0,
        );
        const measures = formatSmMeasures(
            chart.notes,
            chart.keyCount,
            clock.msToBeat,
            clock.beatToMs,
            eol,
        );

        lines.push(
            "#NOTEDATA:;",
            `#STEPSTYPE:${escapeSmValue(meta.stepType)};`,
            `#DESCRIPTION:${escapeSmValue(meta.description)};`,
            `#DIFFICULTY:${escapeSmValue(meta.difficultySlot)};`,
            `#METER:${meta.meter};`,
            `#RADARVALUES:${meta.radar};`,
            ...(chart.metadata.mapper &&
            chart.metadata.mapper !== first.metadata.mapper
                ? [`#CREDIT:${escapeSmValue(chart.metadata.mapper)};`]
                : []),
            ...(needsSplit ? chartTimingLines : []),
            "#NOTES:",
            measures,
            ";",
            "",
        );
    });

    return lines.join(eol);
}

export interface AppendedSmDifficulty {
    text: string;
    chartIndex: number;
    parsed: SmParsedChart;
}

function appendBlockToSmText(
    baseText: string,
    block: string,
    eol: string,
): string {
    const trimmedRight = baseText.replace(/[\r\n]+$/, "");
    if (!trimmedRight) return `${block}${eol}`;
    return `${trimmedRight}${eol}${eol}${block}${eol}`;
}

function formatSscSplitTimingLines(
    chartTiming: SmTimingData,
    headerTiming: SmTimingData,
): string[] {
    const lines: string[] = [
        `#OFFSET:${formatSmOffset(chartTiming.offsetSec)};`,
        `#BPMS:${formatSmBpms(chartTiming.bpms)};`,
    ];

    const addTagIfNeeded = (
        name: string,
        chartVal: string,
        headerVal: string,
    ) => {
        if (chartVal !== "" || headerVal !== "") {
            lines.push(`#${name}:${chartVal};`);
        }
    };

    addTagIfNeeded(
        "STOPS",
        formatSmBeatValueList(chartTiming.stops),
        formatSmBeatValueList(headerTiming.stops),
    );
    addTagIfNeeded(
        "DELAYS",
        formatSmBeatValueList(chartTiming.delays),
        formatSmBeatValueList(headerTiming.delays),
    );
    addTagIfNeeded(
        "WARPS",
        formatSmBeatValueList(chartTiming.warps),
        formatSmBeatValueList(headerTiming.warps),
    );
    addTagIfNeeded(
        "SCROLLS",
        formatSmBeatValueList(chartTiming.scrolls),
        formatSmBeatValueList(headerTiming.scrolls),
    );
    addTagIfNeeded(
        "SPEEDS",
        formatSmSpeeds(chartTiming.speeds),
        formatSmSpeeds(headerTiming.speeds),
    );
    addTagIfNeeded(
        "FAKES",
        formatSmBeatValueList(chartTiming.fakes),
        formatSmBeatValueList(headerTiming.fakes),
    );
    addTagIfNeeded(
        "TICKCOUNTS",
        formatSmBeatValueList(chartTiming.tickcounts, 0),
        formatSmBeatValueList(headerTiming.tickcounts, 0),
    );
    addTagIfNeeded(
        "COMBOS",
        formatSmCombos(chartTiming.combos),
        formatSmCombos(headerTiming.combos),
    );
    addTagIfNeeded(
        "TIMESIGNATURES",
        formatSmTimeSignatures(chartTiming.timeSignatures),
        formatSmTimeSignatures(headerTiming.timeSignatures),
    );

    return lines;
}

// Appends a new #NOTES block to an existing .sm file without modifying
// any existing difficulties, header tags, or comments.
export function appendSmDifficulty(
    baseText: string,
    newChart: Chart,
): AppendedSmDifficulty {
    const eol = baseText.includes("\r\n") ? "\r\n" : "\n";
    const spans = findSmTagSpans(baseText);
    const header = parseSongHeaderFromTags(spans);
    const songTiming: SmTimingData = {
        ...cloneSmTiming(header.timing),
        ...(header.timing.bpms.length === 0
            ? { bpms: [{ beat: 0, value: 120 }] }
            : {}),
    };

    const smOrig =
        newChart.original?.format === "sm" ||
        newChart.original?.format === "ssc"
            ? newChart.original
            : undefined;
    const stepType =
        smOrig?.stepType || defaultSmStepTypeForKeys(newChart.keyCount);
    const description = smOrig?.description ?? newChart.metadata.diffName;
    const difficultySlot = smOrig?.difficultySlot || "Challenge";
    const meter = Math.max(1, Math.round(smOrig?.meter ?? 1) || 1);
    const radar = smOrig?.radar || "0,0,0,0,0";

    const clock = buildSmBeatClock(songTiming, 0);
    const measures = formatSmMeasures(
        newChart.notes,
        newChart.keyCount,
        clock.msToBeat,
        clock.beatToMs,
        eol,
    );
    const notesBlock = formatSmNotesBlock(
        stepType,
        description,
        difficultySlot,
        meter,
        radar,
        measures,
        eol,
    );

    const text = appendBlockToSmText(baseText, notesBlock, eol);
    const parsedAll = parseSmCharts(text);
    const added = parsedAll[parsedAll.length - 1];
    return {
        text,
        chartIndex: added.chartIndex,
        parsed: added,
    };
}

// Appends a new #NOTEDATA block to an existing .ssc file. Emits chart-local
// split-timing tags only when the new difficulty's timing differs from the song header.
export function appendSscDifficulty(
    baseText: string,
    newChart: Chart,
): AppendedSmDifficulty {
    const eol = baseText.includes("\r\n") ? "\r\n" : "\n";
    const spans = findSmTagSpans(baseText);
    const header = parseSongHeaderFromTags(spans);
    const headerTiming: SmTimingData = {
        ...cloneSmTiming(header.timing),
        ...(header.timing.bpms.length === 0
            ? { bpms: [{ beat: 0, value: 120 }] }
            : {}),
    };

    const sscOrig =
        newChart.original?.format === "ssc" ||
        newChart.original?.format === "sm"
            ? newChart.original
            : undefined;
    const stepType =
        sscOrig?.stepType || defaultSmStepTypeForKeys(newChart.keyCount);
    const description = sscOrig?.description ?? newChart.metadata.diffName;
    const difficultySlot = sscOrig?.difficultySlot || "Challenge";
    const meter = Math.max(1, Math.round(sscOrig?.meter ?? 1) || 1);
    const radar = sscOrig?.radar || "0,0,0,0,0";

    const chartTiming = resolveWritableSmTiming(newChart);
    const headerSig = formatSscTimingLines(headerTiming).join("\n");
    const chartSig = formatSscTimingLines(chartTiming).join("\n");
    const needsSplit =
        Boolean(chartTiming.splitTiming) || chartSig !== headerSig;
    if (needsSplit) assertSscSplitTimingSupported(baseText);

    const effectiveTiming = needsSplit ? chartTiming : headerTiming;
    const clock = buildSmBeatClock(effectiveTiming, 0);
    const measures = formatSmMeasures(
        newChart.notes,
        newChart.keyCount,
        clock.msToBeat,
        clock.beatToMs,
        eol,
    );

    const splitLines = needsSplit
        ? formatSscSplitTimingLines(chartTiming, headerTiming)
        : [];
    const blockLines = [
        "#NOTEDATA:;",
        `#STEPSTYPE:${escapeSmValue(stepType)};`,
        `#DESCRIPTION:${escapeSmValue(description)};`,
        `#DIFFICULTY:${escapeSmValue(difficultySlot)};`,
        `#METER:${meter};`,
        `#RADARVALUES:${radar};`,
        ...(newChart.metadata.mapper &&
        newChart.metadata.mapper !== header.credit
            ? [`#CREDIT:${escapeSmValue(newChart.metadata.mapper)};`]
            : []),
        ...splitLines,
        "#NOTES:",
        measures,
        ";",
    ];

    const text = appendBlockToSmText(baseText, blockLines.join(eol), eol);
    const parsedAll = parseSmCharts(text);
    const added = parsedAll[parsedAll.length - 1];
    return {
        text,
        chartIndex: added.chartIndex,
        parsed: added,
    };
}

// The timing lines without the entries that only state a default, which
// StepMania writes in every .ssc and never in a .sm
function sscTimingSignature(timing: SmTimingData): string {
    const unlessDefault = <T extends { beat: number }>(
        items: readonly T[],
        isDefault: (x: T) => boolean,
    ): T[] =>
        items.length === 1 && items[0].beat === 0 && isDefault(items[0])
            ? []
            : [...items];
    return formatSscTimingLines({
        ...timing,
        scrolls: unlessDefault(timing.scrolls, (x) => x.value === 1),
        speeds: unlessDefault(
            timing.speeds,
            (x) => x.ratio === 1 && x.duration === 0,
        ),
        tickcounts: unlessDefault(timing.tickcounts, (x) => x.value === 4),
        combos: unlessDefault(
            timing.combos,
            (x) => x.hit === 1 && x.miss === 1,
        ),
        timeSignatures: unlessDefault(
            timing.timeSignatures,
            (x) => x.numerator === 4 && x.denominator === 4,
        ),
    }).join("\n");
}

// Rewrites the #METER of chart `chartIndex` (writeSsc leaves it alone)
function setSscMeter(text: string, chartIndex: number, meter: number): string {
    let index = -1;
    const blockSpans = findSmTagSpans(text).filter((sp) => {
        if (sp.name === "NOTEDATA") {
            index++;
            return false;
        }
        return index === chartIndex;
    });
    const edits: RangeEdit[] = [];
    const patcher = createScopePatcher(
        text,
        blockSpans,
        blockSpans[0].start,
        text.includes("\r\n") ? "\r\n" : "\n",
        edits,
    );
    patcher.setTag("METER", String(meter));
    patcher.flush();
    return applyRangeEdits(text, edits);
}

export interface MergedSscChart {
    // The chart ready for writeSsc: its base text and index are the ones of
    // the existing file
    chart: Chart;
    chartIndex: number;
    // False: the file did not have this difficulty and it was added
    updated: boolean;
}

// Puts a chart converted from .sm into a .ssc file that already exists,
// instead of replacing the whole file: updates the chart with the same step
// type, slot and description, or adds it. Next to other charts a different
// timing stays in this chart (split timing), so theirs does not change.
// Throws, with nothing written, when it cannot be done safely.
export function mergeChartIntoSsc(
    existingText: string,
    chart: Chart,
): MergedSscChart {
    const orig = chart.original;
    if (orig?.format !== "ssc") {
        throw new Error("Only a chart converted to .ssc can be merged.");
    }
    const existing =
        countSmFileCharts(existingText) > 0 ? parseSmCharts(existingText) : [];
    const matches = existing.filter(
        (c) =>
            normId(c.stepType) === normId(orig.stepType) &&
            normId(c.difficultySlot) === normId(orig.difficultySlot) &&
            normId(c.description) === normId(orig.description ?? ""),
    );
    if (matches.length > 1) {
        throw new Error(
            `The existing .ssc file has ${matches.length} difficulties that match this one (${orig.difficultySlot}), so Hiro cannot tell which one to update. Nothing was saved.`,
        );
    }
    const target = matches.length === 1 ? matches[0] : undefined;

    const header = parseSongHeaderFromTags(findSmTagSpans(existingText));
    const songTiming: SmTimingData = {
        ...cloneSmTiming(header.timing),
        ...(header.timing.bpms.length === 0
            ? { bpms: [{ beat: 0, value: 120 }] }
            : {}),
    };
    const ownTiming = resolveWritableSmTiming(chart);
    const usesSongTiming =
        !ownTiming.splitTiming &&
        sscTimingSignature(ownTiming) === sscTimingSignature(songTiming);
    const hasOtherCharts = existing.length > matches.length;
    const splitTiming =
        Boolean(ownTiming.splitTiming) || (!usesSongTiming && hasOtherCharts);
    if (splitTiming && !supportsSscSplitTiming(header)) {
        throw new Error(
            "The timing of this difficulty is not the song timing of the existing .ssc file, and that file declares a #VERSION older than 0.70, where StepMania ignores per-chart timing. Nothing was saved.",
        );
    }

    // The preview is the song's: a .sm without one keeps the one of the .ssc
    const previewTimeMs = chart.previewTimeMs ?? header.previewTimeMs;
    const previewLengthMs = chart.previewLengthMs ?? header.previewLengthMs;
    const timed: Chart = {
        ...chart,
        ...(previewTimeMs !== undefined ? { previewTimeMs } : {}),
        ...(previewLengthMs !== undefined ? { previewLengthMs } : {}),
        // Same timing: the header keeps its text
        smTiming: {
            ...(usesSongTiming ? songTiming : cloneSmTiming(ownTiming)),
            splitTiming,
        },
    };
    const appended = target
        ? undefined
        : appendSscDifficulty(existingText, timed);
    const chartIndex = target?.chartIndex ?? appended!.chartIndex;
    const rawText =
        appended?.text ??
        (target!.meter === orig.meter
            ? existingText
            : setSscMeter(existingText, chartIndex, orig.meter));
    const merged: Chart = {
        ...timed,
        original: { ...orig, rawText, chartIndex, hasSplitTiming: splitTiming },
    };
    // Named like the file will be read ("Hard 5 (2)" next to another "Hard 5")
    const written = parseSmCharts(writeSsc(merged)).find(
        (c) => c.chartIndex === chartIndex,
    );
    return {
        chart: written
            ? {
                  ...merged,
                  metadata: {
                      ...merged.metadata,
                      diffName: written.chart.metadata.diffName,
                  },
              }
            : merged,
        chartIndex,
        updated: target !== undefined,
    };
}

// `current` holds edits made while `toSave` was being written as `committed`
// (a first save of a .sm as .ssc): the same edits on top of the new file, so
// they are kept and saved next time.
export function keepEditsOnSsc(
    committed: Chart,
    toSave: Chart,
    current: Chart,
): Chart {
    if (current === toSave || committed.original?.format !== "ssc") {
        return committed;
    }
    // Undo may have gone back to before the conversion
    const edited = convertSmChartToSsc(current);
    if (edited.original?.format !== "ssc") return committed;
    const { rawText, chartIndex, hasSplitTiming } = committed.original;
    const next: Chart = {
        ...edited,
        original: { ...edited.original, rawText, chartIndex, hasSplitTiming },
    };

    // What the file changed and the edits did not
    if (edited.smTiming === toSave.smTiming) {
        next.smTiming = committed.smTiming;
    } else if (
        edited.smTiming &&
        Boolean(edited.smTiming.splitTiming) ===
            Boolean(toSave.smTiming?.splitTiming)
    ) {
        next.smTiming = {
            ...edited.smTiming,
            splitTiming: Boolean(committed.smTiming?.splitTiming),
        };
    }
    if (
        committed.previewTimeMs !== undefined &&
        edited.previewTimeMs === toSave.previewTimeMs
    ) {
        next.previewTimeMs = committed.previewTimeMs;
    }
    if (
        committed.previewLengthMs !== undefined &&
        edited.previewLengthMs === toSave.previewLengthMs
    ) {
        next.previewLengthMs = committed.previewLengthMs;
    }
    if (edited.metadata.diffName === toSave.metadata.diffName) {
        next.metadata = {
            ...edited.metadata,
            diffName: committed.metadata.diffName,
        };
    }
    return next;
}

// Start of the comment lines ("//--- dance-single ---") right above `pos`,
// never reaching back past `floor` (the end of the previous tag)
function chartLeadStart(text: string, pos: number, floor: number): number {
    let start = text.lastIndexOf("\n", pos - 1) + 1;
    if (start < floor || text.slice(start, pos).trim() !== "") return pos;
    while (start > floor) {
        const prevStart = text.lastIndexOf("\n", start - 2) + 1;
        if (prevStart < floor) break;
        if (!text.slice(prevStart, start).trim().startsWith("//")) break;
        start = prevStart;
    }
    return start;
}

// Cuts chart `chartIndex` (numbered like parseSmCharts) out of a .sm / .ssc
// text, together with the comment lines right above it. The header, the other
// charts and their comments stay byte for byte. null: no chart with that index.
export function removeSmChartFromText(
    text: string,
    chartIndex: number,
): string | null {
    const spans = findSmTagSpans(text);
    // Tag that starts each chart (#NOTES in .sm, #NOTEDATA in .ssc) and the
    // end of the tag before it
    const starts: { span: SmTagSpan; floor: number }[] = [];
    let inSsc = false;
    for (let i = 0; i < spans.length; i++) {
        const span = spans[i];
        const isChartStart =
            span.name === "NOTEDATA" ||
            (!inSsc && (span.name === "NOTES" || span.name === "NOTES2"));
        if (span.name === "NOTEDATA") inSsc = true;
        if (isChartStart) {
            starts.push({ span, floor: i > 0 ? spans[i - 1].end : 0 });
        }
    }
    const target = starts[chartIndex];
    if (!target) return null;

    const cutStart = chartLeadStart(text, target.span.start, target.floor);
    let cutEnd: number;
    if (target.span.name === "NOTEDATA") {
        // A .ssc chart owns every tag up to the next chart's comments
        const next = starts[chartIndex + 1];
        cutEnd = next
            ? chartLeadStart(text, next.span.start, next.floor)
            : text.length;
    } else {
        // A .sm chart is its #NOTES tag, plus the rest of its line
        cutEnd = target.span.end;
        while (cutEnd < text.length && /[ \t]/.test(text[cutEnd])) cutEnd++;
        if (text[cutEnd] === "\r") cutEnd++;
        if (text[cutEnd] === "\n") cutEnd++;
    }
    return text.slice(0, cutStart) + text.slice(cutEnd);
}
