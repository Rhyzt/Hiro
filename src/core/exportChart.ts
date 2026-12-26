import { getLaneIndex, ricesOnBody } from "./edit";
import { writeOsu } from "./formats/osu";
import { writeQua } from "./formats/qua";
import { exportSmCharts, exportSscCharts } from "./formats/sm";
import { parseHitSample } from "./hitsounds";
import {
    chartFormat,
    isHoldNote,
    type Chart,
    type ChartFormat,
    type Difficulty,
    type Metadata,
    type Note,
} from "./model";
import { buildChartFileName, buildSetFolderName } from "./newChart";
import { exportedRedLines } from "./smGrid";
import {
    cloneSmTiming,
    getCachedSmBeatClock,
    isChartNoteUnjudgeable,
} from "./smTiming";

export type ExportTarget =
    | "osz"
    | "qp"
    | "sm-zip"
    | "ssc-zip"
    | "osu"
    | "qua"
    | "sm"
    | "ssc";

export interface ExportTargetOption {
    id: ExportTarget;
    label: string;
    format: ChartFormat;
    extension: string;
    isPackage: boolean;
    wrapperFolder: boolean;
    description: string;
}

export const EXPORT_TARGETS: readonly ExportTargetOption[] = [
    {
        id: "osz",
        label: "osu!mania Package (.osz)",
        format: "osu",
        extension: "osz",
        isPackage: true,
        wrapperFolder: false,
        description: "Complete .osz archive with .osu charts and media files.",
    },
    {
        id: "qp",
        label: "Quaver Package (.qp)",
        format: "qua",
        extension: "qp",
        isPackage: true,
        wrapperFolder: false,
        description: "Complete .qp archive with .qua charts and media files.",
    },
    {
        id: "ssc-zip",
        label: "StepMania 5 / Etterna Folder (.zip)",
        format: "ssc",
        extension: "zip",
        isPackage: true,
        wrapperFolder: true,
        description:
            "Song folder inside a .zip with .ssc (all gimmicks) and media files.",
    },
    {
        id: "sm-zip",
        label: "StepMania Classic Folder (.zip)",
        format: "sm",
        extension: "zip",
        isPackage: true,
        wrapperFolder: true,
        description:
            "Song folder inside a .zip with classic .sm and media files.",
    },
    {
        id: "osu",
        label: "Single .osu File",
        format: "osu",
        extension: "osu",
        isPackage: false,
        wrapperFolder: false,
        description: "Export only the active chart text as a .osu file.",
    },
    {
        id: "qua",
        label: "Single .qua File",
        format: "qua",
        extension: "qua",
        isPackage: false,
        wrapperFolder: false,
        description: "Export only the active chart text as a .qua file.",
    },
    {
        id: "ssc",
        label: "Single .ssc File",
        format: "ssc",
        extension: "ssc",
        isPackage: false,
        wrapperFolder: false,
        description: "Export chart(s) as a standalone .ssc file.",
    },
    {
        id: "sm",
        label: "Single .sm File",
        format: "sm",
        extension: "sm",
        isPackage: false,
        wrapperFolder: false,
        description: "Export chart(s) as a standalone classic .sm file.",
    },
];

export function getExportTargetOption(
    target: ExportTarget,
): ExportTargetOption {
    return EXPORT_TARGETS.find((t) => t.id === target) ?? EXPORT_TARGETS[0];
}

export function defaultPackageTargetForFormat(
    format: ChartFormat,
): ExportTarget {
    switch (format) {
        case "qua":
            return "qp";
        case "sm":
            return "sm-zip";
        case "ssc":
            return "ssc-zip";
        case "osu":
        default:
            return "osz";
    }
}

export interface ExportCompatibilityReport {
    droppedMines: number;
    droppedLifts: number;
    convertedRolls: number;
    droppedFakes: number;
    // Holds with rices on their body, which StepMania drops when it loads them
    droppedStackedHolds: number;
    droppedSscGimmicks: string[];
    nonStandardQuaKeymodes: number[];
    warnings: string[];
}

export interface ExportAssetOptions {
    includeAudio: boolean;
    includeBackground: boolean;
    includeHitsounds: boolean;
    // The background video, when the exported chart file references it
    includeVideo?: boolean;
}

export interface ExportFileEntry {
    fileName: string;
    content: string;
}

