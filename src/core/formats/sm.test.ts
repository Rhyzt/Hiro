import { describe, expect, it } from "vitest";
import { parseSmCharts, peekSmMusicFile, writeSm, writeSsc } from "./sm";

const SAMPLE_SM = `// StepMania test chart
#TITLE:Speedcore Test;
#SUBTITLE:(Short Ver.);
#ARTIST:Hiro Composer;
#CREDIT:Stepper;
#MUSIC:song.ogg;
#BACKGROUND:bg.png;
#SAMPLESTART:12.5;
#OFFSET:-1.000;
#BPMS:0.000=120.000,4.000=240.000;
#STOPS:2.000=0.500;

#NOTES:
     dance-single:
     Main 4K:
     Challenge:
     14:
     0,0,0,0,0:
1000
0100
0020
M004
,
0033
0001
0000
0000
;

#NOTES:
     kb7-single:
     :
     Hard:
     10:
     0,0,0,0,0:
1000001
0001000
0000000
0000000
;
`;

const SAMPLE_SSC = `#TITLE:Split Timing SSC;
#ARTIST:Etterna;
#MUSIC:track.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:12;
#BPMS:0.000=240.000;
#NOTES:
1000
0100
0010
0001
;
`;

describe("StepMania (.sm / .ssc) parser", () => {
    it("parses multiple difficulties, offsets, BPM changes, stops, LNs, rolls, and mines", () => {
        const parsed = parseSmCharts(SAMPLE_SM);
        expect(parsed).toHaveLength(2);

        const c4k = parsed[0];
        expect(c4k.skippedMines).toBe(0);
        expect(c4k.chart.keyCount).toBe(4);
        expect(c4k.chart.audioFile).toBe("song.ogg");
        expect(c4k.chart.backgroundFile).toBe("bg.png");
        expect(c4k.chart.metadata.title).toBe("Speedcore Test");
        expect(c4k.chart.metadata.subtitle).toBe("(Short Ver.)");
        expect(c4k.chart.metadata.diffName).toBe("Challenge 14 - Main 4K");

        expect(c4k.chart.notes).toEqual([
            { id: 1, type: "rice", lane: 0, time: 1000, smBeat: 0 },
            { id: 2, type: "rice", lane: 1, time: 1500, smBeat: 1 },
            {
                id: 4,
                type: "ln",
                lane: 2,
                time: 2000,
                release: 3500,
                smBeat: 2,
                smEndBeat: 4,
            },
            { id: 3, type: "mine", lane: 0, time: 3000, smBeat: 3 },
            {
                id: 5,
                type: "roll",
                lane: 3,
                time: 3000,
                release: 3500,
                smBeat: 3,
                smEndBeat: 4,
            },
            { id: 6, type: "rice", lane: 3, time: 3750, smBeat: 5 },
        ]);

        const c7k = parsed[1];
        expect(c7k.chart.keyCount).toBe(7);
        expect(c7k.chart.metadata.diffName).toBe("Hard 10");
        expect(c7k.chart.notes.map((n) => [n.lane, n.time])).toEqual([
            [0, 1000],
            [6, 1000],
            [3, 1500],
        ]);
    });

    it("honors per-chart split timing in .ssc files", () => {
        const parsed = parseSmCharts(SAMPLE_SSC);
        expect(parsed).toHaveLength(1);
        const { chart } = parsed[0];
        expect(chart.timingPoints[0].bpm).toBe(240);
        expect(chart.timingPoints[0].time).toBe(0);
        expect(chart.notes.map((n) => n.time)).toEqual([0, 250, 500, 750]);
    });

    it("defaults to 0ms offset, peeks #MUSIC, and applies explicit MP3 priming offsetMs", () => {
        const mp3Sm = SAMPLE_SSC.replace(
            "#MUSIC:track.ogg;",
            "#MUSIC:ns18_07_07_amo.mp3;",
        ).replace("#OFFSET:0.000;", "#OFFSET:-1.000;");

        expect(peekSmMusicFile(mp3Sm)).toBe("ns18_07_07_amo.mp3");

        const raw = parseSmCharts(mp3Sm);
        expect(raw[0].chart.timingPoints[0].time).toBe(1000);
        expect(raw[0].chart.notes[0].time).toBe(1000);

        const trimmed = parseSmCharts(mp3Sm, { offsetMs: -40 });
        expect(trimmed[0].chart.timingPoints[0].time).toBe(960);
        expect(trimmed[0].chart.notes[0].time).toBe(960);
    });
});

