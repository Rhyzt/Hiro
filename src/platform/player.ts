import { clampAudioOffset, clampRate } from "../core/settings";
import { registerAudioSink } from "./audioOutput";
import { createStretchWorklet } from "./stretchWorklet";
import type { WaveformFilterMode } from "../core/waveform";
import { biquadTypeFor } from "./waveformBuilder";

// Plays the song with the Web Audio API. The whole song is decoded to memory,
// so jumping to any position is exact, and the music and the note clicks
// share the same clock (the sound card's), so they cannot drift apart.
// When pitch preservation is enabled at a non-1x rate, playback uses an
// in-memory WSOLA AudioWorklet driven by the exact same AudioContext clock.
// Fixed engine rate: following the device rate (often 96 kHz) doubles decode,
// memory and waveform cost with no audible gain; Chromium resamples on output.
export const ENGINE_SAMPLE_RATE = 48000;

export class Player {
    readonly ctx = new AudioContext({ sampleRate: ENGINE_SAMPLE_RATE });
    private volume = this.ctx.createGain();
    private filter = this.ctx.createBiquadFilter();
    private filterActive = false;
    private buffer: AudioBuffer | null = null;
    private source: AudioBufferSourceNode | null = null;

    // In-memory WSOLA time-stretcher for Keep Pitch mode
    private workletNode: AudioWorkletNode | null = null;
    private workletReady: Promise<void>;
    private workletActive = false;
    // Buffer whose samples were last sent to the worklet (copied lazily on
    // the first Keep Pitch playback instead of on every map open)
    private workletLoadedBuffer: AudioBuffer | null = null;

    // Link between the song clock and the sound card's clock (valid while playing)
    private startCtxTime = 0; // ctx.currentTime (s) at which the music starts
    private startSongMs = 0; // song position (ms) at that moment
    private pausedAtMs = 0; // song position while stopped
    private playToken = 0; // invalidates stale resume / ended events

    rate = 1; // playback speed
    preservePitch = false;
    audioOffsetMs = 0; // positive = reads further into the decoded audio buffer
    playing = false;
    durationMs = 0;
    onEnded: () => void = () => {};

    constructor() {
        this.volume.connect(this.ctx.destination);
        this.workletReady = this.initWorklet();
        // Music, hitsounds, metronome and sample previews share this context
        registerAudioSink(this.ctx);
    }

    private async initWorklet(): Promise<void> {
        if (!this.ctx.audioWorklet) return;
        try {
            const node = await createStretchWorklet(this.ctx);
            node.connect(this.volume);
            node.port.onmessage = (e) => {
                if (
                    e.data?.type === "ended" &&
                    e.data.token === this.playToken &&
                    this.workletActive
                ) {
                    this.workletActive = false;
                    this.pausedAtMs = this.durationMs;
                    this.playing = false;
                    this.onEnded();
                }
            };
            this.workletNode = node;
        } catch {
            // If AudioWorklet is unavailable, playback still works via BufferSource
            this.workletNode = null;
        }
    }

    // True once the active audio source is actually scheduled on a running clock
    get clockReady(): boolean {
        return this.playing && (this.source !== null || this.workletActive);
    }

    get audioBuffer(): AudioBuffer | null {
        return this.buffer;
    }

    private shouldUseWorklet(rate: number, preservePitch: boolean): boolean {
        return (
            preservePitch &&
            Math.abs(rate - 1) > 1e-4 &&
            this.workletNode !== null
        );
    }

    // Decodes the song. If it fails, nothing changes.
    async load(data: ArrayBuffer): Promise<void> {
        const buffer = await this.decode(data);
        await this.install(buffer);
    }

    // Decodes with Chromium at the engine rate without touching playback
    decode(data: ArrayBuffer): Promise<AudioBuffer> {
        return this.ctx.decodeAudioData(data);
    }

    // Installs an already decoded buffer (fresh, or reused when reopening the
    // same song)
    async loadBuffer(buffer: AudioBuffer): Promise<void> {
        if (buffer.sampleRate !== this.ctx.sampleRate) {
            throw new Error("The cached audio does not match the audio engine.");
        }
        await this.install(buffer);
    }

    // Loads a song already decoded by Rust (see decodeAudioPcm). The sample rate must match
    // the AudioContext, so the buffer plays exactly like a decodeAudioData result.
    async loadPcm(pcm: ArrayBuffer): Promise<void> {
        await this.install(this.bufferFromPcm(pcm));
    }

