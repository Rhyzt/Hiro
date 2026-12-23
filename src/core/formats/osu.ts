import {
    chartFormat,
    isHoldNote,
    type BreakPeriod,
    type Chart,
    type Note,
    type SVPoint,
    type TimingPoint,
} from "../model";
import { singleLine } from "./fileText";

export function splitSections(text: string): Map<string, string[]> {
    const sections = new Map<string, string[]>();
    let current: string | null = null;

    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === "" || line.startsWith("//")) continue;

        if (line.startsWith("[") && line.endsWith("]")) {
            current = line.slice(1, -1);
            sections.set(current, []);
        } else if (current !== null) {
            // keep leading spaces: storyboard commands in [Events] depend on them
            sections.get(current)?.push(rawLine.trimEnd());
        }
    }
    return sections;
}

function parseHitObjects(lines: string[], keyCount: number): Note[] {
    const notes: Note[] = [];
    let nextId = 1;

    for (const line of lines) {
        const parts = line.split(",");
        const x = Number(parts[0]);
        const time = Number(parts[2]);
        const type = Number(parts[3]);
        if (
            !Number.isFinite(x) ||
            !Number.isFinite(time) ||
            !Number.isFinite(type)
        ) {
            continue;
        }

        const lane = Math.max(
            0,
            Math.min(keyCount - 1, Math.floor((x * keyCount) / 512)),
        );

        const hitSound = Number(parts[4]) || 0;
        const extras = parts.slice(5).join(","); // in case a file name has a comma
        if ((type & 128) !== 0) {
            // A long note starts its extras with the release time: "release:sample..."
            const colon = extras.indexOf(":");
            const release = Number(
                colon === -1 ? extras : extras.slice(0, colon),
            );
            if (!Number.isFinite(release)) continue;
            const sound = colon === -1 ? "" : extras.slice(colon + 1);
            notes.push({
                id: nextId++,
                type: "ln",
                lane,
                time,
                release,
                hitSound,
                sound,
            });
        } else {
            notes.push({
                id: nextId++,
                type: "rice",
                lane,
                time,
                hitSound,
                sound: extras,
            });
        }
    }

    notes.sort((a, b) => a.time - b.time);
    return notes;
}

function parseKeyValues(lines: string[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const line of lines) {
        const i = line.indexOf(":");
        if (i === -1) continue;
        map.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
    }
    return map;
}

// PreviewTime of [General] in whole ms (osu! writes -1 for "no preview")
function parsePreviewTime(
    general: ReadonlyMap<string, string>,
): number | undefined {
    const ms = numberOr(general.get("PreviewTime"), -1);
    return ms >= 0 ? Math.round(ms) : undefined;
}

export function parseBookmarks(editorLines: string[] | undefined): number[] {
    if (!editorLines) return [];
    const line = editorLines.find((l) => /^Bookmarks\s*:/i.test(l.trim()));
    if (!line) return [];
    const raw = line.slice(line.indexOf(":") + 1);
    const unique = new Set<number>();
    for (const part of raw.split(",")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const n = Number(trimmed);
        if (Number.isFinite(n) && n >= 0) {
            unique.add(Math.round(n));
        }
    }
    return [...unique].sort((a, b) => a - b);
}

export function mergeEditorBookmarks(
    editorLines: string[] | undefined,
    bookmarks: number[] | undefined,
): string[] {
    if (bookmarks === undefined) return editorLines ? [...editorLines] : [];
    const filtered = (editorLines ?? []).filter(
        (l) => !/^Bookmarks\s*:/i.test(l.trim()),
    );
    if (bookmarks.length === 0) return filtered;
    const formatted = `Bookmarks: ${bookmarks.map((t) => Math.round(t)).join(",")}`;
    return [formatted, ...filtered];
}

