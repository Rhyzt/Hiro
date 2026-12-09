import { invoke } from "@tauri-apps/api/core";
import { readFile } from "@tauri-apps/plugin-fs";

const MAX_CACHED_URLS = 140;
const MAX_CONCURRENT = 4;
const HD_THUMB_WIDTH = 640;

type ThumbVariant = "card" | "banner";
const bgPathCache = new Map<string, string | null>();
const urlCache = new Map<string, string | null>();

// Object URLs currently shown by a mounted <img> (via useRetainedThumbnail).
// Evicting or invalidating one of those only drops it from the cache; the
// URL is revoked once the last viewer lets go, so a banner that stays on
// screen while the list scrolls past 140 cards never turns into a broken image.
const retainCounts = new Map<string, number>();
const revokeWhenReleased = new Set<string>();

function revokeUnlessShown(url: string): void {
    if ((retainCounts.get(url) ?? 0) > 0) {
        revokeWhenReleased.add(url);
    } else {
        URL.revokeObjectURL(url);
    }
}

export function retainThumbnailUrl(url: string): void {
    retainCounts.set(url, (retainCounts.get(url) ?? 0) + 1);
}

export function releaseThumbnailUrl(url: string): void {
    const next = (retainCounts.get(url) ?? 0) - 1;
    if (next > 0) {
        retainCounts.set(url, next);
        return;
    }
    retainCounts.delete(url);
    if (revokeWhenReleased.delete(url)) URL.revokeObjectURL(url);
}

interface QueueItem {
    run: () => Promise<void>;
    cancel: () => void;
    signal?: AbortSignal;
}

const pendingQueue: QueueItem[] = [];
let activeCount = 0;

function pumpQueue() {
    while (activeCount < MAX_CONCURRENT && pendingQueue.length > 0) {
        const item = pendingQueue.shift()!;
        if (item.signal?.aborted) {
            item.cancel();
            continue;
        }
        activeCount++;
        void item.run().finally(() => {
            activeCount--;
            pumpQueue();
        });
    }
}

function enqueue<T>(
    task: () => Promise<T>,
    signal?: AbortSignal,
): Promise<T | null> {
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
        const item: QueueItem = {
            signal,
            cancel: () => resolve(null),
            run: async () => {
                if (signal?.aborted) {
                    resolve(null);
                    return;
                }
                try {
                    resolve(await task());
                } catch {
                    resolve(null);
                }
            },
        };
        pendingQueue.push(item);
        pumpQueue();
    });
}

function imageMimeType(path: string): string {
    const ext = path.split(".").pop()?.toLowerCase();
    switch (ext) {
        case "png":
            return "image/png";
        case "webp":
            return "image/webp";
        case "gif":
            return "image/gif";
        case "bmp":
            return "image/bmp";
        default:
            return "image/jpeg";
    }
}

function cacheKey(mapPath: string, _variant: ThumbVariant): string {
    return `hd:${mapPath}`;
}

type InvalidationListener = (mapPathsLower: ReadonlySet<string>) => void;
const invalidationListeners = new Set<InvalidationListener>();

// Forgets the cached thumbnail and resolved background path of these maps so
// the next load reads the background from disk again (after a BG change, a
// re-import or a rescan). Mounted thumbnail hooks are notified and reload.
export function invalidateThumbnails(mapPaths: readonly string[]): void {
    if (mapPaths.length === 0) return;
    const lower = new Set(mapPaths.map((p) => p.toLowerCase()));
    for (const key of [...bgPathCache.keys()]) {
        if (lower.has(key.toLowerCase())) bgPathCache.delete(key);
    }
    for (const key of [...urlCache.keys()]) {
        const path = key.startsWith("hd:") ? key.slice(3) : key;
        if (!lower.has(path.toLowerCase())) continue;
        const url = urlCache.get(key);
        urlCache.delete(key);
        if (url) revokeUnlessShown(url);
    }
    for (const listener of invalidationListeners) listener(lower);
}

export function invalidateThumbnail(mapPath: string): void {
    invalidateThumbnails([mapPath]);
}

// Calls `onInvalidated` whenever `mapPath`'s thumbnail is invalidated
export function subscribeThumbnailInvalidation(
    mapPath: string,
    onInvalidated: () => void,
): () => void {
    const own = mapPath.toLowerCase();
    const listener: InvalidationListener = (paths) => {
        if (paths.has(own)) onInvalidated();
    };
    invalidationListeners.add(listener);
    return () => {
        invalidationListeners.delete(listener);
    };
}

function touchUrlCache(key: string, value: string | null) {
    if (urlCache.has(key)) urlCache.delete(key);
    urlCache.set(key, value);

    while (urlCache.size > MAX_CACHED_URLS) {
        const oldestKey = urlCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestVal = urlCache.get(oldestKey);
        urlCache.delete(oldestKey);
        if (oldestVal) revokeUnlessShown(oldestVal);
    }
}

