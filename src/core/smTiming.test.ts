import { describe, expect, it } from "vitest";
import { parseSmCharts, writeSm } from "./formats/sm";
import { sanitizePluginChart } from "./plugins/runner";
import {
    buildSmBeatClock,
    comboHitAtBeat,
    createEmptySmTiming,
    hasSmGimmicks,
    isChartNoteUnjudgeable,
    isNoteFake,
    resolveSmGimmickMarkers,
    resolveSmImplicitWarps,
} from "./smTiming";
import { buildSmScrollTrack, createSmScrollFrame, smBeatToY } from "./smScroll";

const GIMMICK_SSC = `#TITLE:Gimmick Lab;
#ARTIST:Stepper;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:15;
#BPMS:0.000=120.000;
#STOPS:1.000=0.500;
#DELAYS:2.000=0.250;
#WARPS:3.000=1.000;
#SCROLLS:0.000=1.000,4.000=-1.000,6.000=0.000,7.000=2.000;
#SPEEDS:0.000=1.000=0.000=0,4.000=2.000=1.000=1;
#FAKES:5.000=1.000;
#TICKCOUNTS:0.000=4,4.000=8;
#COMBOS:0.000=1,4.000=2=1;
#TIMESIGNATURES:0.000=4=4,4.000=3=4;
#NOTES:
1000
0100
0010
0001
,
1000
0100
00F0
0001
;
`;

