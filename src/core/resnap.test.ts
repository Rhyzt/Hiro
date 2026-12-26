import { describe, expect, it } from "vitest";
import { noteEnd, type Chart, type SmTimingData } from "./model";
import { remapChartBpm, resnapChartNotes, shiftChartOffset } from "./resnap";
import type { ChartSection } from "./sections";
import { buildSmBeatClock, createEmptySmTiming } from "./smTiming";
import { activeSvAt } from "./svEdit";

function makeChart(overrides?: Partial<Chart>): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Test",
            artist: "Artist",
            mapper: "Mapper",
            diffName: "4K",
            source: "",
            tags: [],
        },
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        audioFile: "audio.mp3",
        notes: [],
        ...overrides,
    };
}

describe("resnapChartNotes", () => {
    it("snaps slightly off-grid notes using combined multi-snap (1/4 + 1/3) and respects tolerance", () => {
        // 120 BPM: beat = 500 ms -> 1/4 = 125 ms, 1/3 = 166.6667 ms
        const chart = makeChart({
            notes: [
                { id: 1, type: "rice", lane: 0, time: 128 }, // +3 ms from 1/4
                { id: 2, type: "rice", lane: 1, time: 164 }, // -2.67 ms from 1/3
                { id: 3, type: "ln", lane: 2, time: 503, release: 746 }, // 500..750
                { id: 4, type: "rice", lane: 3, time: 550 }, // 50 ms from 500, 75 ms from 625 -> outside 15 ms tol
            ],
        });

        const res = resnapChartNotes(chart, {
            scope: "full",
            divisors: [4, 3],
            maxToleranceMs: 15,
            snapHoldTails: true,
        });

        expect(res.changed).toBe(true);
        expect(res.movedNotes).toBe(3);
        expect(res.skippedTolerance).toBe(1);
        expect(res.chart.notes.find((n) => n.id === 1)?.time).toBeCloseTo(
            125,
            4,
        );
        expect(res.chart.notes.find((n) => n.id === 2)?.time).toBeCloseTo(
            500 / 3,
            4,
        );
        const ln = res.chart.notes.find((n) => n.id === 3);
        expect(ln?.type === "ln" && ln.time).toBeCloseTo(500, 4);
        expect(ln?.type === "ln" && ln.release).toBeCloseTo(750, 4);
        expect(res.chart.notes.find((n) => n.id === 4)?.time).toBe(550);
    });

    it("protects locked sections and prevents duplicate collisions on the same snap", () => {
        const sections: ChartSection[] = [
            {
                id: "s1",
                name: "Locked",
                start: 450,
                end: 600,
                locked: true,
                color: "#f0a85a",
            },
        ];
        const chart = makeChart({
            sections,
            notes: [
                { id: 1, type: "rice", lane: 0, time: 123 },
                { id: 2, type: "rice", lane: 0, time: 127 }, // would also snap to 125
                { id: 3, type: "rice", lane: 1, time: 504 }, // inside locked section
            ],
        });

        const res = resnapChartNotes(chart, {
            scope: "full",
            divisors: [4],
            maxToleranceMs: 20,
            snapHoldTails: true,
        });

        expect(res.movedNotes).toBe(1);
        expect(res.skippedCollision).toBe(1);
        expect(res.skippedLocked).toBe(1);
        expect(res.chart.notes.find((n) => n.id === 1)?.time).toBeCloseTo(
            125,
            4,
        );
        expect(res.chart.notes.find((n) => n.id === 2)?.time).toBe(127);
        expect(res.chart.notes.find((n) => n.id === 3)?.time).toBe(504);
    });
});

