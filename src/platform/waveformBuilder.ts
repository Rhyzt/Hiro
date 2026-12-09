import {
    buildWaveformBuckets,
    DEFAULT_WAVEFORM_BUCKET_MS,
    fillWaveformBucketRange,
    mixToMono,
    waveformBucketCount,
    type WaveformData,
    type WaveformFilterConfig,
    type WaveformFilterMode,
} from "../core/waveform";
import { recordOpenWork, traceOpenWork, traceOpenWorkAsync } from "./openTrace";
import { yieldToMain } from "./yieldToMain";

export function biquadTypeFor(
    mode: Exclude<WaveformFilterMode, "off">,
): BiquadFilterType {
    if (mode === "lpf") return "lowpass";
    if (mode === "hpf") return "highpass";
    return "bandpass";
}

// Runs a single mono BiquadFilter pass over `buffer` using Web Audio's
// OfflineAudioContext (non-blocking, hardware-accelerated). `outputRate`
// (default: the song's rate) lets bands that carry no high frequencies render
// with far fewer samples.
async function renderFilteredMono(
    buffer: AudioBuffer,
    type: BiquadFilterType,
    freqHz: number,
    q: number,
    outputRate: number = buffer.sampleRate,
): Promise<{ pcm: Float32Array; sampleRate: number }> {
    const sampleRate = Math.min(buffer.sampleRate, outputRate);
    const length =
        sampleRate === buffer.sampleRate
            ? buffer.length
            : Math.max(1, Math.ceil(buffer.duration * sampleRate));
    const offline = new OfflineAudioContext(1, length, sampleRate);
    const source = offline.createBufferSource();
    source.buffer = buffer;

    const filter = offline.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = Math.min(freqHz, sampleRate * 0.45);
    filter.Q.value = q;

    source.connect(filter);
    filter.connect(offline.destination);
    source.start(0);

    const rendered = await offline.startRendering();
    return { pcm: rendered.getChannelData(0), sampleRate };
}

// Fast synchronous pass: gives a usable waveform immediately when a map opens.
export function buildQuickWaveform(buffer: AudioBuffer): WaveformData {
    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        channels.push(buffer.getChannelData(c));
    }
    const mono = mixToMono(channels);
    const { peaks, rms } = buildWaveformBuckets(
        mono,
        buffer.sampleRate,
        DEFAULT_WAVEFORM_BUCKET_MS,
    );
    return {
        durationMs: buffer.duration * 1000,
        bucketMs: DEFAULT_WAVEFORM_BUCKET_MS,
        peaks,
        rms,
    };
}

// Main-thread budget per slice before yielding to input, rendering and audio
const SLICE_BUDGET_MS = 8;
const BUCKETS_PER_STEP = 64;

// Same buckets as buildWaveformBuckets(mixToMono(channels)), computed in
// ~8 ms slices. Returns null if `isCancelled` turns true midway.
async function buildBucketsSliced(
    channels: readonly Float32Array[],
    sampleRate: number,
    traceLabel: string,
    isCancelled: () => boolean,
): Promise<{ peaks: Uint8Array; rms: Uint8Array } | null> {
    const length = channels[0]?.length ?? 0;
    const count = waveformBucketCount(
        length,
        sampleRate,
        DEFAULT_WAVEFORM_BUCKET_MS,
    );
    const peaks = new Uint8Array(count);
    const rms = new Uint8Array(count);
    const wallStart = performance.now();
    let busyMs = 0;
    let longestMs = 0;
    let b = 0;
    while (b < count) {
        const sliceStart = performance.now();
        while (b < count && performance.now() - sliceStart < SLICE_BUDGET_MS) {
            const next = Math.min(count, b + BUCKETS_PER_STEP);
            fillWaveformBucketRange(
                channels,
                sampleRate,
                DEFAULT_WAVEFORM_BUCKET_MS,
                peaks,
                rms,
                b,
                next,
            );
            b = next;
        }
        const sliceMs = performance.now() - sliceStart;
        busyMs += sliceMs;
        longestMs = Math.max(longestMs, sliceMs);
        if (b < count) {
            await yieldToMain();
            if (isCancelled()) return null;
        }
    }
    recordOpenWork(
        `${traceLabel} (sliced: ${busyMs.toFixed(0)} ms busy, longest slice ${longestMs.toFixed(1)} ms)`,
        wallStart,
    );
    return { peaks, rms };
}

function bufferChannels(buffer: AudioBuffer): Float32Array[] {
    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        channels.push(buffer.getChannelData(c));
    }
    return channels;
}

// Non-blocking version of buildQuickWaveform (identical data)
export async function buildQuickWaveformSliced(
    buffer: AudioBuffer,
    isCancelled: () => boolean,
): Promise<WaveformData | null> {
    const buckets = await buildBucketsSliced(
        bufferChannels(buffer),
        buffer.sampleRate,
        "waveform: quick build",
        isCancelled,
    );
    if (!buckets) return null;
    return {
        durationMs: buffer.duration * 1000,
        bucketMs: DEFAULT_WAVEFORM_BUCKET_MS,
        peaks: buckets.peaks,
        rms: buckets.rms,
    };
}