export function parseTimingPoints(lines: string[]): {
    timingPoints: TimingPoint[];
    svPoints: SVPoint[];
} {
    const timingPoints: TimingPoint[] = [];
    const svPoints: SVPoint[] = [];

    for (const line of lines) {
        const parts = line.split(",");
        const time = Number(parts[0]);
        const beatLength = Number(parts[1]);
        const meter = Number(parts[2]) || 4;

        if (!Number.isFinite(time) || !Number.isFinite(beatLength)) {
            continue;
        }

        const hasFlag = parts[6] !== undefined && parts[6].trim() !== "";
        const uninherited = hasFlag ? parts[6].trim() === "1" : beatLength > 0;

        const sound = {
            sampleSet: numberOr(parts[3], 1),
            sampleIndex: numberOr(parts[4], 0),
            volume: numberOr(parts[5], 100),
            effects: numberOr(parts[7], 0),
        };

        if (uninherited) {
            if (beatLength === 0) continue;
            const bpm = 60000 / beatLength;
            if (!Number.isFinite(bpm) || bpm === 0) continue;
            timingPoints.push({ time, bpm, meter, sound });
        } else {
            if (!hasFlag && beatLength >= 0) continue;
            if (beatLength === 0) {
                svPoints.push({ time, multiplier: 0, sound });
                continue;
            }
            const multiplier = -100 / beatLength;
            if (!Number.isFinite(multiplier)) continue;
            svPoints.push({ time, multiplier, sound });
        }
    }

    timingPoints.sort((a, b) => a.time - b.time);
    svPoints.sort((a, b) => a.time - b.time);
    return { timingPoints, svPoints };
}

export function parseOsu(text: string): Chart {
    const sections = splitSections(text);

    const general = parseKeyValues(sections.get("General") ?? []);
    const mode = Number(general.get("Mode") ?? "0");
    if (mode !== 3) {
        throw new Error(`This map is not osu!mania (Mode: ${mode}).`);
    }

    const difficulty = parseKeyValues(sections.get("Difficulty") ?? []);
    const keyCount = Math.round(Number(difficulty.get("CircleSize")));
    if (!(keyCount >= 1 && keyCount <= 18)) {
        throw new Error("Invalid key count  ");
    }

    const meta = parseKeyValues(sections.get("Metadata") ?? []);
    const { timingPoints, svPoints } = parseTimingPoints(
        sections.get("TimingPoints") ?? [],
    );

    // Everything we do not interpret is kept as it came. Notes and timing
    // points are already in the model, so they are not duplicated here.
    const eventLines = sections.get("Events") ?? [];
    const breaks = parseBreaks(eventLines);
    const video = parseVideo(eventLines);
    const previewTimeMs = parsePreviewTime(general);

    const bookmarks = parseBookmarks(sections.get("Editor"));

    const kept = new Map(sections);
    kept.delete("HitObjects");
    kept.delete("TimingPoints");
    if (kept.has("Events")) {
        // Breaks live in the model now; the writer will regenerate them
        kept.set(
            "Events",
            eventLines.filter((l) => !isBreakLine(l)),
        );
    }

    // Files saved by osu!lazer can carry fractional times: on whole ms like
    // the rest of a .osu chart (see osuWholeMsNotes)
    return osuWholeMsNotes({
        keyCount,
        metadata: {
            title: meta.get("Title") ?? "",
            artist: meta.get("Artist") ?? "",
            mapper: meta.get("Creator") ?? "",
            diffName: meta.get("Version") ?? "",
            source: meta.get("Source") ?? "",
            tags: (meta.get("Tags") ?? "").split(" ").filter((t) => t !== ""),
            ...(meta.has("TitleUnicode")
                ? { titleUnicode: meta.get("TitleUnicode") ?? "" }
                : {}),
            ...(meta.has("ArtistUnicode")
                ? { artistUnicode: meta.get("ArtistUnicode") ?? "" }
                : {}),
        },
        difficulty: {
            hp: numberOr(difficulty.get("HPDrainRate"), 5),
            od: numberOr(difficulty.get("OverallDifficulty"), 5),
        },
        original: { format: "osu", sections: Object.fromEntries(kept) },
        audioFile: general.get("AudioFilename") ?? "",
        backgroundFile: parseBackground(eventLines),
        ...(video
            ? { videoFile: video.file, videoOffsetMs: video.offsetMs }
            : {}),
        ...(previewTimeMs !== undefined ? { previewTimeMs } : {}),
        timingPoints,
        breaks,
        svPoints,
        ...(bookmarks.length > 0 ? { bookmarks } : {}),
        notes: parseHitObjects(sections.get("HitObjects") ?? [], keyCount),
    });
}

