import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import {
    addTimingPoint,
    computeTapBpm,
    removeTimingPoint,
    updateTimingPoint,
} from "./timingEdit";
import { gridLines } from "./grid";
import { stepSnap } from "./timing";

describe("timingEdit", () => {
    it("allows extreme and negative red-line BPMs safely without hanging grid or snap", () => {
        const extreme = addTimingPoint(demoChart, 1000, 1e100, 4);
        const withReturn = addTimingPoint(extreme, 1001, 120, 4);
        const withNeg = addTimingPoint(withReturn, 2000, -180, 4);

        expect(withNeg.timingPoints[1].bpm).toBe(1e100);
        expect(withNeg.timingPoints[3].bpm).toBe(-180);

        // Zero or NaN BPM is ignored on update
        expect(updateTimingPoint(withNeg, 1, { bpm: 0 })).toBe(withNeg);
        expect(updateTimingPoint(withNeg, 1, { bpm: Number.NaN })).toBe(
            withNeg,
        );

        // Grid and snap step must finish immediately without infinite loops
        const lines = gridLines(withNeg.timingPoints, 0, 3000, 4);
        expect(lines.length).toBeGreaterThan(0);
        expect(stepSnap(withNeg.timingPoints, 1000, 4, 1)).toBe(1001);
    });

    it("adds a timing point inheriting active BPM/meter and keeps sorted order", () => {
        const added = addTimingPoint(demoChart, 2000);
        expect(added.timingPoints).toHaveLength(2);
        expect(added.timingPoints[1]).toEqual({
            time: 2000,
            bpm: demoChart.timingPoints[0].bpm,
            meter: demoChart.timingPoints[0].meter,
        });

        // Duplicate time is ignored
        expect(addTimingPoint(added, 2000)).toBe(added);

        // Inserting earlier sorts it first
        const earlier = addTimingPoint(added, -50, 180, 3);
        expect(earlier.timingPoints[0]).toEqual({
            time: -50,
            bpm: 180,
            meter: 3,
        });
    });

    it("updates time, bpm and meter while preserving sound data and sorting", () => {
        const withTwo = addTimingPoint(
            {
                ...demoChart,
                timingPoints: [
                    {
                        time: 0,
                        bpm: 120,
                        meter: 4,
                        sound: {
                            sampleSet: 2,
                            sampleIndex: 1,
                            volume: 80,
                            effects: 0,
                        },
                    },
                ],
            },
            4000,
            150,
            4,
        );

        const updated = updateTimingPoint(withTwo, 0, {
            time: 6000,
            bpm: 175.5,
            meter: 3,
        });
        expect(updated.timingPoints[0].time).toBe(4000);
        expect(updated.timingPoints[1]).toMatchObject({
            time: 6000,
            bpm: 175.5,
            meter: 3,
            sound: { sampleSet: 2, sampleIndex: 1, volume: 80, effects: 0 },
        });
    });

    it("removes a timing point but refuses to delete the last one", () => {
        expect(removeTimingPoint(demoChart, 0)).toBe(demoChart);

        const withTwo = addTimingPoint(demoChart, 2000, 180, 4);
        const removed = removeTimingPoint(withTwo, 1);
        expect(removed.timingPoints).toHaveLength(1);
        expect(removed.timingPoints[0].time).toBe(
            demoChart.timingPoints[0].time,
        );
    });

    it("computes average BPM from tap timestamps", () => {
        expect(computeTapBpm([])).toBeNull();
        expect(computeTapBpm([1000])).toBeNull();
        // 500 ms interval -> 120 BPM
        expect(computeTapBpm([1000, 1500, 2000, 2500])).toBe(120);
        // 333.33 ms interval -> 180 BPM
        expect(computeTapBpm([0, 333.333, 666.667, 1000])).toBe(180);
    });
});
