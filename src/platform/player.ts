import { clampAudioOffset, clampRate } from "../core/settings";
import { registerAudioSink } from "./audioOutput";
import { createStretchWorklet } from "./stretchWorklet";
import type { WaveformFilterMode } from "../core/waveform";
import { biquadTypeFor } from "./waveformBuilder";
import { totalChunkFrames, writePcmPlane } from "../core/pcmChunk";
import { yieldToMain } from "./yieldToMain";
import { VisualClock } from "../core/visualClock";
import { SOFT_CLIP_HEADROOM, softClipCurve } from "../core/softClip";

// Input node of the output soft clipper: gain 1 / headroom -> WaveShaper
// (curve in that scaled domain) -> `fade` -> destination
function createSoftClipOutput(ctx: AudioContext, fade: GainNode): AudioNode {
    const pre = ctx.createGain();
    pre.gain.value = 1 / SOFT_CLIP_HEADROOM;
    const shaper = ctx.createWaveShaper();
    shaper.curve = softClipCurve() as Float32Array<ArrayBuffer>;
    shaper.oversample = "none";
    pre.connect(shaper);
    shaper.connect(fade);
    fade.connect(ctx.destination);
    return pre;
}

// Main-thread budget per slice while building a buffer from decoded chunks
const BUILD_SLICE_BUDGET_MS = 8;

