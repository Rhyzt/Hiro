import { parseOsu } from "./formats/osu";
import { parseSmCharts, peekSmMusicFile } from "./formats/sm";
import { parseHitSample } from "./hitsounds";
import {
    chartToLibraryEntry,
    type LibraryMapEntry,
    type LibrarySource,
} from "./library";
import type { Chart } from "./model";
import { buildSetFolderName } from "./newChart";
import { parseQuaWithReport } from "./formats/qua";
import { relativePathInside } from "./openMap";
import type { FileOps } from "./saveMap";
import { NotUtf8Error, readTextStrict } from "./textEncoding";

export type ImportFileKind = "osu" | "package" | "qua" | "sm";

export interface ExtractedChartPackage {
    folderName: string;
    folderPath: string;
    osuPaths: string[];
    quaPaths: string[];
    smPaths: string[];
    audioFiles: string[];
}

export interface ConvertedOsuFile {
    fileName: string;
    content: string;
}

export interface FinalizedImportResult {
    folderName: string;
    entries: LibraryMapEntry[];
    skippedNonMania: number;
    quaMapPaths: string[];
}

export function classifyImportPath(path: string): ImportFileKind | null {
    const lower = path.trim().toLowerCase();
    if (lower.endsWith(".osu")) return "osu";
    if (
        lower.endsWith(".osz") ||
        lower.endsWith(".qp") ||
        lower.endsWith(".zip")
    ) {
        return "package";
    }
    if (lower.endsWith(".qua")) return "qua";
    if (lower.endsWith(".sm") || lower.endsWith(".ssc")) return "sm";
    return null;
}

function baseName(path: string): string {
    const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return idx === -1 ? path : path.slice(idx + 1);
}

function collectReferencedAssets(charts: readonly Chart[]): string[] {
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
        add(chart.audioFile);
        add(chart.backgroundFile);
        add(chart.videoFile);
        for (const note of chart.notes) {
            if (!note.sound) continue;
            const parsed = parseHitSample(note.sound);
            if (parsed.filename) add(parsed.filename);
        }
    }

    return assets;
}

