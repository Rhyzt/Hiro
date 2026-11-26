import { backupFileName, hasOriginal, ORIGINAL_TAG, planBackup } from "./backup";
import { parseOsu, writeOsu } from "./formats/osu";
import type { Chart } from "./model";

// Everything the save logic needs from the disk. The real version will use
// Tauri; tests use an in-memory one.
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

    const { mapper, title, diffName } = chart.metadata;
    const name = backupFileName(mapper, title, diffName, ORIGINAL_TAG);
    await ops.copy(mapPath, `${backupDir}/${name}`);
}

// What Hiro last read from, or wrote to, the map file.
// text is undefined when the file did not exist yet.
export interface DiskState {
    text: string | undefined;
}

export type SaveResult = "saved" | "unchanged" | "conflict";

export async function saveMap(
    ops: FileOps,
    mapPath: string,
    backupDir: string,
    chart: Chart,
    now: Date,
    known: DiskState,
    force: boolean = false,
): Promise<SaveResult> {
    const tempPath = `${mapPath}.hiro-tmp`;
    const newText = writeOsu(chart);

    // 0. Look at the file as it is on disk right now
    const onDisk = (await ops.exists(mapPath))
        ? await ops.readText(mapPath)
        : undefined;

    // Nothing to save: the disk already has exactly this version
    if (onDisk === newText) {
        known.text = newText;
        return "unchanged";
    }

    // Someone else changed the file since we last read or wrote it
    if (!force && onDisk !== undefined && onDisk !== known.text) {
        return "conflict";
    }

    // 1. Write the new version under a temporary name; the real file is untouched
    await ops.writeText(tempPath, newText);

    // 2. Read it back; if it does not match, stop before touching the real file
    const check = parseOsu(await ops.readText(tempPath));
    if (
        check.notes.length !== chart.notes.length ||
        check.keyCount !== chart.keyCount
    ) {
        await ops.remove(tempPath);
        throw new Error("The saved file did not read back correctly. Nothing was changed.");
    }

    // 3. Copy the version currently on disk into the backups
    let toRemove: string[] = [];
    if (onDisk !== undefined) {
        await ops.makeDir(backupDir);
        const { mapper, title, diffName } = chart.metadata;
        const plan = planBackup(await ops.list(backupDir), mapper, title, diffName, now);
        await ops.copy(mapPath, `${backupDir}/${plan.create}`);
        toRemove = plan.remove;
    }

    // 4. Swap the new version into place (a single rename)
    await ops.rename(tempPath, mapPath);
    known.text = newText;

    // 5. Only now delete the backups that are no longer needed
    for (const name of toRemove) {
        await ops.remove(`${backupDir}/${name}`);
    }
    return "saved";
}