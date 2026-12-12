import { describe, expect, it } from "vitest";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseSmCharts } from "./formats/sm";
import {
    MAX_VIDEO_OFFSET_MS,
    setChartVideo,
    setChartVideoOffset,
} from "./mapVideo";
import { openMap } from "./openMap";
import { MemoryFs } from "./memoryFs";

describe("Background video parsing and resolution", () => {
    it("parses Video and numeric type 1 events with positive/negative offsets in .osu and preserves them on write", () => {
        const osuText = [
            "osu file format v14",
            "",
            "[General]",
            "AudioFilename: audio.mp3",
            "Mode: 3",
            "",
            "[Metadata]",
            "Title: Video Test",
            "Artist: Artist",
            "Creator: Mapper",
            "Version: 4K",
            "",
            "[Difficulty]",
            "CircleSize:4",
            "",
            "[Events]",
            '0,0,"bg.jpg",0,0',
            'Video,-1250,"mv.mp4"',
            "",
            "[TimingPoints]",
            "0,500,4,1,0,100,1,0",
            "",
            "[HitObjects]",
            "64,192,1000,1,0,0:0:0:0:",
        ].join("\r\n");

        const chart = parseOsu(osuText);
        expect(chart.videoFile).toBe("mv.mp4");
        expect(chart.videoOffsetMs).toBe(-1250);

        const rewritten = writeOsu(chart);
        expect(rewritten).toContain('Video,-1250,"mv.mp4"');

        const numericText = osuText.replace(
            'Video,-1250,"mv.mp4"',
            '1,3500,"intro.webm",0,0',
        );
        const numericChart = parseOsu(numericText);
        expect(numericChart.videoFile).toBe("intro.webm");
        expect(numericChart.videoOffsetMs).toBe(3500);
    });

    it("writes the model's video offset and file into [Events] of a .osu", () => {
        const osuText = [
            "osu file format v14",
            "",
            "[General]",
            "AudioFilename: audio.mp3",
            "Mode: 3",
            "",
            "[Difficulty]",
            "CircleSize:4",
            "",
            "[Events]",
            "//Background and Video events",
            '0,0,"bg.jpg",0,0',
            '1,3500,"intro.webm",0,0',
            "",
            "[TimingPoints]",
            "0,500,4,1,0,100,1,0",
            "",
            "[HitObjects]",
            "64,192,1000,1,0,0:0:0:0:",
        ].join("\r\n");
        const chart = parseOsu(osuText);

        // Unchanged: the line stays exactly as it was
        expect(writeOsu(chart)).toContain('1,3500,"intro.webm",0,0');

        // New offset: type token and extra fields are kept, ms rounded
        const shifted = writeOsu(setChartVideoOffset(chart, -120.6));
        expect(shifted).toContain('1,-121,"intro.webm",0,0');
        expect(parseOsu(shifted).videoOffsetMs).toBe(-121);

        // New file keeps the offset
        const swapped = writeOsu(setChartVideo(chart, "mv.mp4"));
        expect(swapped).toContain('1,3500,"mv.mp4",0,0');
        expect(swapped).not.toContain("intro.webm");

        // Removed: no video line left, background untouched
        const removed = setChartVideo(chart, undefined);
        expect(removed.videoOffsetMs).toBeUndefined();
        const removedText = writeOsu(removed);
        expect(parseOsu(removedText).videoFile).toBeUndefined();
        expect(removedText).toContain('0,0,"bg.jpg",0,0');

        // Added to a map without video: right after the background line
        const added = writeOsu(setChartVideo(parseOsu(removedText), "mv.mp4"));
        expect(added).toContain('0,0,"bg.jpg",0,0\r\nVideo,0,"mv.mp4"');
        expect(parseOsu(added).videoFile).toBe("mv.mp4");
    });

    it("keeps a quoted video name with commas as one field", () => {
        const chart = parseOsu(
            [
                "osu file format v14",
                "[General]",
                "AudioFilename: audio.mp3",
                "Mode: 3",
                "[Difficulty]",
                "CircleSize:4",
                "[Events]",
                'Video,-1250,"a,b.mp4",0,0',
                "[TimingPoints]",
                "0,500,4,1,0,100,1,0",
                "[HitObjects]",
            ].join("\r\n"),
        );
        expect(chart.videoFile).toBe("a,b.mp4");
        expect(chart.videoOffsetMs).toBe(-1250);

        // Unchanged: the line stays exactly as it was
        expect(writeOsu(chart)).toContain('Video,-1250,"a,b.mp4",0,0');

        // New file: only the name field is replaced, extra fields are kept
        const swapped = writeOsu(setChartVideo(chart, "mv.mp4"));
        expect(swapped).toContain('Video,-1250,"mv.mp4",0,0');
        expect(swapped).not.toContain("b.mp4");

        // New offset keeps the name with its commas
        const shifted = writeOsu(setChartVideoOffset(chart, 300));
        expect(shifted).toContain('Video,300,"a,b.mp4",0,0');
        expect(parseOsu(shifted).videoFile).toBe("a,b.mp4");
    });

    it("setChartVideoOffset rounds, clamps and skips no-ops", () => {
        const base = parseOsu(
            [
                "osu file format v14",
                "[General]",
                "AudioFilename: audio.mp3",
                "Mode: 3",
                "[Difficulty]",
                "CircleSize:4",
                "[Events]",
                'Video,-1250,"mv.mp4"',
                "[TimingPoints]",
                "0,500,4,1,0,100,1,0",
                "[HitObjects]",
            ].join("\r\n"),
        );
        expect(setChartVideoOffset(base, -1250)).toBe(base);
        expect(setChartVideoOffset(base, Number.NaN)).toBe(base);
        expect(setChartVideoOffset(base, 10.4).videoOffsetMs).toBe(10);
        expect(setChartVideoOffset(base, 9_999_999).videoOffsetMs).toBe(
            MAX_VIDEO_OFFSET_MS,
        );
        const noVideo = setChartVideo(base, undefined);
        expect(setChartVideoOffset(noVideo, 500)).toBe(noVideo);
        expect(setChartVideo(base, " mv.mp4 ")).toBe(base);
    });

    it("parses #BGCHANGES video entries in .sm/.ssc and converts beat to ms", () => {
        const smText = `
#TITLE:SM Video;
#ARTIST:Tester;
#CREDIT:Stepper;
#MUSIC:song.ogg;
#BACKGROUND:bg.png;
#BGCHANGES:4.000=movie.mp4=1.000=0=0=1=====,16.000=-nosongbg-=1.000=0=0=0;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#NOTES:
     dance-single:
     :
     Challenge:
     12:
     0,0,0,0,0:
1000
0100
0010
0001
;
`;
        const parsed = parseSmCharts(smText);
        expect(parsed).toHaveLength(1);
        expect(parsed[0].chart.videoFile).toBe("movie.mp4");
        // Beat 4 at 120 BPM (500ms/beat) = 2000ms
        expect(parsed[0].chart.videoOffsetMs).toBe(2000);
    });

    it("resolves videoPath in openMap (case-insensitive) and supports mediaOverride", async () => {
        const fs = new MemoryFs();
        const dir = "songs/set";
        const mapPath = `${dir}/chart.osu`;
        fs.files.set(
            mapPath,
            `osu file format v14
[General]
AudioFilename: song.mp3
Mode: 3
[Difficulty]
CircleSize:4
[Events]
0,0,"bg.jpg",0,0
Video,500,"MV.MP4"
[TimingPoints]
0,500,4,1,0,100,1,0
[HitObjects]
64,192,1000,1,0,0:0:0:0:
`,
        );
        fs.files.set(`${dir}/song.mp3`, "mp3");
        fs.files.set(`${dir}/bg.jpg`, "jpg");
        fs.files.set(`${dir}/mv.mp4`, "mp4");

        const opened = await openMap(fs, mapPath);
        expect(opened.videoPath).toBe(`${dir}/mv.mp4`);

        const overridden = await openMap(fs, mapPath, {
            forceReadOnly: true,
            mediaOverride: {
                audioPath: "lazer/files/a/ab/audiohash",
                videoPath: "lazer/files/c/cd/videohash",
            },
        });
        expect(overridden.videoPath).toBe("lazer/files/c/cd/videohash");
    });
});
