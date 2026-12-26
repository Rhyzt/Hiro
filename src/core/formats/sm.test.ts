import { describe, expect, it } from "vitest";
import { addNote } from "../edit";
import {
    removeSmBeatValue,
    setSmSplitTiming,
    updateSmBeatValue,
    updateSmOffset,
} from "../smTimingEdit";
import { MemoryFs } from "../memoryFs";
import type { Chart } from "../model";
import { saveMap } from "../saveMap";
import {
    appendSscDifficulty,
    convertSmChartToSsc,
    exportSscCharts,
    keepEditsOnSsc,
    mergeChartIntoSsc,
    parseSmCharts,
    peekSmMusicFile,
    writeSm,
    writeSsc,
} from "./sm";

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

    describe("chart timing next to song gimmicks", () => {
        // Beat 5 is at 2500 ms without the song's stop and at 3000 ms with it
        const withSongStop = (blockTags: string, version = "") => `${version}#TITLE:Own Timing;
#MUSIC:track.ogg;
#OFFSET:-0.100;
#BPMS:0.000=120.000;
#STOPS:4.000=0.500;
#SCROLLS:0.000=2.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:12;
${blockTags}#NOTES:
0000
0000
0000
0000
,
0000
1000
0000
0000
;
`;

        it("does not inherit the song lists once the chart has its own timing", () => {
            const { chart } = parseSmCharts(
                withSongStop("#BPMS:0.000=120.000;\n"),
            )[0];
            expect(chart.smTiming?.splitTiming).toBe(true);
            expect(chart.smTiming?.stops).toEqual([]);
            expect(chart.smTiming?.scrolls).toEqual([]);
            // #OFFSET still falls back to the song's
            expect(chart.notes.map((n) => n.time)).toEqual([2600]);
        });

        it("falls back to the song #BPMS when the chart only has gimmicks", () => {
            const { chart } = parseSmCharts(
                withSongStop("#FREEZES:1.000=0.250;\n"),
            )[0];
            expect(chart.smTiming?.bpms).toEqual([{ beat: 0, value: 120 }]);
            expect(chart.smTiming?.stops).toEqual([{ beat: 1, value: 0.25 }]);
            expect(chart.notes.map((n) => n.time)).toEqual([2850]);
        });

        it("keeps the song timing for charts without timing tags", () => {
            const { chart } = parseSmCharts(withSongStop(""))[0];
            expect(chart.smTiming?.splitTiming).toBe(false);
            expect(chart.notes.map((n) => n.time)).toEqual([3100]);
        });

        it("writes the lists only the song has as empty tags", () => {
            let { chart } = parseSmCharts(withSongStop(""))[0];
            chart = setSmSplitTiming(chart, true);
            chart = removeSmBeatValue(chart, "stops", 0);
            const saved = writeSsc(chart);
            const block = saved.slice(saved.indexOf("#NOTEDATA"));
            expect(block).toContain("#STOPS:;");
            expect(block).toContain("#SCROLLS:0.000000=2.000000;");
            expect(block).not.toContain("#WARPS");
            expect(saved.slice(0, saved.indexOf("#NOTEDATA"))).toContain(
                "#STOPS:4.000=0.500;",
            );

            const reparsed = parseSmCharts(saved)[0].chart;
            expect(reparsed.smTiming?.stops).toEqual([]);
            expect(reparsed.notes.map((n) => n.time)).toEqual([2600]);
        });

        it("exports the lists only the first chart has as empty tags", () => {
            const first = parseSmCharts(withSongStop(""))[0].chart;
            const second = removeSmBeatValue(first, "stops", 0);
            const text = exportSscCharts([first, second]);
            expect(text.match(/#STOPS:;/g)).toHaveLength(1);
            const charts = parseSmCharts(text).map((p) => p.chart);
            expect(charts.map((c) => c.notes[0].time)).toEqual([3100, 2600]);
        });

        it("ignores chart timing in files older than #VERSION 0.70", () => {
            const own = "#BPMS:0.000=240.000;\n#STOPS:;\n";
            const timeWith = (version: string) =>
                parseSmCharts(withSongStop(own, version))[0].chart.notes[0]
                    .time;
            expect(timeWith("#VERSION:0.69;\n")).toBe(3100);
            expect(timeWith("#VERSION:0.7;\n")).toBe(1350);
            expect(timeWith("#VERSION:0.83;\n")).toBe(1350);
            expect(timeWith("")).toBe(1350);

            const old = parseSmCharts(
                withSongStop(own, "#VERSION:0.69;\n"),
            )[0].chart;
            expect(old.smTiming?.splitTiming).toBe(false);
        });

        it("refuses to add a chart with its own timing to an old file", () => {
            const text = withSongStop("", "#VERSION:0.69;\n");
            const { chart } = parseSmCharts(text)[0];
            expect(appendSscDifficulty(text, chart).chartIndex).toBe(1);
            expect(() =>
                appendSscDifficulty(text, setSmSplitTiming(chart, true)),
            ).toThrow(/older than 0\.70/);
        });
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

// A .sm warps with negative BPMs: this one skips beats 4 to 6 too
const WARP_SM = `#TITLE:Warp;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000,4.000=-120.000,5.000=120.000;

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

describe("tags with a missing ;", () => {
    const body = `#NOTES:
     dance-single:
     :
     Hard:
     5:
     0,0,0,0,0:
1000
0000
0000
0000
`;

    it("ends the value at the next tag and only adds the ; on save", () => {
        const sm = `#TITLE:Foo
#ARTIST:Bar;
#CREDIT:Stepper
#MUSIC:song.ogg // the song
  #OFFSET:0.000
#BPMS:0.000=120.000;
${body};
`;
        const chart = parseSmCharts(sm)[0].chart;
        expect(chart.metadata.title).toBe("Foo");
        expect(chart.metadata.artist).toBe("Bar");
        expect(chart.audioFile).toBe("song.ogg");
        expect(peekSmMusicFile(sm)).toBe("song.ogg");

        const saved = writeSm(chart);
        expect(saved).toContain(
            "#TITLE:Foo;\n#ARTIST:Bar;\n#CREDIT:Stepper;\n",
        );
        expect(saved).toContain("#MUSIC:song.ogg; // the song\n");
        expect(saved).toContain("  #OFFSET:0.000;\n#BPMS:0.000=120.000;\n");
        expect(saved).not.toContain("Unknown");
        expect(writeSm(parseSmCharts(saved)[0].chart)).toBe(saved);
    });

    it("reads every chart when a #NOTES block is not closed", () => {
        const sm = `#TITLE:Two;\n#MUSIC:a.ogg;\n#BPMS:0=120;\n${body}//--- next ---\n${body.replace("Hard", "Easy")};\n`;
        const charts = parseSmCharts(sm);
        expect(charts.map((c) => c.difficultySlot)).toEqual(["Hard", "Easy"]);
        expect(charts[0].chart.notes).toHaveLength(1);
    });

    it("keeps a # that does not start a line", () => {
        const sm = `#TITLE:#1 Song #2;\n#MUSIC:a.ogg;\n#BPMS:0=120;\n${body};\n`;
        expect(parseSmCharts(sm)[0].chart.metadata.title).toBe("#1 Song #2");
    });
});

