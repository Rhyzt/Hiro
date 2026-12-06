import { describe, expect, it } from "vitest";
import {
    buildSvTrack,
    createSvAnchor,
    svDeltaPos,
    svDeltaPosAnchored,
    svTimeToY,
    svTimeToYAnchored,
    svVisibleTimeRanges,
} from "./svEdit";
import type { SVPoint, TimingPoint } from "./model";

describe("SV block index and anchored projection", () => {
    it("matches unindexed projection exactly across 20k negative/0x/teleport SVs", () => {
        const timingPoints: TimingPoint[] = [{ time: 0, bpm: 180, meter: 4 }];
        const svPoints: SVPoint[] = [];

        for (let i = 0; i < 20_000; i++) {
            const t = i * 10;
            let mult = 1;
            if (i % 500 === 250) mult = 1e20;
            else if (i % 500 === 251) mult = -1e20;
            else if (i % 17 === 0) mult = 0;
            else if (i % 5 === 0) mult = -1.5;
            else mult = 0.5 + (i % 7) * 0.35;
            svPoints.push({ time: t, multiplier: mult });
        }

        const track = buildSvTrack(timingPoints, svPoints, 200_000);
        expect(track.monotonic).toBe(false);
        expect(track.blocks && track.blocks.length).toBeGreaterThan(100);

        const anchorTime = 95_432;
        const anchor = createSvAnchor(track, anchorTime);

        for (const probe of [0, 25_000, 95_432, 95_800, 120_000, 199_990]) {
            expect(svDeltaPosAnchored(anchor, probe)).toBeCloseTo(
                svDeltaPos(track, anchorTime, probe),
                6,
            );
            expect(
                svTimeToYAnchored(anchor, probe, 0.8, 500, false),
            ).toBeCloseTo(
                svTimeToY(track, probe, anchorTime, 0.8, 500, false),
                6,
            );
        }

        // Block-indexed svVisibleTimeRanges must match unindexed scan identically
        const unindexed = { ...track, blocks: undefined };
        const fastRanges = svVisibleTimeRanges(track, anchorTime, -400, 900);
        const refRanges = svVisibleTimeRanges(unindexed, anchorTime, -400, 900);
        expect(fastRanges).toEqual(refRanges);
    });
});
