import { defaultSmStepTypeForKeys } from "./formats/sm";
import type { LibraryKind } from "./library";
import { clampDiffStat } from "./mapMeta";
import type { Chart, ChartFormat, OriginalData } from "./model";
import { createEmptySmTiming } from "./smTiming";

export const MIN_NEW_BPM = 1;
export const MAX_NEW_BPM = 10000;

export const DEFAULT_NEW_HP = 8;
export const DEFAULT_NEW_OD = 8;
export const SM_DIFFICULTY_SLOTS = [
    "Beginner",
    "Easy",
    "Medium",
    "Hard",
    "Challenge",
    "Edit",
] as const;

const OSU_KEYMODES = Array.from({ length: 18 }, (_, i) => i + 1);
const QUA_KEYMODES = [4, 7] as const;
const SM_KEYMODES = [3, 4, 5, 6, 7, 8, 9, 10] as const;

export function supportedKeymodesForFormat(
    format: ChartFormat,
): readonly number[] {
    switch (format) {
        case "qua":
            return QUA_KEYMODES;
        case "sm":
        case "ssc":
            return SM_KEYMODES;
        case "osu":
        default:
            return OSU_KEYMODES;
    }
}

export function defaultFormatForLibraryKind(
    kind: LibraryKind | undefined,
): ChartFormat {
    switch (kind) {
        case "quaver":
            return "qua";
        case "stepmania":
            return "ssc";
        case "osu-stable":
        case "hiro":
        default:
            return "osu";
    }
}

const AUDIO_EXTENSIONS = new Set(["mp3", "ogg", "wav", "flac", "m4a"]);
const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "bmp"]);

function fileExtension(path: string): string {
    const dot = path.lastIndexOf(".");
    return dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
}

export function isAudioFilePath(path: string): boolean {
    return AUDIO_EXTENSIONS.has(fileExtension(path));
}

export function isImageFilePath(path: string): boolean {
    return IMAGE_EXTENSIONS.has(fileExtension(path));
}

export interface NewChartInput {
    format?: ChartFormat;
    title: string;
    artist: string;
    mapper: string;
    diffName: string;
    keyCount: number;
    bpm: number;
    meter: number;
    hp: number;
    od: number;
    smDifficultySlot?: string;
    smMeter?: number;
    audioFile: string;
    backgroundFile?: string;
}

export function clampNewBpm(bpm: number): number {
    if (!Number.isFinite(bpm) || bpm <= 0) return 120;
    const clamped = Math.min(MAX_NEW_BPM, Math.max(MIN_NEW_BPM, bpm));
    return Math.round(clamped * 1000) / 1000;
}

export function clampKeyCount(keys: number): number {
    if (!Number.isFinite(keys)) return 4;
    return Math.min(18, Math.max(1, Math.round(keys)));
}

export function clampMeter(meter: number): number {
    if (!Number.isFinite(meter)) return 4;
    return Math.min(16, Math.max(1, Math.round(meter)));
}

// Strips characters illegal in Windows file names and collapses spaces.
export function sanitizeNamePart(raw: string, fallback: string): string {
    const cleaned = raw
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^\.+|\.+$/g, "");
    return cleaned || fallback;
}

export function buildSetFolderName(artist: string, title: string): string {
    const a = artist.trim();
    const t = title.trim();
    const raw = a && t ? `${a} - ${t}` : t || a || "New Beatmap";
    return sanitizeNamePart(raw, "New Beatmap").slice(0, 80);
}

export function buildOsuFileName(
    artist: string,
    title: string,
    mapper: string,
    diffName: string,
): string {
    const a = sanitizeNamePart(artist, "Unknown Artist");
    const t = sanitizeNamePart(title, "Untitled");
    const m = sanitizeNamePart(mapper, "Mapper");
    const d = sanitizeNamePart(diffName, "Normal");
    const base = `${a} - ${t} (${m}) [${d}]`.slice(0, 140).trim();
    return `${base}.osu`;
}

