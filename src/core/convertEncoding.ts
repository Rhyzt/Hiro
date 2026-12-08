import { planBackup } from "./backup";
import {
    detectChartFormat,
    extensionForFormat,
    parseChartText,
} from "./formats/chartFormat";
import type { Chart } from "./model";
import { ensureOriginal, type FileOps } from "./saveMap";
import { decodeLegacy, type LegacyEncoding } from "./textEncoding";

let convertCounter = 0;

export interface LegacyPreview {
    title: string;
    artist: string;
}

// What the title and artist look like if the file is read with `encoding`
export function previewLegacyMetadata(
    bytes: Uint8Array,
    mapPath: string,
    encoding: LegacyEncoding,
): LegacyPreview | null {
    try {
        const chart = parseChartText(
            detectChartFormat(mapPath),
            decodeLegacy(bytes, encoding),
        );
        return { title: chart.metadata.title, artist: chart.metadata.artist };
    } catch {
        return null;
    }
}

// Rewrites a Shift-JIS / Windows-1252 chart file as UTF-8. The original bytes
// are kept twice in the backups (the [original] copy and a dated copy).
export async function convertMapToUtf8(
    ops: FileOps,
    mapPath: string,
    backupDir: string,
    chart: Chart,
    encoding: LegacyEncoding,
    now: Date,
): Promise<string> {
    if (!ops.readBytes) {
        throw new Error("Reading raw bytes is not supported here.");
    }
    const format = detectChartFormat(mapPath);
    const text = decodeLegacy(await ops.readBytes(mapPath), encoding);
    // Refuse to replace the file with something that no longer parses
    parseChartText(format, text);

    await ensureOriginal(ops, mapPath, backupDir, chart);
    const { mapper, title, diffName } = chart.metadata;
    const plan = planBackup(
        await ops.list(backupDir),
        mapper,
        title,
        diffName,
        now,
        extensionForFormat(format),
    );
    await ops.copy(mapPath, `${backupDir}/${plan.create}`);

    const tempPath = `${mapPath}.${now.getTime().toString(36)}c${(convertCounter++).toString(36)}.hiro-tmp`;
    let swapped = false;
    try {
        await ops.writeText(tempPath, text);
        await ops.rename(tempPath, mapPath);
        swapped = true;
    } finally {
        if (!swapped) await ops.remove(tempPath).catch(() => {});
    }
    for (const name of plan.remove) {
        await ops.remove(`${backupDir}/${name}`);
    }
    return text;
}
