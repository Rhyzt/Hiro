import {
    backupFileName,
    hasOriginal,
    ORIGINAL_TAG,
    planBackup,
    type BackupKind,
} from "./backup";
import {
    detectChartFormat,
    extensionForFormat,
    parseChartText,
    resolvedChartIndex,
    serializeChartText,
} from "./formats/chartFormat";
import {
    assertSscSplitTimingSupported,
    smExpectedNoteTimes,
    type SmWriteReport,
} from "./formats/sm";
import {
    isNoteTypeSupported,
    type Chart,
    type ChartFormat,
    type NoteType,
} from "./model";
import { readTextStrict } from "./textEncoding";

const NOTE_TYPE_LABELS: Record<NoteType, readonly [string, string]> = {
    rice: ["normal note", "normal notes"],
    ln: ["long note", "long notes"],
    roll: ["roll", "rolls"],
    mine: ["mine", "mines"],
    lift: ["lift", "lifts"],
};

// Notes the format has no way to store, counted per type
export function countUnsupportedNotes(
    chart: Chart,
    format: ChartFormat,
): Map<NoteType, number> {
    const counts = new Map<NoteType, number>();
    for (const n of chart.notes) {
        if (!isNoteTypeSupported(format, n.type)) {
            counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
        }
    }
    return counts;
}

// Fake notes the format cannot mark as fake: they are written as normal notes
export function countUnstorableFakes(chart: Chart, format: ChartFormat): number {
    if (format === "sm" || format === "ssc") return 0;
    let count = 0;
    for (const n of chart.notes) {
        if (n.fake && isNoteTypeSupported(format, n.type)) count++;
    }
    return count;
}

export class UnsupportedNotesError extends Error {
    format: ChartFormat;
    counts: ReadonlyMap<NoteType, number>;

    constructor(format: ChartFormat, counts: ReadonlyMap<NoteType, number>) {
        const list = [...counts]
            .map(
                ([type, n]) =>
                    `${n} ${NOTE_TYPE_LABELS[type][n === 1 ? 0 : 1]}`,
            )
            .join(", ");
        super(
            `.${format} files cannot store ${list}. Remove them before ` +
                "saving (the Chart Checker lists them). Nothing was changed.",
        );
        this.name = "UnsupportedNotesError";
        this.format = format;
        this.counts = counts;
    }
}

// Last-modified time and size of a file, used to skip reading unchanged files
export interface FileStamp {
    mtimeMs: number;
    size: number;
}

export interface FileOps {
    exists(path: string): Promise<boolean>;
    // Optional: null when the platform cannot report a modification time
    stat?(path: string): Promise<FileStamp | null>;
    makeDir(path: string): Promise<void>;
    list(dir: string): Promise<string[]>; // file names; [] if the dir is missing
    readText(path: string): Promise<string>;
    // Throws NotUtf8Error instead of replacing invalid bytes (see textEncoding.ts)
    readTextStrict?(path: string): Promise<string>;
    readBytes?(path: string): Promise<Uint8Array>;
    writeText(path: string, content: string): Promise<void>;
    // Optional: like writeText, but the data is flushed to disk before it
    // resolves. Used for the temporary file a save renames into place.
    writeTextSynced?(path: string, content: string): Promise<void>;
    copy(from: string, to: string): Promise<void>;
    rename(from: string, to: string): Promise<void>; // replaces an existing target
    remove(path: string): Promise<void>;
}

// Called when a map is opened: keeps the very first version Hiro saw.
export async function ensureOriginal(
    ops: FileOps,
    mapPath: string,
    backupDir: string,
    chart: Chart,
): Promise<void> {
    await ops.makeDir(backupDir);
    if (hasOriginal(await ops.list(backupDir))) return;

    const ext = extensionForFormat(detectChartFormat(mapPath));
    const { mapper, title, diffName } = chart.metadata;
    const name = backupFileName(mapper, title, diffName, ORIGINAL_TAG, ext);
    await ops.copy(mapPath, `${backupDir}/${name}`);
}

let tempCounter = 0;

// What must survive a write + re-read of a chart file
interface SaveSummary {
    keyCount: number;
    laneCounts: number[];
    typeCounts: Map<string, number>;
    noteTimes: number[];
    timingTimes: number[];
}