const WARP_SM = `#TITLE:Warp;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#WARPS:4.000=2.000;

#NOTES:
     dance-single:
     :
     Challenge:
     10:
     0,0,0,0,0:
0000
0000
0000
0000
,
1000
1000
1000
1000
;
`;

const WARP_SSC = `#TITLE:Warp;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:10;
#WARPS:4.000=2.000;
#NOTES:
0000
0000
0000
0000
,
1000
1000
1000
1000
;
`;

function noteBeats(text: string): Array<[number, number, number | undefined]> {
    return parseSmCharts(text)[0].chart.notes.map((n) => [
        n.lane,
        n.time,
        n.smBeat,
    ]);
}

function rowsOf(text: string): string {
    const start = text.indexOf("0,0,0,0,0:");
    return text.slice(start, text.indexOf(";", start));
}

describe("StepMania writers target the right difficulty", () => {
    const smBlock = (slot: string, row: string) =>
        `#NOTES:\n     dance-single:\n     :\n     ${slot}:\n     5:\n     0,0,0,0,0:\n${row}\n0000\n0000\n0000\n;\n`;
    const smHead = `#TITLE:Multi;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=120;\n`;

    it("finds the open .sm chart again after a chart was inserted before it", () => {
        const original = smHead + smBlock("Easy", "1000") + smBlock("Hard", "0001");
        const hard = parseSmCharts(original)[1].chart;
        const edited = {
            ...hard,
            notes: hard.notes.map((n) => ({ ...n, lane: 2 })),
        };
        // Another editor inserted a Medium chart between Easy and Hard
        const changed =
            smHead +
            smBlock("Easy", "1000") +
            smBlock("Medium", "0100") +
            smBlock("Hard", "0001");
        const out = parseSmCharts(writeSm(edited, changed));
        expect(out.map((c) => c.difficultySlot)).toEqual(["Easy", "Medium", "Hard"]);
        expect(out[1].chart.notes.map((n) => n.lane)).toEqual([1]);
        expect(out[2].chart.notes.map((n) => n.lane)).toEqual([2]);
    });

    it("refuses to write when the open .sm chart cannot be found", () => {
        const original = smHead + smBlock("Easy", "1000") + smBlock("Hard", "0001");
        const hard = parseSmCharts(original)[1].chart;
        const changed = smHead + smBlock("Easy", "1000") + smBlock("Medium", "0100");
        expect(() => writeSm(hard, changed)).toThrow(/could not be found/i);
    });

    it("finds the open .ssc chart again after a chart was removed before it", () => {
        const sscBlock = (slot: string, row: string) =>
            `#NOTEDATA:;\n#STEPSTYPE:dance-single;\n#DIFFICULTY:${slot};\n#METER:5;\n#NOTES:\n${row}\n0000\n0000\n0000\n;\n`;
        const head = `#VERSION:0.83;\n#TITLE:Multi;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=120;\n`;
        const original =
            head + sscBlock("Easy", "1000") + sscBlock("Medium", "0100") + sscBlock("Hard", "0001");
        const hard = parseSmCharts(original)[2].chart;
        const edited = { ...hard, notes: hard.notes.map((n) => ({ ...n, lane: 2 })) };
        const changed = head + sscBlock("Easy", "1000") + sscBlock("Hard", "0001");
        const out = parseSmCharts(writeSsc(edited, changed));
        expect(out.map((c) => c.difficultySlot)).toEqual(["Easy", "Hard"]);
        expect(out[0].chart.notes.map((n) => n.lane)).toEqual([0]);
        expect(out[1].chart.notes.map((n) => n.lane)).toEqual([2]);
    });
});