export interface ExportPlan {
    target: ExportTarget;
    format: ChartFormat;
    isPackage: boolean;
    extension: string;
    suggestedFileName: string;
    wrapperFolder?: string;
    chartFiles: ExportFileEntry[];
    assetFiles: string[];
    compatibility: ExportCompatibilityReport;
}

export interface BuildExportPlanOptions extends ExportAssetOptions {
    target: ExportTarget;
    offsetMs?: number;
    // HP / OD for charts converted to .osu from another format (only .osu
    // stores them); `osuDifficulties[i]` overrides it for charts[i]
    osuDifficulty?: Difficulty;
    osuDifficulties?: readonly (Difficulty | undefined)[];
}

// HP / OD a chart converted to .osu gets unless the mapper picks others
export const DEFAULT_CONVERTED_OSU_DIFFICULTY: Difficulty = { hp: 8, od: 8 };

// True when exporting `chart` to `target` makes a .osu out of another
// format, so its HP / OD come from the export options
export function needsOsuDifficulty(
    chart: Chart,
    target: ExportTarget,
): boolean {
    return (
        getExportTargetOption(target).format === "osu" &&
        chartFormat(chart) !== "osu"
    );
}

export function analyzeExportCompatibility(
    charts: readonly Chart[],
    targetFormat: ChartFormat,
): ExportCompatibilityReport {
    let droppedMines = 0;
    let droppedLifts = 0;
    let convertedRolls = 0;
    let droppedFakes = 0;
    let droppedStackedHolds = 0;
    const gimmickTags = new Set<string>();
    const badQuaKeys = new Set<number>();

    for (const chart of charts) {
        if (
            targetFormat === "qua" &&
            chart.keyCount !== 4 &&
            chart.keyCount !== 7
        ) {
            badQuaKeys.add(chart.keyCount);
        }

        for (const note of chart.notes) {
            const unjudgeable = isChartNoteUnjudgeable(chart, note);
            if (
                unjudgeable &&
                (targetFormat === "osu" || targetFormat === "qua")
            ) {
                droppedFakes++;
                continue;
            }
            if (note.type === "mine" && targetFormat === "osu") {
                droppedMines++;
            } else if (
                note.type === "lift" &&
                (targetFormat === "osu" || targetFormat === "qua")
            ) {
                droppedLifts++;
            } else if (
                note.type === "roll" &&
                (targetFormat === "osu" || targetFormat === "qua")
            ) {
                convertedRolls++;
            }
        }

        if (targetFormat === "sm" || targetFormat === "ssc") {
            const index = getLaneIndex(chart.notes);
            droppedStackedHolds += chart.notes.filter(
                (n) => ricesOnBody(index, n).length > 0,
            ).length;
        }

        const sm = chart.smTiming;
        if (sm && targetFormat !== "ssc") {
            if (targetFormat === "osu" || targetFormat === "qua") {
                if (sm.stops.length > 0) gimmickTags.add("#STOPS");
                if (sm.delays.length > 0) gimmickTags.add("#DELAYS");
                if (sm.warps.length > 0) gimmickTags.add("#WARPS");
                if (sm.scrolls.length > 0) gimmickTags.add("#SCROLLS");
                if (sm.speeds.length > 0) gimmickTags.add("#SPEEDS");
                if (sm.fakes.length > 0) gimmickTags.add("#FAKES");
                if (sm.tickcounts.length > 0) gimmickTags.add("#TICKCOUNTS");
                if (sm.combos.length > 0) gimmickTags.add("#COMBOS");
            } else if (targetFormat === "sm") {
                if (sm.warps.length > 0) gimmickTags.add("#WARPS");
                if (sm.scrolls.length > 0) gimmickTags.add("#SCROLLS");
                if (sm.speeds.length > 0) gimmickTags.add("#SPEEDS");
                if (sm.fakes.length > 0) gimmickTags.add("#FAKES");
                if (sm.tickcounts.length > 0) gimmickTags.add("#TICKCOUNTS");
                if (sm.combos.length > 0) gimmickTags.add("#COMBOS");
            }
        }
    }

    const droppedSscGimmicks = [...gimmickTags];
    const nonStandardQuaKeymodes = [...badQuaKeys].sort((a, b) => a - b);
    const warnings: string[] = [];

    if (droppedMines > 0) {
        warnings.push(
            `${droppedMines} mine ${droppedMines === 1 ? "note" : "notes"} will be omitted (.${targetFormat} does not support mines).`,
        );
    }
    if (droppedLifts > 0) {
        warnings.push(
            `${droppedLifts} lift ${droppedLifts === 1 ? "note" : "notes"} will be omitted (.${targetFormat} does not support lifts).`,
        );
    }
    if (convertedRolls > 0) {
        warnings.push(
            `${convertedRolls} roll ${convertedRolls === 1 ? "note" : "notes"} will be converted to standard long notes.`,
        );
    }
    if (droppedFakes > 0) {
        warnings.push(
            `${droppedFakes} unjudgeable fake/warped ${droppedFakes === 1 ? "note" : "notes"} will be omitted in .${targetFormat}.`,
        );
    }
    if (droppedStackedHolds > 0) {
        warnings.push(
            droppedStackedHolds === 1
                ? "1 long note with rices on its body will be lost: StepMania drops it when it loads the chart."
                : `${droppedStackedHolds} long notes with rices on their body will be lost: StepMania drops them when it loads the chart.`,
        );
    }
    if (droppedSscGimmicks.length > 0) {
        const extraNote =
            targetFormat === "osu" || targetFormat === "qua"
                ? " (note timestamps stay synced, but visual gimmick tags are not exported)."
                : " (use .ssc to preserve StepMania 5 gimmicks).";
        warnings.push(
            `Gimmick tags not supported in .${targetFormat}: ${droppedSscGimmicks.join(", ")}${extraNote}`,
        );
    }
    if (nonStandardQuaKeymodes.length > 0) {
        warnings.push(
            `Quaver natively uses 4K and 7K; exporting ${nonStandardQuaKeymodes.map((k) => `${k}K`).join(", ")} may not load in Quaver.`,
        );
    }

    return {
        droppedMines,
        droppedLifts,
        convertedRolls,
        droppedFakes,
        droppedStackedHolds,
        droppedSscGimmicks,
        nonStandardQuaKeymodes,
        warnings,
    };
}

