import { describe, expect, it } from "vitest";
import { decodedAudioKey, type DecodedAudioIdentity } from "./audioCache";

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

    it("refuses to build a key without reliable file metadata", () => {
        expect(decodedAudioKey({ ...base, modifiedMs: null })).toBeNull();
        expect(decodedAudioKey({ ...base, sizeBytes: 0 })).toBeNull();
        expect(decodedAudioKey({ ...base, audioPath: "" })).toBeNull();
    });
});
