import { describe, expect, it } from "vitest";
import { smBeatPositionOf } from "./beatPosition";
import { runChartChecks } from "./checks";
import { parseSmCharts } from "./formats/sm";
import { detailedGridLines, gridLines, snapTimesInRange } from "./grid";
import type { Chart, SmBeatValue, SmTimingData, TimingPoint } from "./model";
import { resnapChartNotes } from "./resnap";
import { chartGridPoints } from "./smGrid";
import { beatToRow, buildSmBeatClock, getCachedSmBeatClock } from "./smTiming";
import { snapTime, stepPlaybackBeats, stepSnap } from "./timing";

function timingOf(patch: Partial<SmTimingData>): SmTimingData {
    return {
        offsetSec: 0,
        bpms: [{ beat: 0, value: 120 }],
        stops: [],
        delays: [],
        warps: [],
        scrolls: [],
        speeds: [],
        fakes: [],
        tickcounts: [],
        combos: [],
        timeSignatures: [],
        ...patch,
    };
}

function gridOf(patch: Partial<SmTimingData>) {
    const smTiming = timingOf(patch);
    const { timingPoints } = getCachedSmBeatClock(smTiming);
    return chartGridPoints({ timingPoints, smTiming });
}

function linesOf(
    patch: Partial<SmTimingData>,
    from: number,
    to: number,
    divisor: number = 1,
): number[] {
    return gridLines(gridOf(patch), from, to, divisor).map(
        (l) => Math.round(l.time * 100) / 100,
    );
}

// Small deterministic generator so the test is repeatable
function rng(seed: number): () => number {
    let s = seed;
    return () => {
        s = (s * 1664525 + 1013904223) % 4294967296;
        return s / 4294967296;
    };
}

const BEATS = 24;

// Events on any 1/48 row, with their beats rounded as the files have them
function randomTiming(rand: () => number): SmTimingData {
    const beat = (from: number) => {
        const row = Math.floor(from * 48 + rand() * (BEATS - from) * 48);
        const step = [1, 3, 12, 16, 48][Math.floor(rand() * 5)];
        const at = Math.max(from * 48, Math.round(row / step) * step);
        return Math.round((at / 48) * 1e4) / 1e4;
    };
    const list = (max: number, from: number, value: () => number) => {
        const byBeat = new Map<number, SmBeatValue>();
        for (let i = Math.floor(rand() * (max + 1)); i > 0; i--) {
            const at = beat(from);
            byBeat.set(at, { beat: at, value: value() });
        }
        return [...byBeat.values()].sort((a, b) => a.beat - b.beat);
    };
    return timingOf({
        offsetSec: Math.round((rand() - 0.5) * 2000) / 1000,
        bpms: [
            { beat: 0, value: 60 + Math.floor(rand() * 200) },
            ...list(4, 1, () => 60 + Math.round(rand() * 300000) / 1000),
        ],
        stops: list(3, 0, () => 0.05 + rand()),
        delays: list(3, 0, () => 0.05 + rand()),
        warps: list(2, 1, () => (1 + Math.floor(rand() * 96)) / 48),
    });
}

interface ExpectedLine {
    time: number;
    beat: number;
}

// Every beat of the divisor, except the ones a warp skips
function expectedLines(timing: SmTimingData, divisor: number): ExpectedLine[] {
    const clock = getCachedSmBeatClock(timing);
    const byTime: ExpectedLine[] = [];
    let skipping = false;
    let i = -1;
    const { states } = clock;
    for (let row = 0; row <= (BEATS + 6) * 48; row++) {
        while (i + 1 < states.length && beatToRow(states[i + 1].beat) <= row) {
            const st = states[++i];
            const paused = st.departSec > st.arriveSec;
            const entered = beatToRow(st.beat) === row;
            skipping = st.warpedAfter && (!entered || (skipping && !paused));
        }
        const line = Number.isInteger((row * divisor) / 48);
        const skipped = skipping;
        // The rows after a warp's first one are skipped until the next knot
        if (i >= 0 && states[i].warpedAfter) skipping = true;
        if (!line || skipped) continue;
        const beat = row / 48;
        const time = clock.beatToMs(beat);
        const last = byTime[byTime.length - 1];
        // The end of a warp is on the time of its first row
        if (last && time - last.time < 0.1) byTime.pop();
        byTime.push({ time, beat });
    }
    return byTime;
}

