import { appDataDir, join } from "@tauri-apps/api/path";
import {
    exists,
    mkdir,
    readDir,
    readFile,
    remove,
    rename,
    stat,
    writeFile,
} from "@tauri-apps/plugin-fs";
import type { WaveformData } from "../core/waveform";
import {
    parseWaveformCache,
    planWaveformCachePrune,
    serializeWaveformCache,
    waveformCacheFileName,
    WAVEFORM_CACHE_EXTENSION,
    WAVEFORM_CACHE_MAX_BYTES,
    type WaveformCacheEntry,
} from "../core/waveformCache";

// Computed waveforms live in Hiro's data folder, next to the other caches
async function cacheDir(): Promise<string> {
    return join(await appDataDir(), "waveform-cache");
}

// Returns null on a miss or when the file is unreadable or stale
export async function loadWaveformFromDisk(
    key: string,
): Promise<WaveformData | null> {
    try {
        const path = await join(await cacheDir(), waveformCacheFileName(key));
        if (!(await exists(path))) return null;
        return parseWaveformCache(await readFile(path), key);
    } catch {
        return null;
    }
}

// Writes are chained so two songs never prune the folder at the same time
let pending: Promise<void> = Promise.resolve();

// Best effort: a failed write only means the waveform is computed again later
export function saveWaveformToDisk(key: string, data: WaveformData): void {
    const bytes = serializeWaveformCache(key, data);
    if (!bytes) return;
    pending = pending.then(async () => {
        try {
            const dir = await cacheDir();
            await mkdir(dir, { recursive: true });
            const name = waveformCacheFileName(key);
            const path = await join(dir, name);
            const tmp = `${path}.tmp`;
            await writeFile(tmp, bytes);
            await rename(tmp, path);
            await pruneWaveformDiskCache(dir, name);
        } catch {
            // Ignore: caching is optional
        }
    });
}

async function pruneWaveformDiskCache(
    dir: string,
    keepName: string,
): Promise<void> {
    const entries: WaveformCacheEntry[] = [];
    for (const entry of await readDir(dir)) {
        if (!entry.isFile || !entry.name.endsWith(WAVEFORM_CACHE_EXTENSION)) {
            continue;
        }
        try {
            const info = await stat(await join(dir, entry.name));
            entries.push({
                name: entry.name,
                sizeBytes: info.size,
                modifiedMs: info.mtime ? info.mtime.getTime() : 0,
            });
        } catch {
            // Skip files that vanished meanwhile
        }
    }
    for (const name of planWaveformCachePrune(
        entries,
        WAVEFORM_CACHE_MAX_BYTES,
        keepName,
    )) {
        try {
            await remove(await join(dir, name));
        } catch {
            // Best effort
        }
    }
}
