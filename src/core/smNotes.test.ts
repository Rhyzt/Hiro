import { describe, expect, it } from "vitest";
import { runChartChecks } from "./checks";
import {
    addNote,
    addRiceGrid,
    canMoveNotes,
    copyNotes,
    mirrorNotes,
    moveNotes,
    moveNotesFrom,
    noteAtTime,
    nudgeNotesBySnap,
    pasteNotes,
    removeNotes,
    resizeNote,
} from "./edit";
import { shiftChartTiming } from "./exportChart";
import { parseSmCharts, writeSm, writeSsc } from "./formats/sm";
import { isHoldNote, type Chart, type Note } from "./model";
import {
    convertToFullLn,
    convertToRice,
    rotateNotes,
    shortenLns,
    swapLanes,
} from "./patterns";
import { remapChartBpm, resnapChartNotes, shiftChartOffset } from "./resnap";
import { chartGridPoints } from "./smGrid";
import {
    smSnapSpot,
    smSnapSpotsInRange,
    smStepSpot,
    smWarpClock,
    type SmSpot,
} from "./smNotes";
import {
    buildSmWarpTrack,
    createSmScrollFrame,
    smBeatToY,
    smTimeToY,
    smTrackNoteAxis,
    smYToBeat,
    smYToTime,
} from "./smScroll";
import { getCachedSmBeatClock, isChartNoteUnjudgeable } from "./smTiming";
import { updateSmOffset } from "./smTimingEdit";

const EMPTY = "0000\n0000\n0000\n0000";

// 120 BPM and a warp from beat 4 to 8, unless changed
function chartWith(
    measures: string[],
    tags: string = "#BPMS:0=120;\n#WARPS:4=4;",
): Chart {
    return parseSmCharts(`#TITLE:Warp Notes;
#MUSIC:song.ogg;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:1;
#OFFSET:0;
${tags}
#NOTES:
${measures.join("\n,\n")}
;
`)[0].chart;
}

// Lane and beats of every note once saved and read again
function saved(chart: Chart): string[] {
    const report = { movedNotes: 0 };
    const text = writeSsc(chart, undefined, report);
    expect(report.movedNotes).toBe(0);
    return parseSmCharts(text)[0]
        .chart.notes.map((n) => ({
            lane: n.lane,
            from: n.smBeat!,
            to: isHoldNote(n) ? n.smEndBeat! : n.smBeat!,
        }))
        .sort((a, b) => a.from - b.from || a.lane - b.lane)
        .map((n) => `${n.lane}@${n.from}${n.to > n.from ? `-${n.to}` : ""}`);
}

const idAt = (chart: Chart, beat: number, lane?: number): number =>
    chart.notes.find(
        (n) => n.smBeat === beat && (lane === undefined || n.lane === lane),
    )!.id;

// Beats 4, 5, 6 and 7 are inside the warp
const FILLED = [EMPTY, "1000\n0100\n0010\n1000", "1000\n0100\n0000\n0000"];
const FILLED_ROWS = ["0@4", "1@5", "2@6", "0@7", "0@8", "1@9"];