describe("holds that take no time", () => {
    // Hold from beat 4.25 to 4.75, inside the warp from beat 4 to 6
    const holdInWarp = (text: string) =>
        text.replace(
            "1000\n1000\n1000\n1000",
            [
                "0000",
                "2000",
                "0000",
                "3000",
                ...Array.from({ length: 12 }, () => "0000"),
            ].join("\n"),
        );

    it.each([
        ["sm", WARP_SM, writeSm],
        ["ssc", WARP_SSC, writeSsc],
    ] as const)("stay holds, with their rows, when saved (.%s)", (_f, text, write) => {
        const chart = parseSmCharts(holdInWarp(text))[0].chart;
        expect(chart.notes).toEqual([
            {
                id: 1,
                type: "ln",
                lane: 0,
                time: 2000,
                release: 2000,
                warped: true,
                smBeat: 4.25,
                smEndBeat: 4.75,
            },
        ]);
        const report = { movedNotes: 0 };
        const saved = write(chart, undefined, report);
        expect(report.movedNotes).toBe(0);
        expect(saved).toContain("0000\n2000\n0000\n3000\n");
        expect(parseSmCharts(saved)[0].chart.notes).toEqual(chart.notes);
    });

    it("stay without duration when the timing around them changes", () => {
        const chart = parseSmCharts(holdInWarp(WARP_SSC))[0].chart;
        const later = updateSmOffset(chart, -1);
        expect(later.notes[0]).toMatchObject({ time: 3000, release: 3000 });
        // Without the warp the hold has its real length again
        expect(removeSmBeatValue(chart, "warps", 0).notes[0]).toMatchObject({
            time: 2125,
            release: 2375,
        });
    });
});