describe("StepMania / Etterna gimmick timing & scroll engine", () => {
    it("parses all SSC gimmick tags, split timing, and explicit F fake notes", () => {
        const parsed = parseSmCharts(GIMMICK_SSC);
        expect(parsed).toHaveLength(1);
        const { chart } = parsed[0];
        const sm = chart.smTiming!;

        expect(sm).toBeDefined();
        expect(sm.splitTiming).toBe(true);
        expect(hasSmGimmicks(sm)).toBe(true);
        expect(sm.stops).toEqual([{ beat: 1, value: 0.5 }]);
        expect(sm.delays).toEqual([{ beat: 2, value: 0.25 }]);
        expect(sm.warps).toEqual([{ beat: 3, value: 1 }]);
        expect(sm.scrolls).toEqual([
            { beat: 0, value: 1 },
            { beat: 4, value: -1 },
            { beat: 6, value: 0 },
            { beat: 7, value: 2 },
        ]);
        expect(sm.speeds).toEqual([
            { beat: 0, ratio: 1, duration: 0, unit: "beats" },
            { beat: 4, ratio: 2, duration: 1, unit: "seconds" },
        ]);
        expect(sm.fakes).toEqual([{ beat: 5, value: 1 }]);
        expect(sm.tickcounts).toEqual([
            { beat: 0, value: 4 },
            { beat: 4, value: 8 },
        ]);
        expect(sm.combos).toEqual([
            { beat: 0, hit: 1, miss: 1 },
            { beat: 4, hit: 2, miss: 1 },
        ]);
        expect(sm.timeSignatures).toEqual([
            { beat: 0, numerator: 4, denominator: 4 },
            { beat: 4, numerator: 3, denominator: 4 },
        ]);

        // Verify exact beat -> ms semantics:
        // beat 0 -> 0 ms
        // beat 1 -> 500 ms (arrives before 0.5s stop; departs at 1000 ms)
        // beat 2 -> 1750 ms (arrives at 1500 ms, waits 0.25s delay before note)
        // beat 3 -> 2250 ms (warped 1 beat -> beat 4 also lands at 2250 ms)
        // beat 5 -> 2750 ms (inside #FAKES)
        // beat 6 -> 3250 ms (explicit F note)
        // beat 7 -> 3750 ms
        const clock = buildSmBeatClock(sm);
        expect(clock.beatToMs(0)).toBeCloseTo(0, 3);
        expect(clock.beatToMs(1)).toBeCloseTo(500, 3);
        expect(clock.beatToMs(2)).toBeCloseTo(1750, 3);
        expect(clock.beatToMs(3)).toBeCloseTo(2250, 3);
        expect(clock.beatToMs(4)).toBeCloseTo(2250, 3);
        expect(clock.beatToMs(5)).toBeCloseTo(2750, 3);
        expect(clock.beatToMs(6)).toBeCloseTo(3250, 3);
        expect(clock.beatToMs(7)).toBeCloseTo(3750, 3);

        expect(clock.isBeatWarped(3)).toBe(true);
        expect(clock.isBeatWarped(4)).toBe(false);
        expect(clock.isBeatFake(5)).toBe(true);
        expect(clock.isBeatFake(6)).toBe(false);

        const fakeTap = chart.notes.find((n) => n.fake);
        expect(fakeTap).toMatchObject({ lane: 2, time: 3250, fake: true });
        expect(isNoteFake(fakeTap!, clock)).toBe(true);
        const insideFakeRegion = chart.notes.find(
            (n) => n.lane === 1 && n.time === 2750,
        );
        expect(isNoteFake(insideFakeRegion!, clock)).toBe(true);

        const markers = resolveSmGimmickMarkers(sm);
        expect(markers.map((m) => m.kind)).toContain("stop");
        expect(markers.map((m) => m.kind)).toContain("delay");
        expect(markers.map((m) => m.kind)).toContain("warp");
        expect(markers.map((m) => m.kind)).toContain("scroll");
        expect(markers.map((m) => m.kind)).toContain("speed");
        expect(markers.map((m) => m.kind)).toContain("fake");
    });

    it("scrolls stops, delays, a warp, negative/zero scrolls and a speed ramp", () => {
        const { chart } = parseSmCharts(GIMMICK_SSC)[0];
        const track = buildSmScrollTrack(chart.smTiming!, 4500);
        // Beats (500 ms each) from the receptors to `beat` at `ms`
        const ahead = (ms: number, beat: number) =>
            -smBeatToY(createSmScrollFrame(track, ms), beat, 1, 0) / 500;

        expect(ahead(0, 1)).toBeCloseTo(1, 6);
        // 500..1000ms: #STOP freezes scroll completely
        expect(ahead(500, 2)).toBeCloseTo(1, 6);
        expect(ahead(1000, 2)).toBeCloseTo(1, 6);
        // 1500..1750ms: #DELAY freezes scroll completely before beat 2
        expect(ahead(1500, 3)).toBeCloseTo(1, 6);
        expect(ahead(1750, 3)).toBeCloseTo(1, 6);
        // Beats 3..4 are a warp: still there before it, gone right after
        expect(ahead(2249, 4)).toBeCloseTo(1.002, 6);
        expect(ahead(2250, 4)).toBeCloseTo(0, 6);
        // From beat 4 the scroll is -1, and the speed goes 1 -> 2 over 1s
        expect(ahead(2250, 6)).toBeCloseTo(-2, 6);
        expect(ahead(2750, 6)).toBeCloseTo(-1.5, 6);
        // Beats 6..7: 0x, then 2x with a speed of 2
        expect(ahead(3250, 7)).toBeCloseTo(0, 6);
        expect(ahead(3750, 8)).toBeCloseTo(4, 6);
        expect(track.scroll.monotonic).toBe(false);
    });

    // What SMLoader::ProcessBPMsAndStops gives for each case
    it("turns negative BPMs and stops into the warps StepMania plays", () => {
        const resolve = (
            bpms: [number, number][],
            stops: [number, number][] = [],
        ) => {
            const list = (items: [number, number][]) =>
                items.map(([beat, value]) => ({ beat, value }));
            const timing = {
                ...createEmptySmTiming(0, 120),
                bpms: list(bpms),
                stops: list(stops),
            };
            const pairs = (items: { beat: number; value: number }[]) =>
                items.map((x) => [x.beat, x.value]);
            const out = resolveSmImplicitWarps(timing);
            return {
                clock: buildSmBeatClock(timing),
                same: out === timing,
                bpms: pairs(out.bpms),
                stops: pairs(out.stops),
                warps: pairs(out.warps),
            };
        };

        const bpm = resolve([[0, 120], [4, -120], [5, 120]]);
        expect(bpm.warps).toEqual([[4, 2]]);
        expect(bpm.bpms).toEqual([[0, 120]]);
        expect(bpm.clock.beatToMs(8)).toBeCloseTo(3000, 6);
        expect(bpm.clock.isBeatWarped(5)).toBe(true);
        expect(bpm.clock.isBeatWarped(6)).toBe(false);

        // The BPM after the warp counts from its start
        const newBpm = resolve([[0, 120], [4, -120], [5, 240]]);
        expect(newBpm.warps).toEqual([[4, 3]]);
        expect(newBpm.bpms).toEqual([[0, 120], [4, 240]]);
        expect(newBpm.clock.beatToMs(8)).toBeCloseTo(2250, 6);

        const stop = resolve([[0, 120]], [[4, -0.5]]);
        expect(stop.warps).toEqual([[4, 1]]);
        expect(stop.stops).toEqual([]);

        // A stop longer than what is left of the warp ends it
        const stopped = resolve([[0, 120]], [[4, -0.5], [4.5, 0.5]]);
        expect(stopped.warps).toEqual([[4, 0.5]]);
        expect(stopped.stops).toEqual([[4.5, 0.25]]);

        const plain = resolve([[0, 120], [4, 240]], [[2, 1]]);
        expect(plain.same).toBe(true);
    });

    // TimingData::IsWarpAtRow
    it("still judges the rows of a warp that have a stop or delay on them", () => {
        const judgedBeats = (tags: string): number[] => {
            const { chart } = parseSmCharts(`#TITLE:Warp Stops;
#MUSIC:song.ogg;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:1;
#OFFSET:0;
#BPMS:0=120;
${tags}
#NOTES:
1000
0100
0010
0001
,
1000
0100
0010
0001
,
1000
0000
0000
0000
;
`)[0];
            return chart.notes
                .filter((n) => !isChartNoteUnjudgeable(chart, n))
                .map((n) => n.smBeat!)
                .sort((a, b) => a - b);
        };

        expect(judgedBeats("#WARPS:4=4;")).toEqual([0, 1, 2, 3, 8]);
        expect(judgedBeats("#WARPS:4=4;\n#STOPS:4=0.5;")).toEqual([
            0, 1, 2, 3, 4, 8,
        ]);
        expect(judgedBeats("#WARPS:4=4;\n#STOPS:6=0.5;")).toEqual([
            0, 1, 2, 3, 6, 8,
        ]);
        expect(judgedBeats("#WARPS:4=4;\n#DELAYS:6=0.5;")).toEqual([
            0, 1, 2, 3, 6, 8,
        ]);
        // Beats 6 and 8 share one time here: only the saved beat tells which
        // of them the fake region covers
        expect(
            judgedBeats("#WARPS:4=4;\n#DELAYS:6=0.5;\n#FAKES:6=1;"),
        ).toEqual([0, 1, 2, 3, 8]);
    });

    // Beats in the file are rounded; StepMania reads them as 1/48 rows
    it("keeps notes on the right side of stops and delays on 1/12 and 1/24", () => {
        const timeAt = (
            beat: number,
            pauses: { stops?: number[]; delays?: number[] },
        ): number => {
            const list = (beats: number[] = []) =>
                beats.map((b) => ({ beat: b, value: 1 }));
            return Math.round(
                buildSmBeatClock({
                    ...createEmptySmTiming(0, 120),
                    stops: list(pauses.stops),
                    delays: list(pauses.delays),
                }).beatToMs(beat),
            );
        };
        // Written below or above the row, with 3 or 4 decimals
        for (const beat of [1.333, 1.3333, 1.334]) {
            expect(timeAt(4 / 3, { stops: [beat] })).toBe(667);
            expect(timeAt(4 / 3, { delays: [beat] })).toBe(1667);
            expect(timeAt(4 / 3, { stops: [beat], delays: [beat] })).toBe(1667);
        }
        for (const beat of [1.666, 1.6667]) {
            expect(timeAt(5 / 3, { stops: [beat] })).toBe(833);
            expect(timeAt(5 / 3, { delays: [beat] })).toBe(1833);
        }
        // The rows next to it are not affected
        expect(timeAt(65 / 48, { stops: [1.3333] })).toBe(1677);
        expect(timeAt(63 / 48, { delays: [1.3333] })).toBe(656);
    });

    it("starts and ends warps and fakes on their rows", () => {
        const clock = buildSmBeatClock({
            ...createEmptySmTiming(0, 120),
            warps: [{ beat: 0.6667, value: 1.3333 }],
            fakes: [{ beat: 2.6667, value: 0.6667 }],
        });
        expect(clock.isBeatWarped(31 / 48)).toBe(false);
        expect(clock.isBeatWarped(2 / 3)).toBe(true);
        expect(clock.isBeatWarped(95 / 48)).toBe(true);
        expect(clock.isBeatWarped(2)).toBe(false);
        expect(clock.isBeatFake(8 / 3)).toBe(true);
        expect(clock.isBeatFake(10 / 3)).toBe(false);
    });

    it("matches stops and warped notes by 1/48 row", () => {
        const clock = buildSmBeatClock({
            ...createEmptySmTiming(0, 120),
            warps: [{ beat: 1, value: 1 }],
            stops: [{ beat: 1.333, value: 0.5 }],
        });
        expect(clock.isBeatWarped(4 / 3)).toBe(false);
        expect(clock.isBeatWarped(1.5)).toBe(true);
    });

    it("reads how much a hit adds to the combo from #COMBOS", () => {
        const combos = [
            { beat: 4, hit: 3, miss: 1 },
            { beat: 8, hit: 0, miss: 1 },
        ];
        expect(comboHitAtBeat([], 4)).toBe(1);
        // The first segment also covers the beats before it
        expect(comboHitAtBeat(combos, 0)).toBe(3);
        expect(comboHitAtBeat(combos, 7.9)).toBe(3);
        expect(comboHitAtBeat(combos, 8)).toBe(0);
    });

    it("keeps the cursor near the song when a warp never ends", () => {
        const clock = buildSmBeatClock({
            ...createEmptySmTiming(0, 120),
            bpms: [
                { beat: 0, value: 120 },
                { beat: 4, value: -120 },
            ],
        });
        expect(clock.beatToMs(100)).toBeCloseTo(2000, 6);
        expect(clock.isBeatWarped(100)).toBe(true);
        expect(clock.msToBeat(60000)).toBe(4);
    });

    it("round-trips explicit F fake notes in .sm and preserves special notes in plugin sanitizer", () => {
        const rawSm = `#TITLE:Fake Tap;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#NOTES:
     dance-single:
     :
     Hard:
     10:
     0,0,0,0,0:
1F00
0M0L
0040
0030
;
`;
        const parsed = parseSmCharts(rawSm)[0].chart;
        expect(
            parsed.notes.find((n) => n.lane === 1 && n.time === 0)?.fake,
        ).toBe(true);

        const reparsed = parseSmCharts(writeSm(parsed))[0].chart;
        expect(
            reparsed.notes.map((n) => ({
                type: n.type,
                lane: n.lane,
                fake: Boolean(n.fake),
            })),
        ).toEqual([
            { type: "rice", lane: 0, fake: false },
            { type: "rice", lane: 1, fake: true },
            { type: "mine", lane: 1, fake: false },
            { type: "lift", lane: 3, fake: false },
            { type: "roll", lane: 2, fake: false },
        ]);

        const { chart: sanitized } = sanitizePluginChart(parsed, parsed, {
            allowKeyCountChange: false,
            respectLockedSections: false,
        });
        expect(sanitized.notes).toEqual(parsed.notes);
    });
});
