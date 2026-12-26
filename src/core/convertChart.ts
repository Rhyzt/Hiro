import {
    adaptChartForFormat,
    analyzeExportCompatibility,
    collectExportAssets,
    DEFAULT_CONVERTED_OSU_DIFFICULTY,
    hasSilentKeySound,
} from "./exportChart";
import { parseChartText, serializeChartText } from "./formats/chartFormat";
import { osuWholeMsNotes } from "./formats/osu";
import {
    activeLineSoundAt,
    DEFAULT_LINE_SOUND,
    EFFECT_KIAI,
    generalSampleSet,
    parseHitSample,
} from "./hitsounds";
import {
    chartFormat,
    isHoldNote,
    noteEnd,
    type Chart,
    type ChartFormat,
    type Difficulty,
    type LineSound,
    type Note,
} from "./model";
import { buildChartFileName } from "./newChart";
import { defaultAudioOffsetForLibrary } from "./settings";
import { MAX_METER, roundBpm } from "./timingEdit";

// Converting the open map between .osu and .qua. The result is always a new
// file: both formats lose something, so the original is never replaced.

export type ConvertibleFormat = "osu" | "qua";

// The format a chart converts to; null when it cannot be converted
export function convertTargetFor(
    format: ChartFormat,
): ConvertibleFormat | null {
    if (format === "osu") return "qua";
    if (format === "qua") return "osu";
    return null;
}

export interface ConversionReport {
    // What this map has and the new file will not
    lost: string[];
    // What the new file has in another form
    changed: string[];
}

// Rounding the BPM is only worth a warning from this drift on
const BPM_DRIFT_WARNING_MS = 1;

function plural(count: number, one: string, many: string = `${one}s`): string {
    return `${count} ${count === 1 ? one : many}`;
}

// How far the last beat of a BPM section moves when its BPM is rounded the
// way .qua stores it. Every red line keeps its own time, so it never adds up.
function bpmRoundingDriftMs(chart: Chart): number {
    const points = chart.timingPoints;
    const lastNote = chart.notes.reduce((max, n) => Math.max(max, noteEnd(n)), 0);
    let worst = 0;
    points.forEach((tp, i) => {
        const end = i + 1 < points.length ? points[i + 1].time : lastNote;
        const rounded = roundBpm(tp.bpm);
        if (end <= tp.time || rounded === 0) return;
        const drift = (end - tp.time) * Math.abs(tp.bpm / rounded - 1);
        if (drift > worst) worst = drift;
    });
    return worst;
}

function hasLineSettings(sound: LineSound | undefined): boolean {
    if (!sound) return false;
    return (
        sound.sampleSet > DEFAULT_LINE_SOUND.sampleSet ||
        sound.sampleIndex !== DEFAULT_LINE_SOUND.sampleIndex ||
        sound.volume !== DEFAULT_LINE_SOUND.volume ||
        (sound.effects & ~EFFECT_KIAI) !== 0
    );
}

function countKiaiSections(chart: Chart): number {
    // Red lines first: at equal times the green one decides
    const lines = [...chart.timingPoints, ...chart.svPoints].sort(
        (a, b) => a.time - b.time,
    );
    let count = 0;
    let on = false;
    lines.forEach((line, i) => {
        if (lines[i + 1]?.time === line.time) return;
        const next = ((line.sound?.effects ?? 0) & EFFECT_KIAI) !== 0;
        if (next && !on) count++;
        on = next;
    });
    return count;
}

function hasOwnSampleSettings(note: Note): boolean {
    const sample = parseHitSample(note.sound);
    return (
        sample.normalSet > 0 ||
        sample.additionSet > 0 ||
        sample.index > 0 ||
        // The volume of a sample file is kept
        (sample.volume > 0 && sample.filename === "")
    );
}

// osu! plays 0x and negative SVs at 1x and keeps the others in this range;
// Quaver plays them as they are
const OSU_MIN_SV = 0.01;
const OSU_MAX_SV = 10;

