// Map files shared in a collab session: the song, the background, the video
// and the hitsound samples the chart uses. The host lists them in a manifest
// (src-tauri collab/assets.rs); guests download them by id into a session
// folder of their own. The limits below mirror assets.rs: keep both equal.

import { chartFormat, type Chart } from "../model";
import { buildChartFileName } from "../newChart";

export type AssetKind = "audio" | "background" | "video" | "sample";

export interface AssetEntry {
    id: number;
    // Relative to the map folder, forward slashes
    path: string;
    size: number;
    // blake3, lowercase hex
    hash: string;
    kind: AssetKind;
}

// A file the host asks to share (relative to its map folder)
export interface AssetSpec {
    path: string;
    kind: AssetKind;
}

// A background or hitsound a guest offers to the host
export interface AssetOffer {
    clientId: number;
    offerId: number;
    kind: "background" | "sample";
    fileName: string;
    size: number;
    // Small JPEG data URL (backgrounds only)
    preview?: string;
}

const MB = 1024 * 1024;
export const MAX_AUDIO_BYTES = 100 * MB;
export const MAX_IMAGE_BYTES = 25 * MB;
export const MAX_SAMPLE_BYTES = 10 * MB;
export const MAX_VIDEO_BYTES = 1024 * MB;
export const MAX_TOTAL_BYTES = 1536 * MB;
export const MAX_PREVIEW_BYTES = 256 * 1024;
const MAX_ASSET_PATH_CHARS = 260;

const ASSET_KINDS: ReadonlySet<string> = new Set<AssetKind>([
    "audio",
    "background",
    "video",
    "sample",
]);

export function maxBytesFor(kind: AssetKind): number {
    switch (kind) {
        case "audio":
            return MAX_AUDIO_BYTES;
        case "background":
            return MAX_IMAGE_BYTES;
        case "video":
            return MAX_VIDEO_BYTES;
        case "sample":
            return MAX_SAMPLE_BYTES;
    }
}

// Windows device names (CON, NUL, COM1, ...), in any case and with any
// extension (is_windows_reserved_name in path_guard.rs)
export function isWindowsReservedName(segment: string): boolean {
    const stem = (segment.split(".")[0] ?? "").replace(/ +$/, "").toUpperCase();
    return (
        /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$)$/.test(stem) ||
        /^(COM|LPT)[0-9¹²³]$/.test(stem)
    );
}

// Same rules as clean_rel_path in assets.rs: forward slashes, no absolute
// paths, no "..", no drive letters, no trailing dots or spaces, no Windows
// device names
export function cleanAssetPath(raw: string): string | null {
    if (raw.includes("\0") || [...raw].length > MAX_ASSET_PATH_CHARS) {
        return null;
    }
    const normalized = raw.trim().replace(/\\/g, "/");
    if (normalized.startsWith("/")) return null;
    const parts: string[] = [];
    for (const seg of normalized.split("/")) {
        if (seg === "" || seg === ".") continue;
        if (
            seg === ".." ||
            seg.includes(":") ||
            seg.trim() === "" ||
            seg.endsWith(".") ||
            seg.endsWith(" ") ||
            isWindowsReservedName(seg)
        ) {
            return null;
        }
        parts.push(seg);
    }
    return parts.length > 0 ? parts.join("/") : null;
}

// Case-insensitive comparison of two chart file references
export function sameAssetPath(a: string, b: string): boolean {
    const ca = cleanAssetPath(a);
    const cb = cleanAssetPath(b);
    return ca !== null && cb !== null && ca.toLowerCase() === cb.toLowerCase();
}

function isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isCount(v: unknown): v is number {
    return Number.isSafeInteger(v) && (v as number) >= 0;
}

export function isAssetEntry(v: unknown): v is AssetEntry {
    if (!isObject(v)) return false;
    const { id, path, size, hash, kind } = v;
    return (
        isCount(id) &&
        typeof path === "string" &&
        cleanAssetPath(path) === path &&
        isCount(size) &&
        typeof hash === "string" &&
        /^[0-9a-f]{64}$/.test(hash) &&
        typeof kind === "string" &&
        ASSET_KINDS.has(kind) &&
        size <= maxBytesFor(kind as AssetKind)
    );
}