// Shifts every timestamp in a chart by `offsetMs` (non-mutating). The video
// offset and the preview point are left alone on purpose: the offset moves the
// chart against an audio file that is not changed, and both follow the audio.
export function shiftChartTiming(chart: Chart, offsetMs: number): Chart {
    if (!Number.isFinite(offsetMs) || Math.abs(offsetMs) < 1e-6) {
        return chart;
    }

    // The time of a StepMania note before 0 ms is kept at 0: only its beat
    // tells where it is
    const clock = chart.smTiming ? getCachedSmBeatClock(chart.smTiming) : null;
    const timeOf = (savedBeat: number | undefined, ms: number): number => {
        if (!clock || savedBeat === undefined || ms > 0) return ms;
        return Math.min(ms, clock.beatToMs(savedBeat));
    };

    const notes: Note[] = chart.notes.map((n) => {
        const time = Math.max(
            0,
            Math.round(timeOf(n.smBeat, n.time) + offsetMs),
        );
        if (isHoldNote(n)) {
            // A hold inside a warp takes beats but no time
            const minRelease = n.release > n.time ? time + 1 : time;
            const release = Math.max(
                minRelease,
                Math.round(timeOf(n.smEndBeat, n.release) + offsetMs),
            );
            return { ...n, time, release };
        }
        return { ...n, time };
    });

    const timingPoints = chart.timingPoints.map((tp) => ({
        ...tp,
        time: Math.round((tp.time + offsetMs) * 1000) / 1000,
    }));

    const svPoints = chart.svPoints.map((sv) => ({
        ...sv,
        time: Math.round((sv.time + offsetMs) * 1000) / 1000,
    }));

    const breaks = chart.breaks
        .map((br) => ({
            start: Math.max(0, Math.round(br.start + offsetMs)),
            end: Math.round(br.end + offsetMs),
        }))
        .filter((br) => br.end > br.start);

    const bookmarks = chart.bookmarks
        ? chart.bookmarks
              .map((t) => Math.round(t + offsetMs))
              .filter((t) => t >= 0)
        : undefined;

    const smTiming = chart.smTiming
        ? {
              ...cloneSmTiming(chart.smTiming),
              offsetSec:
                  Math.round(
                      (chart.smTiming.offsetSec - offsetMs / 1000) * 1_000_000,
                  ) / 1_000_000,
          }
        : undefined;

    return {
        ...chart,
        notes,
        timingPoints,
        svPoints,
        breaks,
        ...(bookmarks ? { bookmarks } : {}),
        ...(smTiming ? { smTiming } : {}),
    };
}