describe("remapChartBpm", () => {
    it("remaps beat positions from source BPM to target BPM with offset and timing update", () => {
        // Anchor 1000 ms, mapped at 120 BPM (beat = 500 ms) -> real song is 150 BPM (beat = 400 ms) + 20 ms offset
        const chart = makeChart({
            timingPoints: [{ time: 1000, bpm: 120, meter: 4 }],
            svPoints: [{ time: 2000, multiplier: 1.5 }], // 2 beats after anchor
            notes: [
                { id: 1, type: "rice", lane: 0, time: 1000 }, // beat 0 -> 1020
                { id: 2, type: "rice", lane: 1, time: 1500 }, // beat 1 -> 1420
                { id: 3, type: "ln", lane: 2, time: 2000, release: 2500 }, // beats 2..3 -> 1820..2220
            ],
        });

        const res = remapChartBpm(chart, {
            scope: "full",
            anchorMs: 1000,
            sourceBpm: 120,
            targetBpm: 150,
            offsetDeltaMs: 20,
            quantizeSourceDivisor: null,
            updateTiming: true,
        });

        expect(res.changed).toBe(true);
        expect(res.movedNotes).toBe(3);
        expect(res.movedTimingPoints).toBe(1);
        expect(res.movedSvPoints).toBe(1);
        expect(res.chart.timingPoints[0]).toMatchObject({
            time: 1020,
            bpm: 150,
        });
        expect(res.chart.svPoints[0]).toMatchObject({
            time: 1820,
            multiplier: 1.5,
        });
        expect(res.chart.notes.find((n) => n.id === 1)?.time).toBeCloseTo(
            1020,
            4,
        );
        expect(res.chart.notes.find((n) => n.id === 2)?.time).toBeCloseTo(
            1420,
            4,
        );
        const ln = res.chart.notes.find((n) => n.id === 3);
        expect(ln?.type === "ln" && ln.time).toBeCloseTo(1820, 4);
        expect(ln?.type === "ln" && ln.release).toBeCloseTo(2220, 4);
    });

    it("supports pre-quantizing source beats before projecting to target BPM", () => {
        const chart = makeChart({
            timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
            notes: [
                { id: 1, type: "rice", lane: 0, time: 126 }, // 1/4 beat + 1 ms rounding noise
            ],
        });

        const res = remapChartBpm(chart, {
            scope: "full",
            anchorMs: 0,
            sourceBpm: 120,
            targetBpm: 240,
            offsetDeltaMs: 0,
            quantizeSourceDivisor: 4,
            updateTiming: false,
        });

        // 1/4 beat at 240 BPM = 62.5 ms exact
        expect(res.chart.notes[0].time).toBeCloseTo(62.5, 6);
    });

    it("updates StepMania smTiming cleanly on full-map remap", () => {
        const smTiming = createEmptySmTiming(-1, 120); // beat 0 at 1000 ms
        const chart = makeChart({
            timingPoints: [{ time: 1000, bpm: 120, meter: 4 }],
            smTiming,
            notes: [{ id: 1, type: "rice", lane: 0, time: 1500 }], // beat 1
        });

        const res = remapChartBpm(chart, {
            scope: "full",
            anchorMs: 1000,
            sourceBpm: 120,
            targetBpm: 150,
            offsetDeltaMs: 0,
            quantizeSourceDivisor: null,
            updateTiming: true,
        });

        expect(res.chart.smTiming?.bpms[0].value).toBe(150);
        expect(res.chart.smTiming?.offsetSec).toBe(-1);
        expect(res.chart.notes[0].time).toBeCloseTo(1400, 4);
    });
});