function patchEmptySmMusic(text: string, audioFile: string): string {
    if (!audioFile) return text;
    if (/#MUSIC\s*:\s*;/i.test(text)) {
        return text.replace(/#MUSIC\s*:\s*;/i, `#MUSIC:${audioFile};`);
    }
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    return `#MUSIC:${audioFile};${eol}${text}`;
}

function patchEmptyQuaAudio(text: string, audioFile: string): string {
    if (!audioFile) return text;
    if (/^AudioFile\s*:\s*['"]?\s*['"]?\s*$/m.test(text)) {
        return text.replace(
            /^AudioFile\s*:\s*['"]?\s*['"]?\s*$/m,
            `AudioFile: ${audioFile}`,
        );
    }
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    return `AudioFile: ${audioFile}${eol}${text}`;
}

// The library entry of an imported chart. Its folder is the one of its own
// file relative to the library, as the Rust scanners name it
// (relative_folder_name): a package can hold several songs in subfolders.
export function importedEntry(
    library: LibrarySource,
    mapPath: string,
    importFolder: string,
    chart: Chart,
    nowMs: number,
): LibraryMapEntry {
    const relative = relativePathInside(library.rootPath, mapPath);
    const slash = relative?.lastIndexOf("/") ?? -1;
    const folderName =
        relative !== null && slash > 0 ? relative.slice(0, slash) : importFolder;
    const packEnd = folderName.indexOf("/");
    return {
        ...chartToLibraryEntry(library, mapPath, folderName, chart, nowMs),
        ...(library.kind === "stepmania" && packEnd > 0
            ? { packName: folderName.slice(0, packEnd) }
            : {}),
    };
}

// The library entry of a chart Hiro wrote into a folder the library already
// lists: named like its siblings, so it joins their set. `indexed` is the
// library seen from the folder its scanner names the songs from.
export function siblingEntry(
    indexed: LibrarySource,
    mapPath: string,
    chart: Chart,
    chartIndex?: number,
): LibraryMapEntry {
    return {
        // "(root)" is the scanner's name for files right in the songs folder
        ...importedEntry(indexed, mapPath, "(root)", chart, Date.now()),
        ...(chartIndex !== undefined ? { chartIndex } : {}),
    };
}

// Null when the file is not valid UTF-8: it is indexed as is, never rewritten
async function readStrictOrNull(
    ops: Pick<FileOps, "readText" | "readTextStrict">,
    path: string,
): Promise<string | null> {
    try {
        return await readTextStrict(ops, path);
    } catch (e) {
        if (e instanceof NotUtf8Error) return null;
        throw e;
    }
}

// Processes an already-extracted .osz / .qp / .zip folder:
// - Keeps .osu (Mode 3), .qua, .sm, and .ssc files in their native format
//   without generating duplicate .osu files.
// - Fills empty AudioFile / #MUSIC fields in-place when a fallback audio exists.
// - Returns LibraryMapEntry items ready to upsert into the Library Explorer.
export async function finalizeExtractedPackage(
    ops: Pick<FileOps, "readText" | "readTextStrict" | "writeText">,
    library: LibrarySource,
    extracted: ExtractedChartPackage,
    nowMs: number = Date.now(),
): Promise<FinalizedImportResult> {
    const entries: LibraryMapEntry[] = [];
    const quaMapPaths: string[] = [];

    let skippedNonMania = 0;

    for (const osuPath of extracted.osuPaths) {
        try {
            const text = await ops.readText(osuPath);
            const chart = parseOsu(text);
            entries.push(
                importedEntry(
                    library,
                    osuPath,
                    extracted.folderName,
                    chart,
                    nowMs,
                ),
            );
        } catch {
            skippedNonMania++;
        }
    }

    const fallbackAudio = extracted.audioFiles[0] ?? "";

    for (const quaPath of extracted.quaPaths) {
        try {
            let text = await ops.readText(quaPath);
            let res = parseQuaWithReport(text);
            if (!res.chart.audioFile && fallbackAudio) {
                const strict = await readStrictOrNull(ops, quaPath);
                if (strict !== null) {
                    text = patchEmptyQuaAudio(strict, fallbackAudio);
                    await ops.writeText(quaPath, text);
                    res = parseQuaWithReport(text);
                }
            }
            quaMapPaths.push(quaPath);
            entries.push(
                importedEntry(
                    library,
                    quaPath,
                    extracted.folderName,
                    res.chart,
                    nowMs,
                ),
            );
        } catch {
            // Skip unreadable or invalid .qua files
        }
    }

    // Prefer .sm over identical .ssc duplicates (while keeping unique .ssc gimmick diffs)
    const orderedSmPaths = [...extracted.smPaths].sort((a, b) => {
        const aSsc = a.toLowerCase().endsWith(".ssc") ? 1 : 0;
        const bSsc = b.toLowerCase().endsWith(".ssc") ? 1 : 0;
        if (aSsc !== bSsc) return aSsc - bSsc;
        return a.localeCompare(b);
    });

    const seenSmFingerprints = new Set<string>();
    for (const smPath of orderedSmPaths) {
        try {
            let text = await ops.readText(smPath);
            if (!peekSmMusicFile(text) && fallbackAudio) {
                const strict = await readStrictOrNull(ops, smPath);
                if (strict !== null) {
                    text = patchEmptySmMusic(strict, fallbackAudio);
                    await ops.writeText(smPath, text);
                }
            }
            const parsedList = parseSmCharts(text);
            for (const item of parsedList) {
                const sm = item.chart.smTiming;
                const hasSscGimmicks = Boolean(
                    sm &&
                    (sm.delays.length > 0 ||
                        sm.warps.length > 0 ||
                        sm.scrolls.some((s) => Math.abs(s.value - 1) > 1e-3) ||
                        sm.speeds.length > 0 ||
                        sm.fakes.length > 0),
                );
                const entry = importedEntry(
                    library,
                    smPath,
                    extracted.folderName,
                    item.chart,
                    nowMs,
                );
                // Only within one song folder: two songs of a pack can have
                // the same difficulty name and note count
                const fp = `${entry.folderName.toLowerCase()}|${item.chart.keyCount}|${item.chart.metadata.diffName.trim().toLowerCase()}|${item.chart.notes.length}|${hasSscGimmicks ? 1 : 0}`;
                if (seenSmFingerprints.has(fp)) continue;
                seenSmFingerprints.add(fp);

                entries.push({ ...entry, chartIndex: item.chartIndex });
            }
        } catch {
            // Skip unreadable .sm / .ssc files
        }
    }

    if (entries.length === 0) {
        throw new Error(
            "No playable osu!mania, Quaver (.qua), or StepMania (.sm/.ssc) charts were found in this package.",
        );
    }

    return {
        // The folder the Library shows after the import
        folderName: entries[0].folderName,
        entries,
        skippedNonMania,
        quaMapPaths,
    };
}

export interface ImportedChartSource {
    folderName: string;
    folderPath: string;
    importedWholeFolder: boolean;
    primaryMapPath: string;
    osuPaths: string[];
    quaPaths: string[];
    smPaths: string[];
    audioFiles: string[];
}

export interface PreparedNativeChartImport {
    folderBaseName: string;
    assetFiles: string[];
}

export interface IndexedImportedSource {
    folderName: string;
    importedWholeFolder: boolean;
    primaryMapPath: string;
    entries: LibraryMapEntry[];
    quaMapPaths: string[];
    skippedNonMania: number;
}

// Validates a chart file before importing and collects its fallback folder name
// plus referenced media assets (used when the file is imported as a loose chart).
export function prepareNativeChartImport(
    sourcePath: string,
    text: string,
): PreparedNativeChartImport {
    const kind = classifyImportPath(sourcePath);
    const charts: Chart[] = [];

    if (kind === "osu") {
        charts.push(parseOsu(text));
    } else if (kind === "qua") {
        charts.push(parseQuaWithReport(text).chart);
    } else if (kind === "sm") {
        for (const item of parseSmCharts(text)) {
            charts.push(item.chart);
        }
    } else {
        throw new Error(`Unsupported chart format: ${baseName(sourcePath)}`);
    }

    if (charts.length === 0) {
        throw new Error("No playable charts were found in the selected file.");
    }

    const first = charts[0];
    return {
        folderBaseName: buildSetFolderName(
            first.metadata.artist,
            first.metadata.title,
        ),
        assetFiles: collectReferencedAssets(charts),
    };
}

// Indexes all imported native-format chart files (.osu, .qua, .sm, .ssc) inside
// the newly created beatmapset folder without converting their format.
export async function indexImportedChartSource(
    ops: Pick<FileOps, "readText">,
    library: LibrarySource,
    imported: ImportedChartSource,
    nowMs: number = Date.now(),
): Promise<IndexedImportedSource> {
    const entries: LibraryMapEntry[] = [];
    const quaMapPaths: string[] = [];
    let skippedNonMania = 0;

    for (const osuPath of imported.osuPaths) {
        try {
            const text = await ops.readText(osuPath);
            const chart = parseOsu(text);
            entries.push(
                importedEntry(
                    library,
                    osuPath,
                    imported.folderName,
                    chart,
                    nowMs,
                ),
            );
        } catch {
            skippedNonMania++;
        }
    }

    for (const quaPath of imported.quaPaths) {
        try {
            const text = await ops.readText(quaPath);
            const res = parseQuaWithReport(text);
            quaMapPaths.push(quaPath);
            entries.push(
                importedEntry(
                    library,
                    quaPath,
                    imported.folderName,
                    res.chart,
                    nowMs,
                ),
            );
        } catch {
            // Skip unreadable or non-VSRG .qua files
        }
    }

    // Prioritize the primary file first so if a folder has both .sm and .ssc
    // with identical difficulties, the selected file's format wins deduplication.
    const primaryLower = imported.primaryMapPath.toLowerCase();
    const orderedSmPaths = [...imported.smPaths].sort((a, b) => {
        const aPrim = a.toLowerCase() === primaryLower ? 0 : 1;
        const bPrim = b.toLowerCase() === primaryLower ? 0 : 1;
        if (aPrim !== bPrim) return aPrim - bPrim;
        return a.localeCompare(b);
    });

    const seenSmFingerprints = new Set<string>();
    for (const smPath of orderedSmPaths) {
        try {
            const text = await ops.readText(smPath);
            const parsedList = parseSmCharts(text);
            for (const item of parsedList) {
                const entry = importedEntry(
                    library,
                    smPath,
                    imported.folderName,
                    item.chart,
                    nowMs,
                );
                const fp = `${entry.folderName.toLowerCase()}|${item.chart.keyCount}|${item.chart.metadata.diffName.trim().toLowerCase()}|${item.chart.notes.length}`;
                if (seenSmFingerprints.has(fp)) continue;
                seenSmFingerprints.add(fp);
                entries.push({ ...entry, chartIndex: item.chartIndex });
            }
        } catch {
            // Skip unreadable .sm/.ssc files
        }
    }

    if (entries.length === 0) {
        throw new Error(
            "No playable osu!mania, Quaver (.qua), or StepMania (.sm/.ssc) charts were found.",
        );
    }

    return {
        folderName: entries[0].folderName,
        importedWholeFolder: imported.importedWholeFolder,
        primaryMapPath: imported.primaryMapPath,
        entries,
        quaMapPaths,
        skippedNonMania,
    };
}
