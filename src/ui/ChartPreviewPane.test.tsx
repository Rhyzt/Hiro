// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChartPreviewPane } from "./ChartPreviewPane";
import { render } from "./renderTest";

const detectAudioPrimingMs = vi.hoisted(() =>
    vi.fn<(path: string) => Promise<number>>(async () => 26),
);

vi.mock("../platform/tauriFs", () => ({ detectAudioPrimingMs }));
vi.mock("../platform/chartPreviewLoader", () => ({
    loadChartPreview: () => new Promise(() => {}),
}));

beforeEach(() => {
    // Nothing is drawn here
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => vi.unstubAllGlobals());

it("measures the MP3 of a StepMania chart again when the audio changes", async () => {
    const props: ComponentProps<typeof ChartPreviewPane> = {
        title: "Song",
        diff: {
            libraryId: "lib",
            libraryName: "Library",
            libraryKind: "stepmania",
            mapPath: "C:/Songs/Set/rate.sm",
            chartIndex: 0,
            folderName: "Set",
            title: "Song",
            titleUnicode: "",
            artist: "",
            artistUnicode: "",
            mapper: "",
            diffName: "Hard 9",
            keyCount: 4,
            minBpm: 120,
            maxBpm: 120,
            modifiedMs: 0,
        },
        settings: {
            shortcut: null,
            audioOffsetFor: () => 0,
        } as unknown as ComponentProps<typeof ChartPreviewPane>["settings"],
        audio: {
            positionMs: () => null,
        } as unknown as ComponentProps<typeof ChartPreviewPane>["audio"],
        audioStatus: "playing",
        // Of the difficulty before: this one still loads
        audioPath: "C:/Songs/Set/song.mp3",
        closing: false,
        onClose: () => {},
    };
    const view = await render(<ChartPreviewPane {...props} />);
    await view.rerender(
        <ChartPreviewPane {...props} audioPath="C:/Songs/Set/rate.mp3" />,
    );
    expect(detectAudioPrimingMs.mock.calls.map(([path]) => path)).toEqual([
        "C:/Songs/Set/song.mp3",
        "C:/Songs/Set/rate.mp3",
    ]);
    await view.unmount();
});
