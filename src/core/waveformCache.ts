// On-disk cache of computed waveforms, one file per decoded song (keyed by
// core/audioCache's decodedAudioKey). A hit shows the waveform together with
// the audio instead of recomputing it after every open.

import { waveformBucketCount, type WaveformData } from "./waveform";

export const WAVEFORM_CACHE_EXTENSION = ".wfc";
export const WAVEFORM_CACHE_MAX_BYTES = 100 * 1024 * 1024;

const MAGIC = 0x43465748; // "HWFC" (little-endian)
const VERSION = 1;
const FLAG_BANDS = 1;
const FIXED_HEADER_BYTES = 12; // magic, version, key length
const META_BYTES = 8 + 8 + 4 + 4; // duration, bucketMs, bucket count, flags

// File name for a song key (53-bit cyrb53 hash; the key itself is stored in
// the file, so a collision can never serve another song's waveform)
export function waveformCacheFileName(key: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < key.length; i++) {
        const ch = key.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 =
        Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
        Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 =
        Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
        Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
    return `${value.toString(16).padStart(14, "0")}${WAVEFORM_CACHE_EXTENSION}`;
}

// Only complete waveforms (with the RGB bands) are worth caching
export function serializeWaveformCache(
    key: string,
    data: WaveformData,
): Uint8Array | null {
    const { peaks, rms, low, mid, high } = data;
    if (!low || !mid || !high) return null;
    const count = peaks.length;
    if (
        count === 0 ||
        rms.length !== count ||
        low.length !== count ||
        mid.length !== count ||
        high.length !== count
    ) {
        return null;
    }
    const keyBytes = new TextEncoder().encode(key);
    const total = FIXED_HEADER_BYTES + keyBytes.length + META_BYTES + count * 5;
    const bytes = new Uint8Array(total);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, MAGIC, true);
    view.setUint32(4, VERSION, true);
    view.setUint32(8, keyBytes.length, true);
    bytes.set(keyBytes, FIXED_HEADER_BYTES);
    let at = FIXED_HEADER_BYTES + keyBytes.length;
    view.setFloat64(at, data.durationMs, true);
    view.setFloat64(at + 8, data.bucketMs, true);
    view.setUint32(at + 16, count, true);
    view.setUint32(at + 20, FLAG_BANDS, true);
    at += META_BYTES;
    for (const plane of [peaks, rms, low, mid, high]) {
        bytes.set(plane, at);
        at += count;
    }
    return bytes;
}

// Returns null for anything that is not a complete cache file of `expectedKey`
export function parseWaveformCache(
    bytes: Uint8Array,
    expectedKey: string,
): WaveformData | null {
    if (bytes.length < FIXED_HEADER_BYTES) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== MAGIC) return null;
    if (view.getUint32(4, true) !== VERSION) return null;
    const keyLength = view.getUint32(8, true);
    const metaAt = FIXED_HEADER_BYTES + keyLength;
    if (bytes.length < metaAt + META_BYTES) return null;
    const storedKey = new TextDecoder().decode(
        bytes.subarray(FIXED_HEADER_BYTES, metaAt),
    );
    if (storedKey !== expectedKey) return null;

    const durationMs = view.getFloat64(metaAt, true);
    const bucketMs = view.getFloat64(metaAt + 8, true);
    const count = view.getUint32(metaAt + 16, true);
    const flags = view.getUint32(metaAt + 20, true);
    if (!Number.isFinite(durationMs) || !Number.isFinite(bucketMs)) return null;
    if (count === 0 || (flags & FLAG_BANDS) === 0) return null;
    const dataAt = metaAt + META_BYTES;
    if (bytes.length !== dataAt + count * 5) return null;

    // Copies, so the data does not pin the whole file buffer
    const plane = (index: number) =>
        bytes.slice(dataAt + index * count, dataAt + (index + 1) * count);
    return {
        durationMs,
        bucketMs,
        peaks: plane(0),
        rms: plane(1),
        low: plane(2),
        mid: plane(3),
        high: plane(4),
    };
}

// True when a cached waveform describes exactly this decoded buffer
export function isWaveformCompatible(
    data: WaveformData,
    bufferLength: number,
    sampleRate: number,
): boolean {
    return (
        data.peaks.length ===
        waveformBucketCount(bufferLength, sampleRate, data.bucketMs)
    );
}

export interface WaveformCacheEntry {
    name: string;
    sizeBytes: number;
    modifiedMs: number;
}

// Names to delete, oldest first, so the total drops to `maxBytes` or less.
// `keepName` (the file just written) is never deleted.
export function planWaveformCachePrune(
    entries: readonly WaveformCacheEntry[],
    maxBytes: number = WAVEFORM_CACHE_MAX_BYTES,
    keepName?: string,
): string[] {
    let total = 0;
    for (const entry of entries) total += entry.sizeBytes;
    if (total <= maxBytes) return [];
    const oldestFirst = [...entries].sort(
        (a, b) => a.modifiedMs - b.modifiedMs || a.name.localeCompare(b.name),
    );
    const doomed: string[] = [];
    for (const entry of oldestFirst) {
        if (total <= maxBytes) break;
        if (entry.name === keepName) continue;
        doomed.push(entry.name);
        total -= entry.sizeBytes;
    }
    return doomed;
}
