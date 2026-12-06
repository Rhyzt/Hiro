export type AudioVisualMode = "off" | "waveform" | "spectrogram";
export type SpectrogramScale = "log" | "linear";
export type SpectrogramPalette =
    | "magma"
    | "inferno"
    | "viridis"
    | "cyan"
    | "grayscale";

export interface SpectrogramData {
    durationMs: number;
    sampleRate: number;
    fftSize: number;
    hopMs: number;
    frameCount: number;
    binCount: number;
    // Quantized dB magnitudes [frame * binCount + bin], mapped from
    // [SPEC_STORAGE_MIN_DB, SPEC_STORAGE_MAX_DB] -> [0, 255].
    magnitudes: Uint8Array;
}

export interface SpectrogramFreqPreset {
    id: string;
    label: string;
    minHz: number;
    maxHz: number;
}

export const SPEC_STORAGE_MIN_DB = -100;
export const SPEC_STORAGE_MAX_DB = 0;

export const DEFAULT_SPEC_FFT_SIZE = 2048;
export const DEFAULT_SPEC_HOP_MS = 8;
export const MAX_SPEC_FRAMES = 45000;

export const MIN_SPEC_OPACITY = 0.1;
export const MAX_SPEC_OPACITY = 1;
export const MIN_SPEC_FREQ_HZ = 20;
export const MAX_SPEC_FREQ_HZ = 22050;
export const MIN_SPEC_GAIN_DB = -24;
export const MAX_SPEC_GAIN_DB = 36;
export const MIN_SPEC_RANGE_DB = 24;
export const MAX_SPEC_RANGE_DB = 100;

export const DEFAULT_SPEC_OPACITY = 0.75;
export const DEFAULT_SPEC_SCALE: SpectrogramScale = "log";
export const DEFAULT_SPEC_MIN_HZ = 40;
export const DEFAULT_SPEC_MAX_HZ = 12000;
export const DEFAULT_SPEC_GAIN_DB = 0;
export const DEFAULT_SPEC_RANGE_DB = 65;
export const DEFAULT_SPEC_PALETTE: SpectrogramPalette = "magma";

export const SPECTROGRAM_PALETTES: readonly {
    id: SpectrogramPalette;
    label: string;
}[] = [
    { id: "magma", label: "Magma" },
    { id: "inferno", label: "Inferno" },
    { id: "viridis", label: "Viridis" },
    { id: "cyan", label: "Cyan" },
    { id: "grayscale", label: "Grayscale" },
];

export const SPECTROGRAM_FREQ_PRESETS: readonly SpectrogramFreqPreset[] = [
    { id: "full", label: "Full", minHz: 40, maxHz: 16000 },
    { id: "bass", label: "Bass", minHz: 30, maxHz: 500 },
    { id: "melody", label: "Melody", minHz: 150, maxHz: 4500 },
    { id: "treble", label: "Treble", minHz: 2500, maxHz: 18000 },
];

function clamp(n: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, n));
}

export function clampSpecOpacity(v: number): number {
    if (!Number.isFinite(v)) return DEFAULT_SPEC_OPACITY;
    return Math.round(clamp(v, MIN_SPEC_OPACITY, MAX_SPEC_OPACITY) * 100) / 100;
}

export function clampSpecFreqHz(hz: number): number {
    if (!Number.isFinite(hz)) return DEFAULT_SPEC_MIN_HZ;
    return Math.round(clamp(hz, MIN_SPEC_FREQ_HZ, MAX_SPEC_FREQ_HZ));
}

export function clampSpecGainDb(db: number): number {
    if (!Number.isFinite(db)) return DEFAULT_SPEC_GAIN_DB;
    return Math.round(clamp(db, MIN_SPEC_GAIN_DB, MAX_SPEC_GAIN_DB));
}

export function clampSpecRangeDb(db: number): number {
    if (!Number.isFinite(db)) return DEFAULT_SPEC_RANGE_DB;
    return Math.round(clamp(db, MIN_SPEC_RANGE_DB, MAX_SPEC_RANGE_DB));
}

export function sanitizeAudioVisualMode(
    raw: unknown,
    legacyWaveformOn: boolean,
): AudioVisualMode {
    if (raw === "off" || raw === "waveform" || raw === "spectrogram") {
        return raw;
    }
    return legacyWaveformOn ? "waveform" : "off";
}

export function sanitizeSpecScale(raw: unknown): SpectrogramScale {
    return raw === "linear" || raw === "log" ? raw : DEFAULT_SPEC_SCALE;
}

export function sanitizeSpecPalette(raw: unknown): SpectrogramPalette {
    if (
        raw === "magma" ||
        raw === "inferno" ||
        raw === "viridis" ||
        raw === "cyan" ||
        raw === "grayscale"
    ) {
        return raw;
    }
    return DEFAULT_SPEC_PALETTE;
}

