import { appDataDir, join } from "@tauri-apps/api/path";
import {
    copyFile,
    exists,
    mkdir,
    readFile,
    readTextFile,
    remove,
    writeTextFile,
} from "@tauri-apps/plugin-fs";

// The user's default hitsound is copied into Hiro's data folder so it keeps
// working even if the original file is moved or deleted.
const SAMPLE_FILE = "default-hitsound";
const NAME_FILE = "default-hitsound.name";

async function hitsoundsDir(): Promise<string> {
    return join(await appDataDir(), "hitsounds");
}

export function fileNameOf(path: string): string {
    return path.split(/[\\/]/).pop() ?? path;
}

export async function importDefaultHitsound(sourcePath: string): Promise<void> {
    const dir = await hitsoundsDir();
    await mkdir(dir, { recursive: true });
    await copyFile(sourcePath, await join(dir, SAMPLE_FILE));
    await writeTextFile(await join(dir, NAME_FILE), fileNameOf(sourcePath));
}

export async function readDefaultHitsound(): Promise<ArrayBuffer | null> {
    const path = await join(await hitsoundsDir(), SAMPLE_FILE);
    if (!(await exists(path))) return null;
    const bytes = await readFile(path);
    return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
}

export async function readDefaultHitsoundName(): Promise<string | null> {
    try {
        const path = await join(await hitsoundsDir(), NAME_FILE);
        if (!(await exists(path))) return null;
        return (await readTextFile(path)).trim() || null;
    } catch {
        return null;
    }
}

export async function removeDefaultHitsound(): Promise<void> {
    const dir = await hitsoundsDir();
    for (const name of [SAMPLE_FILE, NAME_FILE]) {
        const path = await join(dir, name);
        try {
            if (await exists(path)) await remove(path);
        } catch {
            // Best effort; the setting already switched back to the built-in click
        }
    }
}
