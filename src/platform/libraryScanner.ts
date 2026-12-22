import { Channel, invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import type { LibraryMapEntry, LibrarySource } from "../core/library";
import type { WrittenFolders } from "../core/writtenFolders";
import { tauriFs } from "./tauriFs";

interface ScannedOsuMap {
    mapPath: string;
    folderName: string;
    title: string;
    titleUnicode: string;
    subtitle?: string;
    artist: string;
    artistUnicode: string;
    mapper: string;
    diffName: string;
    keyCount: number;
    beatmapsetId?: number;
    minBpm: number;
    maxBpm: number;
    lengthMs?: number;
    backgroundFile?: string;
    modifiedMs: number;
    packName?: string;
    chartIndex?: number;
}

// Bumped when entries gain fields (v4: lengthMs, v5: subtitle); an older
// cache is ignored and the libraries are rescanned once
const LIBRARY_CACHE_VERSION = 5;

interface RawScanProgress {
    foldersScanned: number;
    filesChecked: number;
    maniaFound: number;
}

export interface ScanProgress {
    libraryId: string;
    libraryName: string;
    foldersScanned: number;
    filesChecked: number;
    maniaFound: number;
}

interface LibraryCacheFile {
    version: typeof LIBRARY_CACHE_VERSION;
    scannedAt: number;
    maps: LibraryMapEntry[];
    fingerprints?: Record<string, string>;
}

let cachedFingerprints: Record<string, string> = {};

async function cacheFilePath(): Promise<string> {
    return join(await appDataDir(), "library-cache.json");
}

export interface ScanLibraryOptions {
    hideLazerStableLinks?: boolean;
    // Folders to read from disk even if the game's database lists them
    writtenFolders?: WrittenFolders;
}

interface RawLibraryScan {
    maps: ScannedOsuMap[];
    settledFolders: string[];
}

// Scans a single library using the fast Rust header scanner and streams progress.
export async function scanLibrary(
    library: LibrarySource,
    onProgress?: (progress: RawScanProgress) => void,
    options?: ScanLibraryOptions,
): Promise<{
    entries: LibraryMapEntry[];
    stats: RawScanProgress;
    // Written folders the game's database is up to date with again
    settledFolders: string[];
}> {
    let lastStats: RawScanProgress = {
        foldersScanned: 0,
        filesChecked: 0,
        maniaFound: 0,
    };

    const channel = new Channel<RawScanProgress>();
    channel.onmessage = (msg) => {
        lastStats = msg;
        onProgress?.(msg);
    };

    const raw = await invoke<RawLibraryScan>("scan_library", {
        rootPath: library.rootPath,
        libraryKind: library.kind,
        skipLazerHardlinks: options?.hideLazerStableLinks ?? true,
        writtenFolders: Object.keys(options?.writtenFolders?.[library.id] ?? {}),
        onProgress: channel,
    });

    const entries = raw.maps.map((item) => ({
        libraryId: library.id,
        libraryName: library.name,
        libraryKind: library.kind,
        mapPath: item.mapPath,
        packName: item.packName,
        chartIndex: item.chartIndex,
        beatmapsetId: item.beatmapsetId,
        folderName: item.folderName,
        title: item.title,
        titleUnicode: item.titleUnicode,
        ...(item.subtitle ? { subtitle: item.subtitle } : {}),
        artist: item.artist,
        artistUnicode: item.artistUnicode,
        mapper: item.mapper,
        diffName: item.diffName,
        keyCount: item.keyCount,
        minBpm: item.minBpm,
        maxBpm: item.maxBpm,
        lengthMs: item.lengthMs,
        backgroundFile: item.backgroundFile,
        modifiedMs: item.modifiedMs,
    }));

    lastStats = {
        ...lastStats,
        maniaFound: entries.length,
    };

    return {
        entries,
        stats: lastStats,
        settledFolders: raw.settledFolders,
    };
}

export async function scanAllLibraries(
    libraries: readonly LibrarySource[],
    onProgress?: (progress: ScanProgress) => void,
    options?: ScanLibraryOptions,
): Promise<{
    maps: LibraryMapEntry[];
    errors: string[];
    // Per library id (see scanLibrary)
    settledFolders: Record<string, string[]>;
}> {
    const maps: LibraryMapEntry[] = [];
    const errors: string[] = [];
    const settledFolders: Record<string, string[]> = {};

    let totalFolders = 0;
    let totalFiles = 0;
    let totalMania = 0;

    for (const library of libraries) {
        onProgress?.({
            libraryId: library.id,
            libraryName: library.name,
            foldersScanned: totalFolders,
            filesChecked: totalFiles,
            maniaFound: totalMania,
        });

        try {
            const { entries, stats, settledFolders: settled } = await scanLibrary(
                library,
                (p) => {
                    onProgress?.({
                        libraryId: library.id,
                        libraryName: library.name,
                        foldersScanned: totalFolders + p.foldersScanned,
                        filesChecked: totalFiles + p.filesChecked,
                        maniaFound: totalMania + p.maniaFound,
                    });
                },
                options,
            );
            maps.push(...entries);
            settledFolders[library.id] = settled;
            totalFolders += stats.foldersScanned;
            totalFiles += stats.filesChecked;
            totalMania += entries.length;
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            errors.push(`${library.name}: ${msg}`);
        }
    }

    return { maps, errors, settledFolders };
}

export async function getLibraryFingerprint(
    library: LibrarySource,
): Promise<string | null> {
    try {
        return await invoke<string>("check_library_fingerprint", {
            rootPath: library.rootPath,
            libraryKind: library.kind,
        });
    } catch {
        return null;
    }
}

export async function getLibraryFingerprints(
    libraries: readonly LibrarySource[],
): Promise<Record<string, string>> {
    const entries = await Promise.all(
        libraries.map(async (lib) => {
            const fp = await getLibraryFingerprint(lib);
            return [lib.id, fp] as const;
        }),
    );
    const out: Record<string, string> = {};
    for (const [id, fp] of entries) {
        if (fp !== null) out[id] = fp;
    }
    return out;
}

export interface LoadedLibraryCache {
    maps: LibraryMapEntry[];
    fingerprints: Record<string, string>;
}

export async function loadLibraryCacheState(
    libraries: readonly LibrarySource[],
): Promise<LoadedLibraryCache | null> {
    try {
        const path = await cacheFilePath();
        if (!(await tauriFs.exists(path))) return null;
        const text = await tauriFs.readText(path);
        const parsed = JSON.parse(text) as Partial<LibraryCacheFile>;
        if (
            parsed.version !== LIBRARY_CACHE_VERSION ||
            !Array.isArray(parsed.maps)
        ) {
            return null;
        }

        const validIds = new Set(libraries.map((l) => l.id));
        const nameById = new Map(libraries.map((l) => [l.id, l.name]));
        const maps = parsed.maps
            .filter((m) => validIds.has(m.libraryId))
            .map((m) => ({
                ...m,
                libraryName: nameById.get(m.libraryId) ?? m.libraryName,
            }));

        const fingerprints: Record<string, string> = {};
        if (parsed.fingerprints && typeof parsed.fingerprints === "object") {
            for (const [id, fp] of Object.entries(parsed.fingerprints)) {
                if (validIds.has(id) && typeof fp === "string") {
                    fingerprints[id] = fp;
                }
            }
        }
        cachedFingerprints = fingerprints;
        return { maps, fingerprints };
    } catch {
        return null;
    }
}

let pendingCacheTimer: number | null = null;
let pendingCacheMaps: readonly LibraryMapEntry[] | null = null;

function cancelPendingCacheSave(): void {
    if (pendingCacheTimer !== null) {
        window.clearTimeout(pendingCacheTimer);
        pendingCacheTimer = null;
    }
    pendingCacheMaps = null;
}

// Cache writes are chained so two never interleave on the temp file
let cacheWriteChain: Promise<void> = Promise.resolve();

export async function saveLibraryCache(
    maps: readonly LibraryMapEntry[],
    fingerprints?: Record<string, string>,
): Promise<void> {
    cancelPendingCacheSave();
    if (fingerprints) {
        cachedFingerprints = { ...fingerprints };
    }
    const payload: LibraryCacheFile = {
        version: LIBRARY_CACHE_VERSION,
        scannedAt: Date.now(),
        maps: [...maps],
        fingerprints: cachedFingerprints,
    };
    cacheWriteChain = cacheWriteChain.then(async () => {
        try {
            const dir = await appDataDir();
            await tauriFs.makeDir(dir);
            const path = await cacheFilePath();
            // Temp file + rename: a crash leaves the old or the new cache,
            // never a truncated one
            const tempPath = `${path}.hiro-tmp`;
            await tauriFs.writeText(tempPath, JSON.stringify(payload));
            await tauriFs.rename(tempPath, path);
        } catch {
            // Cache persistence is best-effort
        }
    });
    return cacheWriteChain;
}

// Writes a delayed cache save right away and waits for writes in flight
// (used when the window closes). Never waits longer than `timeoutMs`.
export async function flushLibraryCache(
    timeoutMs: number = 1500,
): Promise<void> {
    const snapshot = pendingCacheMaps;
    const write = snapshot ? saveLibraryCache(snapshot) : cacheWriteChain;
    let timer: number | null = null;
    const timeout = new Promise<void>((resolve) => {
        timer = window.setTimeout(resolve, timeoutMs);
    });
    try {
        await Promise.race([write, timeout]);
    } finally {
        if (timer !== null) window.clearTimeout(timer);
    }
}

// Coalesces rapid mutations (e.g. deleting/importing maps + fingerprint update)
// into a single deferred write so the UI stays responsive on 50k+ map libraries.
export function scheduleSaveLibraryCache(
    maps: readonly LibraryMapEntry[],
    fingerprints?: Record<string, string>,
    delayMs: number = 1200,
): void {
    if (fingerprints) {
        cachedFingerprints = { ...fingerprints };
    }
    pendingCacheMaps = maps;
    if (pendingCacheTimer !== null) {
        window.clearTimeout(pendingCacheTimer);
    }
    pendingCacheTimer = window.setTimeout(() => {
        const snapshot = pendingCacheMaps;
        pendingCacheTimer = null;
        pendingCacheMaps = null;
        if (snapshot) {
            void saveLibraryCache(snapshot);
        }
    }, delayMs);
}