function describeOddSvs(chart: Chart): string[] {
    const odd = chart.svPoints.filter(
        ({ multiplier: m }) =>
            m < OSU_MIN_SV - 1e-9 || m > OSU_MAX_SV + 1e-9,
    ).length;
    if (odd === 0) return [];
    return [
        `${plural(odd, "SV")} will scroll differently: osu! plays 0x and negative SVs at 1x and keeps the rest from 0.01x to 10x, and Quaver plays them as they are`,
    ];
}

function osuValue(
    lines: readonly string[] | undefined,
    key: string,
): string | undefined {
    for (const line of lines ?? []) {
        const colon = line.indexOf(":");
        if (colon !== -1 && line.slice(0, colon).trim() === key) {
            return line.slice(colon + 1).trim();
        }
    }
    return undefined;
}

function reportOsuToQua(chart: Chart): ConversionReport {
    const lost: string[] = [];
    const changed: string[] = [];
    const sections =
        chart.original?.format === "osu" ? chart.original.sections : {};

    if (chart.difficulty) {
        const { hp, od } = chart.difficulty;
        lost.push(`HP ${hp} and OD ${od}`);
    }

    const samples = chart.notes.filter(hasOwnSampleSettings).length;
    if (samples > 0) {
        lost.push(
            `Sample set, index or volume of ${plural(samples, "note")} (sample files are kept)`,
        );
    }
    const lines = [...chart.timingPoints, ...chart.svPoints].filter((l) =>
        hasLineSettings(l.sound),
    ).length;
    if (lines > 0) {
        lost.push(`Hitsound settings of ${plural(lines, "timing line")}`);
    }
    if (generalSampleSet(chart) !== "normal") {
        lost.push("The default sample set of the map");
    }
    const kiai = countKiaiSections(chart);
    if (kiai > 0) lost.push(plural(kiai, "kiai section"));

    if (chart.breaks.length > 0) {
        lost.push(plural(chart.breaks.length, "break"));
    }
    const bookmarks = chart.bookmarks?.length ?? 0;
    if (bookmarks > 0) lost.push(plural(bookmarks, "bookmark"));
    if (chart.videoFile) lost.push("The background video");
    const storyboard = (sections["Events"] ?? []).filter(
        (l) => !/^(0|1|Background|Video)\s*,/.test(l),
    ).length;
    if (storyboard > 0) {
        lost.push(`The storyboard (${plural(storyboard, "event line")})`);
    }

    const { title, artist, titleUnicode, artistUnicode, tags } = chart.metadata;
    if (
        (titleUnicode && titleUnicode !== title) ||
        (artistUnicode && artistUnicode !== artist)
    ) {
        lost.push("The Unicode title and artist (the romanised ones are kept)");
    }
    if (
        Number(osuValue(sections["Metadata"], "BeatmapID")) > 0 ||
        Number(osuValue(sections["Metadata"], "BeatmapSetID")) > 0
    ) {
        lost.push("The online IDs");
    }
    if (Number(osuValue(sections["General"], "AudioLeadIn")) > 0) {
        lost.push("The audio lead-in");
    }
    if ((sections["Colours"] ?? []).length > 0) lost.push("The custom colours");

    const meters = chart.timingPoints.filter((t) => t.meter > MAX_METER).length;
    if (meters > 0) {
        changed.push(
            `${plural(meters, "time signature")} above ${MAX_METER}/4 will be ${MAX_METER}/4`,
        );
    }
    const drift = bpmRoundingDriftMs(chart);
    if (drift >= BPM_DRIFT_WARNING_MS) {
        changed.push(
            `BPMs are rounded to 3 decimals: beats move up to ${drift.toFixed(1)} ms`,
        );
    }
    changed.push(...describeOddSvs(chart));
    if (tags.some((t) => t.includes(","))) {
        changed.push("Tags with commas are split into separate tags");
    }
    return { lost, changed };
}

