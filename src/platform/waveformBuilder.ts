import {
    buildWaveformBuckets,
    DEFAULT_WAVEFORM_BUCKET_MS,
    mixToMono,
    type WaveformData,
    type WaveformFilterConfig,
    type WaveformFilterMode,
} from "../core/waveform";

export function biquadTypeFor(
    mode: Exclude<WaveformFilterMode, "off">,
): BiquadFilterType {
    if (mode === "lpf") return "lowpass";
    if (mode === "hpf") return "highpass";
    return "bandpass";
}

// Runs a single mono BiquadFilter pass over `buffer` using Web Audio's
// OfflineAudioContext (non-blocking, hardware-accelerated).
async function renderFilteredMono(
    buffer: AudioBuffer,
    type: BiquadFilterType,
    freqHz: number,
    q: number,
): Promise<Float32Array> {
    const offline = new OfflineAudioContext(
        1,
        buffer.length,
        buffer.sampleRate,
    );
    const source = offline.createBufferSource();
    source.buffer = buffer;

    const filter = offline.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = Math.min(freqHz, buffer.sampleRate * 0.45);
    filter.Q.value = q;

    source.connect(filter);
    filter.connect(offline.destination);
    source.start(0);

    const rendered = await offline.startRendering();
    return rendered.getChannelData(0);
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

// Computes the 3 frequency bands (low / mid / high) used by RGB color mode.
export async function buildRgbBands(
    buffer: AudioBuffer,
): Promise<{ low: Uint8Array; mid: Uint8Array; high: Uint8Array }> {
    const [lowPcm, midPcm, highPcm] = await Promise.all([
        renderFilteredMono(buffer, "lowpass", 250, 0.707),
        renderFilteredMono(buffer, "bandpass", 1000, 0.7),
        renderFilteredMono(buffer, "highpass", 2800, 0.707),
    ]);

    return {
        low: buildWaveformBuckets(
            lowPcm,
            buffer.sampleRate,
            DEFAULT_WAVEFORM_BUCKET_MS,
        ).rms,
        mid: buildWaveformBuckets(
            midPcm,
            buffer.sampleRate,
            DEFAULT_WAVEFORM_BUCKET_MS,
        ).rms,
        high: buildWaveformBuckets(
            highPcm,
            buffer.sampleRate,
            DEFAULT_WAVEFORM_BUCKET_MS,
        ).rms,
    };
}

// Renders a filtered waveform for LPF / HPF / BPF visualization.
export async function buildFilteredWaveform(
    buffer: AudioBuffer,
    config: WaveformFilterConfig,
): Promise<WaveformData> {
    if (config.mode === "off") return buildQuickWaveform(buffer);

    const pcm = await renderFilteredMono(
        buffer,
        biquadTypeFor(config.mode),
        config.freqHz,
        config.q,
    );
    const { peaks, rms } = buildWaveformBuckets(
        pcm,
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
