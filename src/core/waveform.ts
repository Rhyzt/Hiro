export type WaveformFilterMode = "off" | "lpf" | "hpf" | "bpf";
export type WaveformColorMode = "solid" | "rgb";

export interface WaveformFilterConfig {
    mode: WaveformFilterMode;
    freqHz: number;
    q: number;
}

export interface WaveformPreset {
    id: string;
    name: string;
    filter: WaveformFilterConfig;
    gain?: number;
    threshold?: number;
    builtin?: boolean;
}

export interface WaveformData {
    durationMs: number;
    bucketMs: number;
    peaks: Uint8Array; // 0..255
    rms: Uint8Array; // 0..255
    low?: Uint8Array; // 0..255 (bass energy for RGB mode)
    mid?: Uint8Array; // 0..255 (mid energy for RGB mode)
    high?: Uint8Array; // 0..255 (treble energy for RGB mode)
}

export interface WaveformSlice {
    peak: number; // 0..1
    rms: number; // 0..1
    low: number; // 0..1
    mid: number; // 0..1
    high: number; // 0..1
}

export const DEFAULT_WAVEFORM_BUCKET_MS = 1;
export const MIN_WAVEFORM_OPACITY = 0.1;
export const MAX_WAVEFORM_OPACITY = 1;
export const MIN_WAVEFORM_GAIN = 0.5;
export const MAX_WAVEFORM_GAIN = 8;
export const MIN_WAVEFORM_THRESHOLD = 0;
export const MAX_WAVEFORM_THRESHOLD = 0.6;
export const MIN_FILTER_FREQ = 40;
export const MAX_FILTER_FREQ = 14000;
export const MIN_FILTER_Q = 0.4;
export const MAX_FILTER_Q = 15;

export const DEFAULT_WAVEFORM_FILTER: WaveformFilterConfig = {
    mode: "off",
    freqHz: 180,
    q: 1,
};

export const BUILTIN_WAVEFORM_PRESETS: readonly WaveformPreset[] = [
    {
        id: "builtin-full",
        name: "Full (No filter)",
        filter: { mode: "off", freqHz: 180, q: 1 },
        builtin: true,
    },
    {
        id: "builtin-kicks",
        name: "Kicks (Bass)",
        filter: { mode: "lpf", freqHz: 180, q: 0.7 },
        builtin: true,
    },
    {
        id: "builtin-mid",
        name: "Mid / Vocals",
        filter: { mode: "bpf", freqHz: 1000, q: 1.0 },
        builtin: true,
    },
    {
        id: "builtin-hats",
        name: "Hats (Treble)",
        filter: { mode: "hpf", freqHz: 4500, q: 0.7 },
        builtin: true,
    },
];

function clamp(n: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, n));
}

export function clampWaveformOpacity(v: number): number {
    return (
        Math.round(clamp(v, MIN_WAVEFORM_OPACITY, MAX_WAVEFORM_OPACITY) * 100) /
        100
    );
}

export function clampWaveformGain(v: number): number {
    return Math.round(clamp(v, MIN_WAVEFORM_GAIN, MAX_WAVEFORM_GAIN) * 10) / 10;
}

export function clampWaveformThreshold(v: number): number {
    return (
        Math.round(
            clamp(v, MIN_WAVEFORM_THRESHOLD, MAX_WAVEFORM_THRESHOLD) * 100,
        ) / 100
    );
}

export function clampFilterFreq(hz: number): number {
    return Math.round(clamp(hz, MIN_FILTER_FREQ, MAX_FILTER_FREQ));
}

export function clampFilterQ(q: number): number {
    return Math.round(clamp(q, MIN_FILTER_Q, MAX_FILTER_Q) * 100) / 100;
}

const LOG_Q_MIN = Math.log(MIN_FILTER_Q);
const LOG_Q_MAX = Math.log(MAX_FILTER_Q);

