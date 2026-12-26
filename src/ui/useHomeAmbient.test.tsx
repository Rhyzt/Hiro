// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LibraryMapEntry } from "../core/library";
import { render, type Rendered } from "./renderTest";
import { useHomeMusic, type HomeMusicState } from "./useHomeAmbient";

const player = vi.hoisted(() => ({
    result: "unavailable" as "playing" | "unavailable",
    play: vi.fn(),
    pause: vi.fn(),
}));

vi.mock("../platform/thumbnailCache", () => ({
    loadAmbientBackground: async () => null,
}));
vi.mock("../platform/homeMusic", () => ({
    HomeMusicPlayer: class {
        play = async (mapPath: string) => {
            player.play(mapPath);
            return player.result;
        };
        pause = player.pause;
        resume() {}
        stop() {}
        dispose() {}
        setVolume() {}
        getAnalyser() {
            return null;
        }
        isWaitingForGesture() {
            return false;
        }
    },
}));

const MAPS = [
    { libraryId: "lib", folderName: "Set", mapPath: "C:/maps/Set/a.osu" },
] as LibraryMapEntry[];

describe("useHomeMusic", () => {
    let view: Rendered;
    let music: HomeMusicState;
    const onPausedChange = vi.fn();
    function Probe() {
        music = useHomeMusic(MAPS, true, 1, false, onPausedChange);
        return null;
    }

    afterEach(async () => {
        await view.unmount();
        vi.clearAllMocks();
    });

    it("starts a song when none is loaded, instead of pausing nothing", async () => {
        player.result = "unavailable";
        view = await render(<Probe />);
        const tried = player.play.mock.calls.length;
        expect(tried).toBeGreaterThan(0);

        player.result = "playing";
        await act(async () => music.togglePause());
        expect(player.play.mock.calls.length).toBe(tried + 1);
        expect(onPausedChange).not.toHaveBeenCalled();

        // With a song it pauses as always
        await act(async () => music.togglePause());
        expect(player.pause).toHaveBeenCalledOnce();
        expect(onPausedChange).toHaveBeenCalledWith(true);
    });
});