describe("remapChartBpm on StepMania gimmicks", () => {
    // Notes placed by beat on `timing`, as the .sm / .ssc parser does
    function smChart(
        timing: Partial<SmTimingData>,
        beats: readonly number[],
        lane = 0,
    ): Chart {
        const smTiming = { ...createEmptySmTiming(0, 150), ...timing };
        const clock = buildSmBeatClock(smTiming, 0);
        return makeChart({
            timingPoints: clock.timingPoints,
            smTiming,
            notes: beats.map((beat, i) => ({
                id: i + 1,
                type: "rice",
                lane,
                time: Math.round(clock.beatToMs(beat)),
                smBeat: beat,
            })),
        });
    }

    const remap = (
        chart: Chart,
        options: Partial<Parameters<typeof remapChartBpm>[1]> = {},
    ) =>
        remapChartBpm(chart, {
            scope: "full",
            anchorMs: 0,
            sourceBpm: 150,
            targetBpm: 180,
            offsetDeltaMs: 0,
            quantizeSourceDivisor: null,
            updateTiming: true,
            ...options,
        });

    // Every note sits on `beats` of the remapped clock
    function expectOnBeats(chart: Chart, beats: readonly number[]) {
        const clock = buildSmBeatClock(chart.smTiming!, 0);
        chart.notes.forEach((n, i) => {
            expect(n.time).toBeCloseTo(clock.beatToMs(beats[i]), 4);
            expect(n.smBeat).toBeCloseTo(beats[i], 6);
        });
    }

    it("scales stops and delays with the BPM on a full remap", () => {
        const beats = [0, 7, 8, 12, 16];
        const chart = smChart(
            {
                stops: [{ beat: 8, value: 1 }],
                delays: [{ beat: 12, value: 0.6 }],
            },
            beats,
        );
        const res = remap(chart);
        expect(res.movedNotes).toBe(4);
        expect(res.chart.smTiming?.stops[0].value).toBeCloseTo(1 / 1.2, 5);
        expect(res.chart.smTiming?.delays[0].value).toBeCloseTo(0.5, 5);
        expectOnBeats(res.chart, beats);
        // The whole map shrinks evenly, so it stays aligned with the song
        expect(res.chart.notes[4].time).toBeCloseTo(
            chart.notes[4].time / 1.2,
            0,
        );
    });

    it("does not drift over many short stops", () => {
        const chart = smChart(
            {
                stops: Array.from({ length: 300 }, (_, i) => ({
                    beat: i + 1,
                    value: 0.010417,
                })),
            },
            [400],
        );
        const res = remap(chart);
        expect(
            Math.abs(res.chart.notes[0].time - chart.notes[0].time / 1.2),
        ).toBeLessThan(1);
    });

    it("keeps the notes on the grid when remapping from the anchor", () => {
        const beats = [0, 4, 7, 8, 9, 16];
        const chart = smChart(
            {
                stops: [
                    { beat: 4, value: 0.5 },
                    { beat: 9, value: 1 },
                ],
                delays: [{ beat: 8, value: 0.3 }],
            },
            beats,
        );
        const anchorMs = chart.notes[3].time;
        const res = remap(chart, { scope: "fromAnchor", anchorMs });

        expect(res.chart.notes.slice(0, 4)).toEqual(chart.notes.slice(0, 4));
        expect(res.chart.smTiming?.bpms).toEqual([
            { beat: 0, value: 150 },
            { beat: 8, value: 180 },
        ]);
        // Before the anchor and on its row: untouched
        expect(res.chart.smTiming?.stops[0].value).toBe(0.5);
        expect(res.chart.smTiming?.delays[0].value).toBe(0.3);
        expect(res.chart.smTiming?.stops[1].value).toBeCloseTo(1 / 1.2, 5);
        expectOnBeats(res.chart, beats);

        // A delta from the anchor on has no StepMania equivalent
        const shifted = remap(chart, {
            scope: "fromAnchor",
            anchorMs,
            offsetDeltaMs: 20,
        });
        expect(shifted.chart).toEqual(res.chart);
    });

    it("scales the BPM that is active at the anchor", () => {
        const chart = smChart({ bpms: [{ beat: 0, value: 300 }] }, [0, 8, 9]);
        const res = remap(chart, {
            scope: "fromAnchor",
            anchorMs: chart.notes[1].time,
        });
        expect(res.chart.smTiming?.bpms[1]).toEqual({ beat: 8, value: 360 });
        expectOnBeats(res.chart, [0, 8, 9]);
    });

    it("keeps the warps made by negative BPMs and stops", () => {
        const beats = [0, 4, 7, 8, 12, 16];
        const chart = smChart(
            {
                bpms: [
                    { beat: 0, value: 150 },
                    { beat: 4, value: -150 },
                    { beat: 5, value: 150 },
                ],
                stops: [{ beat: 10, value: -0.4 }],
            },
            beats,
        );
        // Beats 4 to 6 and 10 to 11 take no time
        expect(chart.notes[5].time).toBe(5200);
        const full = remap(chart);
        expect(full.chart.smTiming?.bpms.map((b) => b.value)).toEqual([
            180, -180, 180,
        ]);
        expect(full.chart.smTiming?.stops[0].value).toBeCloseTo(-0.4 / 1.2, 5);
        expectOnBeats(full.chart, beats);
        expect(full.chart.notes[5].time).toBeCloseTo(5200 / 1.2, 1);

        const fromAnchor = remap(chart, {
            scope: "fromAnchor",
            anchorMs: chart.notes[3].time,
        });
        expectOnBeats(fromAnchor.chart, beats);
        expect(fromAnchor.chart.notes[2].time).toBe(chart.notes[2].time);
    });

    it("does not stretch a hold that takes no time", () => {
        const base = smChart({ warps: [{ beat: 4, value: 2 }] }, [0]);
        const chart: Chart = {
            ...base,
            notes: [
                {
                    id: 1,
                    type: "ln",
                    lane: 0,
                    time: 1600,
                    release: 1600,
                    warped: true,
                    smBeat: 4.25,
                    smEndBeat: 4.75,
                },
            ],
        };
        const note = remap(chart).chart.notes[0];
        expect(note).toMatchObject({ smBeat: 4.25, smEndBeat: 4.75 });
        expect(note.time).toBeCloseTo(1600 / 1.2, 4);
        expect(noteEnd(note)).toBe(note.time);
    });

    it("pre-quantizes the beats of the chart", () => {
        const chart = smChart({ stops: [{ beat: 2, value: 1 }] }, [1.02, 4.98]);
        const res = remap(chart, { quantizeSourceDivisor: 4 });
        expectOnBeats(res.chart, [1, 5]);
    });

    it("moves all the notes stacked inside a warp", () => {
        const beats = [4, 5, 6, 7];
        const chart = smChart({ warps: [{ beat: 4, value: 2 }] }, beats);
        expect(chart.notes.map((n) => n.time)).toEqual([1600, 1600, 1600, 2000]);
        const res = remap(chart);
        expect(res.skippedCollision).toBe(0);
        expect(res.movedNotes).toBe(4);
        expectOnBeats(res.chart, beats);

        // Two notes pushed onto one beat still collide
        const merged = remap(smChart({}, [4, 4.1]), {
            quantizeSourceDivisor: 1,
        });
        expect(merged.skippedCollision).toBe(1);
    });
});

