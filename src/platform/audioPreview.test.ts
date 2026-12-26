import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioPreviewPlayer } from "./audioPreview";

vi.mock("@tauri-apps/api/core", () => ({
    invoke: async (_command: string, { mapPath }: { mapPath: string }) =>
        mapPath.startsWith("silent")
            ? null
            : { audioPath: `${mapPath}.ogg`, previewTimeMs: 2000 },
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
    readFile: async () => new Uint8Array(4),
}));
vi.mock("./audioOutput", () => ({ registerAudioSink: () => () => {} }));

// play() waits until the test lets it go on, like the real element
let started: (() => void)[] = [];

class FakeAudio {
    paused = true;
    readyState = 1;
    duration = 60;
    currentTime = 0;
    volume = 1;
    preload = "";
    src = "";
    onended: (() => void) | null = null;
    private reject: ((e: Error) => void) | null = null;

    play(): Promise<void> {
        return new Promise((resolve, reject) => {
            this.reject = reject;
            started.push(() => {
                this.paused = false;
                resolve();
            });
        });
    }

    pause(): void {
        this.paused = true;
        this.reject?.(new Error("The play() request was interrupted"));
    }

    load(): void {}
}

const nextStart = () => vi.waitFor(() => expect(started).toHaveLength(1));

describe("AudioPreviewPlayer", () => {
    beforeEach(() => {
        started = [];
        vi.stubGlobal("Audio", FakeAudio);
    });
    afterEach(() => vi.unstubAllGlobals());

    it("tells which file is playing", async () => {
        const player = new AudioPreviewPlayer();
        const result = player.play("a.sm");
        await nextStart();
        started[0]();
        expect(await result).toEqual({
            status: "playing",
            previewTimeMs: 2000,
            audioPath: "a.sm.ogg",
        });
        expect(await player.play("silent.sm")).toEqual({
            status: "unavailable",
        });
    });

    it("is cancelled, not unavailable, when stopped as it starts", async () => {
        const player = new AudioPreviewPlayer();
        const result = player.play("a.sm");
        await nextStart();
        player.stop();
        expect(await result).toEqual({ status: "cancelled" });
    });
});
