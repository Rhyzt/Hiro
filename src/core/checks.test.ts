import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import {
    detectChartSnapDivisors,
    parseCheckPrefsStore,
    partitionIssuesByIgnored,
    runChartChecks,
    serializeCheckPrefsStore,
} from "./checks";
import type { Chart, Note } from "./model";

describe("runChartChecks", () => {
    it("passes cleanly on a well-formed snapped chart", () => {
        const clean: Chart = {
            ...demoChart,
            breaks: [],
        };
        expect(runChartChecks(clean)).toEqual([]);
    });

    it("detects break conflicts, overlapping notes, and negative timestamps as errors", () => {
        const broken: Chart = {
            ...demoChart,
            breaks: [{ start: 400, end: 900 }],
            notes: [
                { id: 1, type: "rice", lane: 0, time: -20 },
                { id: 2, type: "ln", lane: 1, time: 500, release: 1000 },
                { id: 3, type: "rice", lane: 1, time: 750 },
            ],
        };

        const issues = runChartChecks(broken);
        const errors = issues.filter((i) => i.severity === "error");
        expect(errors.map((e) => e.category)).toEqual(
            expect.arrayContaining(["breaks", "notes"]),
        );
        expect(errors.some((e) => e.id.startsWith("break-conflict-"))).toBe(
            true,
        );
        expect(errors.some((e) => e.id.startsWith("overlap-"))).toBe(true);
        expect(errors.some((e) => e.id.startsWith("note-neg-"))).toBe(true);
    });

    it("flags unsnapped notes, short LNs, tight LN release gaps, and missing metadata", () => {
        const messy: Chart = {
            ...demoChart,
            metadata: { ...demoChart.metadata, title: "", diffName: "" },
            breaks: [],
            notes: [
                // 120 BPM -> 1/16 is 31.25 ms; 515 ms is ~15 ms off-snap
                { id: 1, type: "rice", lane: 0, time: 515 },
                // Very short LN (25 ms)
                { id: 2, type: "ln", lane: 1, time: 1000, release: 1025 },
                // Tight gap after LN release (20 ms before next note in lane 2)
                { id: 3, type: "ln", lane: 2, time: 1500, release: 2000 },
                { id: 4, type: "rice", lane: 2, time: 2020 },
            ],
        };

        const issues = runChartChecks(messy);
        expect(issues.some((i) => i.id === "snap-head-1")).toBe(true);
        expect(issues.some((i) => i.id === "ln-short-2")).toBe(true);
        expect(issues.some((i) => i.id === "ln-gap-3-4")).toBe(true);
        expect(issues.some((i) => i.id === "meta-missing")).toBe(true);
    });

    it("accepts holds that take beats but no time (inside a warp)", () => {
        const hold = {
            id: 1,
            type: "ln" as const,
            lane: 0,
            time: 1000,
            release: 1000,
        };
        const idsOf = (note: Note) =>
            runChartChecks({ ...demoChart, breaks: [], notes: [note] }).map(
                (i) => i.id,
            );
        expect(idsOf({ ...hold, smBeat: 4.25, smEndBeat: 4.75 })).toEqual([]);
        expect(idsOf(hold)).toContain("ln-invalid-1");
    });

    it("accepts notes snapped to custom extraDivisors", () => {
        // 120 BPM -> 1/5 beat = 100 ms
        const quintuplet: Chart = {
            ...demoChart,
            breaks: [],
            notes: [{ id: 1, type: "rice", lane: 0, time: 100 }],
        };
        expect(
            runChartChecks(quintuplet).some((i) => i.category === "snap"),
        ).toBe(true);
        expect(
            runChartChecks(quintuplet, { extraDivisors: [5] }).some(
                (i) => i.category === "snap",
            ),
        ).toBe(false);
    });

    it("auto-detects repeated non-standard snap passages without hiding a single off-snap mistake", () => {
        // 120 BPM -> 1/5 beat = 100 ms; 3 distinct quintuplet timestamps = intentional passage
        const quintPassage: Chart = {
            ...demoChart,
            breaks: [],
            notes: [
                { id: 1, type: "rice", lane: 0, time: 100 },
                { id: 2, type: "rice", lane: 1, time: 200 },
                { id: 3, type: "rice", lane: 2, time: 300 },
            ],
        };
        expect(detectChartSnapDivisors(quintPassage)).toContain(5);
        expect(
            runChartChecks(quintPassage).some((i) => i.category === "snap"),
        ).toBe(false);
        expect(
            runChartChecks(quintPassage, {
                extraDivisors: [5],
                excludedDivisors: [5],
            }).some((i) => i.category === "snap"),
        ).toBe(true);
    });

    it("ignores warnings by stable ignoreKey while never silencing errors, and round-trips prefs", () => {
        const messy: Chart = {
            ...demoChart,
            breaks: [{ start: 400, end: 900 }],
            notes: [
                { id: 1, type: "rice", lane: 0, time: 515 },
                { id: 2, type: "ln", lane: 1, time: 1000, release: 1025 },
            ],
        };
        const all = runChartChecks(messy);
        const snapWarn = all.find((i) => i.id === "snap-head-1")!;
        const breakErr = all.find((i) => i.id === "break-conflict-0")!;

        const { active, ignored } = partitionIssuesByIgnored(
            all,
            new Set([snapWarn.ignoreKey, breakErr.ignoreKey]),
        );
        expect(ignored.map((i) => i.id)).toEqual(["snap-head-1"]);
        expect(active.some((i) => i.id === "break-conflict-0")).toBe(true);

        const store = {
            "d:/songs/set/chart.osu": {
                ignoredKeys: [snapWarn.ignoreKey],
                allowedSnaps: [5, 7],
                disabledAutoSnaps: [7],
            },
        };
        expect(parseCheckPrefsStore(serializeCheckPrefsStore(store))).toEqual(
            store,
        );
    });
});
