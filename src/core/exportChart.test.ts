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
