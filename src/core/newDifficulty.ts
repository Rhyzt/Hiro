import {
    appendSmDifficulty,
    appendSscDifficulty,
    defaultSmStepTypeForKeys,
    type SmParsedChart,
} from "./formats/sm";
import { clampDiffStat } from "./mapMeta";
import {
    chartFormat,
    OSU_ONLY_META_KEYS,
    pickMetaKeys,
    SM_ONLY_META_KEYS,
    type Chart,
    type ChartFormat,
    type Note,
    type OriginalData,
    type SmTimingData,
} from "./model";
import {
    clampKeyCount,
    clampMeter,
    clampNewBpm,
    supportedKeymodesForFormat,
} from "./newChart";
import {
    ensureOriginal,
    saveMap,
    type DiskState,
    type FileOps,
} from "./saveMap";
import {
    buildSmBeatClock,
    cloneSmTiming,
    createEmptySmTiming,
} from "./smTiming";

export interface NewDifficultyOptions {
    diffName: string;
    mapper: string;
    keyCount: number;
    hp: number;
    od: number;
    smDifficultySlot: string;
    smMeter: number;
    inheritTiming: boolean;
    includeSvs: boolean;
    includeNotes: boolean;
    initialBpm: number;
    initialMeter: number;
}

function clampSmMeter(meter: number): number {
    if (!Number.isFinite(meter)) return 1;
    return Math.min(99, Math.max(1, Math.round(meter)));
}

export function chartHasSmGimmicks(smTiming?: SmTimingData): boolean {
    if (!smTiming) return false;
    return (
        smTiming.stops.length > 0 ||
        smTiming.delays.length > 0 ||
        smTiming.warps.length > 0 ||
        smTiming.scrolls.length > 0 ||
        smTiming.speeds.length > 0 ||
        smTiming.fakes.length > 0 ||
        smTiming.tickcounts.length > 0 ||
        smTiming.combos.length > 0
    );
}

function cloneNotesWithFreshIds(notes: readonly Note[]): Note[] {
    return notes.map((n, idx) => ({ ...n, id: idx + 1 }));
}

function stripSmGimmicks(timing: SmTimingData): SmTimingData {
    return {
        ...cloneSmTiming(timing),
        stops: [],
        delays: [],
        warps: [],
        scrolls: [],
        speeds: [],
        fakes: [],
        tickcounts: [],
        combos: [],
    };
}

// Preserves song-level .osu settings (PreviewTime, AudioLeadIn, SampleSet,
// video events) while dropping per-difficulty identifiers like BeatmapID.
function buildSiblingOsuOriginal(source: Chart): OriginalData | undefined {
    if (source.original?.format !== "osu") return undefined;
    const srcSections = source.original.sections;
    const sections: Record<string, string[]> = {};

    const keepGeneralKeys = new Set([
        "AudioLeadIn",
        "PreviewTime",
        "Countdown",
        "SampleSet",
        "StackLeniency",
        "LetterboxInBreaks",
        "SpecialStyle",
        "WidescreenStoryboard",
    ]);
    const genLines = (srcSections["General"] ?? []).filter((line) => {
        const idx = line.indexOf(":");
        if (idx === -1) return false;
        return keepGeneralKeys.has(line.slice(0, idx).trim());
    });
    if (genLines.length > 0) sections["General"] = genLines;

    const keepMetaKeys = new Set([
        "TitleUnicode",
        "ArtistUnicode",
        "BeatmapSetID",
    ]);
    const metaLines = (srcSections["Metadata"] ?? []).filter((line) => {
        const idx = line.indexOf(":");
        if (idx === -1) return false;
        return keepMetaKeys.has(line.slice(0, idx).trim());
    });
    if (metaLines.length > 0) sections["Metadata"] = metaLines;

    // Keep video lines from [Events] (background is emitted cleanly from chart.backgroundFile)
    const videoLines = (srcSections["Events"] ?? []).filter((line) => {
        const trimmed = line.trim();
        return /^Video\s*,/i.test(trimmed) || /^1\s*,/.test(trimmed);
    });
    if (videoLines.length > 0) sections["Events"] = videoLines;

    if (Object.keys(sections).length === 0) return undefined;
    return { format: "osu", sections };
}

