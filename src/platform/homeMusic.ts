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
const VOLUME_TAU_SEC = 0.05;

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
    private gain: GainNode | null = null;
    private audio: HTMLAudioElement | null = null;
    private source: MediaElementAudioSourceNode | null = null;
    private objectUrl: string | null = null;
    private token = 0;
    private volume = 0.7;
    private disposed = false;
    private gestureCleanup: (() => void) | null = null;
    private unregisterSink: (() => void) | null = null;

    // Fired when the current song reaches its end
    onEnded: (() => void) | null = null;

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
        if (!this.ctx || !this.analyser || !this.gain) {
            const ctx = new AudioContext();
            const analyser = ctx.createAnalyser();
            // ~11.7 Hz bins at 48 kHz: the low (bass) bars get distinct bins
            analyser.fftSize = 4096;
            analyser.smoothingTimeConstant = 0.75;
            // Wider dB window than the default -100…-30 so normal music
            // levels do not pin every bar at the top
            analyser.minDecibels = -85;
            analyser.maxDecibels = -15;
            const gain = ctx.createGain();
            gain.gain.value = 0;
            // Analyser sits before the gain so the bars do not shrink with volume
            analyser.connect(gain);
            gain.connect(ctx.destination);
            this.ctx = ctx;
            this.analyser = analyser;
            this.gain = gain;
            this.unregisterSink = registerAudioSink(ctx);
        }
        return { ctx: this.ctx, analyser: this.analyser };
    }

    // Resumes playback on the first user interaction if autoplay was blocked
    private unlockOnGesture(): void {
        if (this.gestureCleanup || this.disposed) return;
        const resume = () => {
            this.clearGestureUnlock();
            void this.ctx?.resume().catch(() => {});
            if (this.audio?.paused) void this.audio.play().catch(() => {});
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
        if (this.audio) {
            this.audio.onended = null;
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
        if (this.ctx) void this.ctx.close().catch(() => {});
        this.ctx = null;
        this.analyser = null;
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

            if (this.gain) {
                const now = ctx.currentTime;
                this.gain.gain.cancelScheduledValues(now);
                this.gain.gain.setValueAtTime(0, now);
                this.gain.gain.setTargetAtTime(
                    this.volume,
                    now,
                    FADE_IN_TAU_SEC,
                );
            }

            if (ctx.state !== "running") void ctx.resume().catch(() => {});
            try {
                await audio.play();
            } catch {
                if (token !== this.token) return "cancelled";
                this.unlockOnGesture();
            }
            if (token !== this.token) return "cancelled";
            if (ctx.state !== "running") this.unlockOnGesture();
            return "playing";
        } catch {
            if (token === this.token) this.clearPlayback();
            return "unavailable";
        }
    }
}
