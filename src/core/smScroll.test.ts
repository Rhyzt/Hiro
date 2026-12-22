import { describe, expect, it } from "vitest";
import type { Note, SmTimingData } from "./model";
import {
    buildSmScrollTrack,
    createSmScrollFrame,
    smBeatToY,
    smLastDrawnBeat,
    smNoteBeats,
    smNotesInBox,
    smSpeedAt,
    smVisibleBeatRanges,
    smYToBeat,
} from "./smScroll";
import { buildSmBeatClock, createEmptySmTiming } from "./smTiming";
import { buildSvTrack, svDeltaPos } from "./svEdit";

const SONG_END = 20_000;

// 120 BPM unless changed: one beat is 500 ms
function timing(patch: Partial<SmTimingData> = {}): SmTimingData {
    return { ...createEmptySmTiming(0, 120), ...patch };
}

// Distance from the receptors in beats, as StepMania counts it
function beatsAhead(t: SmTimingData, nowMs: number, beats: number[]): number[] {
    const track = buildSmScrollTrack(t, SONG_END);
    const frame = createSmScrollFrame(track, nowMs);
    return beats.map((b) => {
        const px = -smBeatToY(frame, b, 1, 0);
        return Math.round((px / track.msPerBeat) * 1e6) / 1e6 + 0;
    });
}

// Straight port of GetDisplayedBeat + GetDisplayedSpeedPercent, one segment at
// a time, to check the fast version against
function stepManiaOffset(t: SmTimingData, nowMs: number, beat: number): number {
    const clock = buildSmBeatClock(t);
    const row = (b: number) => Math.round(b * 48);
    const songBeat = clock.msToBeat(nowMs);

    const displayedBeat = (b: number): number => {
        if (t.scrolls.length === 0) return b;
        let displayed = 0;
        let lastBeat = 0;
        let lastRatio = 1;
        let result = 0;
        t.scrolls.forEach((s, i) => {
            const at = row(s.beat) / 48;
            displayed += (at - lastBeat) * lastRatio;
            lastBeat = at;
            lastRatio = s.value;
            if (i === 0 || at <= b) result = displayed + (b - at) * s.value;
        });
        return result;
    };

    const delayAt = (b: number) =>
        t.delays.find((d) => row(d.beat) === row(b))?.value ?? 0;
    const speedPercent = (): number => {
        if (t.speeds.length === 0) return 1;
        let index = 0;
        t.speeds.forEach((s, i) => {
            if (row(s.beat) <= row(songBeat)) index = i;
        });
        const seg = t.speeds[index];
        const now = nowMs / 1000;
        const start = clock.beatToMs(seg.beat) / 1000 - delayAt(seg.beat);
        const endBeat = seg.beat + seg.duration;
        const end =
            seg.unit === "seconds"
                ? start + seg.duration
                : clock.beatToMs(endBeat) / 1000 - delayAt(endBeat);
        const firstLasts = t.speeds[0].duration > 0;
        if (index === 0 && firstLasts && now < start) return 1;
        if (end >= now && (index > 0 || firstLasts)) {
            const prior = index === 0 ? 1 : t.speeds[index - 1].ratio;
            const used = end === start ? 1 : (now - start) / (end - start);
            return prior + used * (seg.ratio - prior);
        }
        return seg.ratio;
    };

    return (displayedBeat(beat) - displayedBeat(songBeat)) * speedPercent();
}

