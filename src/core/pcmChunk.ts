// Chunks of a song streamed from the Rust decoder (decode_audio_pcm_stream):
// [frames u32][seq u32] then the left and right planes as i16, all
// little-endian. Rust quantizes with round(x * 32768) clamped to the i16 range.

export const PCM_CHUNK_HEADER_BYTES = 8;

const I16_TO_FLOAT = 1 / 32768;

// The planes are views over the received bytes (no copy); they stay as i16
// until written into the song's AudioBuffer, so a decoding song only takes
// half the memory of float planes.
export interface PcmChunk {
    seq: number;
    frames: number;
    left: Int16Array<ArrayBuffer>;
    right: Int16Array<ArrayBuffer>;
}

// Throws when the bytes are not a complete, well-formed chunk
export function parsePcmChunk(data: ArrayBuffer): PcmChunk {
    if (data.byteLength < PCM_CHUNK_HEADER_BYTES) {
        throw new Error("The decoded audio chunk is truncated.");
    }
    const header = new DataView(data);
    const frames = header.getUint32(0, true);
    const seq = header.getUint32(4, true);
    if (data.byteLength !== PCM_CHUNK_HEADER_BYTES + frames * 4) {
        throw new Error("The decoded audio chunk has an unexpected size.");
    }
    const left = new Int16Array(data, PCM_CHUNK_HEADER_BYTES, frames);
    const right = new Int16Array(
        data,
        PCM_CHUNK_HEADER_BYTES + frames * 2,
        frames,
    );
    return { seq, frames, left, right };
}

// Converts one i16 plane to floats, writing it into `dst` at `offset`
export function writePcmPlane(
    src: Int16Array,
    dst: Float32Array,
    offset: number,
): void {
    for (let i = 0; i < src.length; i++) {
        dst[offset + i] = src[i] * I16_TO_FLOAT;
    }
}

export function totalChunkFrames(
    chunks: readonly { length: number }[],
): number {
    let total = 0;
    for (const chunk of chunks) total += chunk.length;
    return total;
}