// .sm / .ssc keep the romanised title and artist in #TITLETRANSLIT /
// #ARTISTTRANSLIT. .osu shows the romanised ones as Title / Artist and keeps
// the originals as TitleUnicode / ArtistUnicode; .qua has no Unicode field,
// so it gets the romanised ones only. The subtitle is not exported.
function romanisedMetadata(meta: Metadata, target: "osu" | "qua"): Metadata {
    const pick = (
        raw: string,
        translit: string | undefined,
    ): { shown: string; unicode?: string } => {
        const roman = translit?.trim() ?? "";
        if (roman === "" || roman === raw) return { shown: raw };
        return { shown: roman, unicode: raw };
    };
    const title = pick(meta.title, meta.titleTranslit);
    const artist = pick(meta.artist, meta.artistTranslit);
    if (title.unicode === undefined && artist.unicode === undefined) {
        return meta;
    }
    return {
        ...meta,
        title: title.shown,
        artist: artist.shown,
        ...(target === "osu"
            ? {
                  titleUnicode: title.unicode ?? meta.title,
                  artistUnicode: artist.unicode ?? meta.artist,
              }
            : {}),
    };
}

// A Quaver key sound at volume 0 is silent, but osu! plays that volume at the
// one of the timing line
export function hasSilentKeySound(note: Note): boolean {
    const sample = parseHitSample(note.sound);
    return sample.filename !== "" && sample.volume === 0;
}

export function adaptChartForFormat(
    chart: Chart,
    targetFormat: ChartFormat,
    offsetMs: number = 0,
    difficulty?: Difficulty,
): Chart {
    const shifted = shiftChartTiming(chart, offsetMs);
    const sourceFormat = chartFormat(shifted);

    const adaptedNotes: Note[] = [];
    for (const source of shifted.notes) {
        let note = source;
        if (
            sourceFormat === "qua" &&
            targetFormat === "osu" &&
            hasSilentKeySound(note)
        ) {
            const { sound: _silent, ...rest } = note;
            note = rest as Note;
        }
        const unjudgeable = isChartNoteUnjudgeable(shifted, note);
        if (unjudgeable && (targetFormat === "osu" || targetFormat === "qua")) {
            continue;
        }
        if (note.type === "mine" && targetFormat === "osu") continue;
        if (
            note.type === "lift" &&
            (targetFormat === "osu" || targetFormat === "qua")
        ) {
            continue;
        }
        if (
            note.type === "roll" &&
            (targetFormat === "osu" || targetFormat === "qua")
        ) {
            adaptedNotes.push({ ...note, type: "ln" });
            continue;
        }
        if (
            (targetFormat === "osu" || targetFormat === "qua") &&
            (note.fake || note.warped)
        ) {
            const { fake: _f, warped: _w, ...clean } = note;
            adaptedNotes.push(clean as Note);
            continue;
        }
        adaptedNotes.push(note);
    }

    const keepOriginal =
        sourceFormat === targetFormat &&
        (targetFormat === "osu" || targetFormat === "qua");

    const romanise =
        (sourceFormat === "sm" || sourceFormat === "ssc") &&
        (targetFormat === "osu" || targetFormat === "qua");

    // The video goes out only where the written file references it: .sm /
    // .ssc (#BGCHANGES) and .osu read from a .osu (writeOsu leaves converted
    // charts without a video line); .qua has no video
    const writesVideo =
        targetFormat === "sm" ||
        targetFormat === "ssc" ||
        (targetFormat === "osu" && keepOriginal);

    const {
        original: _droppedOrig,
        videoFile: _videoFile,
        videoOffsetMs: _videoOffsetMs,
        ...withoutOrig
    } = shifted;
    return {
        ...withoutOrig,
        ...(writesVideo && shifted.videoFile !== undefined
            ? {
                  videoFile: shifted.videoFile,
                  ...(shifted.videoOffsetMs !== undefined
                      ? { videoOffsetMs: shifted.videoOffsetMs }
                      : {}),
              }
            : {}),
        ...(romanise
            ? { metadata: romanisedMetadata(shifted.metadata, targetFormat) }
            : {}),
        ...(keepOriginal && shifted.original
            ? { original: shifted.original }
            : {}),
        ...(difficulty ? { difficulty: { ...difficulty } } : {}),
        ...(targetFormat === "osu" || targetFormat === "qua"
            ? { timingPoints: exportedRedLines(shifted, targetFormat) }
            : {}),
        notes: adaptedNotes,
    };
}

