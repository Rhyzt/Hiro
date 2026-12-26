import { describe, expect, it } from "vitest";
import {
    analyzeConversion,
    convertChart,
    convertedAudioOffset,
    convertTargetFor,
} from "./convertChart";
import { parseChartText } from "./formats/chartFormat";
import { parseOsu } from "./formats/osu";
import { parseQua } from "./formats/qua";
import { isHoldNote, type Chart } from "./model";
import { DEFAULT_LIBRARY_AUDIO_OFFSETS } from "./settings";
import { buildSvTrack, svDeltaPos } from "./svEdit";

interface OsuParts {
    keys?: number;
    general?: string[];
    editor?: string[];
    metadata?: string[];
    tags?: string;
    events?: string[];
    timing?: string[];
    extra?: string[];
    notes?: string[];
}

function osu(parts: OsuParts = {}): Chart {
    return parseOsu(
        [
            "osu file format v14",
            "",
            "[General]",
            "AudioFilename: song.mp3",
            "PreviewTime: 1234",
            "SampleSet: Normal",
            "Mode: 3",
            ...(parts.general ?? []),
            "",
            "[Editor]",
            ...(parts.editor ?? []),
            "",
            "[Metadata]",
            "Title:Title",
            "Artist:Artist",
            "Creator:Mapper",
            "Version:Diff",
            "Source:Game",
            `Tags:${parts.tags ?? "one two"}`,
            ...(parts.metadata ?? []),
            "",
            "[Difficulty]",
            "HPDrainRate:7",
            `CircleSize:${parts.keys ?? 4}`,
            "OverallDifficulty:8.5",
            "",
            "[Events]",
            '0,0,"bg.jpg",0,0',
            ...(parts.events ?? []),
            "",
            "[TimingPoints]",
            ...(parts.timing ?? ["0,500,4,1,0,100,1,0"]),
            "",
            ...(parts.extra ?? []),
            "[HitObjects]",
            ...(parts.notes ?? ["64,192,500,1,0,0:0:0:0:"]),
            "",
        ].join("\n"),
    );
}

function qua(lines: string[] = [], notes?: string[], timing?: string[]): Chart {
    return parseQua(
        [
            "AudioFile: song.mp3",
            "SongPreviewTime: 1234",
            "BackgroundFile: bg.jpg",
            "MapId: -1",
            "MapSetId: -1",
            "Mode: Keys4",
            "Title: Title",
            "Artist: Artist",
            "Source: Game",
            "Tags: one two",
            "Creator: Mapper",
            "DifficultyName: Diff",
            ...lines,
            "TimingPoints:",
            ...(timing ?? ["- StartTime: 0", "  Bpm: 120"]),
            "HitObjects:",
            ...(notes ?? ["- StartTime: 500", "  Lane: 1", "  KeySounds: []"]),
            "",
        ].join("\n"),
    );
}

function notesOf(chart: Chart) {
    return chart.notes.map((n) => ({
        type: n.type,
        lane: n.lane,
        time: n.time,
        release: isHoldNote(n) ? n.release : null,
        hitSound: n.hitSound ?? 0,
    }));
}

describe("convertTargetFor", () => {
    it("only pairs .osu and .qua", () => {
        expect(convertTargetFor("osu")).toBe("qua");
        expect(convertTargetFor("qua")).toBe("osu");
        expect(convertTargetFor("sm")).toBeNull();
        expect(convertTargetFor("ssc")).toBeNull();
        expect(() => convertChart(osu(), "osu")).toThrow();
    });
});