describe("snap grid of a StepMania chart", () => {
    it("stays on the beats after a change in the middle of one", () => {
        expect(linesOf({ stops: [{ beat: 1.5, value: 0.3 }] }, 0, 2400)).toEqual(
            [0, 500, 1300, 1800, 2300],
        );
        expect(
            linesOf({ delays: [{ beat: 1.5, value: 0.3 }] }, 0, 2400),
        ).toEqual([0, 500, 1300, 1800, 2300]);
        const faster = [
            { beat: 0, value: 120 },
            { beat: 1.5, value: 240 },
        ];
        expect(linesOf({ bpms: faster }, 0, 1400)).toEqual([
            0, 500, 875, 1125, 1375,
        ]);
        // Beats 1.5 to 2.5 take no time
        expect(linesOf({ warps: [{ beat: 1.5, value: 1 }] }, 0, 1600)).toEqual([
            0, 500, 1000, 1500,
        ]);
    });

    it("has only the note row in a stop or delay", () => {
        const stop = { stops: [{ beat: 1, value: 1.2 }] };
        // The row plays before a stop, and after a delay
        expect(linesOf(stop, 0, 2300)).toEqual([0, 500, 2200]);
        const delay = { delays: [{ beat: 1, value: 1.2 }] };
        expect(linesOf(delay, 0, 2300)).toEqual([0, 1700, 2200]);
        const both = { ...stop, ...delay };
        expect(linesOf(both, 0, 3500)).toEqual([0, 1700, 3400]);
        // Off the snap in use, nothing at all
        const off = { stops: [{ beat: 0.75, value: 1 }] };
        expect(linesOf(off, 0, 1600)).toEqual([0, 1500]);
        expect(linesOf(off, 0, 1600, 4)).toEqual([
            0, 125, 250, 375, 1500,
        ]);
    });

    it("goes on after a warp from the beat where it ends", () => {
        // One after the other
        const chained = {
            warps: [
                { beat: 1, value: 1.5 },
                { beat: 2.5, value: 1 },
            ],
        };
        expect(linesOf(chained, 0, 1400)).toEqual([0, 500, 750, 1250]);
        // A stop on its last row, off the beat: the first row is still a line
        const stopped = {
            warps: [{ beat: 1, value: 1.5 }],
            stops: [{ beat: 2.5, value: 1 }],
        };
        expect(linesOf(stopped, 0, 2300)).toEqual([0, 500, 1750, 2250]);
        // The same with a delay, and with the warp starting off the beat
        const delayed = {
            warps: [{ beat: 1.5, value: 1.5 }],
            delays: [{ beat: 3, value: 1 }],
        };
        expect(linesOf(delayed, 0, 2300)).toEqual([0, 500, 1750, 2250]);
        // Nothing after an endless one
        const endless = { warps: [{ beat: 2, value: 1e9 }] };
        expect(linesOf(endless, 0, 9000)).toEqual([0, 500, 1000]);
        expect(snapTime(gridOf(endless), 8000, 4)).toBe(1000);
    });

    it("covers the time before beat 0", () => {
        const patch = { stops: [{ beat: 0, value: 0.4 }] };
        expect(linesOf(patch, -1100, 1000)).toEqual([-1000, -500, 0, 900]);
        expect(snapTime(gridOf(patch), -700, 1)).toBe(-500);
        expect(stepSnap(gridOf(patch), 0, 1, -1)).toBe(-500);
        expect(stepSnap(gridOf(patch), 200, 1, -1)).toBe(0);
    });

    it("starts the bars where the chart does", () => {
        const kinds = (patch: Partial<SmTimingData>, to: number) =>
            gridLines(gridOf(patch), 0, to, 1)
                .filter((l) => l.kind === "measure")
                .map((l) => l.time);
        // A stop or BPM change on beat 2 or 6 does not start one
        expect(kinds({ stops: [{ beat: 2, value: 0.5 }] }, 4600)).toEqual([
            0, 2500, 4500,
        ]);
        const bpms = [
            { beat: 0, value: 120 },
            { beat: 6, value: 240 },
        ];
        expect(kinds({ bpms }, 4600)).toEqual([0, 2000, 3500, 4500]);
        // A time signature does, without any red line
        const timeSignatures = [
            { beat: 0, numerator: 4, denominator: 4 },
            { beat: 4, numerator: 3, denominator: 4 },
        ];
        expect(kinds({ timeSignatures }, 5100)).toEqual([0, 2000, 3500, 5000]);
    });

    it("has the lines of the beats on any chart", () => {
        const rand = rng(11);
        for (let k = 0; k < 400; k++) {
            const timing = randomTiming(rand);
            const { timingPoints } = getCachedSmBeatClock(timing);
            const grid = chartGridPoints({ timingPoints, smTiming: timing });
            const divisor = [1, 2, 3, 4, 6, 12, 16][k % 7];
            const expected = expectedLines(timing, divisor);
            const from = expected[0].time - 0.5;
            const to = expected[expected.length - 1].time + 0.5;
            const lines = detailedGridLines(grid, from, to, divisor);
            const label = `chart ${k} at 1/${divisor}`;
            expect(lines.length, label).toBe(expected.length);
            lines.forEach((line, i) => {
                expect(Math.abs(line.time - expected[i].time)).toBeLessThan(
                    0.1,
                );
                const { beat } = expected[i];
                const bar = smBeatPositionOf(timing, beat).beat - 1 < 1e-3;
                expect(line.kind, `${label}, beat ${beat}`).toBe(
                    !Number.isInteger(beat) ? "sub" : bar ? "measure" : "beat",
                );
            });

            // Snapping and stepping land on those same lines
            const times = expected.map((l) => l.time);
            for (let j = 0; j < 40; j++) {
                const t = times[0] + rand() * (times[times.length - 1] - times[0]);
                const snapped = snapTime(grid, t, divisor);
                const nearest = Math.min(...times.map((x) => Math.abs(x - t)));
                expect(Math.abs(Math.abs(snapped - t) - nearest)).toBeLessThan(
                    0.1,
                );
                const after = times.find((x) => x > t + 1.1);
                const before = times.filter((x) => x < t - 1.1).pop();
                // Too close to a line to tell by this list
                if (times.some((x) => Math.abs(x - t) <= 1.2)) continue;
                if (after !== undefined) {
                    expect(stepSnap(grid, t, divisor, 1)).toBeCloseTo(after, 0);
                }
                if (before !== undefined) {
                    expect(stepSnap(grid, t, divisor, -1)).toBeCloseTo(
                        before,
                        0,
                    );
                }
            }
        }
    });

    it("scrolls over the same lines there and back", () => {
        const grid = gridOf({
            bpms: [
                { beat: 0, value: 120 },
                { beat: 5.3333, value: 173.5 },
            ],
            stops: [{ beat: 1.5, value: 0.3 }],
            delays: [{ beat: 3, value: 0.7 }],
            warps: [{ beat: 6.25, value: 1.5 }],
        });
        for (const divisor of [1, 4, 6, 1.5]) {
            const there = [0];
            for (let i = 0; i < 30; i++) {
                there.push(stepSnap(grid, there[i], divisor, 1));
            }
            const back = [there[30]];
            for (let i = 0; i < 30; i++) {
                back.push(stepSnap(grid, back[i], divisor, -1));
            }
            back.reverse().forEach((t, i) => expect(t).toBeCloseTo(there[i], 6));
            // Notes kept on whole ms still count as on their line
            for (let i = 1; i < 30; i++) {
                const rounded = Math.round(there[i]);
                expect(stepSnap(grid, rounded, divisor, 1)).toBeCloseTo(
                    there[i + 1],
                    6,
                );
                expect(stepSnap(grid, rounded, divisor, -1)).toBeCloseTo(
                    there[i - 1],
                    6,
                );
            }
        }
        // Whole beats while the song plays
        expect(stepPlaybackBeats(grid, 1310, 1, 1)).toBe(2500);
    });

    it("answers at once on a chart with thousands of events", () => {
        const stops: SmBeatValue[] = [];
        const bpms: SmBeatValue[] = [];
        for (let i = 0; i < 20000; i++) {
            stops.push({ beat: i / 8 + 0.0625, value: 0.004 });
            bpms.push({ beat: i / 8, value: i % 2 ? 90 : 240 });
        }
        const smTiming = timingOf({ stops, bpms });
        const clock = getCachedSmBeatClock(smTiming);
        const { timingPoints } = clock;
        const grid = chartGridPoints({ timingPoints, smTiming });
        for (let beat = 0; beat < 2500; beat += 0.25) {
            const ms = clock.beatToMs(beat);
            expect(Math.abs(snapTime(grid, ms + 3, 4) - ms)).toBeLessThan(1e-6);
        }
        expect(gridLines(grid, 0, clock.beatToMs(2499.5), 1)).toHaveLength(2500);
    });
});

