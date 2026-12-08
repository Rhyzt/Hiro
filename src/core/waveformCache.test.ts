import { describe, expect, it } from "vitest";
import {
    isWaveformCompatible,
    parseWaveformCache,
    planWaveformCachePrune,
    serializeWaveformCache,
    waveformCacheFileName,
    WAVEFORM_CACHE_EXTENSION,
} from "./waveformCache";
import { waveformBucketCount, type WaveformData } from "./waveform";

function makeData(count: number): WaveformData {
    const plane = (seed: number) =>
        new Uint8Array(count).map((_, i) => (i * 7 + seed) % 256);
    return {
        durationMs: 1234.5,
        bucketMs: 1,
        peaks: plane(1),
        rms: plane(2),
        low: plane(3),
        mid: plane(4),
        high: plane(5),
    };
}

const KEY = "c:/songs/set/audio.mp3|10240000|1700000000000|chromium|48000";

describe("waveformCache", () => {
    it("round-trips a complete waveform", () => {
        const data = makeData(1000);
        const bytes = serializeWaveformCache(KEY, data)!;
        expect(bytes).not.toBeNull();
        const parsed = parseWaveformCache(bytes, KEY)!;
        expect(parsed.durationMs).toBe(1234.5);
        expect(parsed.bucketMs).toBe(1);
        for (const field of ["peaks", "rms", "low", "mid", "high"] as const) {
            expect(Array.from(parsed[field]!)).toEqual(
                Array.from(data[field]!),
            );
        }
    });

    it("does not cache incomplete waveforms", () => {
        const data = makeData(10);
        delete data.high;
        expect(serializeWaveformCache(KEY, data)).toBeNull();
        expect(serializeWaveformCache(KEY, makeData(0))).toBeNull();
    });

    it("rejects another key, corruption and truncation", () => {
        const bytes = serializeWaveformCache(KEY, makeData(500))!;
        expect(parseWaveformCache(bytes, KEY + "x")).toBeNull();
        expect(
            parseWaveformCache(bytes.slice(0, bytes.length - 1), KEY),
        ).toBeNull();
        const longer = new Uint8Array(bytes.length + 1);
        longer.set(bytes);
        expect(parseWaveformCache(longer, KEY)).toBeNull();
        const badMagic = bytes.slice();
        badMagic[0] ^= 0xff;
        expect(parseWaveformCache(badMagic, KEY)).toBeNull();
        expect(parseWaveformCache(new Uint8Array(3), KEY)).toBeNull();
    });

    it("names files by a stable hash of the key", () => {
        const name = waveformCacheFileName(KEY);
        expect(name).toBe(waveformCacheFileName(KEY));
        expect(name.endsWith(WAVEFORM_CACHE_EXTENSION)).toBe(true);
        expect(name).toMatch(/^[0-9a-f]{14}\.wfc$/);
        expect(waveformCacheFileName(KEY + "1")).not.toBe(name);
    });

    it("checks that a cached waveform matches the decoded buffer", () => {
        const length = 48000 * 3 + 17;
        const count = waveformBucketCount(length, 48000, 1);
        const data = makeData(count);
        expect(isWaveformCompatible(data, length, 48000)).toBe(true);
        expect(isWaveformCompatible(data, length + 48000, 48000)).toBe(false);
        expect(isWaveformCompatible(data, length, 44100)).toBe(false);
    });

    it("prunes the oldest files until under the limit, keeping the newest write", () => {
        const mb = 1024 * 1024;
        const entries = [
            { name: "a.wfc", sizeBytes: 40 * mb, modifiedMs: 100 },
            { name: "b.wfc", sizeBytes: 40 * mb, modifiedMs: 200 },
            { name: "c.wfc", sizeBytes: 40 * mb, modifiedMs: 300 },
        ];
        expect(planWaveformCachePrune(entries, 100 * mb)).toEqual(["a.wfc"]);
        expect(planWaveformCachePrune(entries, 100 * mb, "a.wfc")).toEqual([
            "b.wfc",
        ]);
        expect(planWaveformCachePrune(entries, 20 * mb)).toEqual([
            "a.wfc",
            "b.wfc",
            "c.wfc",
        ]);
        expect(planWaveformCachePrune(entries, 200 * mb)).toEqual([]);
    });
});