describe("StepMania scroll by beats", () => {
    it("keeps the beats of a warp on screen and jumps on reaching it", () => {
        const t = timing({ warps: [{ beat: 4, value: 2 }] });
        expect(beatsAhead(t, 0, [3, 4, 5, 6, 7])).toEqual([3, 4, 5, 6, 7]);
        expect(beatsAhead(t, 1999, [4, 6])).toEqual([0.002, 2.002]);
        // From one ms to the next the field moves the whole warp
        expect(beatsAhead(t, 2000, [4, 6, 7])).toEqual([-2, 0, 1]);
    });

    it("stops in the middle of a warp", () => {
        const t = timing({
            warps: [{ beat: 4, value: 4 }],
            stops: [{ beat: 6, value: 0.5 }],
        });
        expect(beatsAhead(t, 2200, [4, 6, 8])).toEqual([-2, 0, 2]);
        expect(beatsAhead(t, 2500, [4, 6, 8])).toEqual([-4, -2, 0]);
    });

    it("scales the whole field by the #SPEEDS ratio of the moment", () => {
        const t = timing({
            speeds: [
                { beat: 0, ratio: 1, duration: 0, unit: "beats" },
                { beat: 4, ratio: 2, duration: 0, unit: "beats" },
            ],
        });
        // Notes past beat 4 are not spread until the song gets there
        expect(beatsAhead(t, 0, [4, 5, 8])).toEqual([4, 5, 8]);
        expect(beatsAhead(t, 2000, [3, 4, 5, 8])).toEqual([-2, 0, 2, 8]);
    });

    it("ramps #SPEEDS over beats or seconds, from before a delay", () => {
        const t = timing({
            delays: [{ beat: 4, value: 1 }],
            speeds: [
                { beat: 0, ratio: 1, duration: 0, unit: "beats" },
                { beat: 4, ratio: 3, duration: 2, unit: "seconds" },
                { beat: 8, ratio: 1, duration: 2, unit: "beats" },
            ],
        });
        const { speeds, clock } = buildSmScrollTrack(t, SONG_END);
        const at = (ms: number) => smSpeedAt(speeds, clock.msToBeat(ms), ms);
        // The delay lasts 2000..3000 ms: the ramp starts with it
        expect(at(2000)).toBeCloseTo(1, 6);
        expect(at(2500)).toBeCloseTo(1.5, 6);
        expect(at(4000)).toBeCloseTo(3, 6);
        // Beat 8 is at 5000 ms: back to 1x during two beats
        expect(at(5500)).toBeCloseTo(2, 6);
        expect(at(6500)).toBeCloseTo(1, 6);
    });

    it("uses the first #SPEEDS and #SCROLLS before their beat", () => {
        const instant = timing({
            speeds: [{ beat: 4, ratio: 2, duration: 0, unit: "beats" }],
        });
        expect(beatsAhead(instant, 0, [1, 5])).toEqual([2, 10]);

        // A first ramp starts from 1x
        const ramp = timing({
            speeds: [{ beat: 4, ratio: 2, duration: 2, unit: "beats" }],
        });
        expect(beatsAhead(ramp, 0, [1])).toEqual([1]);
        expect(beatsAhead(ramp, 2500, [6])).toEqual([1.5]);

        const scroll = timing({ scrolls: [{ beat: 4, value: 2 }] });
        expect(beatsAhead(scroll, 0, [1, 4, 5])).toEqual([2, 8, 10]);
    });

    it("counts #SCROLLS inside a warp, also 0x and negative ones", () => {
        const t = timing({
            warps: [{ beat: 4, value: 2 }],
            scrolls: [
                { beat: 0, value: 1 },
                { beat: 4, value: 0.5 },
                { beat: 6, value: 0 },
                { beat: 7, value: -1 },
            ],
        });
        expect(beatsAhead(t, 0, [4, 5, 6, 7, 8])).toEqual([4, 4.5, 5, 5, 4]);
    });

    it("matches StepMania's formula on a chart mixing every gimmick", () => {
        const t = timing({
            bpms: [
                { beat: 0, value: 120 },
                { beat: 9, value: 200 },
                { beat: 14.5, value: 90 },
            ],
            stops: [
                { beat: 2, value: 0.4 },
                { beat: 7, value: 0.3 },
            ],
            delays: [
                { beat: 5, value: 0.25 },
                { beat: 12, value: 0.5 },
            ],
            warps: [
                { beat: 6, value: 2 },
                { beat: 16, value: 1.5 },
            ],
            scrolls: [
                { beat: 1, value: 1.5 },
                { beat: 4, value: -0.5 },
                { beat: 6.5, value: 0 },
                { beat: 10, value: 3 },
                { beat: 13.333, value: 1 },
            ],
            speeds: [
                { beat: 3, ratio: 0.5, duration: 1, unit: "beats" },
                { beat: 7, ratio: -1, duration: 0, unit: "beats" },
                { beat: 11, ratio: 2, duration: 1.2, unit: "seconds" },
                { beat: 12, ratio: 1, duration: 3, unit: "beats" },
            ],
        });
        const beats = Array.from({ length: 73 }, (_, i) => i / 4);
        for (let ms = -500; ms < 10_000; ms += 137) {
            const got = beatsAhead(t, ms, beats);
            beats.forEach((b, i) => {
                expect(got[i]).toBeCloseTo(stepManiaOffset(t, ms, b), 4);
            });
        }
    });

    it("scrolls charts with only BPM changes like osu! ones", () => {
        const t = timing({
            bpms: [
                { beat: 0, value: 120 },
                { beat: 8, value: 180 },
            ],
        });
        const track = buildSmScrollTrack(t, SONG_END);
        const sv = buildSvTrack(track.clock.timingPoints, [], SONG_END);
        for (const now of [0, 1900, 2300, 3300, 6000]) {
            const frame = createSmScrollFrame(track, now);
            for (const beat of [0, 3, 4, 5, 6, 7.5, 8, 12, 20]) {
                const ms = track.clock.beatToMs(beat);
                expect(-smBeatToY(frame, beat, 1, 0)).toBeCloseTo(
                    svDeltaPos(sv, now, ms),
                    3,
                );
            }
        }
    });

    it("finds the beat under a pixel, inside a warp and with any speed sign", () => {
        const at = (ratio: number, upscroll: boolean) => {
            const t = timing({
                warps: [{ beat: 4, value: 4 }],
                speeds: [{ beat: 0, ratio, duration: 0, unit: "beats" }],
            });
            const frame = createSmScrollFrame(
                buildSmScrollTrack(t, SONG_END),
                1000,
            );
            const y = smBeatToY(frame, 5.25, 0.4, 600, upscroll);
            return smYToBeat(frame, y, 0.4, 600, upscroll);
        };
        for (const upscroll of [false, true]) {
            expect(at(1, upscroll)).toBeCloseTo(5.25, 6);
            expect(at(2.5, upscroll)).toBeCloseTo(5.25, 6);
            expect(at(-1, upscroll)).toBeCloseTo(5.25, 6);
            // Everything sits on the receptors: the song beat
            expect(at(0, upscroll)).toBeCloseTo(2, 6);
        }
    });

    it("lists the beats in view", () => {
        const rangesOf = (patch: Partial<SmTimingData>, nowMs: number) =>
            smVisibleBeatRanges(
                createSmScrollFrame(
                    buildSmScrollTrack(timing(patch), SONG_END),
                    nowMs,
                ),
                -500,
                2000,
                1,
            );
        const speed = (ratio: number): Partial<SmTimingData> => ({
            speeds: [{ beat: 0, ratio, duration: 0, unit: "beats" }],
        });

        expect(rangesOf({}, 1000)).toEqual([{ start: 1, end: 6 }]);
        expect(rangesOf({ warps: [{ beat: 2, value: 4 }] }, 1000)).toEqual([
            { start: 5, end: 10 },
        ]);
        expect(rangesOf(speed(2), 1000)).toEqual([{ start: 1.5, end: 4 }]);
        expect(rangesOf(speed(-1), 1000)).toEqual([{ start: -2, end: 3 }]);
        expect(rangesOf(speed(0), 1000)).toEqual([
            { start: -Infinity, end: Infinity },
        ]);

        // Folded by a negative scroll: beats 12 to 20 come back into view
        const folded = rangesOf(
            {
                scrolls: [
                    { beat: 0, value: 1 },
                    { beat: 8, value: -1 },
                    { beat: 16, value: 1 },
                ],
            },
            0,
        );
        expect(folded).toEqual([
            { start: -1, end: 4 },
            { start: 12, end: 20 },
        ]);
    });

    it("stops drawing notes where StepMania does", () => {
        const lastOf = (patch: Partial<SmTimingData>, maxPx: number) => {
            const track = buildSmScrollTrack(timing(patch), SONG_END);
            return smLastDrawnBeat(createSmScrollFrame(track, 1000), maxPx, 1);
        };
        const speed = (ratio: number): Partial<SmTimingData> => ({
            speeds: [{ beat: 0, ratio, duration: 0, unit: "beats" }],
        });
        // The song is on beat 2, one beat is 500 px
        expect(lastOf({}, 2000)).toBeCloseTo(6, 3);
        expect(lastOf({ warps: [{ beat: 2, value: 4 }] }, 2000)).toBeCloseTo(
            10,
            3,
        );
        // Nothing leaves the field: 30 beats ahead, 16 at a low speed
        expect(lastOf({ scrolls: [{ beat: 0, value: 0 }] }, 2000)).toBeCloseTo(
            32,
            3,
        );
        expect(lastOf(speed(0.5), 1e6)).toBe(18);
        expect(lastOf(speed(0.5), 2000)).toBeCloseTo(10, 3);
    });

    it("selects the notes of a warp by beat", () => {
        const clock = buildSmBeatClock(timing({ warps: [{ beat: 4, value: 4 }] }));
        const tap = (id: number, lane: number, smBeat: number): Note => ({
            id,
            type: "rice",
            lane,
            time: 2000,
            smBeat,
        });
        const notes: Note[] = [
            tap(1, 0, 4),
            tap(2, 0, 5),
            tap(3, 1, 6),
            { ...tap(4, 0, 5.5), type: "ln", release: 2000, smEndBeat: 7 },
        ];
        const ids = (lanes: [number, number], beats: [number, number]) =>
            smNotesInBox(clock, notes, ...lanes, ...beats).map((n) => n.id);
        expect(ids([0, 3], [4.5, 5.2])).toEqual([2]);
        expect(ids([0, 3], [5.8, 6.2])).toEqual([3, 4]);
        expect(ids([1, 3], [0, 9])).toEqual([3]);
    });

    it("reads the beats of a note from what it saved, else from its time", () => {
        const clock = buildSmBeatClock(
            timing({ warps: [{ beat: 4, value: 4 }] }),
        );
        const hold: Note = {
            id: 1,
            type: "ln",
            lane: 0,
            time: 2000,
            release: 2000,
            smBeat: 4.25,
            smEndBeat: 4.75,
        };
        expect(smNoteBeats(clock, hold)).toEqual({ head: 4.25, tail: 4.75 });
        const tap: Note = { id: 2, type: "rice", lane: 0, time: 1000 };
        expect(smNoteBeats(clock, tap)).toEqual({ head: 2, tail: 2 });
    });

    it("builds and draws a huge gimmick chart quickly", () => {
        const t = timing();
        for (let i = 1; i <= 10_000; i++) {
            t.bpms.push({ beat: i, value: 120 + (i % 7) });
            t.stops.push({ beat: i + 0.5, value: 0.01 });
            t.scrolls.push({ beat: i, value: i % 2 ? 0.5 : -1 });
            t.speeds.push({ beat: i, ratio: 1 + (i % 3), duration: 0.5, unit: "beats" });
        }
        const start = performance.now();
        const track = buildSmScrollTrack(t, 5_000_000);
        for (let f = 0; f < 60; f++) {
            const frame = createSmScrollFrame(track, f * 16);
            const cursor = { segIdx: -1 };
            for (let b = 0; b < 10_000; b++) {
                smBeatToY(frame, b, 0.9, 600, false, cursor);
            }
        }
        expect(performance.now() - start).toBeLessThan(3_000);
    });
});
