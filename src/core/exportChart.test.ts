import { describe, expect, it } from "vitest";
import {
    analyzeExportCompatibility,
    buildExportPlan,
    collectExportAssets,
    needsOsuDifficulty,
    shiftChartTiming,
} from "./exportChart";
import { parseOsu } from "./formats/osu";
import { parseQua } from "./formats/qua";
import { parseSmCharts } from "./formats/sm";
import type { Chart } from "./model";

const GIMMICK_SSC = `#VERSION:0.83;
#TITLE:Export Lab;
#ARTIST:Hiro;
#CREDIT:Tester;
#MUSIC:track.ogg;
#BACKGROUND:bg.png;
#OFFSET:0.000;
#BPMS:0.000=120.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DESCRIPTION:Main;
#DIFFICULTY:Challenge;
#METER:14;
#SCROLLS:0.000=1.000,2.000=-1.000;
#FAKES:3.000=1.000;
#NOTES:
1M00
40L0
300F
0001
;
`;

function makeOsuSample(diffName: string, bpm: number): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Multi Song",
            artist: "Composer",
            mapper: "Mapper",
            diffName,
            source: "",
            tags: ["vsrg"],
        },
        difficulty: { hp: 8, od: 8 },
        audioFile: "audio.mp3",
        backgroundFile: "cover.jpg",
        timingPoints: [{ time: 0, bpm, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: [
            {
                id: 1,
                type: "rice",
                lane: 0,
                time: 1000,
                sound: "0:0:0:80:hits/kick.wav",
            },
            { id: 2, type: "ln", lane: 3, time: 1500, release: 2000 },
        ],
    };
}

