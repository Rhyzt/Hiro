import {
    detectChartFormat,
    parseChartText,
    type ChartParseOptions,
} from "./formats/chartFormat";
import type { Chart, ChartFormat } from "./model";
import { statFile, type DiskState, type FileOps } from "./saveMap";
import { NotUtf8Error, readTextStrict } from "./textEncoding";

const AUDIO_EXTENSIONS = [".ogg", ".mp3", ".wav", ".flac", ".m4a"];

export interface OpenedMap {
    chart: Chart;
    format: ChartFormat;
    readOnly: boolean;
    nonUtf8: boolean; // the file is not valid UTF-8; opened read-only
    known: DiskState; // what the file contained when we read it
    audioPath: string;
    backgroundPath: string | undefined; // undefined: show a black background
    videoPath: string | undefined;
}

export class MissingAudioError extends Error {
    fileName: string;
    mapPath: string;
    title: string;
    diffName: string;

    constructor(
        fileName: string,
        details?: { mapPath?: string; title?: string; diffName?: string },
    ) {
        super(
            (fileName === ""
                ? "This map has no audio: its file does not name one. "
                : `This map has no audio: the file "${fileName}" was not found next to it. `) +
                "Hiro cannot open a map from the library without its audio.",
        );
        this.name = "MissingAudioError";
        this.fileName = fileName;
        this.mapPath = details?.mapPath ?? "";
        this.title = details?.title ?? "";
        this.diffName = details?.diffName ?? "";
    }
}

export function dirName(path: string): string {
    return path.replace(/[\\/][^\\/]*$/, "");
}

export function joinPath(dir: string, name: string): string {
    const sep = dir.includes("\\") ? "\\" : "/";
    const cleanDir = dir.replace(/[\\/]+$/, "");
    return `${cleanDir}${sep}${name}`;
}

export function relativePathInside(
    root: string,
    filePath: string,
): string | null {
    const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
    const normFile = filePath.replace(/\\/g, "/");
    if (normRoot === "") return null;

    const caseInsensitive = /^[a-zA-Z]:/.test(normRoot);
    const cmpRoot = caseInsensitive ? normRoot.toLowerCase() : normRoot;
    const cmpFile = caseInsensitive ? normFile.toLowerCase() : normFile;

    if (!cmpFile.startsWith(`${cmpRoot}/`)) return null;
    return normFile.slice(normRoot.length + 1);
}

async function resolveFileInDir(
    ops: FileOps,
    dir: string,
    fileName: string,
): Promise<string | undefined> {
    if (!fileName) return undefined;
    const direct = joinPath(dir, fileName);
    if (await ops.exists(direct)) return direct;

    if (!fileName.includes("/") && !fileName.includes("\\")) {
        const lower = fileName.toLowerCase();
        const entries = await ops.list(dir).catch(() => []);
        const match = entries.find((e) => e.toLowerCase() === lower);
        if (match) return joinPath(dir, match);
    }
    return undefined;
}

export interface OpenMapOptions extends ChartParseOptions {
    forceReadOnly?: boolean;
    mediaOverride?: {
        audioPath?: string;
        backgroundPath?: string;
        videoPath?: string;
    };
}

export async function openMap(
    ops: FileOps,
    mapPath: string,
    options?: OpenMapOptions,
): Promise<OpenedMap> {
    const format = detectChartFormat(mapPath);
    // A file that is not UTF-8 opens read-only so saving can never write the
    // replacement characters back to disk
    let text: string;
    let nonUtf8 = false;
    // Taken before the read: if the file changes in between, the watcher
    // sees a different stamp and reads it again
    const stamp = await statFile(ops, mapPath);
    try {
        text = await readTextStrict(ops, mapPath);
    } catch (e) {
        if (!(e instanceof NotUtf8Error)) throw e;
        text = await ops.readText(mapPath);
        nonUtf8 = true;
    }
    const chart = parseChartText(format, text, options);
    const dir = dirName(mapPath);

    let audioPath: string | undefined;
    let backgroundPath: string | undefined;
    let videoPath: string | undefined;

    if (options?.mediaOverride) {
        audioPath = options.mediaOverride.audioPath || undefined;
        backgroundPath = options.mediaOverride.backgroundPath || undefined;
        videoPath = options.mediaOverride.videoPath || undefined;
    } else {
        audioPath = await resolveFileInDir(ops, dir, chart.audioFile);

        // StepMania fallback: when #MUSIC is blank, pick the first audio file in the folder
        if (
            !audioPath &&
            chart.audioFile === "" &&
            (format === "sm" || format === "ssc")
        ) {
            const entries = await ops.list(dir).catch(() => []);
            const fallback = entries.find((name) => {
                const lower = name.toLowerCase();
                return AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
            });
            if (fallback) {
                audioPath = joinPath(dir, fallback);
            }
        }

        backgroundPath = chart.backgroundFile
            ? await resolveFileInDir(ops, dir, chart.backgroundFile)
            : undefined;
        videoPath = chart.videoFile
            ? await resolveFileInDir(ops, dir, chart.videoFile)
            : undefined;
    }

    if (!audioPath) {
        throw new MissingAudioError(chart.audioFile, {
            mapPath,
            title: chart.metadata.title,
            diffName: chart.metadata.diffName,
        });
    }

    return {
        chart,
        format,
        readOnly: Boolean(options?.forceReadOnly) || nonUtf8,
        nonUtf8,
        known: stamp ? { text, stamp } : { text },
        audioPath,
        backgroundPath,
        videoPath,
    };
}