// Q on a 0..1 slider, by its logarithm: low values keep most of the travel
export function filterQToSlider(q: number): number {
    return (Math.log(clampFilterQ(q)) - LOG_Q_MIN) / (LOG_Q_MAX - LOG_Q_MIN);
}

export function sliderToFilterQ(t: number): number {
    return clampFilterQ(Math.exp(LOG_Q_MIN + t * (LOG_Q_MAX - LOG_Q_MIN)));
}

// Downmixes 1+ audio channels to a single mono Float32Array.
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
    if (channels.length === 0) return new Float32Array(0);
    if (channels.length === 1) return channels[0];
    const len = channels[0].length;
    const mono = new Float32Array(len);
    const inv = 1 / channels.length;
    for (let c = 0; c < channels.length; c++) {
        const ch = channels[c];
        for (let i = 0; i < len; i++) {
            mono[i] += ch[i] * inv;
        }
    }
    return mono;
}

// Quantizes a mono PCM signal into fixed-duration peak and RMS buckets (0..255).
export function buildWaveformBuckets(
    samples: Float32Array,
    sampleRate: number,
    bucketMs: number = DEFAULT_WAVEFORM_BUCKET_MS,
): { peaks: Uint8Array; rms: Uint8Array } {
    if (samples.length === 0 || sampleRate <= 0 || bucketMs <= 0) {
        return { peaks: new Uint8Array(0), rms: new Uint8Array(0) };
    }

    const samplesPerBucket = (sampleRate * bucketMs) / 1000;
    const bucketCount = Math.max(
        1,
        Math.ceil(samples.length / samplesPerBucket),
    );
    const peaks = new Uint8Array(bucketCount);
    const rms = new Uint8Array(bucketCount);

    for (let b = 0; b < bucketCount; b++) {
        const start = Math.floor(b * samplesPerBucket);
        const end = Math.min(
            samples.length,
            Math.floor((b + 1) * samplesPerBucket),
        );
        if (end <= start) continue;

        let maxAbs = 0;
        let sumSq = 0;
        for (let i = start; i < end; i++) {
            const v = samples[i];
            const abs = v < 0 ? -v : v;
            if (abs > maxAbs) maxAbs = abs;
            sumSq += v * v;
        }
        const rmsVal = Math.sqrt(sumSq / (end - start));
        peaks[b] = Math.min(255, Math.round(maxAbs * 255));
        rms[b] = Math.min(255, Math.round(rmsVal * 255));
    }

    return { peaks, rms };
}

// Number of buckets buildWaveformBuckets produces for `length` samples
export function waveformBucketCount(
    length: number,
    sampleRate: number,
    bucketMs: number = DEFAULT_WAVEFORM_BUCKET_MS,
): number {
    if (length === 0 || sampleRate <= 0 || bucketMs <= 0) return 0;
    return Math.max(1, Math.ceil(length / ((sampleRate * bucketMs) / 1000)));
}

// Fills buckets [fromBucket, toBucket) straight from the channels, mixing to
// mono on the fly. Byte-identical to mixToMono + buildWaveformBuckets (the
// mono sum is rounded to float32 per channel exactly like the Float32Array
// accumulation), but needs no full-length mono copy and can be computed in
// small slices so the main thread stays responsive.
export function fillWaveformBucketRange(
    channels: readonly Float32Array[],
    sampleRate: number,
    bucketMs: number,
    peaks: Uint8Array,
    rms: Uint8Array,
    fromBucket: number,
    toBucket: number,
): void {
    if (channels.length === 0) return;
    const length = channels[0].length;
    const samplesPerBucket = (sampleRate * bucketMs) / 1000;
    const single = channels.length === 1 ? channels[0] : null;
    const inv = 1 / channels.length;

    for (let b = fromBucket; b < toBucket; b++) {
        const start = Math.floor(b * samplesPerBucket);
        const end = Math.min(length, Math.floor((b + 1) * samplesPerBucket));
        if (end <= start) continue;

        let maxAbs = 0;
        let sumSq = 0;
        for (let i = start; i < end; i++) {
            let v: number;
            if (single) {
                v = single[i];
            } else {
                v = 0;
                for (let c = 0; c < channels.length; c++) {
                    v = Math.fround(v + channels[c][i] * inv);
                }
            }
            const abs = v < 0 ? -v : v;
            if (abs > maxAbs) maxAbs = abs;
            sumSq += v * v;
        }
        const rmsVal = Math.sqrt(sumSq / (end - start));
        peaks[b] = Math.min(255, Math.round(maxAbs * 255));
        rms[b] = Math.min(255, Math.round(rmsVal * 255));
    }
}