// Parsed times are whole milliseconds; in-memory ones may be fractional
const SAVE_TIME_TOLERANCE_MS = 1;

function summarizeChart(chart: Chart): SaveSummary {
    const laneCounts = new Array<number>(chart.keyCount).fill(0);
    const typeCounts = new Map<string, number>();
    for (const n of chart.notes) {
        if (n.lane >= 0 && n.lane < laneCounts.length) laneCounts[n.lane]++;
        typeCounts.set(n.type, (typeCounts.get(n.type) ?? 0) + 1);
    }
    return {
        keyCount: chart.keyCount,
        laneCounts,
        typeCounts,
        noteTimes: chart.notes.map((n) => n.time).sort((a, b) => a - b),
        timingTimes: chart.timingPoints
            .map((t) => t.time)
            .sort((a, b) => a - b),
    };
}

function sameTimes(a: readonly number[], b: readonly number[]): boolean {
    return (
        a.length === b.length &&
        a.every((t, i) => Math.abs(t - b[i]) <= SAVE_TIME_TOLERANCE_MS)
    );
}

// Counts per lane and per note type must match, and so must note and timing
// line times. For .sm / .ssc the expected note times are the ones snapped to
// the 1/192 grid the writer uses (see smExpectedNoteTimes).
function sameSaveSummary(
    read: SaveSummary,
    expected: SaveSummary,
): boolean {
    if (read.keyCount !== expected.keyCount) return false;
    if (read.laneCounts.some((c, i) => c !== expected.laneCounts[i])) {
        return false;
    }
    for (const type of new Set([
        ...read.typeCounts.keys(),
        ...expected.typeCounts.keys(),
    ])) {
        if (read.typeCounts.get(type) !== expected.typeCounts.get(type)) {
            return false;
        }
    }
    if (!sameTimes(read.noteTimes, expected.noteTimes)) return false;
    return (
        expected.timingTimes.length === 0 ||
        sameTimes(read.timingTimes, expected.timingTimes)
    );
}

export interface DiskState {
    readonly text: string | undefined;
    // Stamp of the file holding `text`, when known. Always taken before the
    // read (or from the temp file before it is renamed into place), so a stale
    // stamp can only cause an extra read, never hide a change.
    readonly stamp?: FileStamp;
}

// Never throws: a failed stat just means the caller falls back to reading
export async function statFile(
    ops: FileOps,
    path: string,
): Promise<FileStamp | undefined> {
    if (!ops.stat) return undefined;
    try {
        return (await ops.stat(path)) ?? undefined;
    } catch {
        return undefined;
    }
}

export function sameFileStamp(a: FileStamp, b: FileStamp): boolean {
    return a.mtimeMs === b.mtimeMs && a.size === b.size;
}

function diskState(text: string, stamp: FileStamp | undefined): DiskState {
    return stamp ? { text, stamp } : { text };
}

// movedNotes: .sm / .ssc notes the writer had to move to the next free row
// of their lane (overlapping notes); always 0 for .osu / .qua
export type SaveResult =
    | { status: "saved"; known: DiskState; movedNotes: number }
    | { status: "unchanged"; known: DiskState; movedNotes: number }
    | { status: "conflict" };