export function collectExportAssets(
    charts: readonly Chart[],
    options: ExportAssetOptions,
): string[] {
    const seen = new Set<string>();
    const assets: string[] = [];

    const add = (raw: string | undefined) => {
        if (!raw) return;
        const clean = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
        // Only a whole ".." segment is traversal ("Song..mp3" is a valid name)
        if (
            !clean ||
            clean.startsWith("/") ||
            clean.split("/").some((seg) => seg === "..")
        ) {
            return;
        }
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        assets.push(clean);
    };

    for (const chart of charts) {
        if (options.includeAudio) add(chart.audioFile);
        if (options.includeBackground) add(chart.backgroundFile);
        if (options.includeVideo) add(chart.videoFile);
        if (options.includeHitsounds) {
            for (const note of chart.notes) {
                if (!note.sound) continue;
                const parsed = parseHitSample(note.sound);
                if (parsed.filename) add(parsed.filename);
            }
        }
    }

    return assets;
}

function allocateUniqueFileName(
    rawName: string,
    ext: string,
    usedLower: Set<string>,
): string {
    const suffix = `.${ext}`;
    const stem = rawName.toLowerCase().endsWith(suffix)
        ? rawName.slice(0, -suffix.length)
        : rawName;
    let candidate = `${stem}${suffix}`;
    let idx = 2;
    while (usedLower.has(candidate.toLowerCase())) {
        candidate = `${stem} (${idx})${suffix}`;
        idx++;
    }
    usedLower.add(candidate.toLowerCase());
    return candidate;
}

export function buildExportPlan(
    charts: readonly Chart[],
    options: BuildExportPlanOptions,
): ExportPlan {
    if (charts.length === 0) {
        throw new Error("No charts selected for export.");
    }

    const targetOpt = getExportTargetOption(options.target);
    const targetFormat = targetOpt.format;
    const offsetMs =
        options.offsetMs !== undefined && Number.isFinite(options.offsetMs)
            ? options.offsetMs
            : 0;

    // Single-file .osu / .qua targets always emit only the primary chart
    const effectiveCharts =
        !targetOpt.isPackage &&
        (targetFormat === "osu" || targetFormat === "qua")
            ? [charts[0]]
            : charts;

    const compatibility = analyzeExportCompatibility(
        effectiveCharts,
        targetFormat,
    );
    const adapted = effectiveCharts.map((c, i) =>
        adaptChartForFormat(
            c,
            targetFormat,
            offsetMs,
            needsOsuDifficulty(c, options.target)
                ? (options.osuDifficulties?.[i] ??
                      options.osuDifficulty ??
                      DEFAULT_CONVERTED_OSU_DIFFICULTY)
                : undefined,
        ),
    );

    const first = adapted[0];
    const folderBase = buildSetFolderName(
        first.metadata.artist,
        first.metadata.title,
    );

    const chartFiles: ExportFileEntry[] = [];
    if (targetFormat === "sm" || targetFormat === "ssc") {
        const fileName = buildChartFileName(
            targetFormat,
            first.metadata.artist,
            first.metadata.title,
            first.metadata.mapper,
            first.metadata.diffName,
        );
        const content =
            targetFormat === "ssc"
                ? exportSscCharts(adapted)
                : exportSmCharts(adapted);
        chartFiles.push({ fileName, content });
    } else {
        const usedLower = new Set<string>();
        for (const c of adapted) {
            const rawName = buildChartFileName(
                targetFormat,
                c.metadata.artist,
                c.metadata.title,
                c.metadata.mapper,
                c.metadata.diffName,
            );
            const fileName = allocateUniqueFileName(
                rawName,
                targetFormat,
                usedLower,
            );
            const content = targetFormat === "qua" ? writeQua(c) : writeOsu(c);
            chartFiles.push({ fileName, content });
        }
    }

    const assetFiles = targetOpt.isPackage
        ? collectExportAssets(adapted, options)
        : [];

    const suggestedFileName = targetOpt.isPackage
        ? `${folderBase}.${targetOpt.extension}`
        : chartFiles[0].fileName;

    return {
        target: options.target,
        format: targetFormat,
        isPackage: targetOpt.isPackage,
        extension: targetOpt.extension,
        suggestedFileName,
        ...(targetOpt.wrapperFolder ? { wrapperFolder: folderBase } : {}),
        chartFiles,
        assetFiles,
        compatibility,
    };
}