describe("remapChartBpm from the anchor in .osu / .qua charts", () => {
    const options = {
        scope: "fromAnchor",
        anchorMs: 10000,
        sourceBpm: 150,
        targetBpm: 180,
        offsetDeltaMs: 0,
        quantizeSourceDivisor: null,
        updateTiming: true,
    } as const;
    const kiai = { sampleSet: 2, sampleIndex: 1, volume: 60, effects: 1 };

    it("adds a red line at the anchor so the grid follows the notes", () => {
        const chart = makeChart({
            timingPoints: [{ time: 0, bpm: 150, meter: 3 }],
            notes: [
                { id: 1, type: "rice", lane: 0, time: 9600 },
                { id: 2, type: "rice", lane: 0, time: 10400 },
            ],
        });
        const res = remapChartBpm(chart, { ...options, offsetDeltaMs: 20 });
        expect(res.chart.timingPoints).toEqual([
            { time: 0, bpm: 150, meter: 3 },
            { time: 10020, bpm: 180, meter: 3 },
        ]);
        expect(res.chart.svPoints).toEqual([]);
        expect(res.chart.notes[0].time).toBe(9600);
        expect(res.chart.notes[1].time).toBeCloseTo(10020 + 400 / 1.2, 4);
    });

    it("keeps the SV and the line sound that were active", () => {
        const chart = makeChart({
            timingPoints: [
                {
                    time: 0,
                    bpm: 150,
                    meter: 4,
                    sound: { ...kiai, volume: 100, effects: 8 },
                },
            ],
            svPoints: [{ time: 5000, multiplier: 1.5, sound: kiai }],
        });
        const { timingPoints, svPoints } = remapChartBpm(chart, options).chart;
        expect(timingPoints[1]).toEqual({
            time: 10000,
            bpm: 180,
            meter: 4,
            sound: kiai,
        });
        expect(svPoints[1]).toEqual({
            time: 10000,
            multiplier: 1.5,
            sound: kiai,
        });
        expect(activeSvAt(timingPoints, svPoints, 12000)).toBe(1.5);
    });

    it("adds nothing when a red line is there or the grid does not change", () => {
        const onAnchor = makeChart({
            timingPoints: [
                { time: 0, bpm: 150, meter: 4 },
                { time: 10000, bpm: 150, meter: 4 },
            ],
        });
        expect(
            remapChartBpm(onAnchor, options).chart.timingPoints.map(
                (tp) => tp.bpm,
            ),
        ).toEqual([150, 180]);

        const single = makeChart({
            timingPoints: [{ time: 0, bpm: 150, meter: 4 }],
            notes: [{ id: 1, type: "rice", lane: 0, time: 10405 }],
        });
        const quantized = remapChartBpm(single, {
            ...options,
            targetBpm: 150,
            quantizeSourceDivisor: 4,
        });
        expect(quantized.chart.timingPoints).toHaveLength(1);
        const noTiming = remapChartBpm(single, {
            ...options,
            updateTiming: false,
        });
        expect(noTiming.chart.timingPoints).toHaveLength(1);
    });
});