export function buildChartFileName(
    format: ChartFormat,
    artist: string,
    title: string,
    mapper: string,
    diffName: string,
): string {
    if (format === "osu") {
        return buildOsuFileName(artist, title, mapper, diffName);
    }
    const a = sanitizeNamePart(artist, "Unknown Artist");
    const t = sanitizeNamePart(title, "Untitled");
    const d = sanitizeNamePart(diffName, "Normal");
    if (format === "qua") {
        const base = `${a} - ${t} [${d}]`.slice(0, 120).trim();
        return `${base}.qua`;
    }
    const base = sanitizeNamePart(title, "Untitled").slice(0, 80).trim();
    return `${base}.${format}`;
}

// Strips the extension from an audio file name to suggest a default title.
export function titleFromAudioFile(fileName: string): string {
    return fileName.replace(/\.[^./\\]+$/, "").trim();
}

export function createNewChart(input: NewChartInput): Chart {
    const audioFile = input.audioFile.trim();
    if (!audioFile) {
        throw new Error("An audio file is required to create a new chart.");
    }

    const format: ChartFormat = input.format ?? "osu";
    const allowedKeys = supportedKeymodesForFormat(format);
    const rawKeys = clampKeyCount(input.keyCount);
    const keyCount = allowedKeys.includes(rawKeys)
        ? rawKeys
        : allowedKeys.includes(4)
          ? 4
          : allowedKeys[0];
    const bpm = clampNewBpm(input.bpm);
    const meter = clampMeter(input.meter);
    const hp = clampDiffStat(input.hp);
    const od = clampDiffStat(input.od);
    const backgroundFile = input.backgroundFile?.trim() || undefined;
    const title =
        input.title.trim() || titleFromAudioFile(audioFile) || "Untitled";
    const artist = input.artist.trim() || "Unknown Artist";
    const mapper = input.mapper.trim() || "Mapper";
    const diffName = input.diffName.trim() || `${keyCount}K`;

    if (format === "sm" || format === "ssc") {
        const difficultySlot = input.smDifficultySlot?.trim() || "Challenge";
        const smMeter =
            input.smMeter !== undefined && Number.isFinite(input.smMeter)
                ? Math.min(99, Math.max(1, Math.round(input.smMeter)))
                : 1;
        const smTiming = createEmptySmTiming(0, bpm);
        if (meter !== 4) {
            smTiming.timeSignatures = [
                { beat: 0, numerator: meter, denominator: 4 },
            ];
        }
        if (format === "ssc") {
            smTiming.splitTiming = false;
        }
        const stepType = defaultSmStepTypeForKeys(keyCount);
        const original: OriginalData =
            format === "sm"
                ? {
                      format: "sm",
                      rawText: "",
                      chartIndex: 0,
                      stepType,
                      description: input.diffName.trim(),
                      difficultySlot,
                      meter: smMeter,
                      radar: "0,0,0,0,0",
                      initialTitle: title,
                      hasSubtitle: false,
                      hasStopsOrDelays: false,
                      initialTimingPoints: [{ time: 0, bpm, meter }],
                  }
                : {
                      format: "ssc",
                      chartIndex: 0,
                      stepType,
                      description: input.diffName.trim(),
                      difficultySlot,
                      meter: smMeter,
                      radar: "0,0,0,0,0",
                      initialTitle: title,
                      hasSubtitle: false,
                      hasSplitTiming: false,
                  };

        return {
            keyCount,
            metadata: {
                title,
                artist,
                mapper,
                diffName:
                    input.diffName.trim() || `${difficultySlot} ${smMeter}`,
                source: "",
                tags: [],
            },
            difficulty: { hp: 8, od: 8 },
            audioFile,
            ...(backgroundFile ? { backgroundFile } : {}),
            original,
            timingPoints: [{ time: 0, bpm, meter }],
            smTiming,
            svPoints: [],
            breaks: [],
            notes: [],
        };
    }

    const original: OriginalData | undefined =
        format === "qua"
            ? {
                  format: "qua",
                  bpmDoesNotAffectSv: false,
                  initialScrollVelocity: 1,
              }
            : undefined;

    return {
        keyCount,
        metadata: {
            title,
            artist,
            mapper,
            diffName,
            source: "",
            tags: [],
        },
        difficulty: { hp, od },
        audioFile,
        ...(backgroundFile ? { backgroundFile } : {}),
        ...(original ? { original } : {}),
        timingPoints: [{ time: 0, bpm, meter }],
        svPoints: [],
        breaks: [],
        notes: [],
    };
}