describe("exportChart", () => {
    it("writes the chosen HP / OD into charts converted to .osu", () => {
        const noAssets = {
            includeAudio: false,
            includeBackground: false,
            includeHitsounds: false,
        };
        const asQua = (diffName: string): Chart =>
            parseQua(
                buildExportPlan([makeOsuSample(diffName, 120)], {
                    target: "qua",
                    ...noAssets,
                }).chartFiles[0].content,
            );
        const easy = asQua("Easy");
        const hard = asQua("Hard");
        const osuSource: Chart = {
            ...makeOsuSample("Own", 120),
            difficulty: { hp: 3, od: 4 },
        };

        expect(needsOsuDifficulty(easy, "osz")).toBe(true);
        expect(needsOsuDifficulty(easy, "osu")).toBe(true);
        expect(needsOsuDifficulty(easy, "qp")).toBe(false);
        expect(needsOsuDifficulty(osuSource, "osz")).toBe(false);

        // One pair for all, one difficulty set apart; a .osu keeps its own
        const plan = buildExportPlan([easy, hard, osuSource], {
            target: "osz",
            ...noAssets,
            osuDifficulty: { hp: 6.5, od: 7 },
            osuDifficulties: [undefined, { hp: 9, od: 9.5 }, { hp: 1, od: 1 }],
        });
        expect(
            plan.chartFiles.map((f) => parseOsu(f.content).difficulty),
        ).toEqual([
            { hp: 6.5, od: 7 },
            { hp: 9, od: 9.5 },
            { hp: 3, od: 4 },
        ]);

        // Nothing chosen: 8 / 8
        const single = buildExportPlan([easy], { target: "osu", ...noAssets });
        expect(parseOsu(single.chartFiles[0].content).difficulty).toEqual({
            hp: 8,
            od: 8,
        });
    });

    describe("red lines of a StepMania chart in .osu / .qua", () => {
        const plan = (tags: string, target: "osu" | "qua" | "ssc") => {
            const text = GIMMICK_SSC.replace(
                "#METER:14;",
                `#METER:14;\n#BPMS:0.000=120.000;\n${tags}`,
            );
            return buildExportPlan([parseSmCharts(text)[0].chart], {
                target,
                includeAudio: false,
                includeBackground: false,
                includeHitsounds: false,
            }).chartFiles[0].content;
        };
        const osuLines = (tags: string) =>
            parseOsu(plan(tags, "osu")).timingPoints.map((tp) => [
                tp.time,
                Math.round(tp.bpm * 1000) / 1000,
                tp.sound?.effects ?? 0,
            ]);

        it("adds a hidden one on the beat after a change inside a beat", () => {
            // The stop ends at 1050 ms, on beat 1.5: beat 2 is at 1300
            const tags = "#STOPS:1.5=0.3;";
            expect(osuLines(tags)).toEqual([
                [0, 120, 0],
                [1050, 120, 0],
                [1300, 120, 8],
            ]);
            const qua = parseQua(plan(tags, "qua")).timingPoints;
            expect(qua.map((tp) => [tp.time, tp.hidden ?? false])).toEqual([
                [0, false],
                [1050, false],
                [1300, true],
            ]);
        });

        it("adds none where the grid is already on the beats", () => {
            expect(osuLines("")).toEqual([[0, 120, 0]]);
            expect(osuLines("#STOPS:2=0.3;")).toEqual([
                [0, 120, 0],
                [1300, 120, 0],
            ]);
            // Less than 1 ms away
            expect(osuLines("#STOPS:2.001=0.3;")).toHaveLength(2);
        });

        it("puts one after each run of changes, in order", () => {
            const lines = osuLines(
                "#STOPS:1.25=0.1,1.5=0.1,5.5=0.2;\n#WARPS:8.5=1.25;",
            );
            const times = lines.map(([time]) => time);
            expect(times).toEqual([...times].sort((a, b) => a - b));
            expect(new Set(times).size).toBe(times.length);
            const hidden = lines.filter(([, , effects]) => effects === 8);
            // Beats 2, 6 and 10
            expect(hidden.map(([time]) => time)).toEqual([1200, 3400, 4775]);
        });

        it("writes the BPM as the chart has it", () => {
            const text = GIMMICK_SSC.replace("120.000", "173.123456");
            const chart = parseSmCharts(text)[0].chart;
            expect(chart.timingPoints[0].bpm).toBe(173.123);
            const [red] = parseOsu(
                buildExportPlan([chart], {
                    target: "osu",
                    includeAudio: false,
                    includeBackground: false,
                    includeHitsounds: false,
                }).chartFiles[0].content,
            ).timingPoints;
            expect(red.bpm).toBeCloseTo(173.123456, 5);
        });

        it("leaves .ssc exports and the open chart as they are", () => {
            const again = parseSmCharts(plan("#STOPS:1.5=0.3;", "ssc"))[0];
            expect(again.chart.timingPoints.map((tp) => tp.time)).toEqual([
                0, 1050,
            ]);
            expect(again.chart.smTiming?.bpms).toHaveLength(1);
        });
    });

    it("drops the .sm / .ssc subtitle from .osu / .qua exports", () => {
        const noAssets = {
            includeAudio: false,
            includeBackground: false,
            includeHitsounds: false,
        };
        const withSubtitle = GIMMICK_SSC.replace(
            "#ARTIST:Hiro;",
            "#SUBTITLE:(Short Ver.);\n#ARTIST:Hiro;",
        );
        const ssc = parseSmCharts(withSubtitle)[0].chart;
        expect(ssc.metadata.title).toBe("Export Lab");

        // .osu and .qua have no subtitle: only #TITLE is exported
        const osz = buildExportPlan([ssc], { target: "osz", ...noAssets });
        const osu = osz.chartFiles[0].content;
        expect(parseOsu(osu).metadata.title).toBe("Export Lab");
        expect(osu).not.toContain("Short Ver.");
        expect(osz.suggestedFileName).not.toContain("Short Ver.");

        const qua = buildExportPlan([ssc], { target: "qua", ...noAssets });
        expect(parseQua(qua.chartFiles[0].content).metadata.title).toBe(
            "Export Lab",
        );
        expect(qua.chartFiles[0].content).not.toContain("Short Ver.");

        // .sm / .ssc targets keep #TITLE and #SUBTITLE apart
        const sscOut = buildExportPlan([ssc], { target: "ssc", ...noAssets });
        const reparsed = parseSmCharts(sscOut.chartFiles[0].content)[0].chart;
        expect(reparsed.metadata.title).toBe("Export Lab");
        expect(reparsed.metadata.subtitle).toBe("(Short Ver.)");
    });

    it("keeps asset names with consecutive dots but drops '..' traversal segments", () => {
        const chart: Chart = {
            ...makeOsuSample("Dots", 120),
            audioFile: "Title....mp3",
            backgroundFile: "../outside.png",
            notes: [
                {
                    id: 1,
                    type: "rice",
                    lane: 0,
                    time: 0,
                    sound: "0:0:0:80:hits/..\\escape.wav",
                },
                {
                    id: 2,
                    type: "rice",
                    lane: 1,
                    time: 10,
                    sound: "0:0:0:80:hits/kick..v2.wav",
                },
            ],
        };
        const assets = collectExportAssets([chart], {
            includeAudio: true,
            includeBackground: true,
            includeHitsounds: true,
        });
        expect(assets).toEqual(["Title....mp3", "hits/kick..v2.wav"]);
    });

    it("reports compatibility warnings and cleanly strips/converts unsupported note types", () => {
        const sscChart = parseSmCharts(GIMMICK_SSC)[0].chart;

        const osuReport = analyzeExportCompatibility([sscChart], "osu");
        expect(osuReport.droppedMines).toBe(1);
        expect(osuReport.droppedLifts).toBe(1);
        expect(osuReport.convertedRolls).toBe(1);
        expect(osuReport.droppedFakes).toBe(2); // explicit 'F' + note inside #FAKES
        expect(osuReport.droppedSscGimmicks).toContain("#SCROLLS");
        expect(osuReport.warnings.length).toBeGreaterThanOrEqual(4);

        const osuPlan = buildExportPlan([sscChart], {
            target: "osz",
            includeAudio: true,
            includeBackground: true,
            includeHitsounds: true,
        });
        expect(osuPlan.isPackage).toBe(true);
        expect(osuPlan.wrapperFolder).toBeUndefined();
        expect(osuPlan.suggestedFileName).toBe("Hiro - Export Lab.osz");
        expect(osuPlan.assetFiles).toEqual(["track.ogg", "bg.png"]);

        const reparsedOsu = parseOsu(osuPlan.chartFiles[0].content);
        // Only the first rice (beat 0) and converted roll->ln (beat 1..2) survive
        expect(reparsedOsu.notes).toHaveLength(2);
        expect(reparsedOsu.notes.some((n) => n.type === "ln")).toBe(true);

        // Quaver preserves mines while dropping lifts & fakes and degrading rolls
        const qpPlan = buildExportPlan([sscChart], {
            target: "qp",
            includeAudio: true,
            includeBackground: false,
            includeHitsounds: false,
        });
        expect(qpPlan.assetFiles).toEqual(["track.ogg"]);
        const reparsedQua = parseQua(qpPlan.chartFiles[0].content);
        expect(reparsedQua.notes.some((n) => n.type === "mine")).toBe(true);
        expect(reparsedQua.notes.some((n) => n.type === "lift")).toBe(false);
        expect(reparsedQua.notes.some((n) => n.type === "ln")).toBe(true);
    });

    it("warns about the long notes StepMania drops", () => {
        const chart = makeOsuSample("Stacked", 120);
        for (const format of ["sm", "ssc"] as const) {
            expect(
                analyzeExportCompatibility([chart], format).warnings,
            ).toEqual([]);
        }
        const stacked: Chart = {
            ...chart,
            notes: [
                ...chart.notes,
                { id: 3, type: "rice", lane: 3, time: 1625 },
                { id: 4, type: "rice", lane: 3, time: 1750 },
                // On the tail, not on the body
                { id: 5, type: "ln", lane: 1, time: 1500, release: 2000 },
                { id: 6, type: "rice", lane: 1, time: 2000 },
            ],
        };
        for (const format of ["sm", "ssc"] as const) {
            const report = analyzeExportCompatibility([stacked], format);
            expect(report.droppedStackedHolds).toBe(1);
            expect(report.warnings).toEqual([
                "1 long note with rices on its body will be lost: StepMania drops it when it loads the chart.",
            ]);
        }
        for (const format of ["osu", "qua"] as const) {
            const report = analyzeExportCompatibility([stacked], format);
            expect(report.droppedStackedHolds).toBe(0);
        }
    });

    it("writes #DELAYS into .sm, where the games read it", () => {
        const chart = parseSmCharts(
            GIMMICK_SSC.replace(
                "#SCROLLS:0.000=1.000,2.000=-1.000;\n#FAKES:3.000=1.000;",
                "#STOPS:1.000=0.500;\n#DELAYS:2.000=0.250;",
            ),
        )[0].chart;
        const plan = buildExportPlan([chart], {
            target: "sm",
            includeAudio: false,
            includeBackground: false,
            includeHitsounds: false,
        });
        expect(plan.compatibility.warnings).toEqual([]);
        expect(plan.chartFiles[0].content).toContain(
            "#DELAYS:2.000000=0.250000;",
        );
        const read = parseSmCharts(plan.chartFiles[0].content)[0].chart;
        expect(read.notes.map((n) => n.time)).toEqual(
            chart.notes.map((n) => n.time),
        );
    });

    it("leaves out Quaver key sounds that are silent", () => {
        const chart = parseQua(
            [
                "AudioFile: song.mp3",
                "Mode: Keys4",
                "Title: Title",
                "CustomAudioSamples:",
                "- Path: a.wav",
                "TimingPoints:",
                "- StartTime: 0",
                "  Bpm: 120",
                "HitObjects:",
                ...[0, 60].flatMap((volume, i) => [
                    `- StartTime: ${500 * (i + 1)}`,
                    "  Lane: 1",
                    "  KeySounds:",
                    "  - Sample: 1",
                    `    Volume: ${volume}`,
                ]),
                "",
            ].join("\n"),
        );
        const soundsIn = (target: "osu" | "qua") => {
            const { content } = buildExportPlan([chart], {
                target,
                includeAudio: false,
                includeBackground: false,
                includeHitsounds: false,
            }).chartFiles[0];
            const read =
                target === "osu" ? parseOsu(content) : parseQua(content);
            return read.notes.map((n) =>
                n.sound?.split(":").slice(3).join(":"),
            );
        };
        // osu! would play volume 0 at the volume of the timing line
        expect(soundsIn("osu")[0] ?? "0:").toBe("0:");
        expect(soundsIn("osu")[1]).toBe("60:a.wav");
        expect(soundsIn("qua")).toEqual(["0:a.wav", "60:a.wav"]);
    });

    it("exports multiple charts into a single .ssc inside a song wrapper folder with automatic split-timing", () => {
        const easy = makeOsuSample("Easy", 120);
        const hard = makeOsuSample("Hard", 150);

        const plan = buildExportPlan([easy, hard], {
            target: "ssc-zip",
            includeAudio: true,
            includeBackground: true,
            includeHitsounds: true,
        });

        expect(plan.isPackage).toBe(true);
        expect(plan.extension).toBe("zip");
        expect(plan.wrapperFolder).toBe("Composer - Multi Song");
        expect(plan.suggestedFileName).toBe("Composer - Multi Song.zip");
        expect(plan.chartFiles).toHaveLength(1);
        expect(plan.chartFiles[0].fileName).toBe("Multi Song.ssc");
        expect(plan.assetFiles).toEqual([
            "audio.mp3",
            "cover.jpg",
            "hits/kick.wav",
        ]);

        const reparsed = parseSmCharts(plan.chartFiles[0].content);
        expect(reparsed).toHaveLength(2);
        expect(reparsed[0].chart.timingPoints[0].bpm).toBe(120);
        expect(reparsed[1].chart.timingPoints[0].bpm).toBe(150);
        expect(reparsed[1].chart.smTiming?.splitTiming).toBe(true);
    });

    it("applies optional export offset accurately to both millisecond charts and SM #OFFSET", () => {
        const sscChart = parseSmCharts(GIMMICK_SSC)[0].chart;
        const shifted = shiftChartTiming(sscChart, 50);
        expect(shifted.notes[0].time).toBe(50);
        expect(shifted.smTiming?.offsetSec).toBeCloseTo(-0.05, 5);

        const plan = buildExportPlan([sscChart], {
            target: "ssc",
            offsetMs: 50,
            includeAudio: false,
            includeBackground: false,
            includeHitsounds: false,
        });
        const reparsed = parseSmCharts(plan.chartFiles[0].content)[0].chart;
        expect(reparsed.notes[0].time).toBe(50);
    });
});

