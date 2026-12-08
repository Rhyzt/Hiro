import {
    buildSpectrogramFromMono,
    type SpectrogramData,
} from "../core/spectrogram";
import { mixToMono } from "../core/waveform";

const spectrogramCache = new WeakMap<AudioBuffer, SpectrogramData>();
const inflightMap = new WeakMap<AudioBuffer, Promise<SpectrogramData>>();

let workerInstance: Worker | null = null;
let nextReqId = 1;
const pendingRequests = new Map<
    number,
    {
        resolve: (data: SpectrogramData) => void;
        reject: (err: Error) => void;
    }
>();

function getWorker(): Worker | null {
    if (typeof Worker === "undefined") return null;
    if (workerInstance) return workerInstance;

    try {
        const w = new Worker(
            new URL("./spectrogramWorker.ts", import.meta.url),
            { type: "module" },
        );
        w.onmessage = (
            e: MessageEvent<{
                id: number;
                data?: SpectrogramData;
                error?: string;
            }>,
        ) => {
            const pending = pendingRequests.get(e.data.id);
            if (!pending) return;
            pendingRequests.delete(e.data.id);
            if (e.data.data) pending.resolve(e.data.data);
            else pending.reject(new Error(e.data.error ?? "STFT failed"));
        };
        w.onerror = (ev) => {
            const err = new Error(ev.message || "Spectrogram worker error");
            for (const p of pendingRequests.values()) p.reject(err);
            pendingRequests.clear();
            workerInstance = null;
        };
        workerInstance = w;
        return w;
    } catch {
        return null;
    }
}

export function getCachedSpectrogram(
    buffer: AudioBuffer | null,
): SpectrogramData | null {
    if (!buffer) return null;
    return spectrogramCache.get(buffer) ?? null;
}

// Computes (or returns cached) STFT spectrogram for `buffer` off the main thread.
export function buildSpectrogram(
    buffer: AudioBuffer,
): Promise<SpectrogramData> {
    const cached = spectrogramCache.get(buffer);
    if (cached) return Promise.resolve(cached);

    const inflight = inflightMap.get(buffer);
    if (inflight) return inflight;

    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        channels.push(buffer.getChannelData(c));
    }
    // A transferable Float32Array the worker can own. mixToMono already
    // returns a new array for 2+ channels; a mono song returns the
    // AudioBuffer's own channel, which is copied so it stays intact.
    const mixed = mixToMono(channels);
    const monoCopy = mixed === channels[0] ? mixed.slice() : mixed;

    const worker = getWorker();
    const promise: Promise<SpectrogramData> = worker
        ? new Promise<SpectrogramData>((resolve, reject) => {
              const id = nextReqId++;
              pendingRequests.set(id, { resolve, reject });
              worker.postMessage(
                  { id, mono: monoCopy, sampleRate: buffer.sampleRate },
                  [monoCopy.buffer],
              );
          })
        : Promise.resolve(
              buildSpectrogramFromMono(monoCopy, buffer.sampleRate),
          );

    const wrapped = promise
        .then((data) => {
            spectrogramCache.set(buffer, data);
            inflightMap.delete(buffer);
            return data;
        })
        .catch((err) => {
            inflightMap.delete(buffer);
            throw err;
        });

    inflightMap.set(buffer, wrapped);
    return wrapped;
}