// Names of the top-level .qua blocks that hold something
function filledQuaBlocks(blocks: readonly string[]): string[] {
    const names: string[] = [];
    for (const block of blocks) {
        const colon = block.indexOf(":");
        if (colon === -1) continue;
        const name = block.slice(0, colon).trim();
        const value = block.slice(colon + 1).trim();
        if (["", "[]", "''", '""'].includes(value)) continue;
        if (/^(MapId|MapSetId)$/.test(name) && !(Number(value) > 0)) continue;
        names.push(name);
    }
    return names;
}

function reportQuaToOsu(chart: Chart): ConversionReport {
    const lost: string[] = [];
    const changed: string[] = [];
    const orig = chart.original?.format === "qua" ? chart.original : undefined;

    const layered = chart.notes.filter(
        (n) => (n.quaKeySounds?.length ?? 0) > 1,
    ).length;
    if (layered > 0) {
        lost.push(
            `Every key sound but the first of ${plural(layered, "note")}`,
        );
    }
    const silent = chart.notes.filter(hasSilentKeySound).length;
    if (silent > 0) lost.push(plural(silent, "silent key sound"));
    if (orig?.customAudioSamples?.some((s) => s.extra.length > 0)) {
        lost.push("The options of the custom audio samples");
    }
    const hidden = chart.timingPoints.filter((t) => t.hidden).length;
    if (hidden > 0) {
        lost.push(
            `The hidden state of ${plural(hidden, "timing line")} (they will be visible)`,
        );
    }
    if (orig?.hasScratchKey) {
        lost.push("The scratch key (its column stays as a normal one)");
    }
    const blocks = filledQuaBlocks(orig?.extraBlocks ?? []);
    if (blocks.length > 0) {
        lost.push(`Quaver data Hiro does not convert: ${blocks.join(", ")}`);
    }

    const oddSvs = describeOddSvs(chart);
    if (orig?.bpmDoesNotAffectSv && chart.svPoints.length > 0) {
        changed.push(
            `SVs are rewritten for osu!, where the BPM changes the scroll speed${oddSvs.length === 0 ? " (it looks the same)" : ""}`,
        );
    }
    changed.push(...oddSvs);
    return { lost, changed };
}

// What converting this very map loses or changes: nothing it does not have
export function analyzeConversion(
    chart: Chart,
    target: ConvertibleFormat,
): ConversionReport {
    const compat = analyzeExportCompatibility([chart], target);
    const notes: string[] = [];
    if (compat.droppedMines > 0) {
        notes.push(plural(compat.droppedMines, "mine"));
    }
    if (compat.droppedLifts > 0) {
        notes.push(plural(compat.droppedLifts, "lift"));
    }
    if (compat.droppedFakes > 0) {
        notes.push(plural(compat.droppedFakes, "fake note"));
    }
    const { lost, changed } =
        target === "qua" ? reportOsuToQua(chart) : reportQuaToOsu(chart);
    if (compat.convertedRolls > 0) {
        changed.push(
            `${plural(compat.convertedRolls, "roll")} will be normal long notes`,
        );
    }
    if (compat.nonStandardQuaKeymodes.length > 0) {
        changed.push(
            `Quaver is made for 4K and 7K: this ${chart.keyCount}K map may not load in the game`,
        );
    }
    return { lost: [...notes, ...lost], changed };
}

// A sample file at volume 0 plays at the volume of its timing line in osu!,
// but would be silent in Quaver
function withExplicitSampleVolumes(chart: Chart): Chart {
    const notes = chart.notes.map((n) => {
        const sample = parseHitSample(n.sound);
        if (sample.filename === "" || sample.volume > 0) return n;
        const line = activeLineSoundAt(
            chart.timingPoints,
            chart.svPoints,
            n.time,
        );
        const { normalSet, additionSet, index, filename } = sample;
        return {
            ...n,
            sound: `${normalSet}:${additionSet}:${index}:${line.volume}:${filename}`,
        };
    });
    return { ...chart, notes };
}