// X position written for a lane: the center of its column.
function laneToX(lane: number, keyCount: number): number {
    return Math.floor(((lane + 0.5) * 512) / keyCount);
}

const DEFAULT_SOUND = "0:0:0:0:";
const DEFAULT_LINE_SOUND = {
    sampleSet: 1,
    sampleIndex: 0,
    volume: 100,
    effects: 0,
};

// Float noise allowed below a whole ms (299.9999999 still means 300)
const OSU_TIME_EPS_MS = 1e-6;

// Whole-ms time as osu! stores it: truncated, not rounded. osu! keeps snap
// lines at fractional times (e.g. 567.568 ms at 185 BPM) and writes notes
// with Math.Floor (osu!lazer's stable exporter does exactly this), so
// rounding instead would put Hiro's notes 1 ms after osu!'s on the same line
// and osu!'s checks would report them as unsnapped.
export function osuTimeMs(time: number): number {
    return Math.floor(time + OSU_TIME_EPS_MS);
}

// True for the formats whose own editor truncates note times to whole ms:
// osu! (see osuTimeMs) and Quaver, which casts the snap time to an int
export function usesWholeMsNotes(chart: Pick<Chart, "original">): boolean {
    const format = chartFormat(chart);
    return format === "osu" || format === "qua";
}

// Every note of a .osu / .qua chart on the whole ms the game's own editor
// would use (heads and LN tails truncated, see osuTimeMs). Keeps notes placed
// in Hiro on the exact same time as the game's notes on that snap line,
// instead of up to 1 ms after them. LN tails stay at least 1 ms after their
// head. Returns the same chart when every time is already whole.
export function osuWholeMsNotes(chart: Chart): Chart {
    let changed = false;
    const notes = chart.notes.map((n) => {
        const time = osuTimeMs(n.time);
        if (isHoldNote(n)) {
            const release = Math.max(time + 1, osuTimeMs(n.release));
            if (time === n.time && release === n.release) return n;
            changed = true;
            return { ...n, time, release };
        }
        if (time === n.time) return n;
        changed = true;
        return { ...n, time };
    });
    if (!changed) return chart;
    notes.sort((a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id);
    return { ...chart, notes };
}

// One line of [HitObjects]. Times are truncated here (see osuTimeMs), because
// .osu stores integer ms while the model keeps decimals. The sound is stored
// apart from the note type, so converting a note never touches it: only here
// is the release time put in front of it (long notes).
export function formatHitObject(note: Note, keyCount: number): string {
    const x = laneToX(note.lane, keyCount);
    const time = osuTimeMs(note.time);
    // hitSound is a 0-15 bit field; anything else would corrupt the line
    const rawHitSound = note.hitSound ?? 0;
    const hitSound =
        Number.isInteger(rawHitSound) && rawHitSound >= 0 && rawHitSound <= 15
            ? rawHitSound
            : 0;
    const sound = singleLine(note.sound ?? "") || DEFAULT_SOUND;
    if (isHoldNote(note)) {
        return `${x},192,${time},128,${hitSound},${osuTimeMs(note.release)}:${sound}`;
    }
    return `${x},192,${time},1,${hitSound},${sound}`;
}

function formatTimingTime(time: number): string {
    if (!Number.isFinite(time)) return "0";
    const rounded = Math.round(time * 1e6) / 1e6;
    return Object.is(rounded, -0) ? "0" : String(rounded);
}

// Red line: defines the BPM.
function formatTimingPoint(tp: TimingPoint): string {
    const s = tp.sound ?? DEFAULT_LINE_SOUND;
    const safeBpm = Number.isFinite(tp.bpm) && tp.bpm !== 0 ? tp.bpm : 120;
    const beatLength = 60000 / safeBpm;
    return `${formatTimingTime(tp.time)},${beatLength},${tp.meter},${s.sampleSet},${s.sampleIndex},${s.volume},1,${s.effects}`;
}

// Green line: scroll speed. Negative beatLength = positive SV; positive = negative SV; 0 = 0x.
function formatSvPoint(sv: SVPoint): string {
    const s = sv.sound ?? DEFAULT_LINE_SOUND;
    const safeMult = Number.isFinite(sv.multiplier) ? sv.multiplier : 1;
    const beatLength = safeMult === 0 ? 0 : -100 / safeMult;
    return `${formatTimingTime(sv.time)},${beatLength},4,${s.sampleSet},${s.sampleIndex},${s.volume},0,${s.effects}`;
}

// Parses a number from a file value, or returns the fallback.
function numberOr(value: string | undefined, fallback: number): number {
    const n = Number(value);
    return value !== undefined && value !== "" && Number.isFinite(n)
        ? n
        : fallback;
}

// In [Events], a break is a line like "2,startTime,endTime".
function isBreakLine(line: string): boolean {
    const first = line.split(",")[0];
    return first === "2" || first === "Break";
}

export function parseBreaks(lines: string[]): BreakPeriod[] {
    const breaks: BreakPeriod[] = [];
    for (const line of lines) {
        if (!isBreakLine(line)) continue;
        const parts = line.split(",");
        const start = Number(parts[1]);
        const end = Number(parts[2]);
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
            breaks.push({ start, end });
        }
    }
    return breaks.sort((a, b) => a.start - b.start);
}

