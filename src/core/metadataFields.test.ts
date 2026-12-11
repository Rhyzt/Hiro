import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseSmCharts, writeSm, writeSsc } from "./formats/sm";
import { applyOps, diffChartWithInverse, validateOp } from "./collab/chartOps";
import { formatSupportsField, updateMetadata } from "./mapMeta";
import type { Chart } from "./model";

const OSU = `osu file format v14

[General]
AudioFilename: audio.mp3
Mode: 3

[Metadata]
Title:Kanzen Shouri
TitleUnicode:完全勝利
Artist:Someone
ArtistUnicode:誰か
Creator:Mapper
Version:4K Hard
Source:
Tags:

[Difficulty]
HPDrainRate:8
CircleSize:4
OverallDifficulty:8

[TimingPoints]
0,500,4,1,0,100,1,0

[HitObjects]
64,192,1000,1,0,0:0:0:0:
`;

const SM = `#TITLE:完全勝利;
#SUBTITLE:(Short Ver.);
#TITLETRANSLIT:Kanzen Shouri;
#ARTIST:誰か;
#CREDIT:Stepper;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;

#NOTES:
     dance-single:
     :
     Hard:
     10:
     0,0,0,0,0:
1000
0100
0010
0001
;
`;

const SSC = `#TITLE:Split;
#SUBTITLE:(Extended);
#ARTIST:Etterna;
#MUSIC:track.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:12;
#NOTES:
1000
0100
0010
0001
;
`;

describe("osu! Unicode metadata", () => {
    it("reads TitleUnicode / ArtistUnicode", () => {
        const chart = parseOsu(OSU);
        expect(chart.metadata.title).toBe("Kanzen Shouri");
        expect(chart.metadata.titleUnicode).toBe("完全勝利");
        expect(chart.metadata.artistUnicode).toBe("誰か");
    });

    it("writes edited Unicode values in place", () => {
        const chart = updateMetadata(parseOsu(OSU), {
            titleUnicode: "完全勝利!",
        });
        const text = writeOsu(chart);
        expect(text).toContain("TitleUnicode:完全勝利!");
        expect(text).toContain("Title:Kanzen Shouri");
        expect(parseOsu(text).metadata.titleUnicode).toBe("完全勝利!");
    });

    it("does not add Unicode lines to a file that had none", () => {
        const plain = OSU.replace("TitleUnicode:完全勝利\n", "").replace(
            "ArtistUnicode:誰か\n",
            "",
        );
        const text = writeOsu(parseOsu(plain));
        expect(text).not.toContain("TitleUnicode");
        expect(text).not.toContain("ArtistUnicode");
    });

    it("gives charts from other formats the plain values", () => {
        const sm = parseSmCharts(SM)[0].chart;
        const text = writeOsu({ ...sm, original: undefined });
        expect(text).toContain("TitleUnicode:完全勝利");
    });
});

describe("StepMania subtitle and transliterated tags", () => {
    it("keeps #TITLE and #SUBTITLE apart", () => {
        const chart = parseSmCharts(SM)[0].chart;
        expect(chart.metadata.title).toBe("完全勝利");
        expect(chart.metadata.subtitle).toBe("(Short Ver.)");
        expect(chart.metadata.titleTranslit).toBe("Kanzen Shouri");
        expect(chart.metadata.artistTranslit).toBe("");
    });

    it("saves an untouched header as it was", () => {
        const chart = parseSmCharts(SM)[0].chart;
        const text = writeSm(chart, SM);
        expect(text).toContain("#TITLE:完全勝利;");
        expect(text).toContain("#SUBTITLE:(Short Ver.);");
        expect(text).not.toContain("#ARTISTTRANSLIT");
        expect(text).not.toContain("#SUBTITLETRANSLIT");
    });

    it("writes edited and new tags", () => {
        const chart = updateMetadata(parseSmCharts(SM)[0].chart, {
            subtitle: "(Full Ver.)",
            artistTranslit: "Dareka",
        });
        const text = writeSm(chart, SM);
        expect(text).toContain("#SUBTITLE:(Full Ver.);");
        expect(text).toContain("#ARTISTTRANSLIT:Dareka;");
        const again = parseSmCharts(text)[0].chart.metadata;
        expect(again.subtitle).toBe("(Full Ver.)");
        expect(again.artistTranslit).toBe("Dareka");
        expect(again.title).toBe("完全勝利");
    });

    it("edits the .ssc subtitle", () => {
        const chart = updateMetadata(parseSmCharts(SSC)[0].chart, {
            subtitle: "",
        });
        const text = writeSsc(chart, SSC);
        expect(text).toContain("#SUBTITLE:;");
        expect(text).toContain("#TITLE:Split;");
    });

    it("clears #SUBTITLE for a legacy chart whose merged title changed", () => {
        const parsed = parseSmCharts(SM)[0].chart;
        if (parsed.original?.format !== "sm") throw new Error("sm expected");
        const legacy: Chart = {
            ...parsed,
            metadata: {
                ...parsed.metadata,
                subtitle: undefined,
                title: "Renamed (Short Ver.)",
            },
            original: {
                ...parsed.original,
                initialTitle: "完全勝利 (Short Ver.)",
                hasSubtitle: true,
            },
        };
        delete legacy.metadata.subtitle;
        const text = writeSm(legacy, SM);
        expect(text).toContain("#TITLE:Renamed (Short Ver.);");
        expect(text).toContain("#SUBTITLE:;");
    });
});

describe("format-specific metadata fields", () => {
    it("are only supported by their format", () => {
        expect(formatSupportsField("osu", "titleUnicode")).toBe(true);
        expect(formatSupportsField("qua", "titleUnicode")).toBe(false);
        expect(formatSupportsField("sm", "subtitle")).toBe(true);
        expect(formatSupportsField("ssc", "artistTranslit")).toBe(true);
        expect(formatSupportsField("osu", "subtitle")).toBe(false);
    });

    it("updateMetadata keeps them and ignores no-op patches", () => {
        const chart = parseOsu(OSU);
        const renamed = updateMetadata(chart, { title: "Other" });
        expect(renamed.metadata.titleUnicode).toBe("完全勝利");
        expect(updateMetadata(chart, { titleUnicode: "完全勝利" })).toBe(chart);
    });

    it("sync through collab ops, including removal", () => {
        const base = demoChart;
        const next: Chart = {
            ...base,
            metadata: { ...base.metadata, subtitle: "(Remix)" },
        };
        const { ops, inverse } = diffChartWithInverse(base, next);
        expect(ops).toEqual([
            { kind: "setMeta", key: "subtitle", value: "(Remix)" },
        ]);
        for (const op of [...ops, ...inverse]) {
            const wire = JSON.parse(JSON.stringify(op));
            expect(validateOp(wire, { fromHost: false })).toBe(true);
        }
        const applied = applyOps(base, ops);
        expect(applied.metadata.subtitle).toBe("(Remix)");
        const undone = applyOps(applied, inverse);
        expect("subtitle" in undone.metadata).toBe(false);
    });
});
