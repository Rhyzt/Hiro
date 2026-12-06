import {
    buildSpectrogramFromMono,
    type SpectrogramData,
} from "../core/spectrogram";

interface SpectrogramWorkerRequest {
    id: number;
    mono: Float32Array;
    sampleRate: number;
    fftSize?: number;
    hopMs?: number;
}

interface SpectrogramWorkerResponse {
    id: number;
    data?: SpectrogramData;
    error?: string;
}

self.onmessage = (e: MessageEvent<SpectrogramWorkerRequest>) => {
    const { id, mono, sampleRate, fftSize, hopMs } = e.data;
    try {
        const data = buildSpectrogramFromMono(mono, sampleRate, {
            fftSize,
            hopMs,
        });
        const msg: SpectrogramWorkerResponse = { id, data };
        self.postMessage(msg, { transfer: [data.magnitudes.buffer] });
    } catch (err) {
        const msg: SpectrogramWorkerResponse = {
            id,
            error: err instanceof Error ? err.message : String(err),
        };
        self.postMessage(msg);
    }
};