export async function saveMap(
    ops: FileOps,
    mapPath: string,
    backupDir: string,
    chart: Chart,
    now: Date,
    known: DiskState,
    force: boolean = false,
    ignoreDiskBase: boolean = false,
    // Autosaves get their own, thinned-out backup tier (see backup.ts)
    backupKind: BackupKind = "manual",
): Promise<SaveResult> {
    const format = detectChartFormat(mapPath);
    // The writer would drop them and the read-back would only report a
    // generic mismatch, so name what cannot be stored before writing anything
    const unsupported = countUnsupportedNotes(chart, format);
    if (unsupported.size > 0) {
        throw new UnsupportedNotesError(format, unsupported);
    }

    // Unique per save so two overlapping saves never share a temporary file
    const tempPath = `${mapPath}.${now.getTime().toString(36)}${(tempCounter++).toString(36)}.hiro-tmp`;
    const ext = extensionForFormat(format);

    // 0. Look at the file as it is on disk right now (stamp before the read)
    let onDisk: string | undefined;
    let onDiskStamp: FileStamp | undefined;
    if (await ops.exists(mapPath)) {
        onDiskStamp = await statFile(ops, mapPath);
        onDisk = await readTextStrict(ops, mapPath);
    }

    // Someone else changed the file since we last read or wrote it
    if (!force && onDisk !== undefined && onDisk !== known.text) {
        return { status: "conflict" };
    }

    const diskBase = ignoreDiskBase ? undefined : onDisk;
    // Checked here and not in the writer: crash recovery must always get text
    if (format === "ssc" && chart.smTiming?.splitTiming) {
        const baseText =
            diskBase ??
            (chart.original?.format === "ssc"
                ? chart.original.rawText
                : undefined);
        if (baseText) assertSscSplitTimingSupported(baseText);
    }

    const smReport: SmWriteReport = { movedNotes: 0 };
    const newText = serializeChartText(format, chart, diskBase, smReport);
    const movedNotes = smReport.movedNotes;

    // Nothing to save: the disk already has exactly this version
    if (onDisk === newText) {
        return {
            status: "unchanged",
            known: diskState(newText, onDiskStamp),
            movedNotes,
        };
    }

    let toRemove: string[] = [];
    let swapped = false;
    let writtenStamp: FileStamp | undefined;
    try {
        // 1. Write the new version under a temporary name; the real file is
        // untouched. Flushed to disk when the platform can, so the rename in
        // step 4 never swaps in data that a power loss would wipe.
        if (ops.writeTextSynced) {
            await ops.writeTextSynced(tempPath, newText);
        } else {
            await ops.writeText(tempPath, newText);
        }

        // 2. Read it back; if it does not match, stop before touching the real file
        const check = parseChartText(format, await ops.readText(tempPath), {
            chartIndex: resolvedChartIndex(chart),
            keyCount: chart.keyCount,
            diffName: chart.metadata.diffName,
        });
        const read = summarizeChart(check);
        const expected = summarizeChart(chart);
        if (format === "sm" || format === "ssc") {
            if (movedNotes > 0) {
                // Notes pushed to the next free row really move: the writer
                // already reported them, so only counts are compared
                read.noteTimes = expected.noteTimes;
            } else {
                expected.noteTimes = smExpectedNoteTimes(chart).sort(
                    (a, b) => a - b,
                );
            }
        }
        if (!sameSaveSummary(read, expected)) {
            throw new Error(
                "The saved file did not read back correctly. Nothing was changed.",
            );
        }

        // 3. Copy the version currently on disk into the backups
        if (onDisk !== undefined) {
            await ops.makeDir(backupDir);
            const { mapper, title, diffName } = chart.metadata;
            const plan = planBackup(
                await ops.list(backupDir),
                mapper,
                title,
                diffName,
                now,
                ext,
                backupKind,
            );
            await ops.copy(mapPath, `${backupDir}/${plan.create}`);
            toRemove = plan.remove;
        }

        // 4. Swap the new version into place (a single rename). A rename keeps
        // the modification time, so the temp file's stamp is the final one.
        writtenStamp = await statFile(ops, tempPath);
        await ops.rename(tempPath, mapPath);
        swapped = true;
    } finally {
        // Whatever went wrong, never leave the temporary file behind
        if (!swapped) {
            await ops.remove(tempPath).catch(() => {});
        }
    }

    // 5. Only now delete the backups that are no longer needed. Best effort:
    // the map is already saved, so a locked backup (antivirus, OneDrive)
    // must not turn a good save into a reported failure
    for (const name of toRemove) {
        await ops.remove(`${backupDir}/${name}`).catch(() => {});
    }
    return {
        status: "saved",
        known: diskState(newText, writtenStamp),
        movedNotes,
    };
}

// An autosave never brings back a map file that was removed on disk: the
// caller shows the notice and the mapper decides
export async function autosaveMap(
    ops: FileOps,
    mapPath: string,
    backupDir: string,
    chart: Chart,
    now: Date,
    known: DiskState,
): Promise<SaveResult | { status: "missing" }> {
    if (!(await ops.exists(mapPath))) return { status: "missing" };
    return saveMap(
        ops,
        mapPath,
        backupDir,
        chart,
        now,
        known,
        false,
        false,
        "auto",
    );
}