    // Builds an AudioBuffer from Rust PCM without touching playback
    bufferFromPcm(pcm: ArrayBuffer): AudioBuffer {
        const header = new Uint32Array(pcm, 0, 3);
        const [sampleRate, channels, frames] = header;
        if (channels !== 2 || sampleRate !== this.ctx.sampleRate) {
            throw new Error("The decoded audio does not match the audio device.");
        }
        const planeBytes = frames * 4;
        if (pcm.byteLength !== 12 + planeBytes * 2) {
            throw new Error("The decoded audio is incomplete.");
        }
        const buffer = this.ctx.createBuffer(2, frames, sampleRate);
        buffer.copyToChannel(new Float32Array(pcm, 12, frames), 0);
        buffer.copyToChannel(new Float32Array(pcm, 12 + planeBytes, frames), 1);
        return buffer;
    }

    private async install(buffer: AudioBuffer): Promise<void> {
        await this.workletReady;

        this.stop();
        this.buffer = buffer;
        this.durationMs = buffer.duration * 1000;
    }

    // Sends the current song to the WSOLA worklet if it does not have it yet.
    // Messages on the port are ordered, so a following "start" sees the samples.
    private ensureWorkletBuffer(): void {
        const buffer = this.buffer;
        if (
            this.workletNode === null ||
            buffer === null ||
            this.workletLoadedBuffer === buffer
        ) {
            return;
        }
        const count = Math.min(2, buffer.numberOfChannels);
        const channels: Float32Array[] = [];
        for (let c = 0; c < count; c++) {
            channels.push(buffer.getChannelData(c).slice());
        }
        this.workletNode.port.postMessage(
            { type: "load", channels },
            channels.map((c) => c.buffer),
        );
        this.workletLoadedBuffer = buffer;
    }

    setVolume(volume: number): void {
        this.volume.gain.value = volume;
    }

    // Applies or bypasses a live LPF/HPF/BPF filter on the music output only
    // (note clicks and metronome stay unfiltered).
    setFilter(mode: WaveformFilterMode, freqHz: number, q: number): void {
        if (mode === "off") {
            if (!this.filterActive) return;
            this.volume.disconnect();
            this.filter.disconnect();
            this.volume.connect(this.ctx.destination);
            this.filterActive = false;
            return;
        }

        const maxFreq = this.ctx.sampleRate * 0.45;
        this.filter.type = biquadTypeFor(mode);
        this.filter.frequency.value = Math.min(freqHz, maxFreq);
        this.filter.Q.value = q;

        if (!this.filterActive) {
            this.volume.disconnect();
            this.volume.connect(this.filter);
            this.filter.connect(this.ctx.destination);
            this.filterActive = true;
        }
    }

    setAudioOffset(offsetMs: number): void {
        const next = clampAudioOffset(offsetMs);
        if (next === this.audioOffsetMs) return;
        const current = this.timeMs();
        this.audioOffsetMs = next;
        if (this.playing) this.play(current);
    }

    setRate(rate: number): void {
        const next = clampRate(rate);
        if (Math.abs(next - this.rate) < 1e-6) return;

        if (!this.playing) {
            this.rate = next;
            return;
        }

        const wasWorklet = this.workletActive;
        const willUseWorklet = this.shouldUseWorklet(next, this.preservePitch);

        // Same engine: re-anchor clock at the current instant and adjust smoothly
        if (wasWorklet && willUseWorklet && this.workletNode && this.buffer) {
            if (this.ctx.currentTime > this.startCtxTime) {
                this.startSongMs = this.timeMs();
                this.startCtxTime = this.ctx.currentTime;
            }
            this.rate = next;
            const startBufferSample =
                ((this.startSongMs + this.audioOffsetMs) / 1000) *
                this.buffer.sampleRate;
            this.workletNode.port.postMessage({
                type: "sync",
                token: this.playToken,
                startCtxTime: this.startCtxTime,
                startBufferSample,
                rate: this.rate,
            });
            return;
        }

        if (!wasWorklet && !willUseWorklet && this.source !== null) {
            if (this.ctx.currentTime > this.startCtxTime) {
                this.startSongMs = this.timeMs();
                this.startCtxTime = this.ctx.currentTime;
            }
            this.rate = next;
            this.source.playbackRate.value = next;
            return;
        }

        // Switching engines (e.g. entering or leaving 1x with preservePitch ON)
        const current = this.timeMs();
        this.rate = next;
        this.play(current);
    }

    setPreservePitch(preserve: boolean): void {
        if (this.preservePitch === preserve) return;
        const current = this.timeMs();
        this.preservePitch = preserve;
        if (this.playing && Math.abs(this.rate - 1) > 1e-4) {
            this.play(current);
        }
    }

