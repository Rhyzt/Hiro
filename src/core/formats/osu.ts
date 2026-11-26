import type { Chart, Note, TimingPoint, SVPoint, BreakPeriod } from "../model";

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

export function parseHitObjects(lines: string[], keyCount: number): Note[] {
    const notes: Note[] = [];
    let nextId = 1;

    for (const line of lines) {
        const parts = line.split(",");
        const x = Number(parts[0]);
        const time = Number(parts[2]);
        const type = Number(parts[3]);

        const lane = Math.min(keyCount - 1, Math.floor((x * keyCount) / 512));

        const hitSound = Number(parts[4]) || 0;
        const extras = parts.slice(5).join(","); // in case a file name has a comma
        if ((type & 128) !== 0) {
            // A long note starts its extras with the release time: "release:sample..."
            const colon = extras.indexOf(":");
            const release = Number(
                colon === -1 ? extras : extras.slice(0, colon),
            );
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

export function parseKeyValues(lines: string[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const line of lines) {
        const i = line.indexOf(":");
        if (i === -1) continue;
        map.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
    }
    return map;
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

        if (!Number.isFinite(beatLength) || beatLength === 0) continue;

        const uninherited =
            parts[6] !== undefined ? parts[6] === "1" : beatLength > 0;

        const sound = {
            sampleSet: numberOr(parts[3], 1),
            sampleIndex: numberOr(parts[4], 0),
            volume: numberOr(parts[5], 100),
            effects: numberOr(parts[7], 0),
        };

        if (uninherited) {
            timingPoints.push({ time, bpm: 60000 / beatLength, meter, sound });
        } else {
            svPoints.push({ time, multiplier: -100 / beatLength, sound });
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

    return {
        keyCount,
        metadata: {
            title: meta.get("Title") ?? "",
            artist: meta.get("Artist") ?? "",
            mapper: meta.get("Creator") ?? "",
            diffName: meta.get("Version") ?? "",
            source: meta.get("Source") ?? "",
            tags: (meta.get("Tags") ?? "").split(" ").filter((t) => t !== ""),
        },
        difficulty: {
            hp: numberOr(difficulty.get("HPDrainRate"), 5),
            od: numberOr(difficulty.get("OverallDifficulty"), 5),
        },
        original: { format: "osu", sections: Object.fromEntries(kept) },
        audioFile: general.get("AudioFilename") ?? "",
        backgroundFile: parseBackground(eventLines),
        timingPoints,
        breaks,
        svPoints,
        notes: parseHitObjects(sections.get("HitObjects") ?? [], keyCount),
    };
}

// X position written for a lane: the center of its column.
export function laneToX(lane: number, keyCount: number): number {
    return Math.floor(((lane + 0.5) * 512) / keyCount);
}

const DEFAULT_SOUND = "0:0:0:0:";
const DEFAULT_LINE_SOUND = {
    sampleSet: 1,
    sampleIndex: 0,
    volume: 100,
    effects: 0,
};

// One line of [HitObjects]. Times are rounded here, because .osu stores
// integer ms while the model keeps decimals. The sound is stored apart from
// the note type, so converting a note never touches it: only here is the
// release time put in front of it (long notes).
export function formatHitObject(note: Note, keyCount: number): string {
    const x = laneToX(note.lane, keyCount);
    const time = Math.round(note.time);
    const hitSound = note.hitSound ?? 0;
    const sound = note.sound || DEFAULT_SOUND;
    if (note.type === "ln") {
        return `${x},192,${time},128,${hitSound},${Math.round(note.release)}:${sound}`;
    }
    return `${x},192,${time},1,${hitSound},${sound}`;
}

// Red line: defines the BPM.
export function formatTimingPoint(tp: TimingPoint): string {
    const s = tp.sound ?? DEFAULT_LINE_SOUND;
    const beatLength = 60000 / tp.bpm;
    return `${Math.round(tp.time)},${beatLength},${tp.meter},${s.sampleSet},${s.sampleIndex},${s.volume},1,${s.effects}`;
}

// Green line: scroll speed. beatLength is negative.
export function formatSvPoint(sv: SVPoint): string {
    const s = sv.sound ?? DEFAULT_LINE_SOUND;
    const beatLength = -100 / sv.multiplier;
    return `${Math.round(sv.time)},${beatLength},4,${s.sampleSet},${s.sampleIndex},${s.volume},0,${s.effects}`;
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

// In [Events], the background is a line like: 0,0,"bg.jpg",0,0
export function parseBackground(lines: string[]): string | undefined {
    for (const line of lines) {
        const parts = line.split(",");
        if (parts[0] !== "0" && parts[0] !== "Background") continue;
        const name = parts[2]?.trim().replace(/^"|"$/g, "");
        if (name) return name;
    }
    return undefined;
}

export function formatBreak(b: BreakPeriod): string {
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
    const values = new Map(owned);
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
    for (const [key, value] of owned) {
        if (!written.has(key)) out.push(`${key}${sep}${value}`);
    }
    return out;
}

export function writeOsu(chart: Chart): string {
    const original: Record<string, string[] | undefined> =
        chart.original?.sections ?? {};
    const m = chart.metadata;
    const d = chart.difficulty;

    // Defaults only for maps that did not come from an .osu file
    const newMapDefaults: [string, string][] =
        chart.original === undefined
            ? [
                  ["ApproachRate", "5"],
                  ["SliderMultiplier", "1.4"],
                  ["SliderTickRate", "1"],
              ]
            : [];

    const sections = new Map<string, string[]>();

    sections.set(
        "General",
        mergeKeyValues(
            original["General"],
            [
                ["AudioFilename", chart.audioFile],
                ["Mode", "3"],
            ],
            ": ",
        ),
    );
    if (original["Editor"]) sections.set("Editor", original["Editor"]);
    sections.set(
        "Metadata",
        mergeKeyValues(
            original["Metadata"],
            [
                ["Title", m.title],
                ["Artist", m.artist],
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
    sections.set("Events", [
        ...(original["Events"] ?? []),
        ...chart.breaks.map(formatBreak),
    ]);
    sections.set("TimingPoints", formatTimingSection(chart));

    // Any other original section (Colours, etc.) goes back untouched
    for (const [name, lines] of Object.entries(original)) {
        if (!sections.has(name) && lines) sections.set(name, lines);
    }
    sections.set(
        "HitObjects",
        chart.notes.map((n) => formatHitObject(n, chart.keyCount)),
    );

    const out = ["osu file format v14", ""];
    for (const [name, lines] of sections) {
        out.push(`[${name}]`, ...lines, "");
    }
    return out.join("\r\n");
}