// The three RGB bands. Low and mid hold nothing above a few kHz, so they
// render at 16 kHz (a third of the samples at 48 kHz); high keeps the song's
// rate so its content above 8 kHz still counts. Buckets are ms-wide RMS, so
// the lower rate changes nothing visible.
const RGB_BANDS = [
    { name: "low", type: "lowpass", freqHz: 250, q: 0.707, rate: 16_000 },
    { name: "mid", type: "bandpass", freqHz: 1000, q: 0.7, rate: 16_000 },
    { name: "high", type: "highpass", freqHz: 2800, q: 0.707, rate: Infinity },
] as const;

// Bucket count of the song itself: a band rendered at another rate can round
// to one bucket more or less, and every band must line up with the waveform
function fitBuckets(values: Uint8Array, count: number): Uint8Array {
    if (values.length === count) return values;
    const out = new Uint8Array(count);
    out.set(values.subarray(0, Math.min(count, values.length)));
    return out;
}

// Non-blocking version of buildRgbBands (identical data). Bands are rendered
// one after another and each PCM array is dropped after its bucket pass:
// three full-length renders at once could take ~1 GB on long songs.
export async function buildRgbBandsSliced(
    buffer: AudioBuffer,
    isCancelled: () => boolean,
): Promise<{ low: Uint8Array; mid: Uint8Array; high: Uint8Array } | null> {
    const count = waveformBucketCount(
        buffer.length,
        buffer.sampleRate,
        DEFAULT_WAVEFORM_BUCKET_MS,
    );
    const bands: Uint8Array[] = [];
    for (const band of RGB_BANDS) {
        const { pcm, sampleRate } = await traceOpenWorkAsync(
            `waveform: RGB ${band.name} offline render (off main thread)`,
            () =>
                renderFilteredMono(
                    buffer,
                    band.type,
                    band.freqHz,
                    band.q,
                    band.rate,
                ),
        );
        if (isCancelled()) return null;
        const buckets = await buildBucketsSliced(
            [pcm],
            sampleRate,
            `waveform: RGB ${band.name} band buckets`,
            isCancelled,
        );
        if (!buckets) return null;
        bands.push(fitBuckets(buckets.rms, count));
    }
    return { low: bands[0], mid: bands[1], high: bands[2] };
}

// Computes the 3 frequency bands (low / mid / high) used by RGB color mode.
export async function buildRgbBands(
    buffer: AudioBuffer,
): Promise<{ low: Uint8Array; mid: Uint8Array; high: Uint8Array }> {
    const count = waveformBucketCount(
        buffer.length,
        buffer.sampleRate,
        DEFAULT_WAVEFORM_BUCKET_MS,
    );
    const bands: Uint8Array[] = [];
    for (const band of RGB_BANDS) {
        const { pcm, sampleRate } = await renderFilteredMono(
            buffer,
            band.type,
            band.freqHz,
            band.q,
            band.rate,
        );
        bands.push(
            traceOpenWork(`waveform: RGB ${band.name} bucket pass`, () =>
                fitBuckets(
                    buildWaveformBuckets(
                        pcm,
                        sampleRate,
                        DEFAULT_WAVEFORM_BUCKET_MS,
                    ).rms,
                    count,
                ),
            ),
        );
    }
    return { low: bands[0], mid: bands[1], high: bands[2] };
}

// Waveforms already built per decoded song, so reopening a chart that reuses
// the same AudioBuffer (see the player's decoded-audio reuse) is instant
const waveformCache = new WeakMap<AudioBuffer, WaveformData>();

export function getCachedWaveform(
    buffer: AudioBuffer,
): WaveformData | undefined {
    return waveformCache.get(buffer);
}

export function setCachedWaveform(
    buffer: AudioBuffer,
    data: WaveformData,
): void {
    waveformCache.set(buffer, data);
}

// Renders a filtered waveform for LPF / HPF / BPF visualization. The offline
// render itself cannot be aborted, but the bucket pass runs in slices and
// both stop (resolving null) once `isCancelled` turns true.
export async function buildFilteredWaveform(
    buffer: AudioBuffer,
    config: WaveformFilterConfig,
    isCancelled: () => boolean = () => false,
): Promise<WaveformData | null> {
    if (config.mode === "off") return buildQuickWaveform(buffer);

    const { pcm } = await renderFilteredMono(
        buffer,
        biquadTypeFor(config.mode),
        config.freqHz,
        config.q,
    );
    if (isCancelled()) return null;
    const buckets = await buildBucketsSliced(
        [pcm],
        buffer.sampleRate,
        "waveform: filtered buckets",
        isCancelled,
    );
    if (!buckets) return null;
    return {
        durationMs: buffer.duration * 1000,
        bucketMs: DEFAULT_WAVEFORM_BUCKET_MS,
        peaks: buckets.peaks,
        rms: buckets.rms,
    };
}