export function normalizeSpecFreqRange(
    minHz: number,
    maxHz: number,
    nyquistHz: number = MAX_SPEC_FREQ_HZ,
): { minHz: number; maxHz: number } {
    const cap = Math.max(MIN_SPEC_FREQ_HZ + 50, Math.round(nyquistHz));
    const lo = Math.min(cap - 40, clampSpecFreqHz(minHz));
    const hi = Math.min(cap, Math.max(lo + 40, clampSpecFreqHz(maxHz)));
    return { minHz: lo, maxHz: hi };
}

// Maps normalized horizontal position u in [0, 1] (left = low, right = high) to Hz.
export function specNormToFreqHz(
    u: number,
    minHz: number,
    maxHz: number,
    scale: SpectrogramScale,
): number {
    const t = clamp(u, 0, 1);
    if (scale === "linear") {
        return minHz + t * (maxHz - minHz);
    }
    const safeMin = Math.max(1, minHz);
    const safeMax = Math.max(safeMin + 1, maxHz);
    return safeMin * Math.pow(safeMax / safeMin, t);
}

// In-place iterative Radix-2 Cooley-Tukey FFT (`re.length` must be a power of 2).
export function fftRadix2(re: Float32Array, im: Float32Array): void {
    const n = re.length;
    if (n <= 1) return;

    // Bit-reversal permutation
    let j = 0;
    for (let i = 1; i < n; i++) {
        let bit = n >> 1;
        while ((j & bit) !== 0) {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if (i < j) {
            const tr = re[i];
            re[i] = re[j];
            re[j] = tr;
            const ti = im[i];
            im[i] = im[j];
            im[j] = ti;
        }
    }

    for (let len = 2; len <= n; len <<= 1) {
        const half = len >> 1;
        const angle = (-2 * Math.PI) / len;
        const wStepR = Math.cos(angle);
        const wStepI = Math.sin(angle);

        for (let start = 0; start < n; start += len) {
            let wr = 1;
            let wi = 0;
            for (let k = 0; k < half; k++) {
                const uIdx = start + k;
                const vIdx = uIdx + half;
                const vr = re[vIdx] * wr - im[vIdx] * wi;
                const vi = re[vIdx] * wi + im[vIdx] * wr;

                re[vIdx] = re[uIdx] - vr;
                im[vIdx] = im[uIdx] - vi;
                re[uIdx] += vr;
                im[uIdx] += vi;

                const nextWr = wr * wStepR - wi * wStepI;
                wi = wr * wStepI + wi * wStepR;
                wr = nextWr;
            }
        }
    }
}

// Computes a centered-window STFT magnitude matrix (quantized to dB in Uint8Array).
export function buildSpectrogramFromMono(
    samples: Float32Array,
    sampleRate: number,
    options?: { fftSize?: number; hopMs?: number },
): SpectrogramData {
    const fftSize = options?.fftSize ?? DEFAULT_SPEC_FFT_SIZE;
    const binCount = (fftSize >> 1) + 1;
    if (samples.length === 0 || sampleRate <= 0) {
        return {
            durationMs: 0,
            sampleRate: Math.max(1, sampleRate),
            fftSize,
            hopMs: DEFAULT_SPEC_HOP_MS,
            frameCount: 0,
            binCount,
            magnitudes: new Uint8Array(0),
        };
    }

    const durationMs = (samples.length / sampleRate) * 1000;
    const requestedHopMs = options?.hopMs ?? DEFAULT_SPEC_HOP_MS;
    // Adapt hop size on marathon tracks (> ~6 min) to cap memory cleanly
    const effectiveHopMs = Math.max(
        requestedHopMs,
        durationMs / MAX_SPEC_FRAMES,
    );
    const hopSamples = Math.max(
        1,
        Math.round((sampleRate * effectiveHopMs) / 1000),
    );
    const actualHopMs = (hopSamples / sampleRate) * 1000;
    const frameCount = Math.max(1, Math.ceil(samples.length / hopSamples));

    const hann = new Float32Array(fftSize);
    let hannSum = 0;
    const invNMinus1 = 1 / (fftSize - 1);
    for (let i = 0; i < fftSize; i++) {
        const w = 0.5 * (1 - Math.cos(2 * Math.PI * i * invNMinus1));
        hann[i] = w;
        hannSum += w;
    }
    // Coherent gain for one-sided spectrum so a 0 dBFS sine wave peaks near 0 dB
    const invNorm = 2 / Math.max(1e-6, hannSum);
    const halfFft = fftSize >> 1;

    const re = new Float32Array(fftSize);
    const im = new Float32Array(fftSize);
    const magnitudes = new Uint8Array(frameCount * binCount);
    const dbSpan = SPEC_STORAGE_MAX_DB - SPEC_STORAGE_MIN_DB;
    const invDbSpan = 255 / dbSpan;
    const log10Factor = 20 / Math.LN10;

    for (let f = 0; f < frameCount; f++) {
        const center = f * hopSamples;
        const start = center - halfFft;

        for (let i = 0; i < fftSize; i++) {
            const idx = start + i;
            re[i] =
                idx >= 0 && idx < samples.length ? samples[idx] * hann[i] : 0;
            im[i] = 0;
        }

        fftRadix2(re, im);

        const rowOffset = f * binCount;
        for (let k = 0; k < binCount; k++) {
            const r = re[k];
            const m = im[k];
            const mag = Math.sqrt(r * r + m * m) * invNorm;
            const db =
                mag <= 1e-6 ? SPEC_STORAGE_MIN_DB : Math.log(mag) * log10Factor;
            const q = (db - SPEC_STORAGE_MIN_DB) * invDbSpan;
            magnitudes[rowOffset + k] =
                q <= 0 ? 0 : q >= 255 ? 255 : Math.round(q);
        }
    }

    return {
        durationMs,
        sampleRate,
        fftSize,
        hopMs: actualHopMs,
        frameCount,
        binCount,
        magnitudes,
    };
}

// Builds a 256-entry lookup mapping stored Uint8 magnitude -> display index 0..255.
export function buildSpecDisplayLut(
    gainDb: number,
    rangeDb: number,
): Uint8Array {
    const lut = new Uint8Array(256);
    const safeRange = Math.max(10, rangeDb);
    const dbSpan = SPEC_STORAGE_MAX_DB - SPEC_STORAGE_MIN_DB;
    for (let i = 0; i < 256; i++) {
        const db = SPEC_STORAGE_MIN_DB + (i / 255) * dbSpan;
        const norm = (db + gainDb + safeRange) / safeRange;
        lut[i] = norm <= 0 ? 0 : norm >= 1 ? 255 : Math.round(norm * 255);
    }
    return lut;
}

type RgbStop = readonly [number, number, number, number]; // [t, r, g, b]

const PALETTE_STOPS: Record<SpectrogramPalette, readonly RgbStop[]> = {
    magma: [
        [0.0, 6, 4, 16],
        [0.2, 46, 16, 98],
        [0.45, 138, 38, 129],
        [0.7, 224, 92, 92],
        [0.88, 253, 178, 118],
        [1.0, 252, 253, 191],
    ],
    inferno: [
        [0.0, 4, 3, 12],
        [0.22, 66, 10, 104],
        [0.48, 165, 44, 96],
        [0.72, 237, 105, 37],
        [0.9, 251, 193, 39],
        [1.0, 252, 255, 164],
    ],
    viridis: [
        [0.0, 16, 8, 38],
        [0.25, 59, 82, 139],
        [0.5, 33, 145, 140],
        [0.75, 94, 201, 98],
        [1.0, 253, 231, 37],
    ],
    cyan: [
        [0.0, 4, 10, 20],
        [0.25, 14, 48, 96],
        [0.55, 22, 140, 185],
        [0.82, 96, 226, 245],
        [1.0, 235, 252, 255],
    ],
    grayscale: [
        [0.0, 10, 10, 14],
        [0.5, 130, 134, 146],
        [1.0, 250, 250, 255],
    ],
};

const paletteCache = new Map<SpectrogramPalette, Uint8ClampedArray>();

// Returns a 256x4 RGBA LUT for `palette`. Low indices fade alpha smoothly to 0
// so quiet passages leave the playfield background clean.
export function getSpectrogramPaletteLut(
    palette: SpectrogramPalette,
): Uint8ClampedArray {
    const cached = paletteCache.get(palette);
    if (cached) return cached;

    const stops = PALETTE_STOPS[palette] ?? PALETTE_STOPS.magma;
    const lut = new Uint8ClampedArray(256 * 4);

    for (let i = 0; i < 256; i++) {
        const t = i / 255;
        let s0 = stops[0];
        let s1 = stops[stops.length - 1];
        for (let k = 0; k < stops.length - 1; k++) {
            if (t >= stops[k][0] && t <= stops[k + 1][0]) {
                s0 = stops[k];
                s1 = stops[k + 1];
                break;
            }
        }
        const span = Math.max(1e-6, s1[0] - s0[0]);
        const f = clamp((t - s0[0]) / span, 0, 1);

        const off = i * 4;
        lut[off] = Math.round(s0[1] + (s1[1] - s0[1]) * f);
        lut[off + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
        lut[off + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
        // Transparent floor for noise below threshold (smooth fade over 0..18)
        lut[off + 3] = i === 0 ? 0 : i < 18 ? Math.round((i / 18) * 255) : 255;
    }

    paletteCache.set(palette, lut);
    return lut;
}
