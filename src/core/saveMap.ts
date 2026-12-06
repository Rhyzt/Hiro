import {
    backupFileName,
    hasOriginal,
    ORIGINAL_TAG,
    planBackup,
} from "./backup";
import {
    detectChartFormat,
    extensionForFormat,
    isReadOnlyFormat,
    parseChartText,
    ReadOnlyFormatError,
    resolvedChartIndex,
    serializeChartText,
} from "./formats/chartFormat";
import type { Chart } from "./model";

export interface FileOps {
    exists(path: string): Promise<boolean>;
    makeDir(path: string): Promise<void>;
    list(dir: string): Promise<string[]>; // file names; [] if the dir is missing
    readText(path: string): Promise<string>;
    writeText(path: string, content: string): Promise<void>;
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

export interface DiskState {
    readonly text: string | undefined;
}

export type SaveResult =
    | { status: "saved"; known: DiskState }
    | { status: "unchanged"; known: DiskState }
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
): Promise<SaveResult> {
    const format = detectChartFormat(mapPath);
    if (isReadOnlyFormat(format)) {
        throw new ReadOnlyFormatError(format);
    }

    const tempPath = `${mapPath}.hiro-tmp`;
    const ext = extensionForFormat(format);

    // 0. Look at the file as it is on disk right now
    const onDisk = (await ops.exists(mapPath))
        ? await ops.readText(mapPath)
        : undefined;

    // Someone else changed the file since we last read or wrote it
    if (!force && onDisk !== undefined && onDisk !== known.text) {
        return { status: "conflict" };
    }

    const newText = serializeChartText(
        format,
        chart,
        ignoreDiskBase ? undefined : onDisk,
    );

    // Nothing to save: the disk already has exactly this version
    if (onDisk === newText) {
        return { status: "unchanged", known: { text: newText } };
    }

    // 1. Write the new version under a temporary name; the real file is untouched
    await ops.writeText(tempPath, newText);

    // 2. Read it back; if it does not match, stop before touching the real file
    const check = parseChartText(format, await ops.readText(tempPath), {
        chartIndex: resolvedChartIndex(chart),
        keyCount: chart.keyCount,
        diffName: chart.metadata.diffName,
    });
    if (
        check.notes.length !== chart.notes.length ||
        check.keyCount !== chart.keyCount
    ) {
        await ops.remove(tempPath);
        throw new Error(
            "The saved file did not read back correctly. Nothing was changed.",
        );
    }

    // 3. Copy the version currently on disk into the backups
    let toRemove: string[] = [];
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
        );
        await ops.copy(mapPath, `${backupDir}/${plan.create}`);
        toRemove = plan.remove;
    }

    // 4. Swap the new version into place (a single rename)
    await ops.rename(tempPath, mapPath);

    // 5. Only now delete the backups that are no longer needed
    for (const name of toRemove) {
        await ops.remove(`${backupDir}/${name}`);
    }
    return { status: "saved", known: { text: newText } };
}