describe("notes on the rows of a warp", () => {
    it("adds taps and holds by beat, several to a lane", () => {
        let chart = chartWith([EMPTY, EMPTY, EMPTY]);
        for (const beat of [4, 6, 6.5]) {
            chart = addNote(chart, 0, 2000, 2000, undefined, undefined, { beat });
        }
        chart = addNote(chart, 1, 2000, 2000, undefined, "ln", {
            beat: 4.25,
            endBeat: 4.75,
        });
        // Starts before the warp and ends in it, and the other way round
        chart = addNote(chart, 2, 1500, 2000, undefined, "ln", {
            beat: 3,
            endBeat: 5,
        });
        chart = addNote(chart, 3, 2000, 2500, undefined, "roll", {
            beat: 7,
            endBeat: 9,
        });
        // The end of the warp, by time alone
        chart = addNote(chart, 0, 2000, 2000);
        expect(saved(chart)).toEqual([
            "2@3-5",
            "0@4",
            "1@4.25-4.75",
            "0@6",
            "0@6.5",
            "3@7-9",
            "0@8",
        ]);
        expect(
            chart.notes.filter((n) => isChartNoteUnjudgeable(chart, n)),
        ).toHaveLength(5);

        // The same rows again, or inside a hold, are taken
        const again = [
            addNote(chart, 0, 2000, 2000, undefined, undefined, { beat: 6 }),
            addNote(chart, 1, 2000, 2000, undefined, undefined, { beat: 4.5 }),
            addNote(chart, 0, 2000, 2000),
        ];
        for (const same of again) expect(same).toBe(chart);
    });

    it("fills a warp with Ctrl+drag", () => {
        const chart = chartWith([EMPTY, EMPTY, EMPTY]);
        const clock = smWarpClock(chart.smTiming)!;
        const spots = smSnapSpotsInRange(
            clock,
            chartGridPoints(chart),
            1,
            { time: 1000 },
            { time: 2500 },
        );
        expect(spots.map((s) => s.beat ?? clock.msToBeat(s.time))).toEqual([
            2, 3, 4, 5, 6, 7, 8, 9,
        ]);
        const filled = addRiceGrid(
            chart,
            [0],
            spots.map((s) => s.time),
            undefined,
            "rice",
            spots.map((s) => s.beat),
        );
        expect(saved(filled)).toEqual(
            [2, 3, 4, 5, 6, 7, 8, 9].map((b) => `0@${b}`),
        );
    });

    it("keeps the beat of a note stretched from inside a warp", () => {
        const chart = chartWith(FILLED);
        const id = idAt(chart, 6);
        const after = (time: number, beat?: number) =>
            saved(resizeNote(chart, id, time, undefined, "ln", beat)).find((r) =>
                r.startsWith("2@"),
            );
        expect(after(3000, 10)).toBe("2@6-10");
        expect(after(3000)).toBe("2@6-10");
        expect(after(2000, 7)).toBe("2@6-7");
        expect(after(2000, 8)).toBe("2@6-8");
        // Back to a tap, still on its row
        const hold = resizeNote(chart, id, 2000, undefined, "ln", 7);
        expect(saved(resizeNote(hold, id, 2000, undefined, "ln", 6))).toEqual(
            FILLED_ROWS,
        );
    });

    it("moves notes inside, out of and into a warp", () => {
        const chart = chartWith(FILLED);
        const one = new Set([idAt(chart, 5)]);
        // Inside: no time passes
        const inside = moveNotes(chart, one, 0, 0, undefined, 1);
        expect(saved(inside)).toContain("1@6");
        // Out of it: judged again
        const out = moveNotes(chart, one, 2, 1000, undefined, 5);
        expect(saved(out)).toContain("3@10");
        const moved = out.notes.find((n) => one.has(n.id))!;
        expect(moved.time).toBe(3000);
        expect(isChartNoteUnjudgeable(out, moved)).toBe(false);
        // Also when it is moved by time alone
        const byTime = moveNotes(chart, one, 2, 1000);
        const timed = byTime.notes.find((n) => one.has(n.id))!;
        expect(timed.warped).toBeUndefined();
        expect(timed.smBeat).toBeUndefined();
        expect(saved(byTime)).toContain("3@10");
        // And back in
        const back = moveNotes(out, one, -2, -1000, undefined, -5);
        expect(saved(back)).toEqual(FILLED_ROWS);
    });

    it("moves the whole group by beats when part of it reaches a warp", () => {
        const chart = chartWith([
            "1000\n0100\n0010\n0001",
            EMPTY,
            "0000\n0000\n0000\n0000",
        ]);
        const ids = new Set(chart.notes.map((n) => n.id));
        const moved = moveNotes(chart, ids, 0, 1000, undefined, 2);
        expect(saved(moved)).toEqual(["0@2", "1@3", "2@4", "3@5"]);
        // Clear of the warp, times decide as always
        const clear = moveNotes(chart, ids, 0, 2000 + 0, undefined, 8);
        expect(saved(clear)).toEqual(["0@8", "1@9", "2@10", "3@11"]);
    });

    it("changes lanes next to notes that only share the time", () => {
        const chart = chartWith(FILLED);
        // Beat 5 to the lane of beat 6, and beat 4 to the lane of beat 5
        expect(saved(moveNotes(chart, new Set([idAt(chart, 5)]), 1, 0))).toContain(
            "2@5",
        );
        expect(
            canMoveNotes(chart, new Set([idAt(chart, 4)]), 1, 0),
        ).toBe(true);
        expect(
            saved(rotateNotes(chart, new Set([idAt(chart, 5)]), 1)),
        ).toContain("2@5");
        expect(
            saved(swapLanes(chart, new Set([idAt(chart, 5)]), 1, 2)),
        ).toContain("2@5");
        expect(
            saved(mirrorNotes(chart, new Set([idAt(chart, 6)]))),
        ).toContain("1@6");
        // Not onto the same row
        const both = addNote(chart, 1, 2000, 2000, undefined, undefined, {
            beat: 4,
        });
        expect(canMoveNotes(both, new Set([idAt(chart, 4)]), 1, 0)).toBe(false);
    });

    it("rebases a drag onto the rows the notes had when it started", () => {
        const chart = chartWith(FILLED);
        const origin = chart.notes.find((n) => n.smBeat === 5)!;
        // Another mapper moved it one row meanwhile
        const meanwhile = moveNotes(chart, new Set([origin.id]), 0, 0, undefined, 1);
        const landed = moveNotesFrom(
            meanwhile,
            [origin],
            0,
            0,
            undefined,
            -0.5,
        );
        expect(saved(landed)).toContain("1@4.5");
    });

    it("nudges through a warp line by line, both ways", () => {
        let chart = chartWith([
            "0000\n0000\n0000\n1000",
            EMPTY,
            "0000\n0000\n0000\n0000",
        ]);
        const id = chart.notes[0].id;
        const seen: string[] = [];
        for (let i = 0; i < 7; i++) {
            chart = nudgeNotesBySnap(chart, new Set([id]), 1, 1);
            seen.push(saved(chart)[0]);
        }
        expect(seen).toEqual(["0@4", "0@5", "0@6", "0@7", "0@8", "0@9", "0@10"]);
        const back: string[] = [];
        for (let i = 0; i < 7; i++) {
            chart = nudgeNotesBySnap(chart, new Set([id]), 1, -1);
            back.push(saved(chart)[0]);
        }
        expect(back).toEqual(["0@9", "0@8", "0@7", "0@6", "0@5", "0@4", "0@3"]);
    });

    it("nudges past the stop or delay of the first note's row", () => {
        for (const tag of ["#STOPS", "#DELAYS"]) {
            const chart = chartWith(
                [
                    "0000\n0000\n1000\n0000",
                    "0000\n1000\n1000\n0000",
                    "0000\n1000\n0000\n0000",
                ],
                `#BPMS:0=120;\n${tag}:2=0.5;\n#WARPS:4=4;`,
            );
            const all = new Set(chart.notes.map((n) => n.id));
            for (const divisor of [1, 4]) {
                for (const dir of [1, -1] as const) {
                    expect(
                        saved(nudgeNotesBySnap(chart, all, divisor, dir)),
                    ).toEqual(
                        [2, 5, 6, 9].map((b) => `0@${b + dir / divisor}`),
                    );
                }
            }
            // Dragged within the pause: the same rows
            expect(moveNotes(chart, all, 0, 125, undefined, 0)).toBe(chart);
        }
    });

    it("keeps the rows of LNs converted, shortened or filled on a warp", () => {
        const chart = chartWith(FILLED);
        const all = new Set(chart.notes.map((n) => n.id));
        const full = convertToFullLn(chart, all, 4);
        expect(saved(full)).toEqual([
            "0@4-6.75",
            "1@5-8.75",
            "2@6",
            "0@7-7.75",
            "0@8",
            "1@9",
        ]);
        expect(saved(shortenLns(full, all, 1))).toEqual([
            "0@4-5.75",
            "1@5-7.75",
            "2@6",
            "0@7",
            "0@8",
            "1@9",
        ]);
        expect(saved(convertToRice(full, all))).toEqual(FILLED_ROWS);
    });

    it("keeps every row when the whole chart is shifted in ms", () => {
        const chart = chartWith(FILLED);
        const shift = (c: Chart, deltaMs: number, updateTiming: boolean) =>
            shiftChartOffset(c, { scope: "full", deltaMs, updateTiming });
        for (const ms of [20, -20, 7]) {
            const res = shift(chart, ms, true);
            expect(res.skippedCollision).toBe(0);
            expect(saved(res.chart)).toEqual(FILLED_ROWS);
        }
        // Without the timing they leave the warp, and are judged again
        const two = chartWith([
            EMPTY,
            "0000\n0100\n0000\n0000",
            "1000\n0000\n0000\n0000",
        ]);
        const moved = shift(two, 500, false).chart;
        expect(saved(moved)).toEqual(["0@9", "1@9"]);
        expect(
            moved.notes.some((n) => isChartNoteUnjudgeable(moved, n)),
        ).toBe(false);
    });

    it("judges the notes a BPM remap takes out of a warp or into one", () => {
        const options = {
            scope: "full",
            anchorMs: 0,
            sourceBpm: 120,
            targetBpm: 150,
            offsetDeltaMs: 0,
            quantizeSourceDivisor: null,
        } as const;
        const warped = (c: Chart) =>
            c.notes.map((n) => isChartNoteUnjudgeable(c, n));
        const reread = (c: Chart) => parseSmCharts(writeSsc(c))[0].chart;

        const chart = chartWith([
            EMPTY,
            "0000\n0100\n0000\n0000",
            "0000\n0010\n0000\n0000",
        ]);
        const out = remapChartBpm(chart, { ...options, updateTiming: false });
        expect(out.chart.notes.map((n) => n.time)).toEqual([1600, 2000]);
        expect(warped(out.chart)).toEqual([false, false]);
        expect(warped(reread(out.chart))).toEqual([false, false]);

        // Beats 3.75 and 7.75, rounded onto the start and the end of the warp
        const last = "0000\n".repeat(15);
        const edges = chartWith([`${last}1000`, `${last}0100`, EMPTY]);
        expect(warped(edges)).toEqual([false, true]);
        const rounded = remapChartBpm(edges, {
            ...options,
            quantizeSourceDivisor: 1,
            updateTiming: true,
        }).chart;
        expect(saved(rounded)).toEqual(["0@4", "1@8"]);
        expect(warped(rounded)).toEqual([true, false]);
    });

    it("leaves the notes on a warp where they are when re-snapping", () => {
        // The warp starts off the 1/1 lines
        const chart = chartWith(
            [EMPTY, "0000\n2000\n0100\n0000", "3000\n0000\n0000\n0000"],
            "#BPMS:0=120;\n#WARPS:4.25=4;",
        );
        const resnap = (c: Chart) =>
            resnapChartNotes(c, {
                scope: "full",
                divisors: [1],
                maxToleranceMs: 0,
                snapHoldTails: true,
            });
        expect(resnap(chart)).toMatchObject({ movedNotes: 0, changed: false });

        // Onto the time of a warp by snapping: right after it, as it is saved
        const near = chartWith([
            `${"0000\n".repeat(15)}1000`,
            "0000\n0100\n0000\n0000",
            EMPTY,
        ]);
        const { chart: snapped } = resnap(near);
        expect(snapped.notes.map((n) => n.smBeat)).toEqual([8, 5]);
        expect(saved(snapped)).toEqual(["1@5", "0@8"]);
    });

    it("keeps every row when it is exported with an offset", () => {
        const chart = chartWith([
            EMPTY,
            "2000\n3100\n0010\n0000",
            "1000\n0100\n0000\n0000",
        ]);
        const rows = saved(chart);
        for (const ms of [-13, 7, 7.3, 500]) {
            expect(saved(shiftChartTiming(chart, ms))).toEqual(rows);
        }
        // With a positive #OFFSET the first notes are before 0 ms
        const early = updateSmOffset(
            chartWith(["1000\n0100\n0010\n0001"]),
            0.75,
        );
        for (const ms of [100, -100]) {
            expect(saved(shiftChartTiming(early, ms))).toEqual([
                "0@0",
                "1@1",
                "2@2",
                "3@3",
            ]);
        }
    });

    it("copies a warp's notes with their rows, in and out of warps", () => {
        const chart = chartWith([...FILLED, EMPTY, EMPTY, EMPTY]);
        const ids = new Set([4, 5, 6, 7].map((b) => idAt(chart, b)));
        const clip = copyNotes(chart.notes, ids, chart.smTiming);
        // Beat 12 is at 4000 ms: they spread over 4 beats there
        const spread = pasteNotes(chart, clip, 4000);
        expect(spread.pastedIds).toHaveLength(4);
        expect(saved(spread.chart)).toEqual([
            ...FILLED_ROWS,
            "0@12",
            "1@13",
            "2@14",
            "0@15",
        ]);
        // Notes from elsewhere, pasted right before the warp, go into it
        const plain = copyNotes(
            spread.chart.notes,
            new Set(spread.pastedIds),
            chart.smTiming,
        );
        const bare = removeNotes(chart, new Set(chart.notes.map((n) => n.id)));
        expect(saved(pasteNotes(bare, plain, 1500).chart)).toEqual([
            "0@3",
            "1@4",
            "2@5",
            "0@6",
        ]);
        // Without a warp in the way, by time as always
        expect(saved(pasteNotes(bare, plain, 3000).chart)).toEqual([
            "0@10",
            "1@11",
            "2@12",
            "0@13",
        ]);
        // Another format has no beats: by time
        const osu: Chart = { ...bare, original: undefined, smTiming: undefined };
        const inOsu = pasteNotes(osu, plain, 1500).chart.notes;
        expect(inOsu.map((n) => n.time)).toEqual([1500, 2000, 2500, 3000]);
        expect(inOsu.every((n) => n.smBeat === undefined)).toBe(true);
    });

    it("finds the note on the receptors when the song is at a warp", () => {
        const chart = chartWith(FILLED);
        expect(noteAtTime(chart, 0, 2000)?.smBeat).toBe(8);
        expect(noteAtTime(chart, 1, 2000)).toBeUndefined();
        expect(noteAtTime(chart, 1, 2500)?.smBeat).toBe(9);
    });

    it("does not report notes of different rows as overlapping", () => {
        const overlaps = (chart: Chart) =>
            runChartChecks(chart).filter((i) => i.id.startsWith("overlap"));
        const chart = chartWith(FILLED);
        expect(overlaps(chart)).toEqual([]);
        const twice: Note = { id: 99, type: "rice", lane: 0, time: 2000, smBeat: 7 };
        expect(
            overlaps({ ...chart, notes: [...chart.notes, twice] }),
        ).toHaveLength(1);
    });

    it("saves the rows of a warp whose time is not a whole ms", () => {
        for (const bpm of [170, 175, 190]) {
            const tags = `#BPMS:0=${bpm};\n#WARPS:5=3;`;
            let chart = chartWith([EMPTY, EMPTY, EMPTY], tags);
            const clock = smWarpClock(chart.smTiming)!;
            const at = (beat: number): SmSpot =>
                smSnapSpot(
                    clock,
                    chartGridPoints(chart),
                    1,
                    clock.beatToMs(beat),
                    beat,
                );
            for (const beat of [8, 7, 5, 6, 9, 4]) {
                const { time, beat: row } = at(beat);
                chart = addNote(chart, 0, time, time, undefined, undefined, {
                    beat: row,
                });
            }
            // Read again, the times are whole: the rows stay the same
            const reread = parseSmCharts(writeSsc(chart))[0].chart;
            const rows = [4, 5, 6, 7, 8, 9].map((b) => `0@${b}`);
            expect(saved(chart)).toEqual(rows);
            expect(saved(reread)).toEqual(rows);
        }
    });

    it("works with the warps of negative BPMs in a .sm", () => {
        // -120 from beat 4 to 5: a warp of two beats
        const chart = parseSmCharts(`#TITLE:Old Warp;
#MUSIC:song.ogg;
#OFFSET:0;
#BPMS:0=120,4=-120,5=120;
#NOTES:
     dance-single:
     :
     Hard:
     1:
     0:
${EMPTY}
,
${EMPTY}
;
`)[0].chart;
        const placed = addNote(chart, 0, 2000, 2000, undefined, undefined, {
            beat: 5,
        });
        const [note] = parseSmCharts(writeSm(placed))[0].chart.notes;
        expect(note).toMatchObject({ smBeat: 5, warped: true, time: 2000 });
    });
});