describe("exportChart: transliterated metadata and video", () => {
    const noAssets = {
        includeAudio: false,
        includeBackground: false,
        includeHitsounds: false,
    };
    const translit = GIMMICK_SSC.replace(
        "#ARTIST:Hiro;",
        [
            "#TITLETRANSLIT:Kanzen Shouri;",
            "#ARTIST:誰か;",
            "#ARTISTTRANSLIT:Dareka;",
        ].join("\n"),
    ).replace("#TITLE:Export Lab;", "#TITLE:完全勝利;");

    it("shows the romanised title and artist in .osu, keeping the originals as Unicode", () => {
        const ssc = parseSmCharts(translit)[0].chart;
        const osz = buildExportPlan([ssc], { target: "osz", ...noAssets });
        const meta = parseOsu(osz.chartFiles[0].content).metadata;
        expect(meta).toMatchObject({
            title: "Kanzen Shouri",
            titleUnicode: "完全勝利",
            artist: "Dareka",
            artistUnicode: "誰か",
        });
        expect(osz.suggestedFileName).toContain("Kanzen Shouri");

        // .qua has no Unicode field: the romanised ones only
        const qua = buildExportPlan([ssc], { target: "qua", ...noAssets });
        expect(parseQua(qua.chartFiles[0].content).metadata).toMatchObject({
            title: "Kanzen Shouri",
            artist: "Dareka",
        });

        // .ssc keeps the tags as they are
        const sscOut = buildExportPlan([ssc], { target: "ssc", ...noAssets });
        const again = parseSmCharts(sscOut.chartFiles[0].content)[0].chart;
        expect(again.metadata).toMatchObject({
            title: "完全勝利",
            titleTranslit: "Kanzen Shouri",
        });

        // Without transliterated tags nothing changes
        const plain = parseSmCharts(GIMMICK_SSC)[0].chart;
        const plainOsu = parseOsu(
            buildExportPlan([plain], { target: "osu", ...noAssets })
                .chartFiles[0].content,
        ).metadata;
        expect(plainOsu.title).toBe("Export Lab");
        expect(plainOsu.titleUnicode).toBe("Export Lab");
    });

    it("keeps the video offset when exporting with an offset", () => {
        const osu = parseOsu(
            [
                "osu file format v14",
                "[General]",
                "AudioFilename: audio.mp3",
                "Mode: 3",
                "[Difficulty]",
                "CircleSize:4",
                "[Events]",
                'Video,500,"mv.mp4"',
                "[TimingPoints]",
                "0,500,4,1,0,100,1,0",
                "[HitObjects]",
                "64,192,1000,1,0,0:0:0:0:",
            ].join("\r\n"),
        );
        const plan = buildExportPlan([osu], {
            target: "osz",
            offsetMs: 100,
            ...noAssets,
            includeVideo: true,
        });
        const content = plan.chartFiles[0].content;
        // The video follows the audio, which the offset does not move
        expect(content).toContain('Video,500,"mv.mp4"');
        expect(parseOsu(content).notes[0].time).toBe(1100);
        expect(plan.assetFiles).toEqual(["mv.mp4"]);
        // Not asked for: not packed
        const noVideo = buildExportPlan([osu], { target: "osz", ...noAssets });
        expect(noVideo.assetFiles).toEqual([]);
    });

    it("writes the video into .sm / .ssc and packs it only where it is referenced", () => {
        const osu: Chart = {
            ...makeOsuSample("Video", 120),
            videoFile: "mv.mp4",
            videoOffsetMs: 1000,
        };
        for (const target of ["sm-zip", "ssc-zip"] as const) {
            const plan = buildExportPlan([osu], {
                target,
                ...noAssets,
                includeVideo: true,
            });
            const content = plan.chartFiles[0].content;
            // 1000 ms at 120 BPM = beat 2
            expect(content).toContain("#BGCHANGES:2.000=mv.mp4=1.000=0=0=1;");
            const back = parseSmCharts(content)[0].chart;
            expect(back.videoFile).toBe("mv.mp4");
            expect(back.videoOffsetMs).toBe(1000);
            expect(plan.assetFiles).toEqual(["mv.mp4"]);
        }
        // .qp and a converted .osz have no video line: no video file either
        for (const target of ["qp"] as const) {
            const plan = buildExportPlan([osu], {
                target,
                ...noAssets,
                includeVideo: true,
            });
            expect(plan.assetFiles).toEqual([]);
        }
        const ssc = parseSmCharts(
            GIMMICK_SSC.replace(
                "#BACKGROUND:bg.png;",
                "#BACKGROUND:bg.png;\n#BGCHANGES:0.000=mv.mp4=1.000=0=0=1;",
            ),
        )[0].chart;
        expect(ssc.videoFile).toBe("mv.mp4");
        const converted = buildExportPlan([ssc], {
            target: "osz",
            ...noAssets,
            includeVideo: true,
        });
        expect(converted.chartFiles[0].content).not.toContain("mv.mp4");
        expect(converted.assetFiles).toEqual([]);
    });
});