// Applies amplitude zoom (gain) and noise-floor gate (threshold).
// Values below `threshold` after gain drop to 0 so quiet floor disappears cleanly.
export function applyGainAndThreshold(
    value01: number,
    gain: number,
    threshold: number,
): number {
    const scaled = value01 * gain;
    if (scaled <= threshold) return 0;
    if (threshold <= 0) return Math.min(1, scaled);
    const headroom = Math.max(0.05, 1 - threshold);
    return Math.min(1, (scaled - threshold) / headroom);
}

// Reads the maximum peak, RMS, and band energies across [startMs, endMs].
// Caps internal scan steps so extreme SV slowdowns stay fast at 60+ FPS.
export function sampleWaveformSlice(
    data: WaveformData,
    startMs: number,
    endMs: number,
): WaveformSlice {
    const count = data.peaks.length;
    if (count === 0 || data.bucketMs <= 0) {
        return { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
    }

    const t0 = Math.min(startMs, endMs);
    const t1 = Math.max(startMs, endMs);
    if (t1 < 0 || t0 > data.durationMs) {
        return { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
    }

    const i0 = Math.max(0, Math.floor(t0 / data.bucketMs));
    const i1 = Math.min(count - 1, Math.floor(t1 / data.bucketMs));
    if (i1 < i0) {
        return { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
    }

    const span = i1 - i0 + 1;
    const stride = span > 32 ? Math.floor(span / 32) : 1;

    let maxPeak = 0;
    let maxRms = 0;
    let maxLow = 0;
    let maxMid = 0;
    let maxHigh = 0;
    const { peaks, rms, low, mid, high } = data;

    for (let i = i0; i <= i1; i += stride) {
        if (peaks[i] > maxPeak) maxPeak = peaks[i];
        if (rms[i] > maxRms) maxRms = rms[i];
        if (low && low[i] > maxLow) maxLow = low[i];
        if (mid && mid[i] > maxMid) maxMid = mid[i];
        if (high && high[i] > maxHigh) maxHigh = high[i];
    }

    return {
        peak: maxPeak / 255,
        rms: maxRms / 255,
        low: maxLow / 255,
        mid: maxMid / 255,
        high: maxHigh / 255,
    };
}

// Blends bass (warm red/orange), mid (green), and treble (cyan/blue) energies
// into a readable DJ-style CSS color.
export function rgbBandColor(low: number, mid: number, high: number): string {
    // Boost mids/highs slightly since typical music carries more raw bass amplitude
    const wLow = low;
    const wMid = mid * 1.35;
    const wHigh = high * 1.9;
    const total = wLow + wMid + wHigh;
    if (total <= 1e-4) return "rgb(90, 123, 216)";

    const a = wLow / total;
    const b = wMid / total;
    const c = wHigh / total;

    const r = Math.round(clamp(a * 245 + b * 95 + c * 75, 0, 255));
    const g = Math.round(clamp(a * 92 + b * 220 + c * 195, 0, 255));
    const bl = Math.round(clamp(a * 82 + b * 125 + c * 250, 0, 255));
    return `rgb(${r}, ${g}, ${bl})`;
}

// Color tint used in Solid mode or when an audio filter is active.
export function filterSolidColor(mode: WaveformFilterMode): string {
    if (mode === "lpf") return "rgb(240, 113, 103)";
    if (mode === "bpf") return "rgb(110, 231, 135)";
    if (mode === "hpf") return "rgb(79, 195, 247)";
    return "rgb(90, 123, 216)";
}

export function formatFreqHz(hz: number): string {
    if (hz >= 1000) return `${(hz / 1000).toFixed(1)} kHz`;
    return `${Math.round(hz)} Hz`;
}

const MAX_WAVEFORM_PRESETS = 32;
const MAX_PRESET_NAME_LEN = 40;

function isFilterMode(v: unknown): v is WaveformFilterMode {
    return v === "off" || v === "lpf" || v === "hpf" || v === "bpf";
}

function sanitizeFilterConfig(
    raw: Partial<WaveformFilterConfig> | null | undefined,
): WaveformFilterConfig {
    const mode: WaveformFilterMode = isFilterMode(raw?.mode)
        ? raw.mode
        : DEFAULT_WAVEFORM_FILTER.mode;
    const freqHz =
        typeof raw?.freqHz === "number" && Number.isFinite(raw.freqHz)
            ? clampFilterFreq(raw.freqHz)
            : DEFAULT_WAVEFORM_FILTER.freqHz;
    const q =
        typeof raw?.q === "number" && Number.isFinite(raw.q)
            ? clampFilterQ(raw.q)
            : DEFAULT_WAVEFORM_FILTER.q;
    return { mode, freqHz, q };
}

export function formatWaveformPresetSummary(preset: WaveformPreset): string {
    const parts: string[] = [];
    const { mode, freqHz, q } = preset.filter;
    if (mode === "off") {
        parts.push("Off");
    } else if (mode === "bpf") {
        parts.push(`BPF ${formatFreqHz(freqHz)} · Q${q.toFixed(1)}`);
    } else {
        parts.push(`${mode.toUpperCase()} ${formatFreqHz(freqHz)}`);
    }
    if (preset.gain !== undefined) {
        parts.push(`${preset.gain.toFixed(1)}x`);
    }
    if (preset.threshold !== undefined) {
        parts.push(`Thr ${Math.round(preset.threshold * 100)}%`);
    }
    return parts.join(" · ");
}

export function matchesWaveformPreset(
    preset: WaveformPreset,
    filter: WaveformFilterConfig,
    gain: number,
    threshold: number,
): boolean {
    if (preset.filter.mode !== filter.mode) return false;
    if (filter.mode !== "off") {
        if (Math.abs(preset.filter.freqHz - filter.freqHz) > 1) return false;
        if (
            filter.mode === "bpf" &&
            Math.abs(preset.filter.q - filter.q) > 0.05
        ) {
            return false;
        }
    }
    if (preset.gain !== undefined && Math.abs(preset.gain - gain) > 0.05) {
        return false;
    }
    if (
        preset.threshold !== undefined &&
        Math.abs(preset.threshold - threshold) > 0.01
    ) {
        return false;
    }
    return true;
}

export function upsertWaveformPreset(
    existing: readonly WaveformPreset[],
    input: {
        name: string;
        filter: WaveformFilterConfig;
        gain?: number;
        threshold?: number;
    },
): WaveformPreset[] {
    const name = input.name.trim().slice(0, MAX_PRESET_NAME_LEN);
    if (!name) return [...existing];

    const filter = sanitizeFilterConfig(input.filter);
    const gain =
        input.gain !== undefined && Number.isFinite(input.gain)
            ? clampWaveformGain(input.gain)
            : undefined;
    const threshold =
        input.threshold !== undefined && Number.isFinite(input.threshold)
            ? clampWaveformThreshold(input.threshold)
            : undefined;

    const lower = name.toLowerCase();
    const matchIdx = existing.findIndex(
        (p) => p.name.trim().toLowerCase() === lower,
    );

    if (matchIdx !== -1) {
        const updated: WaveformPreset = {
            id: existing[matchIdx].id,
            name,
            filter,
            ...(gain !== undefined ? { gain } : {}),
            ...(threshold !== undefined ? { threshold } : {}),
        };
        return existing.map((p, i) => (i === matchIdx ? updated : p));
    }

    const usedIds = new Set(existing.map((p) => p.id));
    const slug =
        name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "preset";
    let id = `wf-${slug}`;
    let suffix = 2;
    while (usedIds.has(id)) {
        id = `wf-${slug}-${suffix++}`;
    }

    const created: WaveformPreset = {
        id,
        name,
        filter,
        ...(gain !== undefined ? { gain } : {}),
        ...(threshold !== undefined ? { threshold } : {}),
    };
    return [...existing, created].slice(-MAX_WAVEFORM_PRESETS);
}

export function removeWaveformPreset(
    existing: readonly WaveformPreset[],
    id: string,
): WaveformPreset[] {
    return existing.filter((p) => p.id !== id);
}

export function sanitizeWaveformPresets(raw: unknown): WaveformPreset[] {
    if (!Array.isArray(raw)) return [];
    const out: WaveformPreset[] = [];
    const seenIds = new Set<string>();

    for (const item of raw) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.name !== "string") continue;
        const name = rec.name.trim().slice(0, MAX_PRESET_NAME_LEN);
        if (!name) continue;

        const rawId =
            typeof rec.id === "string" && rec.id.trim() !== ""
                ? rec.id.trim()
                : `wf-${out.length + 1}`;
        if (seenIds.has(rawId)) continue;
        seenIds.add(rawId);

        const filterRec =
            rec.filter &&
            typeof rec.filter === "object" &&
            !Array.isArray(rec.filter)
                ? (rec.filter as Partial<WaveformFilterConfig>)
                : undefined;
        const filter = sanitizeFilterConfig(filterRec);
        const gain =
            typeof rec.gain === "number" && Number.isFinite(rec.gain)
                ? clampWaveformGain(rec.gain)
                : undefined;
        const threshold =
            typeof rec.threshold === "number" && Number.isFinite(rec.threshold)
                ? clampWaveformThreshold(rec.threshold)
                : undefined;

        out.push({
            id: rawId,
            name,
            filter,
            ...(gain !== undefined ? { gain } : {}),
            ...(threshold !== undefined ? { threshold } : {}),
        });
        if (out.length >= MAX_WAVEFORM_PRESETS) break;
    }

    return out;
}

// Samples peak, RMS, and RGB band energies around `timeMs` (chart time),
// automatically shifting by `audioOffsetMs` (bufferMs = chartMs + audioOffsetMs).
export function sampleWaveformAt(
    data: WaveformData | null | undefined,
    timeMs: number,
    windowMs: number = 24,
    audioOffsetMs: number = 0,
): WaveformSlice {
    if (!data || !Number.isFinite(timeMs)) {
        return { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
    }
    const half = Math.max(1, (Number.isFinite(windowMs) ? windowMs : 24) / 2);
    const center =
        timeMs + (Number.isFinite(audioOffsetMs) ? audioOffsetMs : 0);
    return sampleWaveformSlice(data, center - half, center + half);
}

// Maps low/mid/high band energies to a normalized 0..1 spectral position
// (0 = pure bass / left, 0.5 = mid / neutral, 1 = pure treble / right).
export function spectralPositionFromBands(
    low: number,
    mid: number,
    high: number,
): number {
    const wLow = Math.max(0, low);
    const wMid = Math.max(0, mid) * 1.35;
    const wHigh = Math.max(0, high) * 1.9;
    const total = wLow + wMid + wHigh;
    if (total <= 1e-4) return 0.5;
    return clamp((0.5 * wMid + wHigh) / total, 0, 1);
}

export function spectralPositionAt(
    data: WaveformData | null | undefined,
    timeMs: number,
    windowMs: number = 30,
    audioOffsetMs: number = 0,
): number {
    if (!data || !data.low || !data.mid || !data.high) return 0.5;
    const slice = sampleWaveformAt(data, timeMs, windowMs, audioOffsetMs);
    return spectralPositionFromBands(slice.low, slice.mid, slice.high);
}