// In [Events], the background is a line like: 0,0,"bg.jpg",0,0 (a quoted
// name may hold commas)
export function parseBackground(lines: string[]): string | undefined {
    for (const line of lines) {
        const parts = splitEventFields(line);
        const kind = parts[0]?.trim();
        if (kind !== "0" && kind !== "Background") continue;
        const name = parts[2]?.trim().replace(/^"|"$/g, "");
        if (name) return name;
    }
    return undefined;
}

function isBackgroundLine(line: string): boolean {
    const first = line.split(",")[0]?.trim();
    return first === "0" || first === "Background";
}

function mergeEventBackground(
    origEvents: readonly string[],
    backgroundFile: string | undefined,
): string[] {
    // A quote would end the quoted file name early
    const nextBg =
        singleLine(backgroundFile ?? "")
            .replace(/"/g, "")
            .trim() || undefined;
    const prevBg = parseBackground([...origEvents]);
    if (nextBg === prevBg) {
        return [...origEvents];
    }
    if (!nextBg) {
        return origEvents.filter((l) => !isBackgroundLine(l));
    }
    const newLine = `0,0,"${nextBg}",0,0`;
    let replaced = false;
    const out: string[] = [];
    for (const line of origEvents) {
        if (isBackgroundLine(line)) {
            if (!replaced) {
                out.push(newLine);
                replaced = true;
            }
        } else {
            out.push(line);
        }
    }
    if (!replaced) {
        out.unshift(newLine);
    }
    return out;
}

// Splits an [Events] line on the commas outside double quotes, so a quoted
// file name with commas stays one field (quotes are kept: joining the
// fields with "," gives the line back)
function splitEventFields(line: string): string[] {
    const fields: string[] = [];
    let start = 0;
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') quoted = !quoted;
        else if (ch === "," && !quoted) {
            fields.push(line.slice(start, i));
            start = i + 1;
        }
    }
    fields.push(line.slice(start));
    return fields;
}

