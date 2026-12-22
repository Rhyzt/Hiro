import {
    backupStamp,
    backupTag,
    isAutosaveTag,
    ORIGINAL_TAG,
    parseStamp,
} from "./backup";
import {
    detectChartFormat,
    parseChartText,
    type ChartParseOptions,
} from "./formats/chartFormat";
import type { Chart } from "./model";
import {
    sameFileStamp,
    statFile,
    type DiskState,
    type FileOps,
    type FileStamp,
} from "./saveMap";
import { readTextStrict } from "./textEncoding";

export interface BackupVersionEntry {
    fileName: string;
    tag: string;
    isOriginal: boolean;
    // Copy made by an autosave (thinned out over time, see backup.ts)
    isAutosave: boolean;
    savedAt: Date | null;
    keyCount: number;
    noteCount: number;
    lnCount: number;
    timingCount: number;
    svCount: number;
    diffName: string;
    unreadable?: boolean;
}

// `stamp` is set only when the file had to be read; on "unchanged" it lets
// the caller remember the new stamp so the next check can skip the read.
export type ExternalDiskStatus =
    | { status: "unchanged"; stamp?: FileStamp }
    | { status: "missing" }
    | { status: "modified"; text: string; stamp?: FileStamp };

// The disk state the mapper dismissed the "changed outside Hiro" notice for.
// While it stands the notice stays hidden and autosave is paused.
export type DismissedExternalState =
    | { status: "missing" }
    | { status: "modified"; text: string };

// What dismissing the notice remembers (null: nothing left to dismiss)
export function dismissedExternalState(
    disk: ExternalDiskStatus,
): DismissedExternalState | null {
    if (disk.status === "unchanged") return null;
    return disk.status === "missing"
        ? { status: "missing" }
        : { status: "modified", text: disk.text };
}

export function isExternalStateDismissed(
    dismissed: DismissedExternalState | null,
    disk: ExternalDiskStatus,
): boolean {
    if (dismissed === null || dismissed.status !== disk.status) return false;
    return (
        dismissed.status === "missing" ||
        (disk.status === "modified" && disk.text === dismissed.text)
    );
}

function backupPath(backupDir: string, fileName: string): string {
    const cleanDir = backupDir.replace(/[\\/]+$/, "");
    return `${cleanDir}/${fileName}`;
}

// Lists all backup versions for one map (newest dated copies first, original last).
export async function listBackupVersions(
    ops: FileOps,
    backupDir: string,
    options?: ChartParseOptions,
): Promise<BackupVersionEntry[]> {
    const files = await ops.list(backupDir);
    const tagged: { fileName: string; tag: string }[] = [];

    for (const fileName of files) {
        const tag = backupTag(fileName);
        if (tag !== undefined) {
            tagged.push({ fileName, tag });
        }
    }

    tagged.sort((a, b) => {
        const aOrig = a.tag === ORIGINAL_TAG;
        const bOrig = b.tag === ORIGINAL_TAG;
        if (aOrig !== bOrig) return aOrig ? 1 : -1;
        const sa = backupStamp(a.tag);
        const sb = backupStamp(b.tag);
        return sa > sb ? -1 : sa < sb ? 1 : 0;
    });

    const entries: BackupVersionEntry[] = [];
    for (const { fileName, tag } of tagged) {
        const isOriginal = tag === ORIGINAL_TAG;
        const isAutosave = !isOriginal && isAutosaveTag(tag);
        const savedAt = isOriginal ? null : parseStamp(backupStamp(tag));

        try {
            const text = await ops.readText(backupPath(backupDir, fileName));
            const parsed = parseChartText(
                detectChartFormat(fileName),
                text,
                options,
            );
            let lnCount = 0;
            for (const n of parsed.notes) {
                if (n.type === "ln") lnCount++;
            }
            entries.push({
                fileName,
                tag,
                isOriginal,
                isAutosave,
                savedAt,
                keyCount: parsed.keyCount,
                noteCount: parsed.notes.length,
                lnCount,
                timingCount: parsed.timingPoints.length,
                svCount: parsed.svPoints.length,
                diffName: parsed.metadata.diffName,
            });
        } catch {
            entries.push({
                fileName,
                tag,
                isOriginal,
                isAutosave,
                savedAt,
                keyCount: 0,
                noteCount: 0,
                lnCount: 0,
                timingCount: 0,
                svCount: 0,
                diffName: "",
                unreadable: true,
            });
        }
    }

    return entries;
}

// Loads and parses a specific backup file so it can be restored into the editor.
export async function loadBackupVersion(
    ops: FileOps,
    backupDir: string,
    fileName: string,
    options?: ChartParseOptions,
): Promise<Chart> {
    const text = await readTextStrict(ops, backupPath(backupDir, fileName));
    return parseChartText(detectChartFormat(fileName), text, options);
}

// Checks whether the open map file on disk was modified or removed outside Hiro.
// Same modification time and size as the known stamp: unchanged, no read.
// Otherwise the text decides (a touched but identical file is still unchanged).
export async function checkExternalDiskChange(
    ops: FileOps,
    mapPath: string,
    known: DiskState,
): Promise<ExternalDiskStatus> {
    if (!(await ops.exists(mapPath))) {
        return { status: "missing" };
    }
    const stamp = await statFile(ops, mapPath);
    if (stamp && known.stamp && sameFileStamp(stamp, known.stamp)) {
        return { status: "unchanged" };
    }
    const onDisk = await ops.readText(mapPath);
    if (onDisk === known.text) {
        return stamp ? { status: "unchanged", stamp } : { status: "unchanged" };
    }
    return stamp
        ? { status: "modified", text: onDisk, stamp }
        : { status: "modified", text: onDisk };
}