describe("negative BPMs and stops", () => {
    // One note on beat 8
    const smWith = (timing: string) => `#TITLE:Negative;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
${timing}
#NOTES:
     dance-single:
     :
     Hard:
     5:
     0,0,0,0,0:
0000
0000
0000
0000
,
0000
0000
0000
0000
,
1000
0000
0000
0000
;
`;
    const NEGATIVE_BPM = "#BPMS:0=120,4=-120,5=120;";
    const noteTime = (text: string) =>
        parseSmCharts(text)[0].chart.notes[0].time;

    it("warp in .sm files and stay as they are on save", () => {
        const sm = smWith(NEGATIVE_BPM);
        expect(noteTime(sm)).toBe(3000);
        expect(noteTime(smWith("#BPMS:0=120;\n#STOPS:4=-0.5;"))).toBe(3500);

        const saved = writeSm(parseSmCharts(sm)[0].chart);
        expect(saved).toContain(NEGATIVE_BPM);
        expect(saved).not.toContain("#WARPS");
        expect(noteTime(saved)).toBe(3000);
    });

    it("become real #WARPS in a .ssc", () => {
        const chart = parseSmCharts(smWith(NEGATIVE_BPM))[0].chart;
        const converted = convertSmChartToSsc(chart);
        expect(converted.smTiming?.bpms).toEqual([{ beat: 0, value: 120 }]);
        expect(converted.smTiming?.warps).toEqual([{ beat: 4, value: 2 }]);

        for (const ssc of [
            writeSsc(converted),
            // The song keeps the warp when this chart gets its own timing
            writeSsc(setSmSplitTiming(converted, true)),
            exportSscCharts([chart]),
        ]) {
            const header = ssc.slice(0, ssc.indexOf("#NOTEDATA"));
            expect(header).toContain("#WARPS:4.000000=2.000000;");
            expect(ssc).not.toContain("-120");
            expect(noteTime(ssc)).toBe(3000);
        }
    });

    it("are ignored in .ssc files, whose text is kept", () => {
        const ssc = `#VERSION:0.83;
#TITLE:Negative;
#MUSIC:song.ogg;
#OFFSET:0.000;
${NEGATIVE_BPM}
#STOPS:2=-1;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:5;
#NOTES:
0000
0000
0000
0000
,
1000
0000
0000
0000
;
`;
        const chart = parseSmCharts(ssc)[0].chart;
        expect(chart.notes[0].time).toBe(2000);
        expect(chart.smTiming?.bpms.every((b) => b.value > 0)).toBe(true);
        expect(chart.smTiming?.stops).toEqual([]);
        const saved = writeSsc(chart);
        expect(saved).toContain(NEGATIVE_BPM);
        expect(saved).toContain("#STOPS:2=-1;");
    });
});

