import { detectChartFormat, parseChartText } from "./formats/chartFormat";
import {
    listSiblingBackgroundMaps,
    type BackgroundBatchSummary,
    type BackgroundBatchTarget,
} from "./mapBackground";
import type { Chart, ChartFormat } from "./model";
import { ensureOriginal, saveMap, type FileOps } from "./saveMap";

// Longest preview start / length editable from the Inspector (the same cap
// collab ops have, see MAX_TIME_MS in collab/chartOps.ts)
export const MAX_PREVIEW_MS = 24 * 60 * 60 * 1000;

// Immutably sets the preview point (whole ms, clamped to the start of the
// song) or removes it. Returns the same object reference when unchanged so
// Undo/Redo never records no-ops.
export function setChartPreviewTime(
    chart: Chart,
    timeMs: number | undefined,
): Chart {
    if (timeMs === undefined) {
        if (chart.previewTimeMs === undefined) return chart;
        const { previewTimeMs: _removed, ...rest } = chart;
        return rest;
    }
    if (!Number.isFinite(timeMs)) return chart;
    const next = Math.round(Math.min(MAX_PREVIEW_MS, Math.max(0, timeMs)));
    if (next === chart.previewTimeMs) return chart;
    return { ...chart, previewTimeMs: next };
}

// Same for #SAMPLELENGTH. StepMania ignores the start of a preview that lasts
// 0, so 0 or less goes back to the game's default (no tag).
export function setChartPreviewLength(
    chart: Chart,
    lengthMs: number | undefined,
): Chart {
    if (lengthMs !== undefined && !Number.isFinite(lengthMs)) return chart;
    const next = Math.round(Math.min(MAX_PREVIEW_MS, lengthMs ?? 0));
    if (next <= 0) {
        if (chart.previewLengthMs === undefined) return chart;
        const { previewLengthMs: _removed, ...rest } = chart;
        return rest;
    }
    if (next === chart.previewLengthMs) return chart;
    return { ...chart, previewLengthMs: next };
}

// "01:23.456"
export function formatPreviewPoint(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const pad = (value: number, length: number) =>
        String(value).padStart(length, "0");
    return `${pad(Math.floor(safe / 60000), 2)}:${pad(
        Math.floor((safe % 60000) / 1000),
        2,
    )}.${pad(safe % 1000, 3)}`;
}

function sameAudioFile(a: string, b: string): boolean {
    const key = (name: string) =>
        name.trim().replace(/\\/g, "/").toLowerCase();
    return key(a) === key(b);
}

function isNotManiaError(e: unknown): boolean {
    return /not osu!mania/i.test(e instanceof Error ? e.message : String(e));
}

// The other .osu / .qua difficulties of the folder that play the same audio
// file. Rates live in the same folder with their own audio, where the same
// position is another moment of the song.
export async function listSiblingPreviewMaps(
    ops: Pick<FileOps, "list" | "readText">,
    currentMapPath: string,
    format: ChartFormat,
    audioFile: string,
): Promise<string[]> {
    const siblings: string[] = [];
    for (const path of await listSiblingBackgroundMaps(
        ops,
        currentMapPath,
        format,
    )) {
        try {
            const parsed = parseChartText(format, await ops.readText(path));
            if (sameAudioFile(parsed.audioFile, audioFile)) siblings.push(path);
        } catch (e) {
            // An unreadable file stays listed, so applying reports its error
            if (!isNotManiaError(e)) siblings.push(path);
        }
    }
    return siblings;
}

// Applies the preview point (or its removal when undefined) to sibling
// .osu/.qua difficulties, keeping [original] and dated backups intact.
export async function applyPreviewToSiblings(
    ops: FileOps,
    targets: readonly BackgroundBatchTarget[],
    previewTimeMs: number | undefined,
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
            const updated = setChartPreviewTime(parsed, previewTimeMs);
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
            if (isNotManiaError(e)) continue;
            const msg = e instanceof Error ? e.message : String(e);
            errors.push(`${target.mapPath}: ${msg}`);
        }
    }

    return { updatedPaths, unchangedCount, errors };
}