describe("groups around a stop or delay", () => {
    // Notes on beats 4, 5 and 6
    const ROWS = [EMPTY, "1000\n0100\n0010\n0000", EMPTY];
    const stopped = (tags: string) => chartWith(ROWS, `#BPMS:0=120;\n${tags}`);
    const all = (chart: Chart) => new Set(chart.notes.map((n) => n.id));

    // What the field asks for when the first note is dragged onto a beat
    const drag = (chart: Chart, ids: ReadonlySet<number>, beat: number) => {
        const clock = getCachedSmBeatClock(chart.smTiming!);
        const anchor = chart.notes.find((n) => ids.has(n.id))!;
        return moveNotes(
            chart,
            ids,
            0,
            clock.beatToMs(beat) - anchor.time,
            undefined,
            beat - anchor.smBeat!,
        );
    };

    it("nudges them by the same beats", () => {
        for (const tags of [
            "#STOPS:4=0.3;",
            "#STOPS:5=0.3;",
            "#DELAYS:4=0.3;",
            "#DELAYS:5=0.3;",
            "#STOPS:4.5=0.3;\n#DELAYS:5.25=0.4;",
        ]) {
            const chart = stopped(tags);
            for (const divisor of [1, 2, 4]) {
                for (const dir of [1, -1] as const) {
                    const d = dir / divisor;
                    const moved = nudgeNotesBySnap(
                        chart,
                        all(chart),
                        divisor,
                        dir,
                    );
                    expect(saved(moved), `${tags} by ${d}`).toEqual([
                        `0@${4 + d}`,
                        `1@${5 + d}`,
                        `2@${6 + d}`,
                    ]);
                    // And back where they were
                    expect(
                        saved(
                            nudgeNotesBySnap(
                                moved,
                                all(moved),
                                divisor,
                                dir === 1 ? -1 : 1,
                            ),
                        ),
                    ).toEqual(["0@4", "1@5", "2@6"]);
                }
            }
        }
    });

    it("keeps the phase of a group that is off the snap", () => {
        // Triplets nudged by 1/4
        const rows = Array.from({ length: 12 }, (_, i) =>
            [1, 2, 4].includes(i) ? "1000" : "0000",
        ).join("\n");
        const chart = chartWith([rows, EMPTY], "#BPMS:0=120;\n#STOPS:1=0.3;");
        expect(saved(chart)).toHaveLength(3);
        const beats = (c: Chart) =>
            parseSmCharts(writeSsc(c))[0].chart.notes.map((n) =>
                Math.round(n.smBeat! * 48),
            );
        expect(beats(chart)).toEqual([16, 32, 64]);
        const moved = nudgeNotesBySnap(chart, all(chart), 4, 1);
        expect(beats(moved)).toEqual([28, 44, 76]);
        expect(beats(nudgeNotesBySnap(moved, all(moved), 4, -1))).toEqual([
            16, 32, 64,
        ]);
    });

    it("drags them by the same beats", () => {
        for (const tags of ["#STOPS:5.5=0.3;", "#DELAYS:6=0.3;"]) {
            const chart = stopped(tags);
            for (const beat of [5, 5.5, 2, 9]) {
                const moved = drag(chart, all(chart), beat);
                expect(saved(moved)).toEqual(
                    [0, 1, 2].map((i) => `${i}@${beat + i}`),
                );
                const ids = new Set(chart.notes.map((n) => n.id));
                expect(saved(drag(moved, ids, 4))).toEqual([
                    "0@4",
                    "1@5",
                    "2@6",
                ]);
            }
        }
        // Onto a stop from the beats before it, with a hold
        const chart = chartWith(
            ["2000\n0100\n3000\n0000", EMPTY, EMPTY],
            "#BPMS:0=120;\n#STOPS:6=0.75;",
        );
        expect(saved(drag(chart, all(chart), 5))).toEqual(["0@5-7", "1@6"]);
        expect(saved(drag(chart, all(chart), 8))).toEqual(["0@8-10", "1@9"]);
    });

    it("rebases a drag over a stop in a collab session", () => {
        const chart = stopped("#STOPS:5=0.3;");
        const origins = chart.notes;
        // Another mapper moved one of them meanwhile
        const meanwhile = moveNotes(
            chart,
            new Set([idAt(chart, 6)]),
            0,
            500,
            undefined,
            1,
        );
        expect(saved(meanwhile)).toEqual(["0@4", "1@5", "2@7"]);
        const landed = moveNotesFrom(
            meanwhile,
            origins,
            1,
            800,
            undefined,
            1,
        );
        expect(saved(landed)).toEqual(["1@5", "2@6", "3@7"]);
    });

    it("pastes them on the same beats", () => {
        for (const tags of ["#STOPS:9=0.3;", "#DELAYS:9=0.3;", "#STOPS:8.5=1;"]) {
            const chart = stopped(tags);
            const clip = copyNotes(chart.notes, all(chart), chart.smTiming);
            const at = (beat: number) =>
                getCachedSmBeatClock(chart.smTiming!).beatToMs(beat);
            for (const beat of [7, 8]) {
                expect(
                    saved(pasteNotes(chart, clip, at(beat)).chart),
                    `${tags} at ${beat}`,
                ).toEqual([
                    "0@4",
                    "1@5",
                    "2@6",
                    `0@${beat}`,
                    `1@${beat + 1}`,
                    `2@${beat + 2}`,
                ]);
            }
        }
        // Copied from around a stop to a place without one
        const chart = stopped("#STOPS:5=0.3;");
        const clip = copyNotes(chart.notes, all(chart), chart.smTiming);
        const ms = getCachedSmBeatClock(chart.smTiming!).beatToMs(8);
        expect(saved(pasteNotes(chart, clip, ms).chart).slice(3)).toEqual([
            "0@8",
            "1@9",
            "2@10",
        ]);
        // And by ms where none is in the way
        const far = stopped("#STOPS:3=0.3;");
        const plain = copyNotes(far.notes, all(far), far.smTiming);
        const pasted = pasteNotes(far, plain, 5000).chart.notes.slice(3);
        expect(pasted.map((n) => n.time)).toEqual([5000, 5500, 6000]);
        expect(pasted.every((n) => n.smBeat === undefined)).toBe(true);
    });

    it("moves by ms away from them", () => {
        const chart = stopped("#STOPS:9=0.3;");
        const moved = moveNotes(chart, all(chart), 0, 125, undefined, 0.25);
        expect(moved.notes.map((n) => n.time)).toEqual([2125, 2625, 3125]);
        expect(moved.notes.every((n) => n.smBeat === undefined)).toBe(true);
    });
});