describe(".ssc timing tags in a .sm file", () => {
    const tags =
        "#WARPS:1=2;\n#SCROLLS:0=2;\n#SPEEDS:0=2=0=0;\n#FAKES:0=4;\n#COMBOS:0=5;\n";
    const sm = (bpms = "#BPMS:0=120;") => `#TITLE:Ignored;
#ARTIST:Tester;
#CREDIT:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
${bpms}
#DELAYS:2=0.5;
${tags}#NOTES:
     dance-single:
     :
     Hard:
     5:
     0,0,0,0,0:
1000
1000
1000
1000
;
`;
    const times = (text: string) =>
        parseSmCharts(text)[0].chart.notes.map((n) => n.time);

    it("are ignored like in StepMania and keep their text on save", () => {
        const chart = parseSmCharts(sm())[0].chart;
        // #DELAYS does work in .sm files
        expect(chart.notes.map((n) => n.time)).toEqual([0, 500, 1500, 2000]);
        expect(chart.notes.some((n) => n.warped)).toBe(false);
        expect(chart.smTiming).toMatchObject({
            warps: [],
            scrolls: [],
            speeds: [],
            fakes: [],
            combos: [],
        });
        expect(writeSm(chart)).toContain(tags);
    });

    it("do not start to work when the map becomes a .ssc", () => {
        const plain = writeSsc(
            convertSmChartToSsc(parseSmCharts(sm())[0].chart),
        );
        expect(times(plain)).toEqual([0, 500, 1500, 2000]);
        expect(plain).not.toMatch(/#(WARPS|SCROLLS|SPEEDS|FAKES|COMBOS)/);

        // Only the warp of the negative BPM is written
        const negative = sm("#BPMS:0=120,3=-120,3.25=120;");
        const converted = writeSsc(
            convertSmChartToSsc(parseSmCharts(negative)[0].chart),
        );
        expect(converted.match(/#WARPS:[^;]*;/g)).toEqual([
            "#WARPS:3.000000=0.500000;",
        ]);
        expect(times(converted)).toEqual(times(negative));
    });
});

describe("StepMania warps survive a save", () => {
    it("keeps the rows of notes inside a warp in .sm", () => {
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

describe("converted .sm saved into an existing .ssc", () => {
    const converted = (bpm = "120.000", desc = "") =>
        convertSmChartToSsc(
            parseSmCharts(`#TITLE:New Title;
#ARTIST:A;
#CREDIT:C;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=${bpm};
#NOTES:
     dance-single:
     ${desc}:
     Hard:
     7:
     0,0,0,0,0:
0000
0100
0000
0000
;
`)[0].chart,
        );
    const block = (slot: string, row: string, desc = "") =>
        `#NOTEDATA:;\n#STEPSTYPE:dance-single;\n#DESCRIPTION:${desc};\n#DIFFICULTY:${slot};\n#METER:5;\n#NOTES:\n${row}\n0000\n0000\n0000\n;\n`;
    // The default lists StepMania writes in every .ssc
    const defaults =
        "#TIMESIGNATURES:0.000=4=4;\n#TICKCOUNTS:0.000=4;\n#COMBOS:0.000=1;\n#SPEEDS:0.000=1.000=0.000=0;\n#SCROLLS:0.000=1.000;\n";
    const head = (version = "0.83") =>
        `#VERSION:${version};\n#TITLE:Old Title;\n#ARTIST:A;\n#CREDIT:C;\n#MUSIC:song.ogg;\n#OFFSET:0.000;\n#BPMS:0.000=120.000;\n${defaults}#LABELS:0=Intro;\n\n`;

    async function saveInto(
        existing: string,
        merged: ReturnType<typeof mergeChartIntoSsc>,
    ) {
        const fs = new MemoryFs();
        fs.files.set("m/x.ssc", existing);
        const result = await saveMap(
            fs,
            "m/x.ssc",
            "backups/x",
            merged.chart,
            new Date(),
            { text: existing },
            false,
            true,
        );
        expect(result.status).toBe("saved");
        const text = fs.files.get("m/x.ssc")!;
        return { text, charts: parseSmCharts(text) };
    }

    it("updates the matching difficulty and keeps the others", async () => {
        const easy = block("Easy", "1000");
        const expert = block("Challenge", "0001");
        const existing = head() + easy + block("Hard", "0010") + expert;
        const merged = mergeChartIntoSsc(existing, converted());
        expect(merged).toMatchObject({ updated: true, chartIndex: 1 });
        expect(merged.chart.metadata.diffName).toBe("Hard 7");

        const { text, charts } = await saveInto(existing, merged);
        expect(charts.map((c) => c.difficultySlot)).toEqual([
            "Easy",
            "Hard",
            "Challenge",
        ]);
        expect(charts[1].meter).toBe(7);
        expect(charts[1].chart.notes.map((n) => n.lane)).toEqual([1]);
        expect(charts[1].chart.smTiming?.splitTiming).toBe(false);
        // Only the title of the header changed
        expect(text.startsWith(head().replace("Old Title", "New Title"))).toBe(
            true,
        );
        expect(text).toContain(easy);
        expect(text).toContain(expert);
    });

    it("adds a difficulty the file does not have", async () => {
        const existing = head() + block("Hard", "0010", "Other");
        const merged = mergeChartIntoSsc(existing, converted());
        expect(merged).toMatchObject({ updated: false, chartIndex: 1 });
        const { text, charts } = await saveInto(existing, merged);
        expect(charts).toHaveLength(2);
        expect(charts[0].chart.notes.map((n) => n.lane)).toEqual([2]);
        expect(charts[1].chart.notes.map((n) => n.lane)).toEqual([1]);
        expect(text).toContain(block("Hard", "0010", "Other"));
    });

    it("keeps a different timing out of the other difficulties", async () => {
        for (const slot of ["Hard", "Medium"]) {
            const existing = head() + block("Easy", "1000") + block(slot, "0010");
            const merged = mergeChartIntoSsc(existing, converted("240.000"));
            const { text, charts } = await saveInto(existing, merged);
            const own = charts[merged.chartIndex].chart;
            expect(own.smTiming?.splitTiming).toBe(true);
            expect(own.notes.map((n) => n.time)).toEqual([250]);
            expect(charts[0].chart.timingPoints[0].bpm).toBe(120);
            expect(text).toContain("#BPMS:0.000=120.000;");
        }
    });

    it("uses the song timing when it is the only difficulty", async () => {
        const existing = head() + block("Hard", "0010");
        const merged = mergeChartIntoSsc(existing, converted("240.000"));
        const { charts } = await saveInto(existing, merged);
        expect(charts).toHaveLength(1);
        expect(charts[0].chart.smTiming?.splitTiming).toBe(false);
        expect(charts[0].chart.timingPoints[0].bpm).toBe(240);
    });

    it("keeps the edits made while it was being saved", async () => {
        // Its own timing, next to another difficulty: split timing
        const existing = head() + block("Easy", "1000");
        const toSave = converted("240.000");
        const merged = mergeChartIntoSsc(existing, toSave);
        const { text } = await saveInto(existing, merged);
        const committed = {
            ...merged.chart,
            original: { ...merged.chart.original!, rawText: text },
        } as Chart;
        expect(keepEditsOnSsc(committed, toSave, toSave)).toBe(committed);

        const check = (edited: Chart, lanes: number[]) => {
            const kept = keepEditsOnSsc(committed, toSave, edited);
            const charts = parseSmCharts(writeSsc(kept, text));
            expect(charts).toHaveLength(2);
            expect(charts[0].chart.notes.map((n) => n.lane)).toEqual([0]);
            expect(charts[0].chart.timingPoints[0].bpm).toBe(120);
            expect(charts[1].chart.notes.map((n) => n.lane)).toEqual(lanes);
            return charts[1].chart;
        };
        const placed = addNote(toSave, 3, 500, 500);
        check(placed, [1, 3]);
        // Timing edited meanwhile stays out of the other difficulty too
        const faster = updateSmBeatValue(placed, "bpms", 0, { value: 200 });
        expect(check(faster, [1, 3]).timingPoints[0].bpm).toBe(200);
        // Undone to before the conversion
        const before = parseSmCharts(
            "#TITLE:New Title;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=240;\n" +
                "#NOTES:\n dance-single:\n:\n Hard:\n 7:\n0:\n1000\n0000\n0000\n0000\n;\n",
        )[0].chart;
        check(before, [0]);
    });

    it("refuses what it cannot write safely", () => {
        const old = head("0.69") + block("Easy", "1000");
        expect(() => mergeChartIntoSsc(old, converted("240.000"))).toThrow(
            /older than 0\.70/,
        );
        expect(mergeChartIntoSsc(old, converted()).updated).toBe(false);

        const twice = head() + block("Hard", "1000") + block("Hard", "0010");
        expect(() => mergeChartIntoSsc(twice, converted())).toThrow(
            /cannot tell which one/,
        );
    });
});
