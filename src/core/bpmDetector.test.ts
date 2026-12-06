import { describe, expect, it } from "vitest";
import { detectBpmFromPcm } from "./bpmDetector";

// Synthesizes a clean percussive kick+click pulse train for deterministic BPM tests.
function synthesizeBeatTrack(
    segments: readonly {
        startSec: number;
        endSec: number;
        bpm: number;
        offsetSec?: number;
    }[],
    durationSec: number,
    sampleRate: number = 44100,
): Float32Array {
    const out = new Float32Array(Math.round(durationSec * sampleRate));

    for (const seg of segments) {
        const periodSec = 60 / seg.bpm;
        let t = seg.offsetSec ?? seg.startSec;
        let beatIdx = 0;
        while (t < seg.endSec) {
            const startSample = Math.round(t * sampleRate);
            const pulseSamples = Math.round(0.035 * sampleRate);
            const accent = beatIdx % 4 === 0 ? 1.0 : 0.72;
            for (let i = 0; i < pulseSamples; i++) {
                const idx = startSample + i;
                if (idx < 0 || idx >= out.length) continue;
                const dt = i / sampleRate;
                const env = Math.exp(-dt * 90);
                // Punchy kick (75 Hz) + crisp transient (1200 Hz)
                const sig =
                    0.75 * Math.sin(2 * Math.PI * 75 * dt) +
                    0.25 * Math.sin(2 * Math.PI * 1200 * dt);
                out[idx] += accent * env * sig;
            }
            t += periodSec;
            beatIdx++;
        }
    }

    return out;
}

describe("bpmDetector", () => {
    it("detects integer BPM and first-beat offset after leading silence", () => {
        const pcm = synthesizeBeatTrack(
            [{ startSec: 0, endSec: 20, bpm: 150, offsetSec: 0.5 }],
            20,
        );
        const res = detectBpmFromPcm(pcm, 44100);

        expect(res.candidates.length).toBeGreaterThan(0);
        const top = res.candidates[0];
        expect(Math.abs(top.bpm - 150)).toBeLessThanOrEqual(0.2);
        expect(top.roundedBpm).toBe(150);
        expect(Math.abs(top.offsetMs - 500)).toBeLessThanOrEqual(12);
        expect(top.confidence).toBeGreaterThanOrEqual(60);
    });

    it("detects fractional BPM accurately", () => {
        const pcm = synthesizeBeatTrack(
            [{ startSec: 0, endSec: 24, bpm: 175.5, offsetSec: 0.12 }],
            24,
        );
        const res = detectBpmFromPcm(pcm, 44100);

        expect(res.candidates.length).toBeGreaterThan(0);
        const top = res.candidates[0];
        expect(Math.abs(top.bpm - 175.5)).toBeLessThanOrEqual(0.2);
        expect(Math.abs(top.offsetMs - 120)).toBeLessThanOrEqual(12);
    });

    it("compensates positive and negative audioOffsetMs when reporting chart offset", () => {
        // Real audio beat starts at 1026 ms in the AudioBuffer.
        const pcm = synthesizeBeatTrack(
            [{ startSec: 0, endSec: 18, bpm: 140, offsetSec: 1.026 }],
            18,
        );

        // osu!stable offset (+26 ms) => chart time should be ~1000 ms
        const stableRes = detectBpmFromPcm(pcm, 44100, { audioOffsetMs: 26 });
        expect(
            Math.abs(stableRes.candidates[0].offsetMs - 1000),
        ).toBeLessThanOrEqual(12);

        // StepMania priming offset (-40 ms) => chart time should be ~1066 ms
        const smRes = detectBpmFromPcm(pcm, 44100, { audioOffsetMs: -40 });
        expect(
            Math.abs(smRes.candidates[0].offsetMs - 1066),
        ).toBeLessThanOrEqual(12);
    });

    it("detects distinct BPMs inside selected time ranges on multi-BPM songs", () => {
        const pcm = synthesizeBeatTrack(
            [
                { startSec: 0, endSec: 12, bpm: 120, offsetSec: 0.2 },
                { startSec: 12, endSec: 24, bpm: 180, offsetSec: 12.1 },
            ],
            24,
        );

        const firstHalf = detectBpmFromPcm(pcm, 44100, {
            startMs: 0,
            endMs: 11500,
        });
        const secondHalf = detectBpmFromPcm(pcm, 44100, {
            startMs: 12000,
            endMs: 23500,
        });

        expect(firstHalf.scope).toBe("selection");
        expect(Math.abs(firstHalf.candidates[0].bpm - 120)).toBeLessThanOrEqual(
            0.3,
        );
        expect(secondHalf.scope).toBe("selection");
        expect(
            Math.abs(secondHalf.candidates[0].bpm - 180),
        ).toBeLessThanOrEqual(0.3);
    });

    it("returns empty candidates safely for silence or overly short clips", () => {
        const silent = new Float32Array(44100 * 5);
        expect(detectBpmFromPcm(silent, 44100).candidates).toEqual([]);

        const tooShort = synthesizeBeatTrack(
            [{ startSec: 0, endSec: 1, bpm: 120 }],
            1,
        );
        expect(detectBpmFromPcm(tooShort, 44100).candidates).toEqual([]);
    });
});