describe("convertChart", () => {
    const source = () =>
        osu({
            timing: [
                "0,500,4,1,0,100,1,0",
                "1000,-50,4,1,0,100,0,0",
                "2000,-200,4,1,0,100,0,0",
                "3000,400,3,1,0,100,1,0",
            ],
            notes: [
                "64,192,500,1,2,0:0:0:0:",
                "192,192,500,1,4,0:0:0:0:",
                "320,192,1000,128,8,1500:0:0:0:0:",
                "448,192,1000,1,0,0:0:0:60:kick.wav",
            ],
        });

    it("keeps notes, sounds, timing and metadata from .osu to .qua and back", () => {
        const original = source();
        const toQua = convertChart(original, "qua");
        expect(toQua.fileName).toBe("Artist - Title [Diff].qua");
        expect(toQua.chart.original?.format).toBe("qua");
        expect(notesOf(toQua.chart)).toEqual(notesOf(original));
        expect(toQua.chart.notes[3].sound).toContain("60:kick.wav");
        expect(toQua.assetFiles.sort()).toEqual([
            "bg.jpg",
            "kick.wav",
            "song.mp3",
        ]);

        const back = convertChart(toQua.chart, "osu", { hp: 7, od: 8.5 });
        expect(back.fileName).toBe("Artist - Title (Mapper) [Diff].osu");
        const chart = back.chart;
        expect(notesOf(chart)).toEqual(notesOf(original));
        expect(chart.notes[3].sound).toContain("60:kick.wav");
        expect(chart.difficulty).toEqual({ hp: 7, od: 8.5 });
        expect(chart.previewTimeMs).toBe(1234);
        expect(chart.audioFile).toBe("song.mp3");
        expect(chart.backgroundFile).toBe("bg.jpg");
        expect(chart.metadata).toMatchObject({
            title: "Title",
            artist: "Artist",
            mapper: "Mapper",
            diffName: "Diff",
            source: "Game",
            tags: ["one", "two"],
        });
        expect(chart.timingPoints.map((t) => [t.time, t.meter])).toEqual([
            [0, 4],
            [3000, 3],
        ]);
        chart.timingPoints.forEach((t, i) =>
            expect(t.bpm).toBeCloseTo(original.timingPoints[i].bpm, 3),
        );
        expect(
            chart.svPoints.map((s) => [s.time, Number(s.multiplier.toFixed(4))]),
        ).toEqual([
            [1000, 2],
            [2000, 0.5],
        ]);
    });

    it("does not change the source chart", () => {
        const original = source();
        const before = structuredClone(original);
        convertChart(original, "qua");
        expect(original).toEqual(before);
    });

    it("writes a file the parser reads as the returned chart", () => {
        const made = convertChart(source(), "qua");
        expect(notesOf(parseChartText("qua", made.content))).toEqual(
            notesOf(made.chart),
        );
    });

    it("keeps the sections, which are not in the file", () => {
        const sections = [
            { id: "s", name: "Intro", startTime: 0, endTime: 1000 },
        ] as unknown as Chart["sections"];
        const made = convertChart({ ...osu(), sections }, "qua");
        expect(made.chart.sections).toEqual(sections);
    });

    it("keeps every tag when one has a comma", () => {
        const chart = osu({ tags: "foo,bar baz" });
        const made = convertChart(chart, "qua");
        expect(made.chart.metadata.tags).toEqual(["foo", "bar", "baz"]);
        expect(analyzeConversion(chart, "qua").changed).toContain(
            "Tags with commas are split into separate tags",
        );
    });

    it("gives a sample at volume 0 the volume of its timing line", () => {
        const made = convertChart(
            osu({
                timing: ["0,500,4,1,0,40,1,0"],
                notes: ["64,192,500,1,0,0:0:0:0:kick.wav"],
            }),
            "qua",
        );
        expect(made.content).toMatch(/Volume: 40/);
        expect(made.chart.notes[0].sound).toContain("40:kick.wav");
    });

    it("keeps the scroll of a .qua whose BPM does not affect it", () => {
        const chart = qua(
            [
                "BPMDoesNotAffectScrollVelocity: true",
                "InitialScrollVelocity: 1",
                "SliderVelocities:",
                "- StartTime: 1000",
                "  Multiplier: 2",
                "- StartTime: 3000",
                "  Multiplier: 0.5",
            ],
            ["- StartTime: 6000", "  Lane: 1", "  KeySounds: []"],
            [
                "- StartTime: 0",
                "  Bpm: 120",
                "- StartTime: 2000",
                "  Bpm: 240",
            ],
        );
        const made = convertChart(chart, "osu");
        const track = (c: Chart) =>
            buildSvTrack(c.timingPoints, c.svPoints, 6000);
        for (const [from, to] of [
            [0, 1000],
            [1000, 2000],
            [2000, 3000],
            [3000, 6000],
        ]) {
            expect(svDeltaPos(track(made.chart), from, to)).toBeCloseTo(
                svDeltaPos(track(chart), from, to),
                1,
            );
        }
        expect(analyzeConversion(chart, "osu").changed.join()).toContain(
            "SVs are rewritten",
        );
    });

    it("refuses notes before 0 ms, which Quaver cannot have", () => {
        const chart = osu();
        const early: Chart = {
            ...chart,
            notes: [
                { id: 1, type: "rice", lane: 0, time: -120 },
                { id: 2, type: "ln", lane: 1, time: -250, release: 300 },
                { id: 3, type: "rice", lane: 2, time: 0 },
            ],
        };
        expect(() => convertChart(early, "qua")).toThrow(
            "2 notes are before 0 ms (the first at -250 ms), where Quaver cannot have notes.",
        );
    });

    it("says that SVs osu! cannot play scroll in another way", () => {
        const timing = (...svs: string[]) => [
            "0,500,4,1,0,100,1,0",
            ...svs.map((sv, i) => `${1000 * (i + 1)},${sv},4,1,0,100,0,0`),
        ];
        const fine = osu({ timing: timing("-1000", "-10", "-10000") });
        expect(analyzeConversion(fine, "qua").changed).toEqual([]);
        // Negative, 20x and 0.005x
        const odd = osu({ timing: timing("50", "-5", "-20000", "-50") });
        expect(analyzeConversion(odd, "qua").changed.join("\n")).toMatch(
            /^3 SVs will scroll differently: osu! /,
        );

        const svs = (independent: boolean, ...multipliers: number[]) =>
            analyzeConversion(
                qua([
                    ...(independent
                        ? ["BPMDoesNotAffectScrollVelocity: true"]
                        : []),
                    "SliderVelocities:",
                    ...multipliers.flatMap((m, i) => [
                        `- StartTime: ${1000 * (i + 1)}`,
                        `  Multiplier: ${m}`,
                    ]),
                ]),
                "osu",
            ).changed;
        expect(svs(false, 0.01, 10, 2)).toEqual([]);
        expect(svs(false, 0, -1, 2)).toHaveLength(1);
        expect(svs(false, 0, -1, 2)[0]).toMatch(/^2 SVs will scroll/);
        expect(svs(true, 2).join()).toContain("(it looks the same)");
        const both = svs(true, 0, 2);
        expect(both).toHaveLength(2);
        expect(both.join()).not.toContain("looks the same");
    });

    it("reports the silent key sounds it leaves out", () => {
        const chart = qua(
            ["CustomAudioSamples:", "- Path: a.wav"],
            [
                "- StartTime: 500",
                "  Lane: 1",
                "  KeySounds:",
                "  - Sample: 1",
                "    Volume: 0",
            ],
        );
        const made = convertChart(chart, "osu");
        expect(made.chart.notes[0].sound ?? "").not.toContain("a.wav");
        expect(made.assetFiles).not.toContain("a.wav");
        expect(analyzeConversion(chart, "osu").lost).toEqual([
            "1 silent key sound",
        ]);
    });

    it("converts long BPMs, long meters and other keymodes", () => {
        const chart = osu({
            keys: 5,
            timing: ["0,333.123456789,20,1,0,100,1,0"],
            notes: ["51,192,600000,1,0,0:0:0:0:", "460,192,700,1,0,0:0:0:0:"],
        });
        const made = convertChart(chart, "qua");
        expect(made.chart.keyCount).toBe(5);
        expect(made.chart.timingPoints[0].meter).toBe(16);
        const { changed } = analyzeConversion(chart, "qua");
        expect(changed.join("\n")).toMatch(/1 time signature above 16\/4/);
        expect(changed.join("\n")).toMatch(/rounded to 3 decimals/);
        expect(changed.join("\n")).toMatch(/this 5K map/);
    });

    it("converts a map without notes", () => {
        expect(convertChart(osu({ notes: [] }), "qua").chart.notes).toEqual([]);
    });

    it("drops the mines and extra key sounds osu! does not have", () => {
        const chart = qua(
            ["CustomAudioSamples:", "- Path: a.wav", "- Path: b.wav"],
            [
                "- StartTime: 500",
                "  Lane: 1",
                "  Type: Mine",
                "  KeySounds: []",
                "- StartTime: 700",
                "  Lane: 2",
                "  KeySounds:",
                "  - Sample: 1",
                "    Volume: 80",
                "  - Sample: 2",
                "    Volume: 80",
            ],
        );
        const made = convertChart(chart, "osu");
        expect(made.chart.notes).toHaveLength(1);
        expect(made.chart.notes[0].sound).toContain("80:a.wav");
        expect(made.chart.difficulty).toEqual({ hp: 8, od: 8 });
        expect(analyzeConversion(chart, "osu").lost).toEqual([
            "1 mine",
            "Every key sound but the first of 1 note",
        ]);
    });
});

