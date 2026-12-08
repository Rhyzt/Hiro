import { describe, expect, it } from "vitest";
import {
    PCM_CHUNK_HEADER_BYTES,
    parsePcmChunk,
    totalChunkFrames,
    writePcmPlane,
} from "./pcmChunk";

// Builds a chunk exactly like Rust's pack_chunk_i16
function packChunk(left: number[], right: number[], seq: number): ArrayBuffer {
    const frames = left.length;
    const buffer = new ArrayBuffer(PCM_CHUNK_HEADER_BYTES + frames * 4);
    const view = new DataView(buffer);
    view.setUint32(0, frames, true);
    view.setUint32(4, seq, true);
    left.forEach((v, i) =>
        view.setInt16(PCM_CHUNK_HEADER_BYTES + i * 2, v, true),
    );
    right.forEach((v, i) =>
        view.setInt16(PCM_CHUNK_HEADER_BYTES + (frames + i) * 2, v, true),
    );
    return buffer;
}

describe("pcmChunk", () => {
    it("decodes header and both i16 planes", () => {
        const chunk = parsePcmChunk(
            packChunk([16384, -32768, 32767], [0, 8192, -16384], 5),
        );
        expect(chunk.seq).toBe(5);
        expect(chunk.frames).toBe(3);
        expect(Array.from(chunk.left)).toEqual([16384, -32768, 32767]);
        expect(Array.from(chunk.right)).toEqual([0, 8192, -16384]);
    });

    it("writes planes as floats at an offset, like the old float planes", () => {
        const chunk = parsePcmChunk(
            packChunk([16384, -32768, 32767], [0, 8192, -16384], 0),
        );
        const left = new Float32Array(5);
        const right = new Float32Array(5);
        writePcmPlane(chunk.left, left, 2);
        writePcmPlane(chunk.right, right, 2);
        expect(Array.from(left)).toEqual([
            0,
            0,
            0.5,
            -1,
            Math.fround(32767 / 32768),
        ]);
        expect(Array.from(right)).toEqual([0, 0, 0, 0.25, -0.5]);
    });

    it("accepts an empty chunk", () => {
        const chunk = parsePcmChunk(packChunk([], [], 0));
        expect(chunk.frames).toBe(0);
        expect(chunk.left.length).toBe(0);
    });

    it("rejects truncated or inconsistent chunks", () => {
        expect(() => parsePcmChunk(new ArrayBuffer(4))).toThrow();
        const good = packChunk([1, 2], [3, 4], 0);
        expect(() =>
            parsePcmChunk(good.slice(0, good.byteLength - 2)),
        ).toThrow();
        const bigger = new ArrayBuffer(good.byteLength + 4);
        new Uint8Array(bigger).set(new Uint8Array(good));
        expect(() => parsePcmChunk(bigger)).toThrow();
    });

    it("sums frames across chunk lists", () => {
        expect(
            totalChunkFrames([new Float32Array(3), new Float32Array(5)]),
        ).toBe(8);
        expect(totalChunkFrames([])).toBe(0);
    });
});