const beatOfSpot = (
    clock: NonNullable<ReturnType<typeof smWarpClock>>,
    spot: SmSpot,
) => spot.beat ?? clock.msToBeat(spot.time);

describe("snapping on and around warps", () => {
    const chart = chartWith([EMPTY], "#BPMS:0=120;\n#WARPS:4.25=2.5;");
    const clock = smWarpClock(chart.smTiming)!;
    const beatOf = (s: SmSpot) => beatOfSpot(clock, s);
    const snap = (beat: number, divisor: number) =>
        beatOf(
            smSnapSpot(
                clock,
                chartGridPoints(chart),
                divisor,
                clock.beatToMs(beat),
                beat,
            ),
        );

    it("uses the warp's own lines, first row and last row", () => {
        expect(snap(5.1, 1)).toBe(5);
        expect(snap(5.6, 1)).toBe(6);
        expect(snap(5.6, 2)).toBe(5.5);
        // Beat 4.25 is the start, 6.75 the end: no line of 1/1 there
        expect(snap(4.3, 1)).toBe(4.25);
        expect(snap(6.6, 1)).toBe(6.75);
        expect(snap(3.9, 1)).toBe(4);
        expect(snap(4.2, 4)).toBe(4.25);
        // StepMania rows only
        expect(snap(4.6, 7) * 48).toBeCloseTo(Math.round(snap(4.6, 7) * 48), 9);
    });

    it("never crosses a warp by snapping from outside", () => {
        expect(snap(4.1, 1)).toBe(4);
        expect(snap(4.24, 1)).toBe(4.25);
        expect(snap(4.24, 2)).toBe(4.25);
        expect(snap(6.85, 1)).toBeCloseTo(6.75, 6);
        // Beat 7 is a line although the warp ends off the beat
        expect(snap(6.9, 1)).toBeCloseTo(7, 6);
        expect(snap(6.76, 2)).toBeCloseTo(6.75, 6);
    });

    it("takes the nearest of two warps", () => {
        const two = chartWith([EMPTY], "#BPMS:0=120;\n#WARPS:8.25=4,14=2;");
        const c = smWarpClock(two.smTiming)!;
        const near = (beat: number) =>
            beatOfSpot(
                c,
                smSnapSpot(c, chartGridPoints(two), 1, c.beatToMs(beat), beat),
            );
        expect(near(12.3)).toBeCloseTo(12.25, 6);
        expect(near(12.9)).toBeCloseTo(13, 6);
        expect(near(13.8)).toBeCloseTo(14, 6);
    });

    it("stops on the row of a stop in the middle of a warp", () => {
        const paused = chartWith(
            [EMPTY],
            "#BPMS:0=120;\n#WARPS:4=4;\n#STOPS:5.5=0.5;",
        );
        const c = smWarpClock(paused.smTiming)!;
        const steps: number[] = [];
        let beat = 3;
        for (let i = 0; i < 7; i++) {
            const spot = smStepSpot(c, chartGridPoints(paused), 1, beat, 1);
            beat = spot.beat ?? c.msToBeat(spot.time);
            steps.push(beat);
        }
        expect(steps).toEqual([4, 5, 5.5, 6, 7, 8, 9]);
        const placed = addNote(paused, 0, 2000, 2000, undefined, undefined, {
            beat: 5.5,
        });
        expect(isChartNoteUnjudgeable(placed, placed.notes[0])).toBe(false);
    });

    it("handles warps one after another", () => {
        const two = chartWith([EMPTY], "#BPMS:0=120;\n#WARPS:4=2,6=1;");
        const c = smWarpClock(two.smTiming)!;
        const spots = smSnapSpotsInRange(
            c,
            chartGridPoints(two),
            1,
            { time: 2000, beat: 4 },
            { time: 2500 },
        );
        expect(spots.map((s) => s.beat ?? c.msToBeat(s.time))).toEqual([
            4, 5, 6, 7, 8,
        ]);
    });
});

