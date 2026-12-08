import { Channel, invoke } from "@tauri-apps/api/core";
import { parsePcmChunk, totalChunkFrames } from "../core/pcmChunk";

// How long the stream may go without any new chunk before it is given up on
const STALL_TIMEOUT_MS = 20000;

export class DecodeCancelledError extends Error {
    constructor() {
        super("Audio decode cancelled.");
        this.name = "DecodeCancelledError";
    }
}

// Lets the caller stop a decode that is still running in Rust
export class DecodeCancelToken {
    private callbacks: (() => void)[] = [];
    cancelled = false;

    cancel(): void {
        if (this.cancelled) return;
        this.cancelled = true;
        for (const cb of this.callbacks) cb();
        this.callbacks = [];
    }

    onCancel(cb: () => void): void {
        if (this.cancelled) cb();
        else this.callbacks.push(cb);
    }
}

// Planes stay as i16 views over the received chunks (half the memory of
// floats) until Player.bufferFromChunks writes them into the AudioBuffer
export interface StreamedPcm {
    sampleRate: number;
    frames: number;
    left: Int16Array<ArrayBuffer>[];
    right: Int16Array<ArrayBuffer>[];
}

interface StreamSummary {
    sampleRate: number;
    frames: number;
    chunks: number;
}

let nextStreamId = 1;

// Decodes a song in Rust and receives it as i16 chunks while it is still
// decoding, so the transfer overlaps the decode. Resolves once every chunk
// arrived. Rejects with DecodeCancelledError if `token` was cancelled.
export async function decodeAudioPcmStream(
    audioPath: string,
    targetSampleRate: number,
    profile: "chromium" | "stepmania",
    token?: DecodeCancelToken,
): Promise<StreamedPcm> {
    if (token?.cancelled) throw new DecodeCancelledError();

    const streamId = nextStreamId++;
    const left: Int16Array<ArrayBuffer>[] = [];
    const right: Int16Array<ArrayBuffer>[] = [];
    let received = 0;
    let failure: Error | null = null;
    let wake: (() => void) | null = null;

    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (data) => {
        try {
            const chunk = parsePcmChunk(data);
            if (chunk.seq !== received) {
                throw new Error("Decoded audio chunks arrived out of order.");
            }
            left.push(chunk.left);
            right.push(chunk.right);
            received++;
        } catch (e) {
            failure = e instanceof Error ? e : new Error(String(e));
        }
        wake?.();
    };

    // Only a decode still running in Rust can be (or needs to be) cancelled
    let running = true;
    token?.onCancel(() => {
        if (running) {
            void invoke("cancel_audio_decode", { streamId }).catch(() => {});
        }
    });

    let summary: StreamSummary;
    try {
        summary = await invoke<StreamSummary>("decode_audio_pcm_stream", {
            audioPath,
            targetSampleRate,
            profile,
            streamId,
            onChunk: channel,
        });
    } catch (e) {
        running = false;
        if (token?.cancelled) throw new DecodeCancelledError();
        throw e;
    }
    running = false;
    if (token?.cancelled) throw new DecodeCancelledError();

    // The command can resolve before the last chunk messages are delivered
    while (received < summary.chunks && failure === null) {
        const before = received;
        await new Promise<void>((resolve) => {
            const timer = window.setTimeout(resolve, STALL_TIMEOUT_MS);
            wake = () => {
                window.clearTimeout(timer);
                resolve();
            };
        });
        wake = null;
        if (token?.cancelled) throw new DecodeCancelledError();
        if (received === before && failure === null) {
            throw new Error("The decoded audio stopped arriving.");
        }
    }
    if (failure) throw failure;
    if (totalChunkFrames(left) !== summary.frames) {
        throw new Error("The decoded audio is incomplete.");
    }
    return {
        sampleRate: summary.sampleRate,
        frames: summary.frames,
        left,
        right,
    };
}
