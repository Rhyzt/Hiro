import { planBackup } from "./backup";
import { detectChartFormat, extensionForFormat } from "./formats/chartFormat";
import {
    parseSmChartAt,
    parseSmCharts,
    removeSmChartFromText,
} from "./formats/sm";
import { ensureOriginal, type FileOps } from "./saveMap";
import { readTextStrict } from "./textEncoding";

// How one library difficulty is deleted: its whole file (.osu / .qua, or a
// .sm / .ssc holding a single chart), or only its chart inside a .sm / .ssc
export type ChartDeletePlan =
    { kind: "file" } | { kind: "chart"; chartIndex: number };

export interface DeletableChartEntry {
    chartIndex?: number;
    keyCount: number;
    diffName: string;
}

// Throws when the library lists the chart at a different position than the
// file holds it (e.g. an outdated cache), so the wrong chart is never removed
export function planSmChartDeletion(
    text: string,
    entry: DeletableChartEntry,
): ChartDeletePlan {
    if (parseSmCharts(text).length <= 1) return { kind: "file" };
    const index = entry.chartIndex ?? 0;
    const resolved = parseSmChartAt(text, index, {
        keyCount: entry.keyCount,
        diffName: entry.diffName,
    });
    if (resolved.chartIndex !== index) {
        throw new Error(
            `[${entry.diffName}] is listed at a different position than it has in its file, so Hiro will not remove it. Rescan the library and try again.`,
        );
    }
    return { kind: "chart", chartIndex: index };
}

// Cuts one chart out of a multi-chart .sm / .ssc file on disk. Keeps the
// [original] copy and a dated backup, writes through a temporary file and
// checks that every other chart survives unchanged before replacing the file.
// Returns the new file text.
export async function removeSmChartOnDisk(
    ops: FileOps,
    mapPath: string,
    backupDir: string,
    chartIndex: number,
    now: Date = new Date(),
): Promise<string> {
    const format = detectChartFormat(mapPath);
    if (format !== "sm" && format !== "ssc") {
        throw new Error(`Expected a .sm or .ssc file, got .${format}`);
    }

    const text = await readTextStrict(ops, mapPath);
    const before = parseSmCharts(text);
    const target = before.find((c) => c.chartIndex === chartIndex);
    if (!target) throw new Error("This chart is no longer in its file.");
    if (before.length < 2) {
        throw new Error("This is the only chart in its file.");
    }

    const nextText = removeSmChartFromText(text, chartIndex);
    if (nextText === null) {
        throw new Error("This chart is no longer in its file.");
    }
    const after = parseSmCharts(nextText);
    const kept = before.filter((c) => c !== target);
    // Display names are not compared: duplicates get " (2)" suffixes that
    // may legitimately change once a chart is gone
    const sameOthers =
        after.length === kept.length &&
        after.every(
            (c, i) =>
                c.stepType === kept[i].stepType &&
                c.difficultySlot === kept[i].difficultySlot &&
                c.meter === kept[i].meter &&
                c.description === kept[i].description &&
                c.chart.keyCount === kept[i].chart.keyCount &&
                c.chart.notes.length === kept[i].chart.notes.length,
        );
    if (!sameOthers) {
        throw new Error(
            "Removing this chart would change the other charts of the file. Nothing was changed.",
        );
    }

    await ensureOriginal(ops, mapPath, backupDir, before[0].chart);

    const tempPath = `${mapPath}.${now.getTime().toString(36)}.hiro-tmp`;
    let toRemove: string[] = [];
    let swapped = false;
    try {
        await ops.writeText(tempPath, nextText);
        if ((await ops.readText(tempPath)) !== nextText) {
            throw new Error(
                "The new file did not read back correctly. Nothing was changed.",
            );
        }
        await ops.makeDir(backupDir);
        const { mapper, title, diffName } = target.chart.metadata;
        const plan = planBackup(
            await ops.list(backupDir),
            mapper,
            title,
            diffName,
            now,
            extensionForFormat(format),
        );
        await ops.copy(mapPath, `${backupDir}/${plan.create}`);
        toRemove = plan.remove;
        await ops.rename(tempPath, mapPath);
        swapped = true;
    } finally {
        if (!swapped) await ops.remove(tempPath).catch(() => {});
    }

    for (const name of toRemove) {
        await ops.remove(`${backupDir}/${name}`).catch(() => {});
    }
    return nextText;
}
