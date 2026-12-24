import { invoke } from "@tauri-apps/api/core";
import { readFile } from "@tauri-apps/plugin-fs";
import { registerAudioSink } from "./audioOutput";
import { audioMimeType } from "./media";

interface AudioPreviewInfo {
    audioPath: string;
    previewTimeMs: number;
}

export type HomeMusicResult = "playing" | "unavailable" | "cancelled";

const FADE_IN_TAU_SEC = 0.35;
const RESUME_TAU_SEC = 0.08;
const VOLUME_TAU_SEC = 0.05;
// Fade of the first song that sounds after Hiro starts
const OPENING_FADE_SEC = 3;
const OPENING_FADE_STEPS = 12;

type FadeKind = "song" | "resume";

let openingFadeDone = false;

function waitForMetadata(audio: HTMLAudioElement): Promise<void> {
    return new Promise((resolve, reject) => {
        if (audio.readyState >= 1) {
            resolve();
            return;
        }
        const cleanup = () => {
            audio.removeEventListener("loadedmetadata", onReady);
            audio.removeEventListener("error", onError);
        };
        const onReady = () => {
            cleanup();
            resolve();
        };
        const onError = () => {
            cleanup();
            reject(new Error("Home music failed to load"));
        };
        audio.addEventListener("loadedmetadata", onReady);
        audio.addEventListener("error", onError);
    });
}

// Background music for the Home screen. Streams one song at a time from its
// preview point to the end through its own AudioContext (separate from the
// editor's Player) so an AnalyserNode can drive the Home equalizer.
export class HomeMusicPlayer {
    private ctx: AudioContext | null = null;
    private analyser: AnalyserNode | null = null;
    // Fades (0 to 1) and volume are separate, so a volume change does not
    // cut a fade short
    private fade: GainNode | null = null;
    private gain: GainNode | null = null;
    private audio: HTMLAudioElement | null = null;
    private source: MediaElementAudioSourceNode | null = null;
    private objectUrl: string | null = null;
    private token = 0;
    private volume = 0.7;
    private disposed = false;
    private paused = false;
    // The media element is producing sound (the context may still be blocked)
    private sounding = false;
    // Fade that starts once the song is really heard
    private pendingFade: FadeKind | null = null;
    private gestureCleanup: (() => void) | null = null;
    private unregisterSink: (() => void) | null = null;

    // Fired when the current song reaches its end
    onEnded: (() => void) | null = null;
    // Gestures that must not unlock a blocked autoplay: the ones that already
    // pause and resume, which would undo it right away
    ignoreGesture: ((e: Event) => boolean) | null = null;

    getAnalyser(): AnalyserNode | null {
        return this.analyser;
    }

    setVolume(volume: number): void {
        this.volume = Math.min(1, Math.max(0, volume));
        if (this.ctx && this.gain) {
            this.gain.gain.setTargetAtTime(
                this.volume,
                this.ctx.currentTime,
                VOLUME_TAU_SEC,
            );
        }
    }

    private ensureGraph(): { ctx: AudioContext; analyser: AnalyserNode } {
        if (!this.ctx || !this.analyser || !this.fade || !this.gain) {
            const ctx = new AudioContext();
            const analyser = ctx.createAnalyser();
            // ~11.7 Hz bins at 48 kHz: the low (bass) bars get distinct bins
            analyser.fftSize = 4096;
            analyser.smoothingTimeConstant = 0.75;
            // Wider dB window than the default -100…-30 so normal music
            // levels do not pin every bar at the top
            analyser.minDecibels = -85;
            analyser.maxDecibels = -15;
            const fade = ctx.createGain();
            fade.gain.value = 0;
            const gain = ctx.createGain();
            gain.gain.value = this.volume;
            // Analyser sits before the gains so the bars do not shrink with volume
            analyser.connect(fade);
            fade.connect(gain);
            gain.connect(ctx.destination);
            ctx.onstatechange = () => this.handleSound();
            this.ctx = ctx;
            this.analyser = analyser;
            this.fade = fade;
            this.gain = gain;
            this.unregisterSink = registerAudioSink(ctx);
        }
        return { ctx: this.ctx, analyser: this.analyser };
    }

    // Mutes the song until it is heard, when the fade really starts
    private prepareFade(kind: FadeKind): void {
        if (!this.ctx || !this.fade) return;
        const now = this.ctx.currentTime;
        this.fade.gain.cancelScheduledValues(now);
        this.fade.gain.setValueAtTime(0, now);
        this.pendingFade = kind;
    }

    // Runs when the element starts playing and when the context changes state:
    // there is sound once both are running
    private handleSound(): void {
        if (!this.sounding || this.ctx?.state !== "running") return;
        this.clearGestureUnlock();
        const kind = this.pendingFade;
        if (!kind || !this.fade) return;
        this.pendingFade = null;

        const param = this.fade.gain;
        const now = this.ctx.currentTime;
        param.cancelScheduledValues(now);
        param.setValueAtTime(0, now);
        if (kind === "song" && !openingFadeDone) {
            openingFadeDone = true;
            // Squared curve: a straight ramp already sounds loud early on
            for (let i = 1; i <= OPENING_FADE_STEPS; i++) {
                const t = i / OPENING_FADE_STEPS;
                param.linearRampToValueAtTime(
                    t * t,
                    now + t * OPENING_FADE_SEC,
                );
            }
            return;
        }
        param.setTargetAtTime(
            1,
            now,
            kind === "resume" ? RESUME_TAU_SEC : FADE_IN_TAU_SEC,
        );
    }

