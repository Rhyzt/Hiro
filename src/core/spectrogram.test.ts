import { describe, expect, it } from "vitest";
import {
    buildSpecDisplayLut,
    buildSpectrogramFromMono,
    fftRadix2,
    getSpectrogramPaletteLut,
    normalizeSpecFreqRange,
    specNormToFreqHz,
} from "./spectrogram";

describe("spectrogram core", () => {
    it("recovers a pure sine frequency accurately with FFT and STFT", () => {
        const sampleRate = 16000;
        const fftSize = 1024;
        const targetHz = 1000; // exact bin = 1000 / (16000/1024) = 64
        const samples = new Float32Array(sampleRate); // 1 second
        for (let i = 0; i < samples.length; i++) {
            samples[i] = Math.sin((2 * Math.PI * targetHz * i) / sampleRate);
        }

        const spec = buildSpectrogramFromMono(samples, sampleRate, {
            fftSize,
            hopMs: 10,
        });
        expect(spec.frameCount).toBeGreaterThan(90);
        expect(spec.binCount).toBe(fftSize / 2 + 1);

        // Inspect middle frame (500 ms) -> peak bin must be 64 (1000 Hz)
        const midFrame = Math.floor(spec.frameCount / 2);
        const offset = midFrame * spec.binCount;
        let peakBin = 0;
        let peakVal = -1;
        for (let b = 0; b < spec.binCount; b++) {
            const v = spec.magnitudes[offset + b];
            if (v > peakVal) {
                peakVal = v;
                peakBin = b;
            }
        }
        expect(peakBin).toBe(64);
        expect(peakVal).toBeGreaterThan(240); // near 0 dB
        // Noise floor far away from 1000 Hz stays very low
        expect(spec.magnitudes[offset + 10]).toBeLessThan(40);
    });

    it("centers STFT frames on time so a transient aligns with its exact timestamp", () => {
        const sampleRate = 8000;
        const samples = new Float32Array(sampleRate); // 1000 ms
        const pulseSample = 4000; // 500 ms
        samples[pulseSample] = 1.0;

        const spec = buildSpectrogramFromMono(samples, sampleRate, {
            fftSize: 256,
            hopMs: 8,
        });

        let bestFrame = 0;
        let bestEnergy = -1;
        for (let f = 0; f < spec.frameCount; f++) {
            let sum = 0;
            const off = f * spec.binCount;
            for (let b = 0; b < spec.binCount; b++) {
                sum += spec.magnitudes[off + b];
            }
            if (sum > bestEnergy) {
                bestEnergy = sum;
                bestFrame = f;
            }
        }
        const detectedMs = bestFrame * spec.hopMs;
        expect(Math.abs(detectedMs - 500)).toBeLessThanOrEqual(spec.hopMs);
    });

    it("maps logarithmic and linear frequency scales from low (left) to high (right)", () => {
        expect(specNormToFreqHz(0, 40, 16000, "log")).toBeCloseTo(40, 4);
        expect(specNormToFreqHz(1, 40, 16000, "log")).toBeCloseTo(16000, 4);
        // Geometric midpoint of 40..16000 is sqrt(640000) = 800 Hz
        expect(specNormToFreqHz(0.5, 40, 16000, "log")).toBeCloseTo(800, 3);

        expect(specNormToFreqHz(0.5, 100, 1100, "linear")).toBeCloseTo(600, 4);
        expect(normalizeSpecFreqRange(5000, 1000, 22050)).toEqual({
            minHz: 5000,
            maxHz: 5040,
        });
    });

    it("builds monotonic display LUT and transparent-floor RGBA palettes", () => {
        const lut = buildSpecDisplayLut(0, 60);
        expect(lut[0]).toBe(0);
        expect(lut[255]).toBe(255);
        for (let i = 1; i < 256; i++) {
            expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]);
        }

        const magma = getSpectrogramPaletteLut("magma");
        expect(magma.length).toBe(256 * 4);
        expect(magma[3]).toBe(0); // index 0 is fully transparent
        expect(magma[255 * 4 + 3]).toBe(255);

        // Sanity check direct FFT on DC signal
        const re = new Float32Array([1, 1, 1, 1]);
        const im = new Float32Array(4);
        fftRadix2(re, im);
        expect(re[0]).toBeCloseTo(4, 5);
        expect(re[1]).toBeCloseTo(0, 5);
    });
});
