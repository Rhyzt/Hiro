import { invoke } from "@tauri-apps/api/core";
import { readFile } from "@tauri-apps/plugin-fs";
import { registerAudioSink } from "./audioOutput";

interface AudioPreviewInfo {
    audioPath: string;
    previewTimeMs: number;
}

export type PreviewStartResult =
    | { status: "playing"; previewTimeMs: number }
    | { status: "unavailable" }
    | { status: "cancelled" };

function audioMimeType(path: string): string {
    const ext = path.split(".").pop()?.toLowerCase();
    switch (ext) {
        case "ogg":
            return "audio/ogg";
        case "wav":
            return "audio/wav";
        case "flac":
            return "audio/flac";
        case "m4a":
            return "audio/mp4";
        default:
            return "audio/mpeg";
    }
}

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
            reject(new Error("Audio preview failed to load"));
        };
        audio.addEventListener("loadedmetadata", onReady);
        audio.addEventListener("error", onError);
    });
}

function normalizeAudioKey(audioPath: string, previewTimeMs: number): string {
    const norm = audioPath.replace(/\\/g, "/");
    const pathKey = /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
    return `${pathKey}|${Math.round(previewTimeMs)}`;
}

// Lightweight streaming audio preview for the Library Explorer.
// Uses HTMLAudioElement so browsing maps starts immediately without
// decoding full songs into PCM or disturbing the editor's Player.
export class AudioPreviewPlayer {
    private audio: HTMLAudioElement | null = null;
    private objectUrl: string | null = null;
    private currentAudioKey: string | null = null;
    private token = 0;
    private volume = 0.7;
    private previewStartSec = 0;
    private unregisterSink: (() => void) | null = null;

    setVolume(volume: number): void {
        this.volume = Math.min(1, Math.max(0, volume));
        if (this.audio) this.audio.volume = this.volume;
    }

    private clearPlayback(): void {
        this.unregisterSink?.();
        this.unregisterSink = null;
        if (this.audio) {
            this.audio.onended = null;
            this.audio.pause();
            this.audio.src = "";
            this.audio.load();
            this.audio = null;
        }
        if (this.objectUrl) {
            URL.revokeObjectURL(this.objectUrl);
            this.objectUrl = null;
        }
        this.currentAudioKey = null;
    }

    stop(): void {
        this.token++;
        this.clearPlayback();
    }

    async play(
        mapPath: string,
        options?: { keepIfSameAudio?: boolean },
    ): Promise<PreviewStartResult> {
        const keepIfSame = options?.keepIfSameAudio ?? false;
        if (!keepIfSame) {
            this.clearPlayback();
        }
        const token = ++this.token;

        try {
            const info = await invoke<AudioPreviewInfo | null>(
                "resolve_map_audio_preview",
                { mapPath },
            );
            if (token !== this.token) return { status: "cancelled" };
            if (!info) {
                this.clearPlayback();
                return { status: "unavailable" };
            }

            const nextKey = normalizeAudioKey(
                info.audioPath,
                info.previewTimeMs,
            );
            if (
                keepIfSame &&
                this.audio &&
                !this.audio.paused &&
                this.currentAudioKey === nextKey
            ) {
                return {
                    status: "playing",
                    previewTimeMs: Math.round(this.previewStartSec * 1000),
                };
            }

            this.clearPlayback();
            const bytes = await readFile(info.audioPath);
            if (token !== this.token) return { status: "cancelled" };

            const url = URL.createObjectURL(
                new Blob([bytes], { type: audioMimeType(info.audioPath) }),
            );
            const audio = new Audio();
            audio.preload = "auto";
            audio.volume = this.volume;
            audio.src = url;

            this.objectUrl = url;
            this.audio = audio;
            this.currentAudioKey = nextKey;
            this.unregisterSink = registerAudioSink(audio);

            await waitForMetadata(audio);
            if (token !== this.token) return { status: "cancelled" };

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

            this.previewStartSec = startSec;
            audio.currentTime = startSec;
            audio.onended = () => {
                if (this.token !== token || this.audio !== audio) return;
                audio.currentTime = this.previewStartSec;
                void audio.play().catch(() => {});
            };

            await audio.play();
            if (token !== this.token) return { status: "cancelled" };

            return {
                status: "playing",
                previewTimeMs: Math.round(startSec * 1000),
            };
        } catch {
            if (token === this.token) this.clearPlayback();
            return { status: "unavailable" };
        }
    }
}