describe("chartGridPoints", () => {
    it("gives the red lines of .osu / .qua charts back as they are", () => {
        const timingPoints: TimingPoint[] = [
            { time: 0, bpm: 120, meter: 4 },
            { time: 900, bpm: 60, meter: 3 },
        ];
        expect(chartGridPoints({ timingPoints })).toBe(timingPoints);
    });

    it("follows red lines edited without their beats", () => {
        const smTiming = timingOf({ stops: [{ beat: 1.5, value: 0.3 }] });
        const { timingPoints } = getCachedSmBeatClock(smTiming);
        const synced = chartGridPoints({ timingPoints, smTiming });
        expect(synced[0].beat).toBe(0);
        expect(chartGridPoints({ timingPoints, smTiming })).toBe(synced);
        // The rounding of a saved chart is not an edit
        const rounded = timingPoints.map((tp) => ({
            ...tp,
            time: tp.time + 0.3,
        }));
        expect(chartGridPoints({ timingPoints: rounded, smTiming })[0].beat).toBe(
            0,
        );
        const edited = [...timingPoints, { time: 5000, bpm: 99, meter: 4 }];
        expect(chartGridPoints({ timingPoints: edited, smTiming })).toBe(edited);
        // The same red lines with another timing are looked at again
        const other = timingOf({ bpms: [{ beat: 0, value: 150 }] });
        expect(chartGridPoints({ timingPoints, smTiming: other })).toBe(
            timingPoints,
        );
    });

    it("uses the BPM as written, not the rounded one", () => {
        const bpms = [{ beat: 0, value: 173.123456 }];
        const [point] = gridOf({ bpms });
        expect(point.bpm).toBe(173.123456);
        const { timingPoints } = buildSmBeatClock(timingOf({ bpms }), 0);
        expect(timingPoints[0].bpm).toBe(173.123);
    });
});

