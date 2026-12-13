import { describe, expect, it } from "vitest";
import { demoChart, demoText } from "../../demo";
import {
    formatHitObject,
    formatTimingSection,
    parseBackground,
    parseBreaks,
    parseOsu,
    parseTimingPoints,
    splitSections,
    writeOsu,
} from "./osu";

describe("splitSections", () => {
    it("splits the file into sections and keeps leading spaces", () => {
        const text =
            'osu file format v14\n\n[Events]\n//comment\n F,0,0\n0,0,"bg.jpg",0,0\n[Difficulty]\nCircleSize:4';
        const sections = splitSections(text);
        expect(sections.get("Events")).toEqual([" F,0,0", '0,0,"bg.jpg",0,0']);
        expect(sections.get("Difficulty")).toEqual(["CircleSize:4"]);
    });
});

describe("parseOsu", () => {
    it("reads the metadata, key count and difficulty", () => {
        expect(demoChart.keyCount).toBe(4);
        expect(demoChart.metadata.title).toBe("Demo");
        expect(demoChart.metadata.mapper).toBe("Demo");
        expect(demoChart.metadata.diffName).toBe("4K");
        expect(demoChart.audioFile).toBe("audio.mp3");
        expect(demoChart.backgroundFile).toBe("bg.jpg");
        expect(demoChart.difficulty).toEqual({ hp: 7, od: 8 });
    });

    it("clamps negative x values to lane 0", () => {
        const text = demoText.replace("64,192,500,1", "-10,192,500,1");
        expect(parseOsu(text).notes[0].lane).toBe(0);
    });

    it("converts positions into lanes and reads long notes", () => {
        expect(demoChart.notes.map((n) => n.lane)).toEqual([
            0, 1, 2, 3, 0, 2, 1, 3,
        ]);
        expect(demoChart.notes[4]).toMatchObject({
            type: "ln",
            time: 1500,
            release: 2000,
        });
        expect(demoChart.notes[5]).toMatchObject({ type: "rice", time: 1500 });
    });

    it("reads timing points and breaks", () => {
        expect(demoChart.timingPoints).toHaveLength(1);
        expect(demoChart.timingPoints[0]).toMatchObject({
            time: 0,
            bpm: 120,
            meter: 4,
        });
        expect(demoChart.breaks).toEqual([{ start: 2800, end: 4000 }]);
    });

    it("rejects maps that are not osu!mania", () => {
        expect(() => parseOsu(demoText.replace("Mode: 3", "Mode: 0"))).toThrow(
            "not osu!mania",
        );
        // No Mode line at all means osu!standard
        expect(() => parseOsu(demoText.replace("Mode: 3\n", ""))).toThrow(
            "not osu!mania",
        );
    });

    it("rejects an invalid key count", () => {
        const text = demoText.replace("CircleSize:4", "CircleSize:30");
        expect(() => parseOsu(text)).toThrow("Invalid key count");
    });
});

describe("parseTimingPoints", () => {
    it("separates red lines (BPM) from green lines (SV)", () => {
        const { timingPoints, svPoints } = parseTimingPoints([
            "0,500,4,1,0,100,1,0",
            "1000,-50,4,1,0,100,0,0",
        ]);
        expect(timingPoints[0].bpm).toBe(120);
        expect(svPoints[0].multiplier).toBe(2);
    });

    it("parses negative/extreme BPMs and negative/zero SVs while skipping invalid lines", () => {
        const { timingPoints, svPoints } = parseTimingPoints([
            "0,-500,4,1,0,100,1,0", // negative BPM (-120)
            "500,0,4,1,0,100,1,0", // invalid red line (beatLength = 0) -> skipped
            "1000,50,4,1,0,100,0,0", // negative SV (-2x)
            "1500,0,4,1,0,100,0,0", // 0x SV
            "2000,6e-96,4,1,0,100,1,0", // extreme 1e100 BPM
        ]);
        expect(timingPoints).toHaveLength(2);
        expect(timingPoints[0]).toMatchObject({ time: 0, bpm: -120 });
        expect(timingPoints[1].time).toBe(2000);
        expect(timingPoints[1].bpm).toBeCloseTo(1e100, -90);

        expect(svPoints).toHaveLength(2);
        expect(svPoints[0]).toMatchObject({ time: 1000, multiplier: -2 });
        expect(svPoints[1]).toMatchObject({ time: 1500, multiplier: 0 });
    });

    it("writes the red line first when both share the same time", () => {
        const chart = {
            ...demoChart,
            timingPoints: [{ time: 1000, bpm: 120, meter: 4 }],
            svPoints: [{ time: 1000, multiplier: 1.5 }],
        };
        const lines = formatTimingSection(chart);
        expect(lines[0].startsWith("1000,500,")).toBe(true);
        expect(lines[1].startsWith("1000,-66.6")).toBe(true);
    });
});

