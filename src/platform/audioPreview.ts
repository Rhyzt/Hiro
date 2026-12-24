import { invoke } from "@tauri-apps/api/core";
import { readFile } from "@tauri-apps/plugin-fs";
import { indexMp3, mp3FrameAt, type Mp3FrameIndex } from "../core/mp3Frames";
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
    private currentAudioPath: string | null = null;
    // MP3 files play from the exact frame of each position, as a slice of the
    // file: the element's own seeking is not accurate in them
    private mp3: { blob: Blob; index: Mp3FrameIndex } | null = null;
    // Time in the file of the element's 0
    private baseMs = 0;
    private durationSec = 0;
    // Difficulty the audio being played belongs to, once it sounds
    private currentMapPath: string | null = null;
    private token = 0;
    private volume = 0.7;
    private previewStartSec = 0;
    private unregisterSink: (() => void) | null = null;

    setVolume(volume: number): void {
        this.volume = Math.min(1, Math.max(0, volume));
        if (this.audio) this.audio.volume = this.volume;
    }

    // Position (ms) in the audio file of `mapPath`, or null while it is not
    // playing (the audio of the previous difficulty may still be)
    positionMs(mapPath: string): number | null {
        if (!this.audio || this.audio.paused) return null;
        if (this.currentMapPath !== mapPath) return null;
        return this.baseMs + this.audio.currentTime * 1000;
    }

    // Moves the audio being played to `ms` of its file
    seek(ms: number): void {
        const audio = this.audio;
        if (!audio) return;
        const lastSec =
            this.durationSec > 0
                ? Math.max(0, this.durationSec - 0.5)
                : Infinity;
        this.moveTo(audio, Math.min(lastSec, Math.max(0, ms / 1000)));
        // A new slice stops the element
        if (this.mp3) void audio.play().catch(() => {});
    }

    private moveTo(audio: HTMLAudioElement, sec: number): void {
        if (!this.mp3) {
            audio.currentTime = sec;
            return;
        }
        const { blob, index } = this.mp3;
        const frame = mp3FrameAt(index, sec * 1000);
        const previousUrl = this.objectUrl;
        this.objectUrl = URL.createObjectURL(
            blob.slice(frame.offset, blob.size, blob.type),
        );
        this.baseMs = frame.timeMs;
        audio.src = this.objectUrl;
        if (previousUrl) URL.revokeObjectURL(previousUrl);
    }

    // File being played, or null
    get audioPath(): string | null {
        return this.currentAudioPath;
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
        this.currentAudioPath = null;
        this.currentMapPath = null;
        this.mp3 = null;
        this.baseMs = 0;
        this.durationSec = 0;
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
                this.currentMapPath = mapPath;
                return {
                    status: "playing",
                    previewTimeMs: Math.round(this.previewStartSec * 1000),
                };
            }

            this.clearPlayback();
            const bytes = await readFile(info.audioPath);
            if (token !== this.token) return { status: "cancelled" };

            const type = audioMimeType(info.audioPath);
            const blob = new Blob([bytes], { type });
            const index = type === "audio/mpeg" ? indexMp3(bytes) : null;
            const audio = new Audio();
            audio.preload = "auto";
            audio.volume = this.volume;

            this.audio = audio;
            this.currentAudioKey = nextKey;
            this.currentAudioPath = info.audioPath;
            this.unregisterSink = registerAudioSink(audio);

            if (index) {
                this.mp3 = { blob, index };
                this.durationSec = index.durationMs / 1000;
            } else {
                this.objectUrl = URL.createObjectURL(blob);
                audio.src = this.objectUrl;
                await waitForMetadata(audio);
                if (token !== this.token) return { status: "cancelled" };
                if (Number.isFinite(audio.duration)) {
                    this.durationSec = audio.duration;
                }
            }

            const dur = this.durationSec;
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
            this.moveTo(audio, startSec);
            audio.onended = () => {
                // The same audio may belong to another difficulty by now
                if (this.audio !== audio) return;
                this.moveTo(audio, this.previewStartSec);
                void audio.play().catch(() => {});
            };

            await audio.play();
            if (token !== this.token) return { status: "cancelled" };
            this.currentMapPath = mapPath;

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