    // Song position in ms
    timeMs(): number {
        if (!this.clockReady) return this.pausedAtMs;
        const elapsed =
            (this.ctx.currentTime - this.startCtxTime) * 1000 * this.rate;
        return Math.min(
            this.startSongMs + Math.max(elapsed, 0),
            this.durationMs,
        );
    }

    // Sound card time (s) at which a given song position is heard
    toCtxTime(songMs: number): number {
        return (
            this.startCtxTime + (songMs - this.startSongMs) / this.rate / 1000
        );
    }

    play(fromMs: number): void {
        if (this.buffer === null) return;
        this.stopPlayback();

        const from = Math.min(Math.max(fromMs, 0), this.durationMs);
        const token = ++this.playToken;

        // If the AudioContext is suspended (e.g. first Play), wait for it to
        // start running before anchoring the clock to ctx.currentTime.
        if (this.ctx.state === "suspended") {
            this.pausedAtMs = from;
            this.playing = true;
            void this.ctx.resume().then(() => {
                if (this.playToken !== token || !this.playing) return;
                this.beginPlayback(from, token);
            });
            return;
        }

        this.beginPlayback(from, token);
    }

    pause(): void {
        if (!this.playing) return;
        this.pausedAtMs = this.timeMs();
        this.playToken++;
        this.stopPlayback();
        this.playing = false;
    }

    // Jump to a position, keeping the current state (playing or stopped)
    seek(ms: number): void {
        const target = Math.min(Math.max(ms, 0), this.durationMs);
        if (this.playing) this.play(target);
        else this.pausedAtMs = target;
    }

    // Stops playback and releases the decoded AudioBuffer from memory.
    unload(): void {
        this.stop();
        this.buffer = null;
        this.durationMs = 0;
        if (this.workletLoadedBuffer !== null && this.workletNode !== null) {
            this.workletNode.port.postMessage({ type: "load", channels: [] });
        }
        this.workletLoadedBuffer = null;
    }

    private beginPlayback(from: number, token: number): void {
        if (this.shouldUseWorklet(this.rate, this.preservePitch)) {
            this.startWorklet(from, token);
        } else {
            this.startBufferSource(from);
        }
    }

    private startBufferSource(from: number): void {
        if (this.buffer === null) return;
        const bufferOffsetSec = (from + this.audioOffsetMs) / 1000;
        if (bufferOffsetSec >= this.buffer.duration) {
            this.pausedAtMs = this.durationMs;
            this.playing = false;
            this.onEnded();
            return;
        }

        const source = this.ctx.createBufferSource();
        source.buffer = this.buffer;
        source.playbackRate.value = this.rate;
        source.connect(this.volume);
        source.onended = () => {
            // Only the natural end of the song counts, not our own stop()
            if (this.source !== source) return;
            this.source = null;
            this.pausedAtMs = this.durationMs;
            this.playing = false;
            this.onEnded();
        };

        // A small margin, so that the start is scheduled and not "as soon as possible"
        const startAt = this.ctx.currentTime + 0.02;
        if (bufferOffsetSec >= 0) {
            source.start(startAt, bufferOffsetSec);
        } else {
            source.start(startAt + -bufferOffsetSec / this.rate, 0);
        }
        this.source = source;
        this.startCtxTime = startAt;
        this.startSongMs = from;
        this.playing = true;
    }

    private startWorklet(from: number, token: number): void {
        if (this.buffer === null || this.workletNode === null) return;
        this.ensureWorkletBuffer();
        const startAt = this.ctx.currentTime + 0.02;
        const startBufferSample =
            ((from + this.audioOffsetMs) / 1000) * this.buffer.sampleRate;

        this.startCtxTime = startAt;
        this.startSongMs = from;
        this.workletActive = true;
        this.playing = true;

        this.workletNode.port.postMessage({
            type: "start",
            token,
            startCtxTime: startAt,
            startBufferSample,
            rate: this.rate,
        });
    }

    private stop(): void {
        this.pause();
        this.pausedAtMs = 0;
    }

    private stopPlayback(): void {
        this.stopSource();
        if (this.workletActive && this.workletNode !== null) {
            this.workletActive = false;
            this.workletNode.port.postMessage({ type: "stop" });
        }
    }

    private stopSource(): void {
        const source = this.source;
        if (source === null) return;
        this.source = null; // so its onended handler ignores this stop
        source.stop();
    }
}
