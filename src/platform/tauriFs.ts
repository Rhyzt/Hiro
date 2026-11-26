import { appDataDir, join } from "@tauri-apps/api/path";
import {
    copyFile,
    exists,
    mkdir,
    readDir,
    readTextFile,
    remove,
    rename,
    writeTextFile,
} from "@tauri-apps/plugin-fs";
import { backupFolderName } from "../core/backup";
import type { FileOps } from "../core/saveMap";

// The real disk, built on the Tauri file plugin.
export const tauriFs: FileOps = {
    exists: (path) => exists(path),
    makeDir: (path) => mkdir(path, { recursive: true }),
    async list(dir) {
        if (!(await exists(dir))) return [];
        const entries = await readDir(dir);
        return entries.filter((e) => e.isFile).map((e) => e.name);
    },
    readText: (path) => readTextFile(path),
    writeText: (path, content) => writeTextFile(path, content),
    copy: (from, to) => copyFile(from, to),
    rename: (from, to) => rename(from, to),
    remove: (path) => remove(path),
};

// Folder, inside Hiro's own data folder, where the backups of one map live.
export async function backupDirFor(
    library: string,
    relativePath: string,
): Promise<string> {
    return join(await appDataDir(), "backups", backupFolderName(library, relativePath));
}