describe("StepMania notes keep their rows on save", () => {
    it("does not move notes read before 0 ms (positive #OFFSET)", () => {
        const sm = `#TITLE:Early;
#MUSIC:song.ogg;
#OFFSET:0.050;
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
        const chart = parseSmCharts(sm)[0].chart;
        // Beat 0 sits at -50 ms and is shown at 0 ms
        expect(chart.notes[0].time).toBe(0);
        const saved = writeSm(chart);
        expect(rowsOf(saved)).toBe(rowsOf(sm));
    });

    it("does not move untouched notes at very high BPM", () => {
        const rows = Array.from({ length: 192 }, (_, i) =>
            i % 3 === 0 ? ["1000", "0100", "0010", "0001"][(i / 3) % 4] : "0000",
        ).join("\n");
        const sm = `#TITLE:Fast;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=1800.000;
#NOTES:
     dance-single:
     :
     Hard:
     10:
     0,0,0,0,0:
${rows}
;
`;
        const chart = parseSmCharts(sm)[0].chart;
        const report = { movedNotes: 0 };
        const saved = writeSm(chart, undefined, report);
        expect(report.movedNotes).toBe(0);
        const before = parseSmCharts(sm)[0].chart.notes.map((n) => n.smBeat);
        const after = parseSmCharts(saved)[0].chart.notes.map((n) => n.smBeat);
        expect(after).toEqual(before);
    });
});

describe("StepMania warps survive a save", () => {
    it("keeps the rows of notes inside a #WARPS range in .sm", () => {
        const chart = parseSmCharts(WARP_SM)[0].chart;
        // Every note keeps its beat; the two inside the warp are flagged
        expect(chart.notes.map((n) => n.smBeat)).toEqual([4, 5, 6, 7]);
        expect(chart.notes.map((n) => n.warped ?? false)).toEqual([
            true,
            true,
            false,
            false,
        ]);

        const written = writeSm(chart);
        expect(written).toContain("1000\n1000\n1000\n1000");
        expect(noteBeats(written)).toEqual(noteBeats(WARP_SM));
    });

    it("keeps the rows of notes inside a #WARPS range in .ssc", () => {
        const chart = parseSmCharts(WARP_SSC)[0].chart;
        const written = writeSsc(chart);
        expect(noteBeats(written)).toEqual(noteBeats(WARP_SSC));
    });

    it("reports notes moved because they overlap on one row", () => {
        const chart = parseSmCharts(SAMPLE_SM)[0].chart;
        const clean = { movedNotes: 0 };
        writeSm(chart, undefined, clean);
        expect(clean.movedNotes).toBe(0);

        const first = chart.notes[0];
        const overlapping = {
            ...chart,
            notes: [...chart.notes, { ...first, id: 999 }],
        };
        const report = { movedNotes: 0 };
        writeSm(overlapping, undefined, report);
        expect(report.movedNotes).toBe(1);

        const sscReport = { movedNotes: 0 };
        writeSsc(overlapping, undefined, sscReport);
        expect(sscReport.movedNotes).toBe(1);
    });

    it("keeps warped notes unmoved in the report", () => {
        const report = { movedNotes: 0 };
        writeSm(parseSmCharts(WARP_SM)[0].chart, undefined, report);
        expect(report.movedNotes).toBe(0);
    });

    it("recomputes the row of a warped note once its time is edited", () => {
        const chart = parseSmCharts(WARP_SM)[0].chart;
        const edited = {
            ...chart,
            notes: chart.notes.map((n, i) =>
                i === 0 ? { ...n, time: 3000 } : n,
            ),
        };
        const back = parseSmCharts(writeSm(edited))[0].chart;
        expect(back.notes.some((n) => n.time === 3000)).toBe(true);
        expect(back.notes).toHaveLength(4);
    });
});