describe("[Events]", () => {
    it("finds the background but ignores videos", () => {
        expect(parseBackground(['0,0,"bg.jpg",0,0'])).toBe("bg.jpg");
        expect(
            parseBackground(['Video,-100,"clip.mp4"', '1,0,"clip.avi",0,0']),
        ).toBeUndefined();
        expect(parseBackground([])).toBeUndefined();
    });

    it("keeps a quoted background name with commas as one field", () => {
        expect(parseBackground(['0,0,"a,b.jpg",0,0'])).toBe("a,b.jpg");
        const text = [
            "osu file format v14",
            "[General]",
            "AudioFilename: audio.mp3",
            "Mode: 3",
            "[Difficulty]",
            "CircleSize:4",
            "[Events]",
            '0,0,"a,b.jpg",0,0',
            'Video,0,"mv.mp4"',
            "[TimingPoints]",
            "0,500,4,1,0,100,1,0",
            "[HitObjects]",
        ].join("\r\n");
        const chart = parseOsu(text);
        expect(chart.backgroundFile).toBe("a,b.jpg");
        // Unchanged: the line stays as it was
        expect(writeOsu(chart)).toContain('0,0,"a,b.jpg",0,0');
        // Replaced: a whole new line, the video untouched
        const swapped = writeOsu({ ...chart, backgroundFile: "new.png" });
        expect(swapped).toContain('0,0,"new.png",0,0');
        expect(swapped).not.toContain("a,b.jpg");
        expect(swapped).toContain('Video,0,"mv.mp4"');
    });

    it("reads breaks and skips invalid ones", () => {
        const lines = [
            "2,100,500",
            "Break,900,1200",
            '0,0,"bg.jpg",0,0',
            "2,50,40",
        ];
        expect(parseBreaks(lines)).toEqual([
            { start: 100, end: 500 },
            { start: 900, end: 1200 },
        ]);
    });
});

describe("writeOsu", () => {
    it("writes a file that reads back identical", () => {
        const again = parseOsu(writeOsu(demoChart));
        expect(again.notes).toEqual(demoChart.notes);
        expect(again.timingPoints).toEqual(demoChart.timingPoints);
        expect(again.svPoints).toEqual(demoChart.svPoints);
        expect(again.breaks).toEqual(demoChart.breaks);
        expect(again.metadata).toEqual(demoChart.metadata);
        expect(again.difficulty).toEqual(demoChart.difficulty);
    });

    it("keeps the background and writes the breaks", () => {
        const out = writeOsu(demoChart);
        expect(out).toContain('0,0,"bg.jpg",0,0');
        expect(out).toContain("2,2800,4000");
        expect(out).toContain("64,192,1500,128,0,2000:0:0:0:0:");
    });
});

describe("sounds", () => {
    const soundy = parseOsu(`osu file format v14

[General]
AudioFilename: audio.mp3
Mode: 3

[Difficulty]
CircleSize:4

[TimingPoints]
0,500,4,2,1,70,1,1
1000,-50,4,3,2,60,0,1

[HitObjects]
64,192,500,1,2,1:2:3:80:kick.wav
64,192,1500,128,8,2000:2:0:0:50:`);

    it("keeps the sound data of notes and timing points when saving", () => {
        const out = writeOsu(soundy);
        expect(out).toContain("64,192,500,1,2,1:2:3:80:kick.wav");
        expect(out).toContain("64,192,1500,128,8,2000:2:0:0:50:");
        expect(out).toContain("0,500,4,2,1,70,1,1");
        expect(out).toContain("1000,-50,4,3,2,60,0,1");
    });

    it("keeps the sound when a note changes type", () => {
        const rice = soundy.notes[0];
        const asLn = { ...rice, type: "ln" as const, release: 900 };
        expect(formatHitObject(asLn, 4)).toBe(
            "64,192,500,128,2,900:1:2:3:80:kick.wav",
        );

        const ln = soundy.notes[1];
        const asRice = {
            id: ln.id,
            type: "rice" as const,
            lane: ln.lane,
            time: ln.time,
            hitSound: ln.hitSound,
            sound: ln.sound,
        };
        expect(formatHitObject(asRice, 4)).toBe("64,192,1500,1,8,2:0:0:50:");
    });
});
