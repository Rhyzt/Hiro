import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import {
    activeSvAt,
    addSvPoint,
    buildSvTrack,
    removeSvPoint,
    svTimeToY,
    svYToTime,
    updateSvPoint,
    dominantBpm,
    svDeltaPos,
    svVisibleTimeRanges,
} from "./svEdit";

describe("svEdit", () => {
    it("keeps normal spacing after a 1e100 BPM teleport and cancels opposite jumps", () => {
        const reds = [
            { time: 0, bpm: 120, meter: 4 },
            { time: 1000, bpm: 1e100, meter: 4 },
            { time: 1001, bpm: 120, meter: 4 },
        ];
        expect(dominantBpm(reds, 10000)).toBe(120);

        const track = buildSvTrack(reds, [], 10000);
        // After the 1e100 spike, notes at 2000ms and 2500ms must stay 500ms apart (not collapsed!)
        expect(svDeltaPos(track, 2000, 2500)).toBeCloseTo(500, 5);
        expect(svTimeToY(track, 2500, 2000, 0.5, 600)).toBeCloseTo(350, 5);

        // Opposite +1e100 and -1e100 pulses cancel cleanly
        const canceling = buildSvTrack(
            [
                { time: 0, bpm: 120, meter: 4 },
                { time: 1000, bpm: 1e100, meter: 4 },
                { time: 1001, bpm: -1e100, meter: 4 },
                { time: 1002, bpm: 120, meter: 4 },
            ],
            [],
            5000,
        );
        expect(svDeltaPos(canceling, 500, 1502)).toBeCloseTo(1000, 3);
    });

    it("supports negative and 0x SVs with folded visible time ranges", () => {
        const reds = [{ time: 0, bpm: 120, meter: 4 }];
        const greens = [
            { time: 1000, multiplier: 0 },
            { time: 1500, multiplier: -1 },
            { time: 2500, multiplier: 1 },
        ];
        const track = buildSvTrack(reds, greens, 5000);

        // Frozen during 0x SV
        expect(svDeltaPos(track, 1000, 1500)).toBe(0);
        // Reverses during -1x SV: 1500..2500 moves -1000 back to pos 0
        expect(svDeltaPos(track, 0, 2500)).toBeCloseTo(0, 5);
        expect(track.monotonic).toBe(false);

        const ranges = svVisibleTimeRanges(track, 500, -100, 100);
        // Both ~500ms and ~2000ms (folded back) overlap the window around pos 500
        expect(ranges.some((r) => r.start <= 500 && r.end >= 500)).toBe(true);
        expect(ranges.some((r) => r.start <= 2000 && r.end >= 2000)).toBe(true);
    });

    it("adds, updates, and removes green lines while preserving sound data", () => {
        const withOne = addSvPoint(demoChart, 1000, 1.5);
        expect(withOne.svPoints).toEqual([{ time: 1000, multiplier: 1.5 }]);

        // Duplicate timestamp is ignored
        expect(addSvPoint(withOne, 1000, 2)).toBe(withOne);

        // Inheriting active multiplier at later time
        const withTwo = addSvPoint(withOne, 2000);
        expect(withTwo.svPoints[1]).toEqual({ time: 2000, multiplier: 1.5 });

        const withSound = {
            ...withTwo,
            svPoints: withTwo.svPoints.map((sv, i) =>
                i === 0
                    ? {
                          ...sv,
                          sound: {
                              sampleSet: 2,
                              sampleIndex: 1,
                              volume: 70,
                              effects: 1,
                          },
                      }
                    : sv,
            ),
        };
        const updated = updateSvPoint(withSound, 0, {
            time: 3000,
            multiplier: 0.5,
        });
        expect(updated.svPoints[0].time).toBe(2000);
        expect(updated.svPoints[1]).toMatchObject({
            time: 3000,
            multiplier: 0.5,
            sound: { sampleSet: 2, sampleIndex: 1, volume: 70, effects: 1 },
        });

        const cleared = removeSvPoint(removeSvPoint(updated, 1), 0);
        expect(cleared.svPoints).toEqual([]);
    });

    it("resets active SV to 1.0 on red lines unless a green line shares the timestamp", () => {
        const reds = [
            { time: 0, bpm: 120, meter: 4 },
            { time: 2000, bpm: 180, meter: 4 },
            { time: 4000, bpm: 120, meter: 4 },
        ];
        const greens = [
            { time: 1000, multiplier: 2 },
            { time: 4000, multiplier: 0.5 },
        ];

        expect(activeSvAt(reds, greens, 500)).toBe(1);
        expect(activeSvAt(reds, greens, 1500)).toBe(2);
        expect(activeSvAt(reds, greens, 2500)).toBe(1); // reset by red at 2000
        expect(activeSvAt(reds, greens, 4000)).toBe(0.5); // tie at 4000: green wins
    });

    it("integrates SV multipliers and BPM changes and round-trips Y <-> time", () => {
        const reds = [{ time: 0, bpm: 120, meter: 4 }];
        const greens = [
            { time: 1000, multiplier: 2 },
            { time: 2000, multiplier: 0.5 },
        ];
        const track = buildSvTrack(reds, greens, 5000);

        // At currentTime = 0, hitY = 600, pxPerMs = 0.5:
        // 0..1000 ms @ 1x -> 1000 pos -> y = 600 - 500 = 100
        expect(svTimeToY(track, 1000, 0, 0.5, 600)).toBeCloseTo(100, 5);
        // 1000..1500 ms @ 2x -> +1000 pos -> total 2000 -> y = 600 - 1000 = -400
        expect(svTimeToY(track, 1500, 0, 0.5, 600)).toBeCloseTo(-400, 5);

        for (const t of [-250, 0, 750, 1400, 2600]) {
            const y = svTimeToY(track, t, 500, 0.5, 600);
            expect(svYToTime(track, y, 500, 0.5, 600)).toBeCloseTo(t, 5);
        }
    });
});