describe("warps with the preview off", () => {
    it("spaces everything by time and opens the warps", () => {
        const chart = chartWith(
            FILLED,
            "#BPMS:0=120,9=240;\n#STOPS:2=0.5;\n#WARPS:4=4;\n#SPEEDS:0=2=0=0;\n#SCROLLS:0=3;",
        );
        const track = buildSmWarpTrack(chart.smTiming!, 10_000)!;
        const at = (nowMs: number) => createSmScrollFrame(track, nowMs);
        const y = (nowMs: number, beat: number) =>
            Math.round(-smBeatToY(at(nowMs), beat, 1, 0)) + 0;
        // Beats 0..4, with the 500 ms of the stop after beat 2
        expect([0, 1, 2, 3, 4].map((b) => y(0, b))).toEqual([
            0, 500, 1000, 2000, 2500,
        ]);
        // The warp takes 4 beats of room, then time goes on (no scroll changes)
        expect([5, 8, 9, 11].map((b) => y(0, b))).toEqual([
            3000, 4500, 5000, 5500,
        ]);
        // The field moves during the stop, and jumps at the warp
        expect(y(1250, 2)).toBe(-250);
        expect(y(2499, 8)).toBe(2001);
        expect(y(2500, 8)).toBe(0);

        // Drawn where it is clicked
        const frame = at(0);
        const click = (px: number) => ({
            beat: smYToBeat(frame, -px, 1, 0),
            time: smYToTime(frame, -px, 1, 0),
        });
        expect(click(1250)).toEqual({ beat: 2, time: 1250 });
        expect(click(3500)).toEqual({ beat: 6, time: 2500 });
        expect(click(5250).time).toBeCloseTo(3250, 6);
        expect(-smTimeToY(frame, 1250, 1, 0)).toBeCloseTo(1250, 6);
        expect(chart.notes.map((n) => smTrackNoteAxis(track, n).head)).toEqual(
            chart.notes.map((n) => -smBeatToY(frame, n.smBeat!, 1, 0)),
        );
    });

    it("is only for charts with warps", () => {
        const plain = chartWith([EMPTY], "#BPMS:0=120;\n#STOPS:2=0.5;");
        expect(buildSmWarpTrack(plain.smTiming!, 10_000)).toBeUndefined();
        expect(smWarpClock(plain.smTiming)).toBeNull();
    });
});
