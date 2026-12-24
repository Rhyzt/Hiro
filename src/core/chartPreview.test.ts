import { describe, expect, it } from "vitest";
import {
    advanceSilentPreview,
    CHART_PREVIEW_TAIL_MS,
    chartPreviewSpan,
    parsePreviewChart,
} from "./chartPreview";
import type { Note } from "./model";

const notes: Note[] = [
    { id: 1, lane: 0, time: 1000, type: "rice" },
    { id: 2, lane: 1, time: 2000, release: 10000, type: "ln" },
    { id: 3, lane: 2, time: 5000, type: "rice" },
];

const OSU = `osu file format v14

[General]
AudioFilename: a.mp3
PreviewTime: 1500
Mode: 3

[Metadata]
Title:Song
Version:Hard

[Difficulty]
CircleSize:4

[TimingPoints]
0,500,4,2,0,100,1,0

[HitObjects]
64,192,1000,1,0,0:0:0:0:
192,192,2000,128,0,3000:0:0:0:0:
`;

const SM = `#TITLE:Song;
#MUSIC:a.ogg;
#OFFSET:0;
#BPMS:0=120;
#STOPS:4=0.5;
#NOTES:
     dance-single:
     :
     Easy:
     1:
     0,0,0,0:
1000
0000
0000
0000
;
#NOTES:
     dance-single:
     :
     Hard:
     9:
     0,0,0,0:
1000
0100
0010
0001
;
`;

describe("chart sent from the preview worker", () => {
    const bytes = (text: string) => new TextEncoder().encode(text);

    it("reads an osu!lazer file, which has no extension", () => {
        const chart = parsePreviewChart(
            { mapPath: "C:\\lazer\\files\\a\\ab\\abcdef0123" },
            bytes(`\uFEFF${OSU}`),
        );
        expect(chart.keyCount).toBe(4);
        expect(chart.notes).toHaveLength(2);
        expect(chart.previewTimeMs).toBe(1500);
    });

    it("reads the selected chart of a file with several", () => {
        const chart = parsePreviewChart(
            { mapPath: "C:\\SM\\song.sm", chartIndex: 1 },
            bytes(SM),
        );
        expect(chart.notes).toHaveLength(4);
        expect(chart.smTiming).toBeDefined();
    });

    it("can be posted to the main thread, without the source text", () => {
        for (const [mapPath, text] of [
            ["a.osu", OSU],
            ["a.sm", SM],
        ]) {
            const chart = parsePreviewChart({ mapPath }, bytes(text));
            expect("original" in chart).toBe(false);
            expect(structuredClone(chart)).toEqual(chart);
        }
    });

    it("rejects a file it cannot read", () => {
        expect(() =>
            parsePreviewChart({ mapPath: "a.osu" }, bytes("nothing")),
        ).toThrow();
    });
});

describe("library map preview", () => {
    it("starts at the preview point and ends after the last note", () => {
        expect(chartPreviewSpan({ notes, previewTimeMs: 3000 })).toEqual({
            startMs: 3000,
            endMs: 10000 + CHART_PREVIEW_TAIL_MS,
        });
        expect(chartPreviewSpan({ notes, previewTimeMs: 0 }).startMs).toBe(0);
    });

    it("starts at 40% without a preview point inside the chart", () => {
        for (const previewTimeMs of [undefined, -1, 10000, 99999]) {
            expect(chartPreviewSpan({ notes, previewTimeMs }).startMs).toBe(
                4000,
            );
        }
        expect(chartPreviewSpan({ notes: [] }).startMs).toBe(0);
    });

    it("runs on its own clock without audio and starts over at the end", () => {
        const span = { startMs: 3000, endMs: 11500 };
        expect(advanceSilentPreview(3000, 16, span)).toBe(3016);
        expect(advanceSilentPreview(3000, -5, span)).toBe(3000);
        expect(advanceSilentPreview(11490, 16, span)).toBe(3000);
    });
});