export function buildSiblingDifficultyChart(
    source: Chart,
    options: NewDifficultyOptions,
): Chart {
    const format: ChartFormat = chartFormat(source);
    const allowedKeys = supportedKeymodesForFormat(format);
    const rawKeys = clampKeyCount(options.keyCount);
    const keyCount = allowedKeys.includes(rawKeys)
        ? rawKeys
        : allowedKeys.includes(source.keyCount)
          ? source.keyCount
          : allowedKeys[0];

    const canCopyNotes = options.includeNotes && keyCount === source.keyCount;
    const mapper = options.mapper.trim() || source.metadata.mapper || "Mapper";
    const bpm = clampNewBpm(options.initialBpm);
    const meter = clampMeter(options.initialMeter);

    const mediaFields = {
        audioFile: source.audioFile,
        ...(source.backgroundFile
            ? { backgroundFile: source.backgroundFile }
            : {}),
        ...(source.videoFile ? { videoFile: source.videoFile } : {}),
        ...(source.videoOffsetMs !== undefined
            ? { videoOffsetMs: source.videoOffsetMs }
            : {}),
        ...(source.previewTimeMs !== undefined
            ? { previewTimeMs: source.previewTimeMs }
            : {}),
        ...(source.previewLengthMs !== undefined
            ? { previewLengthMs: source.previewLengthMs }
            : {}),
    };

    if (format === "sm" || format === "ssc") {
        const difficultySlot = options.smDifficultySlot.trim() || "Challenge";
        const smMeter = clampSmMeter(options.smMeter);
        const description = options.diffName.trim();
        const diffName = description || `${difficultySlot} ${smMeter}`;
        const stepType = defaultSmStepTypeForKeys(keyCount);

        let smTiming: SmTimingData;
        if (format === "sm") {
            // .sm shares a single song-level timing section across all difficulties
            smTiming = source.smTiming
                ? cloneSmTiming(source.smTiming)
                : createEmptySmTiming(
                      source.timingPoints[0]
                          ? -source.timingPoints[0].time / 1000
                          : 0,
                      source.timingPoints[0]?.bpm ?? bpm,
                  );
        } else if (options.inheritTiming) {
            const base = source.smTiming
                ? cloneSmTiming(source.smTiming)
                : createEmptySmTiming(0, source.timingPoints[0]?.bpm ?? bpm);
            smTiming = options.includeSvs ? base : stripSmGimmicks(base);
        } else {
            smTiming = {
                ...createEmptySmTiming(0, bpm),
                ...(meter !== 4
                    ? {
                          timeSignatures: [
                              { beat: 0, numerator: meter, denominator: 4 },
                          ],
                      }
                    : {}),
                splitTiming: true,
            };
        }

        const clock = buildSmBeatClock(smTiming, 0);
        const original: OriginalData =
            format === "sm"
                ? {
                      format: "sm",
                      rawText: "",
                      chartIndex: 0,
                      stepType,
                      description,
                      difficultySlot,
                      meter: smMeter,
                      radar: "0,0,0,0,0",
                      hasStopsOrDelays:
                          smTiming.stops.length > 0 ||
                          smTiming.delays.length > 0 ||
                          smTiming.warps.length > 0,
                      initialTimingPoints: clock.timingPoints.map((tp) => ({
                          ...tp,
                      })),
                  }
                : {
                      format: "ssc",
                      chartIndex: 0,
                      stepType,
                      description,
                      difficultySlot,
                      meter: smMeter,
                      radar: "0,0,0,0,0",
                      hasSplitTiming: Boolean(smTiming.splitTiming),
                  };

        return {
            keyCount,
            metadata: {
                title: source.metadata.title,
                artist: source.metadata.artist,
                mapper,
                diffName,
                source: source.metadata.source,
                tags: [...source.metadata.tags],
                ...pickMetaKeys(source.metadata, SM_ONLY_META_KEYS),
            },
            difficulty: { hp: 8, od: 8 },
            ...mediaFields,
            original,
            timingPoints: clock.timingPoints,
            smTiming,
            svPoints: [],
            breaks: [],
            notes: canCopyNotes ? cloneNotesWithFreshIds(source.notes) : [],
        };
    }

    const diffName = options.diffName.trim() || `${keyCount}K`;
    const timingPoints = options.inheritTiming
        ? source.timingPoints.map((tp) => ({
              ...tp,
              ...(tp.sound ? { sound: { ...tp.sound } } : {}),
          }))
        : [{ time: 0, bpm, meter }];

    const svPoints =
        options.inheritTiming && options.includeSvs
            ? source.svPoints.map((sv) => ({
                  ...sv,
                  ...(sv.sound ? { sound: { ...sv.sound } } : {}),
              }))
            : [];

    const breaks = canCopyNotes ? source.breaks.map((b) => ({ ...b })) : [];
    const bookmarks =
        options.inheritTiming && source.bookmarks && source.bookmarks.length > 0
            ? [...source.bookmarks]
            : undefined;

    if (format === "qua") {
        const srcQua =
            source.original?.format === "qua" ? source.original : undefined;
        const original: OriginalData = {
            format: "qua",
            bpmDoesNotAffectSv: srcQua?.bpmDoesNotAffectSv ?? false,
            initialScrollVelocity: srcQua?.initialScrollVelocity ?? 1,
            ...(srcQua?.hasScratchKey && keyCount === source.keyCount
                ? { hasScratchKey: true }
                : {}),
        };

        return {
            keyCount,
            metadata: {
                title: source.metadata.title,
                artist: source.metadata.artist,
                mapper,
                diffName,
                source: source.metadata.source,
                tags: [...source.metadata.tags],
            },
            difficulty: { hp: 8, od: 8 },
            ...mediaFields,
            original,
            timingPoints,
            svPoints,
            breaks: [],
            notes: canCopyNotes ? cloneNotesWithFreshIds(source.notes) : [],
        };
    }

    // .osu
    const hp = clampDiffStat(options.hp);
    const od = clampDiffStat(options.od);
    const osuOriginal = buildSiblingOsuOriginal(source);

    return {
        keyCount,
        metadata: {
            title: source.metadata.title,
            artist: source.metadata.artist,
            mapper,
            diffName,
            source: source.metadata.source,
            tags: [...source.metadata.tags],
            ...pickMetaKeys(source.metadata, OSU_ONLY_META_KEYS),
        },
        difficulty: { hp, od },
        ...mediaFields,
        ...(osuOriginal ? { original: osuOriginal } : {}),
        timingPoints,
        svPoints,
        breaks,
        ...(bookmarks ? { bookmarks } : {}),
        notes: canCopyNotes ? cloneNotesWithFreshIds(source.notes) : [],
    };
}