// Input event timestamps older than this (or in the future) are treated as
// unreliable and the event is placed at the current time instead
export const MAX_EVENT_AGE_MS = 1000;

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
    // Final stage shared by music, hitsounds, metronome and sample previews:
    // a zero-latency soft clipper (see core/softClip.ts) in front of the
    // speakers, so boosted hitsounds over loud music do not hard clip
    // Fade of everything heard (Showcase outro), after the soft clipper.
    // Declared before `output`, which connects to it.
    private outputFade = this.ctx.createGain();
    readonly output: AudioNode = createSoftClipOutput(
        this.ctx,
        this.outputFade,
    );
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
    private currentKey: string | null = null;

    // Link between the song clock and the sound card's clock (valid while playing)
    private startCtxTime = 0; // ctx.currentTime (s) at which the music starts
    private startSongMs = 0; // song position (ms) at that moment
    private pausedAtMs = 0; // song position while stopped
    private playToken = 0; // invalidates stale resume / ended events
    // Step-free audio clock for drawing (see visualTimeMs)
    private visualClock = new VisualClock();

    rate = 1; // playback speed
    preservePitch = false;
    audioOffsetMs = 0; // positive = reads further into the decoded audio buffer
    playing = false;
    durationMs = 0;
    onEnded: () => void = () => {};
    // The audio output stopped while playing and could not be resumed;
    // playback was paused at the position where the sound stopped
    onStalled: () => void = () => {};

    constructor() {
        this.volume.connect(this.output);
        this.workletReady = this.initWorklet();
        // Music, hitsounds, metronome and sample previews share this context
        registerAudioSink(this.ctx);
        this.ctx.onstatechange = () => this.handleStateChange();
    }

    // The context left "running" on its own (device lost, OS interruption):
    // try to resume it; if that fails, pause instead of pretending to play
    // with a frozen clock. The clock is ctx.currentTime, so a successful
    // resume continues in sync without re-anchoring.
    private handleStateChange(): void {
        const state: string = this.ctx.state;
        if (state === "running" || !this.playing) return;
        if (state === "closed") {
            this.stall(this.playToken);
            return;
        }
        const token = this.playToken;
        this.ctx.resume().catch(() => this.stall(token));
    }

    private stall(token: number): void {
        if (token !== this.playToken || !this.playing) return;
        this.pause();
        this.onStalled();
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
    // same song). `key` identifies the song's samples (see waveformCacheKey in
    // core/audioCache) for caches that outlive the buffer, such as the waveform
    // on disk.
    async loadBuffer(buffer: AudioBuffer, key: string | null = null): Promise<void> {
        if (buffer.sampleRate !== this.ctx.sampleRate) {
            throw new Error("The cached audio does not match the audio engine.");
        }
        await this.install(buffer);
        this.currentKey = key;
    }

    // Identity of the loaded song, or null when unknown or nothing is loaded
    get audioKey(): string | null {
        return this.buffer === null ? null : this.currentKey;
    }

    // Builds an AudioBuffer from i16 planes streamed in chunks by Rust,
    // without touching playback. Each chunk is converted straight into the
    // buffer and then dropped from the arrays (they are consumed), so the
    // peak is the buffer plus the i16 chunks still waiting, not two float
    // copies of the song. Works in ~8 ms slices; resolves null if
    // `isCancelled` turns true midway.
    async bufferFromChunks(
        left: Int16Array<ArrayBuffer>[],
        right: Int16Array<ArrayBuffer>[],
        frames: number,
        sampleRate: number,
        isCancelled: () => boolean = () => false,
    ): Promise<AudioBuffer | null> {
        if (sampleRate !== this.ctx.sampleRate) {
            throw new Error("The decoded audio does not match the audio device.");
        }
        if (frames <= 0) throw new Error("The decoded audio is empty.");
        if (
            left.length !== right.length ||
            totalChunkFrames(left) !== frames ||
            totalChunkFrames(right) !== frames
        ) {
            throw new Error("The decoded audio is incomplete.");
        }
        const buffer = this.ctx.createBuffer(2, frames, sampleRate);
        const outLeft = buffer.getChannelData(0);
        const outRight = buffer.getChannelData(1);
        const empty = new Int16Array(0);
        let offset = 0;
        let sliceStart = performance.now();
        for (let i = 0; i < left.length; i++) {
            writePcmPlane(left[i], outLeft, offset);
            writePcmPlane(right[i], outRight, offset);
            offset += left[i].length;
            // Release the chunk's bytes as soon as they are in the buffer
            left[i] = empty;
            right[i] = empty;
            if (
                i + 1 < left.length &&
                performance.now() - sliceStart >= BUILD_SLICE_BUDGET_MS
            ) {
                await yieldToMain();
                if (isCancelled()) return null;
                sliceStart = performance.now();
            }
        }
        return buffer;
    }

    private async install(buffer: AudioBuffer): Promise<void> {
        await this.workletReady;

        this.stop();
        // The worklet's copy of the previous song is no longer needed
        if (this.workletLoadedBuffer !== buffer) this.releaseWorkletBuffer();
        this.buffer = buffer;
        this.currentKey = null;
        this.durationMs = buffer.duration * 1000;
    }

    // Drops the worklet's copy of the song (it is sent again lazily on the
    // next Keep Pitch playback)
    private releaseWorkletBuffer(): void {
        if (this.workletLoadedBuffer !== null && this.workletNode !== null) {
            this.workletNode.port.postMessage({ type: "load", channels: [] });
        }
        this.workletLoadedBuffer = null;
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

    // Fades everything heard (music, hitsounds, metronome, previews) to
    // silence over `ms`; resetOutputFade() brings it back
    fadeOutputOut(ms: number): void {
        const gain = this.outputFade.gain;
        const now = this.ctx.currentTime;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(gain.value, now);
        gain.linearRampToValueAtTime(0, now + Math.max(0, ms) / 1000);
    }

    // Full level again at once (ends or cancels a fadeOutputOut)
    resetOutputFade(): void {
        const gain = this.outputFade.gain;
        gain.cancelScheduledValues(this.ctx.currentTime);
        gain.value = 1;
    }

    // Applies or bypasses a live LPF/HPF/BPF filter on the music output only
    // (note clicks and metronome stay unfiltered).
    setFilter(mode: WaveformFilterMode, freqHz: number, q: number): void {
        if (mode === "off") {
            if (!this.filterActive) return;
            this.volume.disconnect();
            this.filter.disconnect();
            this.volume.connect(this.output);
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
            this.filter.connect(this.output);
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
        // Keep Pitch off: the worklet's copy of the song is freed (after the
        // "stop" above, messages on the port are ordered)
        if (!preserve) this.releaseWorkletBuffer();
    }

    // Song position in ms, on the sound card's clock. Used for scheduling
    // (hitsounds, metronome) and for the published editor time.
    timeMs(): number {
        if (!this.clockReady) return this.pausedAtMs;
        return this.songMsAtCtx(this.ctx.currentTime);
    }

    // Song position in ms for drawing: the same clock as timeMs() without
    // its once-per-audio-callback steps, so scrolling is smooth at any
    // refresh rate. Never behind timeMs(), and at most one callback ahead.
    visualTimeMs(): number {
        if (!this.clockReady) return this.pausedAtMs;
        return this.songMsAtCtx(this.smoothCtxTime(performance.now()));
    }

    // Song position in ms at a past performance.now() timestamp, such as an
    // input event's timeStamp, on the visualTimeMs() clock. Lets a key press
    // be judged at the moment it happened instead of when its handler ran.
    timeMsAtPerf(perfMs: number): number {
        if (!this.clockReady) return this.pausedAtMs;
        const nowPerf = performance.now();
        const ageMs = nowPerf - perfMs;
        const validAge =
            Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= MAX_EVENT_AGE_MS;
        const ctxSec =
            this.smoothCtxTime(nowPerf) - (validAge ? ageMs / 1000 : 0);
        return this.songMsAtCtx(ctxSec);
    }

    private smoothCtxTime(nowPerf: number): number {
        return this.visualClock.at(this.ctx.currentTime, nowPerf);
    }

    // Song position (ms) heard at a given sound card time (s)
    private songMsAtCtx(ctxSec: number): number {
        const elapsed = (ctxSec - this.startCtxTime) * 1000 * this.rate;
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
            this.ctx.resume().then(
                () => {
                    if (this.playToken !== token || !this.playing) return;
                    this.beginPlayback(from, token);
                },
                () => this.stall(token),
            );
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
        this.currentKey = null;
        this.durationMs = 0;
        this.releaseWorkletBuffer();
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