// In [Events], a video is a line like: Video,-1000,"mv.mp4" or 1,0,"mv.mp4"
function parseVideo(
    lines: string[],
): { file: string; offsetMs: number } | undefined {
    for (const line of lines) {
        const parts = splitEventFields(line);
        const kind = parts[0]?.trim();
        if (kind !== "1" && kind !== "Video") continue;
        const name = parts[2]?.trim().replace(/^"|"$/g, "");
        if (!name) continue;
        const offset = Number(parts[1]?.trim());
        return {
            file: name,
            offsetMs: Number.isFinite(offset) ? offset : 0,
        };
    }
    return undefined;
}

function isVideoLine(line: string): boolean {
    const kind = line.split(",")[0]?.trim();
    return kind === "1" || kind === "Video";
}

// Writes the model's video (file + offset) into [Events]. The first video
// line is updated in place, keeping its type token ("Video" or "1") and any
// extra fields; unchanged values return the original lines untouched.
function mergeEventVideo(
    origEvents: readonly string[],
    videoFile: string | undefined,
    videoOffsetMs: number | undefined,
): string[] {
    // A quote would end the quoted file name early
    const nextFile =
        singleLine(videoFile ?? "")
            .replace(/"/g, "")
            .trim() || undefined;
    const prev = parseVideo([...origEvents]);
    if (!nextFile) {
        return prev
            ? origEvents.filter((l) => !isVideoLine(l))
            : [...origEvents];
    }
    const offset =
        videoOffsetMs !== undefined && Number.isFinite(videoOffsetMs)
            ? videoOffsetMs
            : 0;
    if (prev && prev.file === nextFile && prev.offsetMs === offset) {
        return [...origEvents];
    }
    const offsetText = String(Math.round(offset));
    const index = origEvents.findIndex(
        (l) => parseVideo([l]) !== undefined,
    );
    const out = [...origEvents];
    if (index === -1) {
        // New video line right after the background (osu! keeps them together)
        const bgIndex = origEvents.findIndex(isBackgroundLine);
        out.splice(bgIndex + 1, 0, `Video,${offsetText},"${nextFile}"`);
        return out;
    }
    const parts = splitEventFields(origEvents[index]);
    parts[1] = offsetText;
    if (prev?.file !== nextFile) parts[2] = `"${nextFile}"`;
    out[index] = parts.join(",");
    return out;
}

function formatBreak(b: BreakPeriod): string {
    return `2,${Math.round(b.start)},${Math.round(b.end)}`;
}

// Merges the red and green lines into one list sorted by time.
// At equal times the red line goes first (it resets the SV).
export function formatTimingSection(chart: Chart): string[] {
    const reds = chart.timingPoints;
    const greens = chart.svPoints;
    const lines: string[] = [];
    let i = 0;
    let j = 0;

    while (i < reds.length || j < greens.length) {
        const takeRed =
            j >= greens.length ||
            (i < reds.length && reds[i].time <= greens[j].time);
        if (takeRed) lines.push(formatTimingPoint(reds[i++]));
        else lines.push(formatSvPoint(greens[j++]));
    }
    return lines;
}

// Keeps the original lines of a "Key:Value" section, replacing the keys the
// model owns and appending the ones that were missing.
function mergeKeyValues(
    original: string[] | undefined,
    owned: [string, string][],
    sep: string,
): string[] {
    // Every value the model owns is free text: keep it on its own line
    const values = new Map(
        owned.map(([key, value]) => [key, singleLine(value)] as const),
    );
    const written = new Set<string>();
    const out: string[] = [];

    for (const line of original ?? []) {
        const i = line.indexOf(":");
        const key = i === -1 ? "" : line.slice(0, i).trim();
        if (values.has(key)) {
            out.push(`${key}${sep}${values.get(key)}`);
            written.add(key);
        } else {
            out.push(line);
        }
    }
    for (const [key] of owned) {
        if (!written.has(key)) out.push(`${key}${sep}${values.get(key)}`);
    }
    return out;
}

export function writeOsu(chart: Chart): string {
    const osuOrig =
        chart.original?.format === "osu" ? chart.original : undefined;
    const isOsuOriginal = osuOrig !== undefined;
    const original: Record<string, string[] | undefined> =
        osuOrig?.sections ?? {};
    const m = chart.metadata;
    const d = chart.difficulty;

    // Defaults only for maps that did not come from an .osu file
    const newMapDefaults: [string, string][] = !isOsuOriginal
        ? [
              ["ApproachRate", "5"],
              ["SliderMultiplier", "1.4"],
              ["SliderTickRate", "1"],
          ]
        : [];

    // Only when it changed: an untouched line keeps its text, and a file
    // without a preview gets no new line
    const previewLine: [string, string][] =
        chart.previewTimeMs ===
        parsePreviewTime(parseKeyValues(original["General"] ?? []))
            ? []
            : [
                  [
                      "PreviewTime",
                      String(Math.round(chart.previewTimeMs ?? -1)),
                  ],
              ];

    // TitleUnicode / ArtistUnicode: written when the chart has them; a map
    // that did not come from an .osu file gets the plain value (as osu! does)
    const unicodeLine = (
        key: string,
        value: string | undefined,
        plain: string,
    ): [string, string][] => {
        if (value !== undefined) return [[key, value]];
        return isOsuOriginal ? [] : [[key, plain]];
    };

    const sections = new Map<string, string[]>();

    sections.set(
        "General",
        mergeKeyValues(
            original["General"],
            [
                ["AudioFilename", chart.audioFile],
                ...previewLine,
                ["Mode", "3"],
            ],
            ": ",
        ),
    );
    const editorLines = mergeEditorBookmarks(
        original["Editor"],
        chart.bookmarks,
    );
    if (editorLines.length > 0) sections.set("Editor", editorLines);

    sections.set(
        "Metadata",
        mergeKeyValues(
            original["Metadata"],
            [
                ["Title", m.title],
                ...unicodeLine("TitleUnicode", m.titleUnicode, m.title),
                ["Artist", m.artist],
                ...unicodeLine("ArtistUnicode", m.artistUnicode, m.artist),
                ["Creator", m.mapper],
                ["Version", m.diffName],
                ["Source", m.source ?? ""],
                ["Tags", m.tags.join(" ")],
            ],
            ":",
        ),
    );
    sections.set(
        "Difficulty",
        mergeKeyValues(
            original["Difficulty"],
            [
                ["CircleSize", String(chart.keyCount)],
                ["HPDrainRate", String(d?.hp ?? 5)],
                ["OverallDifficulty", String(d?.od ?? 5)],
                ...newMapDefaults,
            ],
            ":",
        ),
    );

    const origEvents = original["Events"] ?? [];
    const withBackground = mergeEventBackground(
        origEvents,
        chart.backgroundFile,
    );
    // Only charts read from a .osu: a chart converted from another format
    // keeps exporting without a video line, as before
    const mergedEvents = isOsuOriginal
        ? mergeEventVideo(withBackground, chart.videoFile, chart.videoOffsetMs)
        : withBackground;
    sections.set("Events", [...mergedEvents, ...chart.breaks.map(formatBreak)]);

    sections.set("TimingPoints", formatTimingSection(chart));

    // Any other original section (Colours, etc.) goes back untouched
    for (const [name, lines] of Object.entries(original)) {
        if (name !== "Editor" && !sections.has(name) && lines) {
            sections.set(name, lines);
        }
    }

    const osuNotes = chart.notes.filter(
        (n) => n.type === "rice" || isHoldNote(n),
    );
    sections.set(
        "HitObjects",
        osuNotes.map((n) => formatHitObject(n, chart.keyCount)),
    );

    const out = ["osu file format v14", ""];
    for (const [name, lines] of sections) {
        out.push(`[${name}]`, ...lines, "");
    }
    return out.join("\r\n");
}
