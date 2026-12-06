import { describe, expect, it } from "vitest";
import type { Chart } from "../model";
import {
    sampleWaveformAt,
    spectralPositionAt,
    spectralPositionFromBands,
} from "../waveform";
import { runBuiltinPlugin } from "./runner";
import type { HiroPlugin, PluginWaveformData } from "./types";

function makeChart(): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Wave Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: "4K",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: [],
    };
}

function makeSyntheticWaveform(audioOffsetMs = 0): PluginWaveformData {
    // 300 buckets at 10 ms each (3 seconds):
    // 0..999 ms -> bass (low), 1000..1999 ms -> mid, 2000..2999 ms -> treble (high)
    const count = 300;
    const peaks = new Uint8Array(count).fill(200);
    const rms = new Uint8Array(count).fill(160);
    const low = new Uint8Array(count);
    const mid = new Uint8Array(count);
    const high = new Uint8Array(count);

    for (let i = 0; i < count; i++) {
        if (i < 100) low[i] = 220;
        else if (i < 200) mid[i] = 220;
        else high[i] = 220;
    }

    return {
        durationMs: 3000,
        bucketMs: 10,
        audioOffsetMs,
        peaks,
        rms,
        low,
        mid,
        high,
    };
}

describe("Plugin waveform bridge & spectral helpers", () => {
    it("maps bass/mid/treble bands cleanly to 0..1 spectral positions", () => {
        expect(spectralPositionFromBands(1, 0, 0)).toBeCloseTo(0, 5);
        expect(spectralPositionFromBands(0, 1, 0)).toBeCloseTo(0.5, 5);
        expect(spectralPositionFromBands(0, 0, 1)).toBeCloseTo(1, 5);
        expect(spectralPositionFromBands(0, 0, 0)).toBe(0.5);
    });

    it("applies audioOffsetMs when sampling chart timestamps", () => {
        const wf = makeSyntheticWaveform(1000); // chart t=500 reads audio buffer t=1500 (mid band)
        const atMid = sampleWaveformAt(wf, 500, 20, wf.audioOffsetMs);
        expect(atMid.mid).toBeGreaterThan(0.8);
        expect(atMid.low).toBe(0);
        expect(spectralPositionAt(wf, 500, 20, wf.audioOffsetMs)).toBeCloseTo(
            0.5,
            3,
        );
        // chart t=1500 reads buffer t=2500 (treble band)
        expect(spectralPositionAt(wf, 1500, 20, wf.audioOffsetMs)).toBeCloseTo(
            1,
            3,
        );
    });

    it("enforces requiresWaveform and exposes waveform helpers in PluginContext", async () => {
        const probe: HiroPlugin = {
            meta: {
                id: "test.waveform-probe",
                name: "Waveform Probe",
                version: "1.0.0",
                author: "Test",
                description: "Reads spectral positions across the audio.",
                category: "analysis",
                kind: "analysis",
                source: "builtin",
                requiresWaveform: true,
                params: [],
            },
            run(ctx) {
                const bassPos = ctx.helpers.spectralPositionAt(
                    ctx.waveform,
                    500,
                );
                const treblePos = ctx.helpers.spectralPositionAt(
                    ctx.waveform,
                    2500,
                );
                return {
                    type: "analysis",
                    summary: `${bassPos.toFixed(2)} -> ${treblePos.toFixed(2)}`,
                    blocks: [],
                };
            },
        };

        const missing = await runBuiltinPlugin(
            probe,
            {
                chart: makeChart(),
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 3000,
                playbackRate: 1,
            },
            {},
        );
        expect(missing.type).toBe("error");

        const ok = await runBuiltinPlugin(
            probe,
            {
                chart: makeChart(),
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 3000,
                playbackRate: 1,
                waveform: makeSyntheticWaveform(0),
            },
            {},
        );
        expect(ok).toMatchObject({
            type: "analysis",
            summary: "0.00 -> 1.00",
        });
    });
});
