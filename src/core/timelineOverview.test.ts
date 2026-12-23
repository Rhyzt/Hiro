import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import type { Note, SmTimingData } from "./model";
import {
    buildDensityGraph,
    densityColorAt,
    densityTierIndex,
    DENSITY_TIER_RGB,
    findBookmarkNear,
    nextBookmark,
    overviewTimeToX,
    overviewXToTime,
    prevBookmark,
    toggleBookmark,
    PREV_BOOKMARK_GRACE_MS,
} from "./timelineOverview";
import { mergeEditorBookmarks, parseBookmarks } from "./formats/osu";

describe("densityTierIndex", () => {
    it("steps one tier every 10 NPS", () => {
        expect(densityTierIndex(0)).toBe(0);
        expect(densityTierIndex(9.9)).toBe(0);
        expect(densityTierIndex(10)).toBe(1);
        expect(densityTierIndex(25)).toBe(2);
        expect(densityTierIndex(69)).toBe(6);
    });

    it("caps every density from 70 NPS up at the last tier", () => {
        const last = DENSITY_TIER_RGB.length - 1;
        expect(last).toBe(7);
        expect(densityTierIndex(70)).toBe(last);
        expect(densityTierIndex(140)).toBe(last);
    });

    it("treats invalid values as the lowest tier", () => {
        expect(densityTierIndex(-5)).toBe(0);
        expect(densityTierIndex(Number.NaN)).toBe(0);
    });
});

describe("densityColorAt", () => {
    it("uses the exact tier color at each 10 NPS step", () => {
        expect(densityColorAt(0)).toEqual([...DENSITY_TIER_RGB[0]]);
        expect(densityColorAt(10)).toEqual([...DENSITY_TIER_RGB[1]]);
        expect(densityColorAt(30)).toEqual([...DENSITY_TIER_RGB[3]]);
    });

    it("blends between neighbor tiers", () => {
        const [a, b] = [DENSITY_TIER_RGB[1], DENSITY_TIER_RGB[2]];
        const mid = densityColorAt(15);
        for (let i = 0; i < 3; i++) {
            expect(mid[i]).toBe(Math.round((a[i] + b[i]) / 2));
        }
    });

    it("keeps the last color from 70 NPS up", () => {
        const last = [...DENSITY_TIER_RGB[DENSITY_TIER_RGB.length - 1]];
        expect(densityColorAt(70)).toEqual(last);
        expect(densityColorAt(120)).toEqual(last);
    });
});

describe("timelineOverview", () => {
    it("computes sliding 1-second NPS split into rice and LN", () => {
        const notes: Note[] = [
            { id: 1, type: "rice", lane: 0, time: 1000 },
            { id: 2, type: "rice", lane: 1, time: 1200 },
            { id: 3, type: "ln", lane: 2, time: 1400, release: 2000 },
            { id: 4, type: "rice", lane: 3, time: 1600 },
        ];
        // 10 buckets across 10,000 ms -> bucket 1 center is 1500 ms (window 1000..2000)
        const graph = buildDensityGraph({ notes }, 10000, 10);
        expect(graph.points).toHaveLength(10);
        expect(graph.points[1]).toMatchObject({
            riceNps: 3,
            lnNps: 1,
            totalNps: 4,
        });
        expect(graph.maxNps).toBe(4);
        // Farther bucket (center 8500 ms) is empty
        expect(graph.points[8].totalNps).toBe(0);
    });

    it("only counts the notes that are played", () => {
        const notes: Note[] = [
            { id: 1, type: "rice", lane: 0, time: 1000 },
            { id: 2, type: "rice", lane: 1, time: 1200, fake: true },
            { id: 3, type: "ln", lane: 2, time: 1300, release: 1700, fake: true },
            { id: 4, type: "rice", lane: 2, time: 1400, warped: true },
            { id: 5, type: "mine", lane: 3, time: 1600 },
        ];
        const graph = buildDensityGraph({ notes }, 10000, 10);
        expect(graph.points[1]).toMatchObject({
            riceNps: 1,
            lnNps: 0,
            totalNps: 1,
        });
        expect(graph.maxNps).toBe(1);
        // The window leaves the skipped notes behind without going negative
        expect(graph.points[8].totalNps).toBe(0);
    });

    it("skips notes inside a #FAKES range", () => {
        const smTiming: SmTimingData = {
            offsetSec: 0,
            bpms: [{ beat: 0, value: 120 }],
            stops: [],
            delays: [],
            warps: [],
            scrolls: [],
            speeds: [],
            fakes: [{ beat: 4, value: 4 }],
            tickcounts: [],
            combos: [],
            timeSignatures: [],
        };
        const notes: Note[] = [
            { id: 1, type: "rice", lane: 0, time: 1000 },
            { id: 2, type: "rice", lane: 1, time: 2500 },
        ];
        const graph = buildDensityGraph({ notes, smTiming }, 5000, 5);
        expect(graph.points.map((p) => p.totalNps)).toEqual([1, 1, 0, 0, 0]);
    });

    it("round-trips X <-> time coordinates and clamps out of bounds", () => {
        const x = overviewTimeToX(2500, 10000, 412, 6);
        expect(x).toBeCloseTo(106, 5);
        expect(overviewXToTime(x, 10000, 412, 6)).toBeCloseTo(2500, 5);
        expect(overviewXToTime(-50, 10000, 412, 6)).toBe(0);
        expect(overviewXToTime(999, 10000, 412, 6)).toBe(10000);
    });

    it("toggles and navigates bookmarks in sorted order", () => {
        const c1 = toggleBookmark(demoChart, 5000);
        const c2 = toggleBookmark(c1, 1500);
        const c3 = toggleBookmark(c2, 9000);
        expect(c3.bookmarks).toEqual([1500, 5000, 9000]);

        // Toggling within tolerance removes the existing bookmark
        const c4 = toggleBookmark(c3, 5010);
        expect(c4.bookmarks).toEqual([1500, 9000]);
        expect(findBookmarkNear(c4.bookmarks, 1505)).toBe(0);

        expect(nextBookmark(c3.bookmarks, 0)).toBe(1500);
        expect(nextBookmark(c3.bookmarks, 1500)).toBe(5000);
        expect(nextBookmark(c3.bookmarks, 9000)).toBeNull();

        expect(
            prevBookmark(c3.bookmarks, 9000 + PREV_BOOKMARK_GRACE_MS + 50),
        ).toBe(9000);
        expect(
            prevBookmark(c3.bookmarks, 9000 + PREV_BOOKMARK_GRACE_MS - 50),
        ).toBe(5000);
        expect(prevBookmark(c3.bookmarks, 5000)).toBe(1500);
        expect(prevBookmark(c3.bookmarks, 1500)).toBeNull();
    });

    it("parses and merges [Editor] Bookmarks lines cleanly", () => {
        const parsed = parseBookmarks([
            "DistanceSpacing: 1",
            "Bookmarks: 4000, 1000, 4000, invalid, -5",
            "BeatDivisor: 4",
        ]);
        expect(parsed).toEqual([1000, 4000]);

        const merged = mergeEditorBookmarks(
            ["Bookmarks: 500", "BeatDivisor: 4"],
            [1200, 3400],
        );
        expect(merged).toEqual(["Bookmarks: 1200,3400", "BeatDivisor: 4"]);

        const cleared = mergeEditorBookmarks(merged, []);
        expect(cleared).toEqual(["BeatDivisor: 4"]);
    });
});
