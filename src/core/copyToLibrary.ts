import { detectChartFormat } from "./formats/chartFormat";
import {
    findListedSmChart,
    parseSmCharts,
    removeSmChartFromText,
} from "./formats/sm";
import type { ImportedChartSource } from "./importPackage";
import type { LibraryKind, LibrarySource } from "./library";
import type { CopiedChartFile } from "./mapData";
import type { ChartFormat } from "./model";
import { dirName, joinPath, relativePathInside } from "./openMap";
import { decodeUtf8Lossy } from "./textEncoding";

export type CopyScope = "set" | "chart";

// Same answer as library_reads_ext in workspace.rs. osu!lazer keeps its maps
// in its own store, so nothing is ever copied into it.
const FORMATS_BY_KIND: Readonly<Record<LibraryKind, readonly ChartFormat[]>> = {
    hiro: ["osu", "qua", "sm", "ssc"],
    "osu-stable": ["osu"],
    quaver: ["qua"],
    stepmania: ["sm", "ssc"],
    "osu-lazer": [],
};

const CHART_FILE = /\.(osu|qua|sm|ssc)$/i;

export function isChartFileName(name: string): boolean {
    return CHART_FILE.test(name);
}

// Libraries that read every one of these chart files
export function copyDestinations(
    libraries: readonly LibrarySource[],
    chartFiles: readonly string[],
): LibrarySource[] {
    const formats = new Set(chartFiles.map((p) => detectChartFormat(p)));
    return libraries.filter((lib) =>
        [...formats].every((f) => FORMATS_BY_KIND[lib.kind].includes(f)),
    );
}

// Rust's answer to resolve_song_destination
export interface SongDestination {
    targetRoot: string;
    folderBase: string;
}

export interface SongPacks {
    packs: string[];
    hasLooseSongs: boolean;
}

// Pack the dialog starts on: the last one used, else the first one. "" puts
// the song right in the songs folder; null means there is none to pick yet.
export function initialPack(
    { packs, hasLooseSongs }: SongPacks,
    lastUsed: string | undefined,
): string | null {
    if (lastUsed === "" && hasLooseSongs) return "";
    const known = packs.find(
        (p) => p.toLowerCase() === lastUsed?.toLowerCase(),
    );
    return known ?? packs[0] ?? (hasLooseSongs ? "" : null);
}

// What Rust reports after copying: like an import, plus what it left out
export interface CopiedToLibrary extends ImportedChartSource {
    folderBase: string;
    missingAssets: string[];
    skippedLinks: string[];
}

// Every chart file of a copy with the one it was made from (a copy keeps names
// and subfolders). `cutIndex`: the only chart that was taken from its file.
export function copiedChartFiles(
    copied: Pick<
        CopiedToLibrary,
        "folderPath" | "osuPaths" | "quaPaths" | "smPaths"
    >,
    sourceMapPath: string,
    cutIndex: number | null,
): CopiedChartFile[] {
    const sourceDir = dirName(sourceMapPath);
    const files: CopiedChartFile[] = [];
    for (const to of [
        ...copied.osuPaths,
        ...copied.quaPaths,
        ...copied.smPaths,
    ]) {
        const rel = relativePathInside(copied.folderPath, to);
        if (rel === null) continue;
        files.push({
            from: joinPath(sourceDir, rel),
            to,
            ...(cutIndex !== null ? { cutIndex } : {}),
        });
    }
    return files;
}

function bytesToBinaryString(bytes: Uint8Array): string {
    let out = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        out += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return out;
}

export interface IsolatedSmChart {
    // Position the chart has in its file
    chartIndex: number;
    // The file with only that chart, as one character per byte so that a file
    // in an old encoding keeps every byte. null: it has no other one.
    text: string | null;
}

export function isolateSmChart(
    bytes: Uint8Array,
    entry: { chartIndex?: number; keyCount: number; diffName?: string },
): IsolatedSmChart {
    const text = decodeUtf8Lossy(bytes);
    const found = findListedSmChart(text, entry.chartIndex ?? 0, {
        keyCount: entry.keyCount,
        diffName: entry.diffName,
    });
    if (found === null) {
        throw new Error(
            `[${entry.diffName ?? ""}] is listed at a different position than it has in its file, and its name does not tell which one it is. Copy the whole set instead.`,
        );
    }
    const index = found.chartIndex;

    const whole = bytesToBinaryString(bytes);
    let cut = whole;
    for (;;) {
        const next = removeSmChartFromText(cut, index + 1);
        if (next === null) break;
        cut = next;
    }
    for (let i = index - 1; i >= 0; i--) {
        cut = removeSmChartFromText(cut, i) ?? cut;
    }
    if (cut === whole) return { chartIndex: index, text: null };

    const left = parseSmCharts(cut);
    if (
        left.length !== 1 ||
        left[0].chart.keyCount !== found.chart.keyCount ||
        left[0].chart.notes.length !== found.chart.notes.length
    ) {
        throw new Error(
            `[${found.chart.metadata.diffName}] could not be separated from the other charts of its file. Copy the whole set instead.`,
        );
    }
    return { chartIndex: index, text: cut };
}