// A comma makes the tag list of a .qua comma separated, which would join the
// other tags
function withoutTagCommas(chart: Chart): Chart {
    const tags = chart.metadata.tags.flatMap((t) =>
        t.split(",").filter((part) => part.trim() !== ""),
    );
    return { ...chart, metadata: { ...chart.metadata, tags } };
}

function noteShapes(chart: Chart): string[] {
    return chart.notes
        .map((n) =>
            [n.type, n.lane, n.time, isHoldNote(n) ? n.release : ""].join("|"),
        )
        .sort();
}

function sameTimes(
    a: readonly { time: number }[],
    b: readonly { time: number }[],
): boolean {
    return (
        a.length === b.length &&
        a.every((p, i) => Math.abs(p.time - b[i].time) < 0.01)
    );
}

function readsBackAs(read: Chart, expected: Chart): boolean {
    const shapes = noteShapes(read);
    const expectedShapes = noteShapes(expected);
    return (
        read.keyCount === expected.keyCount &&
        shapes.length === expectedShapes.length &&
        shapes.every((s, i) => s === expectedShapes[i]) &&
        // A .qua without timing lines is read with a default one
        (expected.timingPoints.length === 0 ||
            sameTimes(read.timingPoints, expected.timingPoints)) &&
        sameTimes(read.svPoints, expected.svPoints)
    );
}

export interface ConvertedChart {
    // As Hiro reads the new file, plus the sections (kept outside of it)
    chart: Chart;
    fileName: string;
    content: string;
    // Files of the set the new chart uses
    assetFiles: string[];
}

// `difficulty`: HP / OD for a new .osu (.qua does not store them)
export function convertChart(
    source: Chart,
    target: ConvertibleFormat,
    difficulty: Difficulty = DEFAULT_CONVERTED_OSU_DIFFICULTY,
): ConvertedChart {
    if (convertTargetFor(chartFormat(source)) !== target) {
        throw new Error(
            `A .${chartFormat(source)} map cannot be converted to .${target}.`,
        );
    }
    const prepared =
        target === "qua"
            ? withoutTagCommas(withExplicitSampleVolumes(source))
            : source;
    const adapted = osuWholeMsNotes(
        adaptChartForFormat(
            prepared,
            target,
            0,
            target === "osu" ? difficulty : undefined,
        ),
    );
    const early = adapted.notes.filter((n) => n.time < 0);
    if (target === "qua" && early.length > 0) {
        const first = early.reduce((min, n) => Math.min(min, n.time), 0);
        throw new Error(
            `${plural(early.length, "note is", "notes are")} before 0 ms (the first at ${first} ms), where Quaver cannot have notes. Move or delete ${early.length === 1 ? "it" : "them"} and convert the map again.`,
        );
    }
    const content = serializeChartText(target, adapted);
    const read = parseChartText(target, content);
    if (!readsBackAs(read, adapted)) {
        throw new Error(
            "The converted map did not read back correctly. Nothing was created.",
        );
    }

    const { artist, title, mapper, diffName } = read.metadata;
    return {
        chart: source.sections ? { ...read, sections: source.sections } : read,
        fileName: buildChartFileName(target, artist, title, mapper, diffName),
        content,
        assetFiles: collectExportAssets([read], {
            includeAudio: true,
            includeBackground: true,
            includeHitsounds: true,
        }),
    };
}

// Audio offset the new map needs to sound like the original in Hiro; null
// when the default of its library already does
export function convertedAudioOffset(
    sourceLibraryKind: string,
    sourceOverrideMs: number | null,
    targetLibraryKind: string,
    libraryAudioOffsets: Readonly<Record<string, number>>,
): number | null {
    if (sourceOverrideMs !== null) return sourceOverrideMs;
    const source = defaultAudioOffsetForLibrary(
        sourceLibraryKind,
        libraryAudioOffsets,
    );
    const target = defaultAudioOffsetForLibrary(
        targetLibraryKind,
        libraryAudioOffsets,
    );
    return source === target ? null : source;
}