describe("shiftChartOffset", () => {
    it("shifts a dense stream without self-collisions across multiple BPM sections", () => {
        const chart = makeChart({
            timingPoints: [
                { time: 0, bpm: 120, meter: 4 },
                { time: 1000, bpm: 180, meter: 4 },
            ],
            svPoints: [{ time: 500, multiplier: 0.8 }],
            notes: [
                { id: 1, type: "rice", lane: 0, time: 500 },
                { id: 2, type: "rice", lane: 0, time: 600 },
                { id: 3, type: "rice", lane: 0, time: 700 },
            ],
        });

        // Shifting by +100 ms lands note 1 on note 2's old spot and note 2 on note 3's old spot
        const res = shiftChartOffset(chart, {
            scope: "full",
            deltaMs: 100,
            updateTiming: true,
        });

        expect(res.changed).toBe(true);
        expect(res.movedNotes).toBe(3);
        expect(res.skippedCollision).toBe(0);
        expect(res.chart.notes.map((n) => n.time)).toEqual([600, 700, 800]);
        expect(res.chart.timingPoints.map((tp) => tp.time)).toEqual([
            100, 1100,
        ]);
        expect(res.chart.svPoints[0].time).toBe(600);
    });

    it("moves an LN together with the rices on its body", () => {
        const chart = makeChart({
            notes: [
                { id: 1, type: "ln", lane: 0, time: 1000, release: 2000 },
                { id: 2, type: "rice", lane: 0, time: 1502 },
            ],
        });
        for (const deltaMs of [100, -100]) {
            const res = shiftChartOffset(chart, {
                scope: "full",
                deltaMs,
                updateTiming: false,
            });
            expect(res.skippedCollision).toBe(0);
            expect(res.chart.notes).toMatchObject([
                { time: 1000 + deltaMs, release: 2000 + deltaMs },
                { time: 1502 + deltaMs },
            ]);
        }
        const snapped = resnapChartNotes(chart, {
            scope: "full",
            divisors: [4],
            maxToleranceMs: 15,
            snapHoldTails: true,
        });
        expect(snapped.skippedCollision).toBe(0);
        expect(snapped.chart.notes[1].time).toBe(1500);

        // A rice that would only now land on the LN still collides
        const apart = makeChart({
            notes: [
                { id: 1, type: "ln", lane: 0, time: 1000, release: 2000 },
                { id: 2, type: "rice", lane: 0, time: 2100 },
            ],
        });
        const alone = shiftChartOffset(apart, {
            scope: "selection",
            selectedIds: new Set([2]),
            deltaMs: -500,
            updateTiming: false,
        });
        expect(alone.skippedCollision).toBe(1);
    });

    it("skips notes that would shift below 0 ms", () => {
        const chart = makeChart({
            notes: [
                { id: 1, type: "rice", lane: 0, time: 10 },
                { id: 2, type: "rice", lane: 1, time: 200 },
            ],
        });

        const res = shiftChartOffset(chart, {
            scope: "full",
            deltaMs: -50,
            updateTiming: false,
        });

        expect(res.movedNotes).toBe(1);
        expect(res.skippedOutOfBounds).toBe(1);
        expect(res.chart.notes.find((n) => n.id === 1)?.time).toBe(10);
        expect(res.chart.notes.find((n) => n.id === 2)?.time).toBe(150);
    });
});
