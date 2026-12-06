import { describe, expect, it } from "vitest";
import { estimateDecodeLagMs } from "./decodeParity";

const RATE = 48000;

// Deterministic noisy bursts (no periodicity, so the correlation peak is unique)
function makeSignal(seconds: number): Float32Array {
    const out = new Float32Array(Math.round(seconds * RATE));
    let seed = 12345;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 0xffffffff - 0.5;
    };
    for (let burst = 0; burst < 30; burst++) {
        const at = Math.round(RATE * (0.3 + burst * 0.11));
        for (let i = 0; i < 1200 && at + i < out.length; i++) {
            out[at + i] = rand() * Math.exp(-i / 400);
        }
    }
    return out;
}

function delayed(samples: Float32Array, delaySamples: number): Float32Array {
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
        const j = i - delaySamples;
        out[i] = j >= 0 && j < samples.length ? samples[j] : 0;
    }
    return out;
}

describe("estimateDecodeLagMs", () => {
    it("reports zero lag for identical audio", () => {
        const a = makeSignal(4);
        const res = estimateDecodeLagMs(a, a, RATE);
        expect(res.lagMs).toBe(0);
        expect(res.score).toBeGreaterThan(0.999);
    });

    it("finds a positive lag when the second decoder plays later", () => {
        const a = makeSignal(4);
        const lag1105 = Math.round((1105 / 44100) * RATE);
        const res = estimateDecodeLagMs(a, delayed(a, lag1105), RATE);
        expect(res.lagMs).toBeCloseTo((lag1105 / RATE) * 1000, 6);
        expect(res.score).toBeGreaterThan(0.99);
    });

    it("finds a negative lag when the second decoder plays earlier", () => {
        const a = makeSignal(4);
        const res = estimateDecodeLagMs(a, delayed(a, -1200), RATE);
        expect(res.lagMs).toBeCloseTo(-25, 6);
    });
});