describe("red lines of a warp", () => {
    it("take the BPM the warp ends with", () => {
        const { timingPoints } = buildSmBeatClock(
            timingOf({
                bpms: [
                    { beat: 0, value: 120 },
                    { beat: 6, value: 200 },
                ],
                stops: [{ beat: 4, value: 0.5 }],
                warps: [{ beat: 4, value: 4 }],
                timeSignatures: [
                    { beat: 0, numerator: 4, denominator: 4 },
                    { beat: 5, numerator: 3, denominator: 4 },
                ],
            }),
            0,
        );
        expect(timingPoints).toEqual([
            { time: 0, bpm: 120, meter: 4 },
            { time: 2500, bpm: 200, meter: 3 },
        ]);
    });
});

describe("tools on the grid of a StepMania chart", () => {
    // A note on every 1/4 of beats 0 to 8, with changes between them
    const measure = Array.from({ length: 16 }, (_, i) =>
        ["1000", "0100", "0010", "0001"][i % 4],
    ).join("\n");
    const chart: Chart = parseSmCharts(`#TITLE:Grid;
#MUSIC:song.ogg;
#OFFSET:0;
#BPMS:0=130,5.2292=171.3;
#STOPS:1.5208=0.313;
#DELAYS:3.7708=0.207;
#NOTES:
     dance-single:
     :
     Hard:
     5:
     0,0,0,0,0:
${measure}
,
${measure}
;
`)[0].chart;

    it("Re-snap leaves the notes that are on their row", () => {
        const result = resnapChartNotes(chart, {
            divisors: [4],
            scope: "full",
            maxToleranceMs: 0,
            snapHoldTails: true,
        });
        for (const [i, note] of result.chart.notes.entries()) {
            expect(Math.abs(note.time - chart.notes[i].time)).toBeLessThan(1);
        }
    });

    it("Checks do not call them off the snap", () => {
        const found = runChartChecks(chart).filter((issue) =>
            /snap/i.test(JSON.stringify(issue)),
        );
        expect(found).toEqual([]);
        const moved: Chart = {
            ...chart,
            notes: chart.notes.map((n, i) =>
                i === 20 ? { ...n, time: n.time + 17, smBeat: undefined } : n,
            ),
        };
        expect(
            runChartChecks(moved).filter((issue) =>
                /snap/i.test(JSON.stringify(issue)),
            ),
        ).not.toEqual([]);
    });

    it("Ctrl+drag fills the rows of the chart", () => {
        const clock = getCachedSmBeatClock(chart.smTiming!);
        const times = snapTimesInRange(
            chartGridPoints(chart),
            clock.beatToMs(1),
            clock.beatToMs(6),
            4,
        );
        expect(times).toHaveLength(21);
        times.forEach((t, i) =>
            expect(t).toBeCloseTo(clock.beatToMs(1 + i / 4), 6),
        );
    });
});
