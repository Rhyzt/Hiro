// Last-resort recovery when the UI crashes: the open chart lives in React
// state, which is lost when the tree unmounts. The chart session registers a
// getter here (a plain module, outside React), so the error boundary can still
// write the unsaved chart into the map's backups, where Version History lists
// it like any other dated copy.

import { backupFileName, formatStamp } from "../core/backup";
import {
    extensionForFormat,
    serializeChartText,
} from "../core/formats/chartFormat";
import type { Chart, ChartFormat } from "../core/model";
import type { FileOps } from "../core/saveMap";

export interface RecoverySnapshot {
    chart: Chart;
    format: ChartFormat;
    // Text currently on disk (keeps sibling .sm / .ssc charts and unknown tags)
    baseText: string | undefined;
    backupDir: string;
    dirty: boolean;
    readOnly: boolean;
}

type SnapshotGetter = () => RecoverySnapshot | null;

let getter: SnapshotGetter | null = null;

export function registerRecoverySource(fn: SnapshotGetter): () => void {
    getter = fn;
    return () => {
        if (getter === fn) getter = null;
    };
}

export function currentRecoverySnapshot(): RecoverySnapshot | null {
    try {
        return getter?.() ?? null;
    } catch {
        return null;
    }
}

// Writes the chart as a dated backup and returns the file name, or null when
// there is nothing to protect (no map, read-only or no unsaved changes).
// Never throws: it runs while the app is already failing.
export async function writeEmergencyBackup(
    ops: FileOps,
    snapshot: RecoverySnapshot | null,
    now: Date = new Date(),
): Promise<string | null> {
    if (!snapshot || snapshot.readOnly || !snapshot.dirty) return null;
    try {
        const { chart, format, baseText, backupDir } = snapshot;
        const text = serializeChartText(format, chart, baseText);
        const { mapper, title, diffName } = chart.metadata;
        const name = backupFileName(
            mapper,
            title,
            diffName,
            formatStamp(now),
            extensionForFormat(format),
        );
        await ops.makeDir(backupDir);
        await ops.writeText(`${backupDir}/${name}`, text);
        return name;
    } catch (e) {
        console.error("[hiro] emergency backup failed", e);
        return null;
    }
}

let globalHandlersInstalled = false;

// Uncaught errors outside React (event handlers, timers, promises) do not
// unmount the UI; they are logged so they are not silently lost
export function installGlobalErrorLogging(): void {
    if (globalHandlersInstalled) return;
    globalHandlersInstalled = true;
    window.addEventListener("error", (event) => {
        console.error("[hiro] uncaught error", event.error ?? event.message);
    });
    window.addEventListener("unhandledrejection", (event) => {
        console.error("[hiro] unhandled promise rejection", event.reason);
    });
}
