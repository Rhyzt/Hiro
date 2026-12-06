import { describe, expect, it } from "vitest";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseSmCharts } from "./formats/sm";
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