// Keeps the valid entries (the Rust guest drops the others the same way);
// null when `v` is not a list at all
export function decodeAssetEntries(v: unknown): AssetEntry[] | null {
    if (!Array.isArray(v)) return null;
    return v.filter(isAssetEntry).map((e) => ({
        id: e.id,
        path: e.path,
        size: e.size,
        hash: e.hash,
        kind: e.kind,
    }));
}

// The files the host shares for `chart`. `samplePaths` are the hitsound
// files (relative to the map folder) the chart resolves to, plus samples
// uploaded during the session.
export function collectSessionAssets(
    chart: Chart,
    samplePaths: readonly string[],
): AssetSpec[] {
    const seen = new Set<string>();
    const specs: AssetSpec[] = [];
    const add = (raw: string | undefined, kind: AssetKind) => {
        if (!raw) return;
        const clean = cleanAssetPath(raw);
        if (clean === null) return;
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        specs.push({ path: clean, kind });
    };
    add(chart.audioFile, "audio");
    add(chart.backgroundFile, "background");
    add(chart.videoFile, "video");
    for (const path of samplePaths) add(path, "sample");
    return specs;
}

// Order-independent identity of a list of specs (to skip sharing the same
// list twice)
export function assetSpecsKey(specs: readonly AssetSpec[]): string {
    return specs
        .map((s) => `${s.kind}:${s.path.toLowerCase()}`)
        .sort()
        .join("\n");
}

// Download progress reported by the Rust guest
export type AssetEvent =
    | { type: "progress"; assetId: number; received: number; total: number }
    | { type: "done"; assetId: number; path: string }
    | { type: "failed"; assetId: number; reason: string };

export function decodeAssetEvent(text: string): AssetEvent | null {
    let v: unknown;
    try {
        v = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isObject(v) || !isCount(v.assetId)) return null;
    switch (v.type) {
        case "progress":
            return isCount(v.received) && isCount(v.total)
                ? {
                      type: "progress",
                      assetId: v.assetId,
                      received: v.received,
                      total: v.total,
                  }
                : null;
        case "done":
            return typeof v.path === "string" && v.path !== ""
                ? { type: "done", assetId: v.assetId, path: v.path }
                : null;
        case "failed":
            return typeof v.reason === "string"
                ? { type: "failed", assetId: v.assetId, reason: v.reason }
                : null;
        default:
            return null;
    }
}

// Which new files a guest downloads by itself. The video is always on
// demand; with auto-download off, only files the guest uploaded itself
// (already in its cache) come down.
export function autoDownloadIds(
    entries: readonly AssetEntry[],
    options: { autoDownload: boolean; ownHashes: ReadonlySet<string> },
): number[] {
    return entries
        .filter(
            (e) =>
                e.kind !== "video" &&
                (options.autoDownload || options.ownHashes.has(e.hash)),
        )
        .map((e) => e.id);
}

// File name for a guest's copy of the host's chart: the host's own name
// when it fits the chart's format (a pending .sm -> .ssc conversion gets
// the .ssc name), otherwise one built from the metadata
export function guestMapFileName(hostFileName: string, chart: Chart): string {
    const format = chartFormat(chart);
    const clean = cleanAssetPath(hostFileName);
    if (clean !== null && !clean.includes("/")) {
        const lower = clean.toLowerCase();
        if (lower.endsWith(`.${format}`)) return clean;
        if (format === "ssc" && lower.endsWith(".sm")) {
            return `${clean.slice(0, -3)}.ssc`;
        }
    }
    const m = chart.metadata;
    return buildChartFileName(format, m.artist, m.title, m.mapper, m.diffName);
}

export function formatBytes(bytes: number): string {
    if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
}

// Upload kinds and the extensions the host accepts for them
export const UPLOAD_EXTENSIONS: Readonly<
    Record<AssetOffer["kind"], readonly string[]>
> = {
    background: ["jpg", "jpeg", "png", "webp", "bmp"],
    sample: ["wav", "ogg", "mp3", "flac", "m4a", "opus"],
};
