import { describe, expect, it } from "vitest";
import { indexMp3, mp3FrameAt } from "./mp3Frames";

// MPEG 1 layer III, 48 kHz, joint stereo: 24 ms per frame, 3 bytes per kbps
const BITRATE_INDEX: Record<number, number> = { 32: 1, 128: 9, 192: 11, 320: 14 };

function frame(kbps: number): Uint8Array {
    const out = new Uint8Array(kbps * 3);
    out.set([0xff, 0xfb, (BITRATE_INDEX[kbps] << 4) | (1 << 2), 0x44]);
    return out;
}

function infoFrame(encoderDelay: number): Uint8Array {
    const out = frame(128);
    const text = (s: string, at: number) =>
        out.set(new TextEncoder().encode(s), at);
    text("Xing", 36);
    out[43] = 0x0f; // frames, bytes, TOC and quality follow
    text("LAME3.100", 156);
    out[177] = encoderDelay >> 4;
    out[178] = (encoderDelay & 15) << 4;
    return out;
}

function join(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

const VARIABLE = [32, 320, 128, 192, 32, 128].map(frame);

describe("MP3 frame index", () => {
    it("finds the byte of a time in a variable bitrate file", () => {
        const index = indexMp3(join(...VARIABLE))!;
        expect(index.offsets).toEqual([0, 96, 1056, 1440, 2016, 2112]);
        expect(index.frameMs).toBe(24);
        expect(index.durationMs).toBe(144);
        expect(mp3FrameAt(index, 0)).toEqual({ offset: 0, timeMs: 0 });
        expect(mp3FrameAt(index, 50)).toEqual({ offset: 1056, timeMs: 48 });
        expect(mp3FrameAt(index, -10)).toEqual({ offset: 0, timeMs: 0 });
        expect(mp3FrameAt(index, 9999)).toEqual({ offset: 2112, timeMs: 120 });
    });

    it("skips the ID3 tag and the info frame, and counts its delay", () => {
        const id3 = new Uint8Array(30);
        id3.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 20]);
        const index = indexMp3(join(id3, infoFrame(576), ...VARIABLE))!;
        expect(index.offsets[0]).toBe(30 + 384);
        expect(index.offsets).toHaveLength(6);
        expect(index.startMs).toBeCloseTo((-(576 + 529) / 48000) * 1000);
        expect(mp3FrameAt(index, 0).offset).toBe(30 + 384);
        // The delay is part of the first frame: 24 ms later it is the next one
        expect(mp3FrameAt(index, 24 + index.startMs).offset).toBe(30 + 480);
    });

    it("ignores tags after the audio and rejects other data", () => {
        const tail = new Uint8Array(128);
        tail.set([0x54, 0x41, 0x47]);
        expect(indexMp3(join(...VARIABLE, tail))?.offsets).toHaveLength(6);
        expect(indexMp3(new Uint8Array(0))).toBeNull();
        expect(indexMp3(new Uint8Array(5000))).toBeNull();
        expect(indexMp3(join(...VARIABLE, new Uint8Array(9000)))).toBeNull();
    });
});
