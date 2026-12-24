import { describe, expect, it } from "vitest";
import {
    applyGainAndThreshold,
    buildWaveformBuckets,
    clampFilterQ,
    fillWaveformBucketRange,
    filterQToSlider,
    MAX_FILTER_Q,
    MIN_FILTER_Q,
    sliderToFilterQ,
    mixToMono,
    rgbBandColor,
    waveformBucketCount,
    sampleWaveformSlice,
    type WaveformData,
    BUILTIN_WAVEFORM_PRESETS,
    matchesWaveformPreset,
    removeWaveformPreset,
    sanitizeWaveformPresets,
    upsertWaveformPreset,
} from "./waveform";

describe("waveform core", () => {
    it("downmixes stereo channels to mono", () => {
        const left = new Float32Array([1, 0, -1]);
        const right = new Float32Array([0, 1, -1]);
        const mono = mixToMono([left, right]);
        expect(Array.from(mono)).toEqual([0.5, 0.5, -1]);
    });

    it("builds sliced buckets byte-identical to mixToMono + buildWaveformBuckets", () => {
        // Deterministic pseudo-random stereo signal with an uneven length
        let seed = 12345;
        const rand = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return (seed / 2147483648) * 2 - 1;
        };
        const length = 48000 * 2 + 777;
        const left = new Float32Array(length).map(() => rand() * 0.9);
        const right = new Float32Array(length).map(() => rand() * 0.6);
        const sampleRate = 48000;

        for (const channels of [[left, right], [left]]) {
            const expected = buildWaveformBuckets(
                mixToMono(channels),
                sampleRate,
                1,
            );
            const count = waveformBucketCount(length, sampleRate, 1);
            expect(count).toBe(expected.peaks.length);
            const peaks = new Uint8Array(count);
            const rms = new Uint8Array(count);
            // Uneven slice sizes must not change the result
            for (let b = 0; b < count; b += 37) {
                fillWaveformBucketRange(
                    channels,
                    sampleRate,
                    1,
                    peaks,
                    rms,
                    b,
                    Math.min(count, b + 37),
                );
            }
            expect(peaks).toEqual(expected.peaks);
            expect(rms).toEqual(expected.rms);
        }
        expect(waveformBucketCount(0, 48000, 1)).toBe(0);
    });

    it("creates, updates, matches, deletes, and sanitizes custom waveform presets", () => {
        const list1 = upsertWaveformPreset([], {
            name: "Quiet Hats",
            filter: { mode: "hpf", freqHz: 5200, q: 0.7 },
            gain: 3.5,
            threshold: 0.14,
        });
        expect(list1).toHaveLength(1);
        expect(
            matchesWaveformPreset(
                list1[0],
                { mode: "hpf", freqHz: 5200, q: 0.7 },
                3.5,
                0.14,
            ),
        ).toBe(true);
        expect(
            matchesWaveformPreset(
                list1[0],
                { mode: "hpf", freqHz: 5200, q: 0.7 },
                1.0,
                0.14,
            ),
        ).toBe(false);

        // Updating by case-insensitive name overwrites instead of duplicating
        const list2 = upsertWaveformPreset(list1, {
            name: "quiet hats",
            filter: { mode: "hpf", freqHz: 6000, q: 0.7 },
        });
        expect(list2).toHaveLength(1);
        expect(list2[0].filter.freqHz).toBe(6000);
        expect(list2[0].gain).toBeUndefined();

        expect(
            matchesWaveformPreset(
                BUILTIN_WAVEFORM_PRESETS[1],
                { mode: "lpf", freqHz: 180, q: 0.7 },
                2.5,
                0.2,
            ),
        ).toBe(true);

        const sanitized = sanitizeWaveformPresets([
            ...list2,
            { bad: true },
            {
                id: "x",
                name: "   ",
                filter: { mode: "lpf", freqHz: 200, q: 1 },
            },
        ]);
        expect(sanitized).toEqual(list2);

        expect(removeWaveformPreset(list2, list2[0].id)).toEqual([]);
    });

    it("keeps Q within its range and moves it on every slider step", () => {
        expect(clampFilterQ(99)).toBe(MAX_FILTER_Q);
        expect(clampFilterQ(0)).toBe(MIN_FILTER_Q);
        expect(filterQToSlider(MIN_FILTER_Q)).toBeCloseTo(0, 5);
        expect(filterQToSlider(MAX_FILTER_Q)).toBeCloseTo(1, 5);
        // Values saved before the range grew stay as they are
        for (const q of [0.7, 1, 2.5, 8]) {
            expect(sliderToFilterQ(filterQToSlider(q))).toBe(q);
        }
        for (let i = 0; i < 100; i++) {
            expect(sliderToFilterQ((i + 1) / 100)).toBeGreaterThan(
                sliderToFilterQ(i / 100),
            );
        }
    });

    it("builds peak and rms buckets with peak >= rms", () => {
        // 1000 Hz sample rate -> 1 sample per ms; 10 ms signal
        const samples = new Float32Array(20);
        samples[0] = 1.0; // sharp impulse inside bucket 0 (0..5 ms)
        samples[10] = 0.5;
        samples[11] = -0.5;
        samples[12] = 0.5;
        samples[13] = -0.5;

        const { peaks, rms } = buildWaveformBuckets(samples, 1000, 5);
        expect(peaks.length).toBe(4);
        expect(peaks[0]).toBe(255);
        expect(rms[0]).toBeLessThan(peaks[0]); // impulse has much lower RMS than peak
        expect(peaks[1]).toBe(0); // silent bucket
        expect(peaks[2]).toBe(128);
        expect(rms[2]).toBeLessThanOrEqual(peaks[2]);
    });

    it("applies amplitude gain and threshold gate cleanly", () => {
        expect(applyGainAndThreshold(0.25, 2, 0)).toBeCloseTo(0.5, 5);
        expect(applyGainAndThreshold(0.8, 3, 0)).toBe(1);
        // Below threshold -> completely hidden
        expect(applyGainAndThreshold(0.1, 1, 0.2)).toBe(0);
        expect(applyGainAndThreshold(0.1, 2, 0.2)).toBe(0);
        // Above threshold -> emerges smoothly
        expect(applyGainAndThreshold(0.6, 1, 0.2)).toBeCloseTo(0.5, 5);
    });

    it("samples peak/rms/bands across a time slice and handles out-of-range safely", () => {
        const data: WaveformData = {
            durationMs: 10,
            bucketMs: 2,
            peaks: new Uint8Array([0, 100, 255, 50, 0]),
            rms: new Uint8Array([0, 50, 150, 25, 0]),
            low: new Uint8Array([0, 200, 10, 0, 0]),
            mid: new Uint8Array([0, 10, 220, 0, 0]),
            high: new Uint8Array([0, 0, 10, 240, 0]),
        };

        const slice = sampleWaveformSlice(data, 2, 5);
        expect(slice.peak).toBeCloseTo(1, 3);
        expect(slice.rms).toBeCloseTo(150 / 255, 3);
        expect(slice.low).toBeCloseTo(200 / 255, 3);
        expect(slice.mid).toBeCloseTo(220 / 255, 3);

        expect(sampleWaveformSlice(data, -20, -5).peak).toBe(0);
        expect(sampleWaveformSlice(data, 50, 60).peak).toBe(0);
    });

    it("maps low/mid/high energies into distinct RGB bands", () => {
        const bass = rgbBandColor(1, 0, 0);
        const mid = rgbBandColor(0, 1, 0);
        const treble = rgbBandColor(0, 0, 1);
        expect(bass).not.toBe(mid);
        expect(mid).not.toBe(treble);
        expect(bass).not.toBe(treble);
    });
});
