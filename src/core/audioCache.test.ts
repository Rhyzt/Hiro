import { describe, expect, it } from "vitest";
import {
    decodedAudioKey,
    waveformCacheKey,
    type DecodedAudioIdentity,
} from "./audioCache";

const base: DecodedAudioIdentity = {
    audioPath: "C:\\Songs\\Set\\audio.mp3",
    sizeBytes: 10_240_000,
    modifiedMs: 1_700_000_000_000,
    decoder: "chromium",
    sampleRate: 48000,
};

describe("decodedAudioKey", () => {
    it("matches the same file regardless of slashes and drive-path case", () => {
        expect(decodedAudioKey(base)).toBe(
            decodedAudioKey({ ...base, audioPath: "c:/songs/set/AUDIO.mp3" }),
        );
    });

    it("changes when the file, decoder or engine rate changes", () => {
        const key = decodedAudioKey(base);
        expect(decodedAudioKey({ ...base, sizeBytes: 10_240_001 })).not.toBe(
            key,
        );
        expect(
            decodedAudioKey({ ...base, modifiedMs: base.modifiedMs! + 1 }),
        ).not.toBe(key);
        expect(
            decodedAudioKey({ ...base, decoder: "rust:stepmania" }),
        ).not.toBe(key);
        expect(decodedAudioKey({ ...base, sampleRate: 44100 })).not.toBe(key);
    });

    it("shares the waveform key between decoders on the same timeline", () => {
        const chromium = waveformCacheKey(base);
        expect(chromium).not.toBeNull();
        expect(waveformCacheKey({ ...base, decoder: "rust:chromium" })).toBe(
            chromium,
        );
        // The in-memory audio key still tells the decoders apart
        expect(decodedAudioKey({ ...base, decoder: "rust:chromium" })).not.toBe(
            decodedAudioKey(base),
        );
        // StepMania alignment adds leading silence: its own timeline
        expect(
            waveformCacheKey({ ...base, decoder: "rust:stepmania" }),
        ).not.toBe(chromium);
        expect(waveformCacheKey({ ...base, sizeBytes: 1 })).not.toBe(chromium);
        expect(waveformCacheKey({ ...base, sampleRate: 44100 })).not.toBe(
            chromium,
        );
        expect(waveformCacheKey({ ...base, modifiedMs: null })).toBeNull();
    });

    it("refuses to build a key without reliable file metadata", () => {
        expect(decodedAudioKey({ ...base, modifiedMs: null })).toBeNull();
        expect(decodedAudioKey({ ...base, sizeBytes: 0 })).toBeNull();
        expect(decodedAudioKey({ ...base, audioPath: "" })).toBeNull();
    });
});