    private async startPlayback(audio: HTMLAudioElement): Promise<void> {
        if (this.ctx && this.ctx.state !== "running") {
            void this.ctx.resume().catch(() => {});
        }
        try {
            await audio.play();
        } catch {
            // Blocked autoplay, or paused / replaced meanwhile
        }
        if (this.audio !== audio || this.paused) return;
        if (audio.paused || this.ctx?.state !== "running") {
            this.unlockOnGesture();
        }
    }

    // Autoplay was blocked and the song waits for the first user interaction
    isWaitingForGesture(): boolean {
        return this.gestureCleanup !== null;
    }

    // Keeps the song and its position. A song still loading stays silent too.
    pause(): void {
        this.paused = true;
        this.sounding = false;
        this.clearGestureUnlock();
        this.audio?.pause();
    }

    resume(): void {
        this.paused = false;
        this.clearGestureUnlock();
        // Without a source the song is still loading: play() starts it
        if (!this.audio || !this.source) return;
        if (!this.pendingFade) this.prepareFade("resume");
        void this.startPlayback(this.audio);
    }

    // Resumes playback on the first user interaction if autoplay was blocked
    private unlockOnGesture(): void {
        if (this.gestureCleanup || this.disposed) return;
        const resume = (e: Event) => {
            if (this.ignoreGesture?.(e)) return;
            this.resume();
        };
        window.addEventListener("pointerdown", resume, true);
        window.addEventListener("keydown", resume, true);
        this.gestureCleanup = () => {
            window.removeEventListener("pointerdown", resume, true);
            window.removeEventListener("keydown", resume, true);
        };
    }

    private clearGestureUnlock(): void {
        this.gestureCleanup?.();
        this.gestureCleanup = null;
    }

    private clearPlayback(): void {
        this.sounding = false;
        this.pendingFade = null;
        if (this.audio) {
            this.audio.onended = null;
            this.audio.onplaying = null;
            this.audio.pause();
            this.audio.src = "";
            this.audio.load();
            this.audio = null;
        }
        if (this.source) {
            this.source.disconnect();
            this.source = null;
        }
        if (this.objectUrl) {
            URL.revokeObjectURL(this.objectUrl);
            this.objectUrl = null;
        }
    }

    stop(): void {
        this.token++;
        this.clearPlayback();
    }

    dispose(): void {
        this.disposed = true;
        this.stop();
        this.clearGestureUnlock();
        this.onEnded = null;
        this.unregisterSink?.();
        this.unregisterSink = null;
        this.ignoreGesture = null;
        if (this.ctx) {
            this.ctx.onstatechange = null;
            void this.ctx.close().catch(() => {});
        }
        this.ctx = null;
        this.analyser = null;
        this.fade = null;
        this.gain = null;
    }

    async play(mapPath: string): Promise<HomeMusicResult> {
        if (this.disposed) return "cancelled";
        this.clearPlayback();
        const token = ++this.token;

        try {
            const info = await invoke<AudioPreviewInfo | null>(
                "resolve_map_audio_preview",
                { mapPath },
            );
            if (token !== this.token) return "cancelled";
            if (!info) return "unavailable";

            const bytes = await readFile(info.audioPath);
            if (token !== this.token) return "cancelled";

            const url = URL.createObjectURL(
                new Blob([bytes], { type: audioMimeType(info.audioPath) }),
            );
            const audio = new Audio();
            audio.preload = "auto";
            audio.src = url;
            this.objectUrl = url;
            this.audio = audio;

            await waitForMetadata(audio);
            if (token !== this.token) return "cancelled";

            const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
            let startSec = 0;
            if (info.previewTimeMs >= 0) {
                const candidate = info.previewTimeMs / 1000;
                startSec =
                    dur > 0
                        ? Math.min(candidate, Math.max(0, dur - 0.5))
                        : candidate;
            } else if (dur > 0) {
                startSec = dur * 0.4;
            }
            audio.currentTime = startSec;

            const { ctx, analyser } = this.ensureGraph();
            const source = ctx.createMediaElementSource(audio);
            source.connect(analyser);
            this.source = source;

            audio.onended = () => {
                if (this.token !== token || this.audio !== audio) return;
                this.onEnded?.();
            };
            audio.onplaying = () => {
                if (this.audio !== audio || this.paused) return;
                this.sounding = true;
                this.handleSound();
            };

            this.prepareFade("song");
            // Paused while loading: resume() starts it
            if (!this.paused) await this.startPlayback(audio);
            if (token !== this.token) return "cancelled";
            return "playing";
        } catch {
            if (token === this.token) this.clearPlayback();
            return "unavailable";
        }
    }
}