describe("analyzeConversion", () => {
    it("lists only HP and OD for a plain .osu", () => {
        expect(analyzeConversion(osu(), "qua")).toEqual({
            lost: ["HP 7 and OD 8.5"],
            changed: [],
        });
    });

    it("lists nothing for a plain .qua", () => {
        expect(analyzeConversion(qua(), "osu")).toEqual({
            lost: [],
            changed: [],
        });
    });

    it("lists everything a .osu loses", () => {
        const { lost } = analyzeConversion(
            osu({
                general: ["AudioLeadIn: 500"],
                editor: ["Bookmarks: 100,200"],
                metadata: ["TitleUnicode:題", "BeatmapID:5", "BeatmapSetID:6"],
                events: [
                    'Video,0,"clip.mp4"',
                    "2,1000,2000",
                    'Sprite,Foreground,Centre,"a.png",320,240',
                ],
                timing: [
                    "0,500,4,1,0,100,1,0",
                    "1000,-100,4,2,1,50,0,1",
                    "2000,-100,4,1,0,100,0,0",
                    "3000,-100,4,1,0,100,0,1",
                ],
                extra: ["[Colours]", "Combo1 : 255,0,0", ""],
                notes: [
                    "64,192,500,1,0,2:0:0:0:",
                    "192,192,500,1,0,0:0:0:0:",
                ],
            }),
            "qua",
        );
        expect(lost).toEqual([
            "HP 7 and OD 8.5",
            "Sample set, index or volume of 1 note (sample files are kept)",
            "Hitsound settings of 1 timing line",
            "2 kiai sections",
            "1 break",
            "2 bookmarks",
            "The background video",
            "The storyboard (1 event line)",
            "The Unicode title and artist (the romanised ones are kept)",
            "The online IDs",
            "The audio lead-in",
            "The custom colours",
        ]);
    });

    it("lists everything a .qua loses", () => {
        const chart = qua(
            [
                "HasScratchKey: true",
                "EditorLayers:",
                "- Name: Layer",
                "Bookmarks:",
                "- StartTime: 100",
                "SoundEffects: []",
            ],
            undefined,
            ["- StartTime: 0", "  Bpm: 120", "  Hidden: true"],
        );
        expect(analyzeConversion(chart, "osu").lost).toEqual([
            "The hidden state of 1 timing line (they will be visible)",
            "The scratch key (its column stays as a normal one)",
            "Quaver data Hiro does not convert: EditorLayers, Bookmarks",
        ]);
    });
});

describe("convertedAudioOffset", () => {
    const offsets = DEFAULT_LIBRARY_AUDIO_OFFSETS;

    it("keeps the offset the original is heard with", () => {
        expect(convertedAudioOffset("hiro", null, "hiro", offsets)).toBeNull();
        expect(
            convertedAudioOffset("osu-stable", null, "quaver", offsets),
        ).toBeNull();
        expect(convertedAudioOffset("quaver", null, "hiro", offsets)).toBe(26);
        expect(convertedAudioOffset("hiro", null, "quaver", offsets)).toBe(0);
        expect(convertedAudioOffset("quaver", -5, "hiro", offsets)).toBe(-5);
    });
});
