import { detectChartFormat, parseChartText } from "./formats/chartFormat";
import type { Chart, ChartFormat } from "./model";
import { dirName, joinPath } from "./openMap";
import { ensureOriginal, saveMap, type FileOps } from "./saveMap";

function normalizePathKey(p: string): string {
    return p.replace(/\\/g, "/").toLowerCase();
}

// Immutably updates or clears `chart.backgroundFile`. Returns the same object
// reference when unchanged so Undo/Redo never records no-ops.
export function setChartBackground(
    chart: Chart,
    backgroundFile: string | undefined,
): Chart {
    const next = backgroundFile?.trim() || undefined;
    const prev = chart.backgroundFile?.trim() || undefined;
    if (next === prev) return chart;
    if (next === undefined) {
        const { backgroundFile: _removed, ...rest } = chart;
        return rest;
    }
    return { ...chart, backgroundFile: next };
}

// Lists other single-difficulty chart files (.osu or .qua) in the same folder.
export async function listSiblingBackgroundMaps(
    ops: Pick<FileOps, "list">,
    currentMapPath: string,
    format: ChartFormat,
): Promise<string[]> {
    if (format !== "osu" && format !== "qua") return [];
    const ext = `.${format}`;
    const dir = dirName(currentMapPath);
    const currentKey = normalizePathKey(currentMapPath);
    const files = (await ops.list(dir))
        .filter((name) => name.toLowerCase().endsWith(ext))
        .sort((a, b) =>
            a.localeCompare(b, undefined, {
                numeric: true,
                sensitivity: "base",
            }),
        );

    const siblings: string[] = [];
    for (const name of files) {
        const full = joinPath(dir, name);
        if (normalizePathKey(full) === currentKey) continue;
        siblings.push(full);
    }
    return siblings;
}

export interface BackgroundBatchTarget {
    mapPath: string;
    backupDir: string;
}

export interface BackgroundBatchSummary {
    updatedPaths: string[];
    unchangedCount: number;
    errors: string[];
}

// Applies `backgroundFile` (or clears it when undefined) to sibling .osu/.qua
// difficulties in the same set, keeping [original] and dated backups intact.
export async function applyBackgroundToSiblings(
    ops: FileOps,
    targets: readonly BackgroundBatchTarget[],
    backgroundFile: string | undefined,
    now: Date = new Date(),
): Promise<BackgroundBatchSummary> {
    const updatedPaths: string[] = [];
    let unchangedCount = 0;
    const errors: string[] = [];

    for (const target of targets) {
        try {
            const fmt = detectChartFormat(target.mapPath);
            if (fmt !== "osu" && fmt !== "qua") continue;
            const raw = await ops.readText(target.mapPath);
            const parsed = parseChartText(fmt, raw);
            const updated = setChartBackground(parsed, backgroundFile);
            if (updated === parsed) {
                unchangedCount++;
                continue;
            }
            await ensureOriginal(ops, target.mapPath, target.backupDir, parsed);
            const res = await saveMap(
                ops,
                target.mapPath,
                target.backupDir,
                updated,
                now,
                { text: raw },
                true,
            );
            if (res.status === "saved") {
                updatedPaths.push(target.mapPath);
            } else {
                unchangedCount++;
            }
        } catch (e) {
            // Skip non-mania .osu files silently; report unexpected I/O errors
            const msg = e instanceof Error ? e.message : String(e);
            if (/not osu!mania/i.test(msg)) continue;
            errors.push(`${target.mapPath}: ${msg}`);
        }
    }

    return { updatedPaths, unchangedCount, errors };
}
