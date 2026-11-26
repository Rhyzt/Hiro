// Plays the song with the Web Audio API. The whole song is decoded to memory,
// so jumping to any position is exact, and the music and the note clicks
// share the same clock (the sound card's), so they cannot drift apart.
export class Player {
    readonly ctx = new AudioContext();
    private volume = this.ctx.createGain();
    private buffer: AudioBuffer | null = null;
    private source: AudioBufferSourceNode | null = null;

    // Link between the song clock and the sound card's clock (valid while playing)
    private startCtxTime = 0; // ctx.currentTime (s) at which the music starts
    private startSongMs = 0; // song position (ms) at that moment
    private pausedAtMs = 0; // song position while stopped

    readonly rate = 1; // playback speed
    playing = false;
    durationMs = 0;
    onEnded: () => void = () => {};

    constructor() {
        this.volume.connect(this.ctx.destination);
    }

    // Decodes the song. If it fails, nothing changes.
    async load(data: ArrayBuffer): Promise<void> {
        const buffer = await this.ctx.decodeAudioData(data);
        this.stop();
        this.buffer = buffer;
        this.durationMs = buffer.duration * 1000;
    }

    setVolume(volume: number): void {
        this.volume.gain.value = volume;
    }

    // Song position in ms
    timeMs(): number {
        if (!this.playing) return this.pausedAtMs;
        const elapsed = (this.ctx.currentTime - this.startCtxTime) * 1000 * this.rate;
        return Math.min(this.startSongMs + Math.max(elapsed, 0), this.durationMs);
    }

    // Sound card time (s) at which a given song position is heard
    toCtxTime(songMs: number): number {
        return this.startCtxTime + (songMs - this.startSongMs) / this.rate / 1000;
    }

    play(fromMs: number): void {
        if (this.buffer === null) return;
        // Browsers keep audio suspended until the user does something
        if (this.ctx.state === "suspended") void this.ctx.resume();
        this.stopSource();

        const from = Math.min(Math.max(fromMs, 0), this.durationMs);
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
        source.start(startAt, from / 1000);
        this.source = source;
        this.startCtxTime = startAt;
        this.startSongMs = from;
        this.playing = true;
    }

    pause(): void {
        if (!this.playing) return;
        this.pausedAtMs = this.timeMs();
        this.stopSource();
        this.playing = false;
    }

    // Jump to a position, keeping the current state (playing or stopped)
    seek(ms: number): void {
        const target = Math.min(Math.max(ms, 0), this.durationMs);
        if (this.playing) this.play(target);
        else this.pausedAtMs = target;
    }

    private stop(): void {
        this.pause();
        this.pausedAtMs = 0;
    }

    private stopSource(): void {
        const source = this.source;
        if (source === null) return;
        this.source = null; // so its onended handler ignores this stop
        source.stop();
    }
}