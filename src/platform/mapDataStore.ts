import { appDataDir, join } from "@tauri-apps/api/path";
import {
    emptyMapData,
    findGoneMapPaths,
    mapDataPaths,
    parseMapDataFile,
    removeMapDataPaths,
    serializeMapDataFile,
    type MapData,
} from "../core/mapData";
import { tauriFs } from "./tauriFs";

// Holds the per-map data in memory and mirrors it to map-data.json in the app
// data folder. Loaded once before the UI renders, so the synchronous loaders
// in app/storage.ts can read it like they read localStorage before.

const FILE_NAME = "map-data.json";
const WRITE_DELAY_MS = 400;
// Startup cleanup is skipped (nothing deleted) if the disk is this slow
const PRUNE_TIMEOUT_MS = 1500;

let data: MapData = emptyMapData();
// Off until loaded, and for the whole session if the file could not be read,
// so a read glitch never overwrites the data with an empty store
let writable = false;
let lastWritten: MapData | null = null;
let writeTimer: number | null = null;
let writeChain: Promise<boolean> = Promise.resolve(true);
let failing = false;

const errorListeners = new Set<(message: string) => void>();
const pendingErrors: string[] = [];
const beforeFlushHooks = new Set<() => void>();

function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

// Errors raised before anyone listens (during startup) are kept for the first listener
function reportError(message: string): void {
    if (errorListeners.size === 0) {
        pendingErrors.push(message);
        return;
    }
    for (const listener of errorListeners) listener(message);
}

export function onMapDataError(
    listener: (message: string) => void,
): () => void {
    errorListeners.add(listener);
    for (const message of pendingErrors.splice(0)) listener(message);
    return () => {
        errorListeners.delete(listener);
    };
}

// Runs right before a flush (e.g. the work timer adding its unsaved time)
export function addMapDataFlushHook(hook: () => void): () => void {
    beforeFlushHooks.add(hook);
    return () => {
        beforeFlushHooks.delete(hook);
    };
}

export function getMapData(): MapData {
    return data;
}

export function setMapDataSlice<K extends keyof MapData>(
    key: K,
    value: MapData[K],
): void {
    if (data[key] === value) return;
    data = { ...data, [key]: value };
    scheduleWrite();
}

async function mapDataPath(): Promise<string> {
    return join(await appDataDir(), FILE_NAME);
}

function scheduleWrite(): void {
    if (!writable) return;
    if (writeTimer !== null) window.clearTimeout(writeTimer);
    writeTimer = window.setTimeout(() => {
        writeTimer = null;
        void writeNow();
    }, WRITE_DELAY_MS);
}

// Writes are chained so two never interleave; each writes the latest data
// through a temp file + rename, so a crash leaves the old or the new file
function writeNow(): Promise<boolean> {
    if (writeTimer !== null) {
        window.clearTimeout(writeTimer);
        writeTimer = null;
    }
    writeChain = writeChain.then(async () => {
        if (!writable) return false;
        const snapshot = data;
        if (snapshot === lastWritten) return true;
        try {
            const dir = await appDataDir();
            await tauriFs.makeDir(dir);
            const path = await join(dir, FILE_NAME);
            const tempPath = `${path}.hiro-tmp`;
            await tauriFs.writeText(tempPath, serializeMapDataFile(snapshot));
            await tauriFs.rename(tempPath, path);
            lastWritten = snapshot;
            failing = false;
            return true;
        } catch (e) {
            // Reported once per failure streak, not on every retry
            if (!failing) {
                failing = true;
                reportError(
                    `Could not save per-map data (sections, check preferences, audio offsets, work time): ${errorText(e)}`,
                );
            }
            return false;
        }
    });
    return writeChain;
}

// Writes pending changes now (used when the window closes). Never waits
// longer than `timeoutMs`; resolves false if the write failed or timed out.
export async function flushMapData(timeoutMs: number = 1500): Promise<boolean> {
    for (const hook of beforeFlushHooks) {
        try {
            hook();
        } catch {
            // A failing hook must not block the others or the write
        }
    }
    let timer: number | null = null;
    const timeout = new Promise<boolean>((resolve) => {
        timer = window.setTimeout(() => resolve(false), timeoutMs);
    });
    try {
        return await Promise.race([writeNow(), timeout]);
    } finally {
        if (timer !== null) window.clearTimeout(timer);
    }
}

async function existsOrNull(path: string): Promise<boolean | null> {
    try {
        return await tauriFs.exists(path);
    } catch {
        return null;
    }
}

async function pruneMissingMaps(libraryRoots: readonly string[]): Promise<void> {
    const paths = mapDataPaths(data);
    if (paths.length === 0 || libraryRoots.length === 0) return;
    let timer: number | null = null;
    const timeout = new Promise<null>((resolve) => {
        timer = window.setTimeout(() => resolve(null), PRUNE_TIMEOUT_MS);
    });
    try {
        const gone = await Promise.race([
            findGoneMapPaths(paths, libraryRoots, existsOrNull),
            timeout,
        ]);
        if (gone && gone.size > 0) {
            data = removeMapDataPaths(data, gone);
            await writeNow();
        }
    } catch {
        // Cleanup is optional; the data stays as it was
    } finally {
        if (timer !== null) window.clearTimeout(timer);
    }
}

export interface LoadMapDataOptions {
    // Stores still in localStorage from older versions (migrated once)
    readLegacy: () => MapData;
    // Called after the migrated data is safely on disk
    clearLegacy: () => void;
    libraryRoots: readonly string[];
}

// Loads map-data.json (migrating localStorage on first run), then removes
// data of maps that no longer exist. Never throws.
export async function loadMapData(options: LoadMapDataOptions): Promise<void> {
    let path: string;
    try {
        path = await mapDataPath();
    } catch (e) {
        reportError(`Could not locate per-map data: ${errorText(e)}`);
        return;
    }

    let migrated = false;
    try {
        if (await tauriFs.exists(path)) {
            const parsed = parseMapDataFile(await tauriFs.readText(path));
            if (parsed) {
                data = parsed;
                lastWritten = parsed;
            } else {
                // Keep the damaged file for manual recovery and start empty
                const keptAs = path.replace(
                    /\.json$/i,
                    `.damaged-${Date.now()}.json`,
                );
                await tauriFs.rename(path, keptAs);
                data = emptyMapData();
                reportError(
                    `Per-map data was damaged and has been reset. The old file was kept as ${keptAs}`,
                );
            }
        } else {
            data = options.readLegacy();
            migrated = true;
        }
    } catch (e) {
        data = emptyMapData();
        reportError(
            `Could not read per-map data; changes made in this session will not be saved: ${errorText(e)}`,
        );
        return;
    }

    writable = true;
    if (migrated) {
        // Clear localStorage only once the file exists, so a failed write
        // retries the migration on the next start
        if (await writeNow()) options.clearLegacy();
    }
    await pruneMissingMaps(options.libraryRoots);
}