// Synchronous lookup so cached thumbnails paint with zero flicker.
export function getCachedThumbnail(
    mapPath: string,
    variant: ThumbVariant,
): string | null | undefined {
    const key = cacheKey(mapPath, variant);
    if (!urlCache.has(key)) return undefined;
    const val = urlCache.get(key) ?? null;
    urlCache.delete(key);
    urlCache.set(key, val);
    return val;
}

async function resolveBgPath(mapPath: string): Promise<string | null> {
    if (bgPathCache.has(mapPath)) return bgPathCache.get(mapPath) ?? null;
    const found = await invoke<string | null>("resolve_map_background", {
        mapPath,
    });
    const result = found ?? null;
    bgPathCache.set(mapPath, result);
    return result;
}

async function renderResizedUrl(
    filePath: string,
    maxWidth: number,
): Promise<string | null> {
    const bytes = await readFile(filePath);
    const blob = new Blob([bytes], { type: imageMimeType(filePath) });
    const bitmap = await createImageBitmap(blob);
    try {
        const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(bitmap, 0, 0, w, h);

        const resized = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, "image/jpeg", 0.9),
        );
        return resized ? URL.createObjectURL(resized) : null;
    } finally {
        bitmap.close();
    }
}

async function tryLoadBtThumbnail(
    libraryRoot: string,
    beatmapsetId: number,
): Promise<string | null> {
    const buffer = await invoke<ArrayBuffer>("read_osu_bt_thumbnail", {
        libraryRoot,
        beatmapsetId,
    });
    if (!buffer || buffer.byteLength === 0) return null;
    return URL.createObjectURL(new Blob([buffer], { type: "image/jpeg" }));
}

// Crisp card loader: resolves the map's real background and downscales to 640px
// (shared with the detail banner cache), falling back to osu!'s Data\bt
// thumbnail only when no background file can be resolved.
export async function loadCardThumbnail(
    mapPath: string,
    libraryRoot: string | undefined,
    beatmapsetId: number | undefined,
    signal?: AbortSignal,
): Promise<string | null> {
    const key = cacheKey(mapPath, "card");
    if (urlCache.has(key)) return getCachedThumbnail(mapPath, "card") ?? null;

    return enqueue(async () => {
        if (urlCache.has(key)) {
            return getCachedThumbnail(mapPath, "card") ?? null;
        }

        const bgPath = await resolveBgPath(mapPath);
        if (signal?.aborted) return null;
        if (bgPath) {
            const url = await renderResizedUrl(bgPath, HD_THUMB_WIDTH);
            if (signal?.aborted) {
                if (url) URL.revokeObjectURL(url);
                return null;
            }
            if (url) {
                touchUrlCache(key, url);
                return url;
            }
        }

        if (libraryRoot && beatmapsetId && beatmapsetId > 0) {
            const btUrl = await tryLoadBtThumbnail(libraryRoot, beatmapsetId);
            if (signal?.aborted) {
                if (btUrl) URL.revokeObjectURL(btUrl);
                return null;
            }
            if (btUrl) {
                touchUrlCache(key, btUrl);
                return btUrl;
            }
        }

        touchUrlCache(key, null);
        return null;
    }, signal);
}

// Home ambient background loader. The returned object URL is owned by the
// caller (never stored in the LRU cache, so eviction cannot revoke it while
// it is still on screen); call URL.revokeObjectURL when done with it.
export async function loadAmbientBackground(
    mapPath: string,
    signal?: AbortSignal,
): Promise<string | null> {
    return enqueue(async () => {
        const bgPath = await resolveBgPath(mapPath);
        if (!bgPath || signal?.aborted) return null;
        const url = await renderResizedUrl(bgPath, HD_THUMB_WIDTH);
        if (signal?.aborted) {
            if (url) URL.revokeObjectURL(url);
            return null;
        }
        return url;
    }, signal);
}

// Higher-resolution loader for the selected set's detail banner (reuses the
// shared 640px thumbnail cache whenever the left card already decoded it).
export async function loadBannerThumbnail(
    mapPath: string,
    signal?: AbortSignal,
): Promise<string | null> {
    const key = cacheKey(mapPath, "banner");
    if (urlCache.has(key)) return getCachedThumbnail(mapPath, "banner") ?? null;

    return enqueue(async () => {
        if (urlCache.has(key)) {
            return getCachedThumbnail(mapPath, "banner") ?? null;
        }
        const bgPath = await resolveBgPath(mapPath);
        if (signal?.aborted) return null;
        if (!bgPath) {
            touchUrlCache(key, null);
            return null;
        }
        const url = await renderResizedUrl(bgPath, HD_THUMB_WIDTH);
        if (signal?.aborted) {
            if (url) URL.revokeObjectURL(url);
            return null;
        }
        touchUrlCache(key, url);
        return url;
    }, signal);
}