export interface AppendSmOnDiskResult {
    updatedText: string;
    chartIndex: number;
    parsed: SmParsedChart;
}

// Safely appends a new difficulty to an existing .sm or .ssc file on disk,
// keeping [original] and dated backups via atomic saveMap. `known` is the text
// the editor last read or wrote: if the file changed since (another editor),
// nothing is written and the caller is told, instead of accepting the
// external version silently.
export async function appendSmOrSscDifficultyOnDisk(
    ops: FileOps,
    mapPath: string,
    backupDir: string,
    currentChart: Chart,
    newChart: Chart,
    known: DiskState,
    now: Date = new Date(),
): Promise<AppendSmOnDiskResult> {
    const format = chartFormat(newChart);
    if (format !== "sm" && format !== "ssc") {
        throw new Error(`Expected .sm or .ssc chart, got .${format}`);
    }

    await ensureOriginal(ops, mapPath, backupDir, currentChart);
    const onDisk = await ops.readText(mapPath);
    const appended =
        format === "sm"
            ? appendSmDifficulty(onDisk, newChart)
            : appendSscDifficulty(onDisk, newChart);

    if (known.text !== undefined && onDisk !== known.text) {
        throw new Error(
            "The chart file was changed outside Hiro. Reload it before adding a difficulty.",
        );
    }

    const saved = await saveMap(
        ops,
        mapPath,
        backupDir,
        appended.parsed.chart,
        now,
        { text: onDisk },
        false,
        true,
    );
    if (saved.status === "conflict") {
        throw new Error(
            "The chart file was changed outside Hiro. Reload it before adding a difficulty.",
        );
    }

    const updatedText = saved.known.text ?? appended.text;
    return {
        updatedText,
        chartIndex: appended.chartIndex,
        parsed: appended.parsed,
    };
}
