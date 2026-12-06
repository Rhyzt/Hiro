import { parseOsu } from "./formats/osu";
import type { Chart } from "./model";
import { isAudioFilePath } from "./newChart";
import { dirName, joinPath } from "./openMap";
import { ensureOriginal, saveMap, type FileOps } from "./saveMap";

export interface MissingAudioSibling {
    mapPath: string;
    fileName: string;
    diffName: string;
    keyCount: number;
}

export interface RelocateTarget {
    mapPath: string;
    backupDir: string;
}

export interface RelocateAudioSummary {
    updatedPaths: string[];
    unchangedCount: number;
    errors: string[];
}

function normalizePathKey(path: string): string {
    const norm = path.replace(/\\/g, "/");
    return /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
}

function normalizeAudioName(name: string): string {
    return name.trim().replace(/\\/g, "/").toLowerCase();
}

export function updateChartAudioFile(
    chart: Chart,
    newAudioFile: string,
): Chart {
    const cleaned = newAudioFile.trim();
    if (!cleaned || cleaned === chart.audioFile) return chart;
    return { ...chart, audioFile: cleaned };
}

// Lists audio files already sitting inside the beatmapset folder next to the .osu.
export async function listFolderAudioCandidates(
    ops: Pick<FileOps, "list">,
    mapPath: string,
): Promise<string[]> {
    const dir = dirName(mapPath);
    const files = await ops.list(dir);
    return files
        .filter((f) => isAudioFilePath(f))
        .sort((a, b) =>
            a.localeCompare(b, undefined, {
                numeric: true,
                sensitivity: "base",
            }),
        );
}

// Finds other osu!mania .osu files in the same folder that reference the exact
// same missing AudioFilename (so the user can fix the whole set in one click).
export async function listSiblingsWithSameMissingAudio(
    ops: Pick<FileOps, "list" | "readText">,
    currentMapPath: string,
    missingAudioFile: string,
): Promise<MissingAudioSibling[]> {
    const dir = dirName(currentMapPath);
    const currentKey = normalizePathKey(currentMapPath);
    const missingKey = normalizeAudioName(missingAudioFile);
    const files = await ops.list(dir);
    const siblings: MissingAudioSibling[] = [];

    for (const fileName of files) {
        if (!fileName.toLowerCase().endsWith(".osu")) continue;
        const mapPath = joinPath(dir, fileName);
        if (normalizePathKey(mapPath) === currentKey) continue;

        try {
            const text = await ops.readText(mapPath);
            const parsed = parseOsu(text);
            if (normalizeAudioName(parsed.audioFile) === missingKey) {
                siblings.push({
                    mapPath,
                    fileName,
                    diffName: parsed.metadata.diffName || fileName,
                    keyCount: parsed.keyCount,
                });
            }
        } catch {
            // Skip non-mania or unreadable files
        }
    }

    siblings.sort(
        (a, b) =>
            a.keyCount - b.keyCount ||
            a.diffName.localeCompare(b.diffName, undefined, {
                numeric: true,
                sensitivity: "base",
            }),
    );
    return siblings;
}

// Updates AudioFilename in one or more .osu files safely via ensureOriginal + saveMap.
export async function applyRelocatedAudio(
    ops: FileOps,
    targets: readonly RelocateTarget[],
    newAudioFile: string,
    now: Date,
): Promise<RelocateAudioSummary> {
    const cleaned = newAudioFile.trim();
    const updatedPaths: string[] = [];
    const errors: string[] = [];
    let unchangedCount = 0;

    if (!cleaned) {
        return {
            updatedPaths,
            unchangedCount,
            errors: ["No replacement audio file was selected."],
        };
    }

    for (const target of targets) {
        try {
            const text = await ops.readText(target.mapPath);
            const parsed = parseOsu(text);
            const next = updateChartAudioFile(parsed, cleaned);
            if (next === parsed) {
                unchangedCount++;
                continue;
            }
            await ensureOriginal(ops, target.mapPath, target.backupDir, parsed);
            const result = await saveMap(
                ops,
                target.mapPath,
                target.backupDir,
                next,
                now,
                { text },
            );
            if (result.status === "saved") {
                updatedPaths.push(target.mapPath);
            } else {
                unchangedCount++;
            }
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            errors.push(`${target.mapPath}: ${msg}`);
        }
    }

    return { updatedPaths, unchangedCount, errors };
}
