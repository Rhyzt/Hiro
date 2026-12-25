import { createElement, type ComponentProps } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlaybackClock } from "../app/playbackClock";
import { PlaybackClockContext } from "../app/playbackTime";
import type { Chart, ChartFormat } from "../core/model";
import { SetupPanel, type SetupTab } from "./SetupPanel";

type Props = ComponentProps<typeof SetupPanel>;

interface Case {
    tab: SetupTab;
    format?: ChartFormat;
    hasSession?: boolean;
    readOnly?: boolean;
    videoFile?: string;
}

const MAP_CONTENT = "map-content";

const chart: Chart = {
    keyCount: 7,
    metadata: {
        title: "",
        artist: "",
        mapper: "",
        diffName: "",
        source: "",
        tags: [],
    },
    timingPoints: [],
    svPoints: [],
    breaks: [],
    audioFile: "audio.mp3",
    notes: [],
};

function render({
    tab,
    format = "osu",
    hasSession = true,
    readOnly = false,
    videoFile,
}: Case): string {
    const isStepMania = format === "sm" || format === "ssc";
    const props = {
        editor: {
            chart: { ...chart, ...(videoFile ? { videoFile } : {}) },
            chartFormat: format,
            hasSession,
        },
        view: {
            setupTab: tab,
            canEditBackground: !readOnly,
            canBatchBackground: !isStepMania,
            canEditVideo: !readOnly && format === "osu",
            canEditPreview: !readOnly,
            canPlayPreview: true,
        },
        audio: {
            effectiveAudioOffset: 0,
            libraryDefaultAudioOffset: 0,
            mapAudioOffsetOverridden: false,
            autoAudioOffsetMs: isStepMania ? 0 : null,
            autoAudioOffsetInDecoder: false,
        },
        map: createElement("p", null, MAP_CONTENT),
    } as unknown as Props;
    const clock = new PlaybackClock({
        playing: false,
        timeMs: () => 0,
    } as unknown as ConstructorParameters<typeof PlaybackClock>[0]);
    return renderToString(
        createElement(
            PlaybackClockContext.Provider,
            { value: clock },
            createElement(SetupPanel, props),
        ),
    );
}

// What is under the tab buttons
function body(html: string): string {
    return html.slice(html.indexOf("</div>") + "</div>".length);
}

const TABS: readonly SetupTab[] = ["map", "audio", "assets"];
const FORMATS: readonly ChartFormat[] = ["osu", "qua", "sm", "ssc"];

describe("Setup tabs", () => {
    it.each(TABS)("marks only the open tab as active (%s)", (tab) => {
        const active = [
            ...render({ tab }).matchAll(
                /class="sub-tab accent active">([^<]*)</g,
            ),
        ].map((m) => m[1].toLowerCase());
        expect(active).toEqual([tab]);
    });

    it.each(TABS)("explains %s without a map instead of leaving it empty", (tab) => {
        const html = body(render({ tab, hasSession: false }));
        expect(html).toMatch(/class="panel-hint">Open a map to /);
        expect(html).not.toContain("<button");
        expect(html).not.toContain(MAP_CONTENT);
    });

    describe.each(FORMATS)("%s", (format) => {
        it.each([false, true])("fills every tab (read-only: %s)", (readOnly) => {
            expect(body(render({ tab: "map", format, readOnly }))).toContain(
                MAP_CONTENT,
            );

            const audio = body(render({ tab: "audio", format, readOnly }));
            expect(audio).toContain("Audio sync");
            expect(audio).toContain("Song preview");

            const assets = body(render({ tab: "assets", format, readOnly }));
            expect(assets).toContain("Background");
            expect(assets).not.toContain("Version history");
        });
    });

    it("says why the song preview is disabled in a read-only map", () => {
        expect(render({ tab: "audio", readOnly: true })).toContain(
            "Read-only map",
        );
        expect(render({ tab: "audio" })).not.toContain("Read-only map");
    });

    it("shows the video only where the format has one", () => {
        const video = ">Video<";
        expect(render({ tab: "assets" })).toContain(video);
        expect(render({ tab: "assets", format: "qua" })).not.toContain(video);
        expect(render({ tab: "assets", format: "sm" })).not.toContain(video);
        expect(
            render({ tab: "assets", format: "sm", videoFile: "bg.mp4" }),
        ).toContain(video);
    });
});
