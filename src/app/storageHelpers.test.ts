import { describe, expect, it } from "vitest";
import type { Chart } from "../core/model";
import { addSection } from "../core/sections";
import {
    formatClockHHMM,
    isMapStillShown,
    mapSectionStoreKey,
    patchSmRawText,
    pruneSelectedIds,
    sameSections,
} from "./storage";

function makeChart(overrides?: Partial<Chart>): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "T",
            artist: "A",
            mapper: "M",
            diffName: "D",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: [
            { id: 1, type: "rice", lane: 0, time: 0 },
            { id: 2, type: "rice", lane: 1, time: 500 },
        ],
        ...overrides,
    };
}

describe("storage helpers", () => {
    it("adds the chart index to section keys of multi-chart files", () => {
        expect(mapSectionStoreKey("C:/a.osu")).toBe("C:/a.osu");
        expect(mapSectionStoreKey("C:/a.ssc", 0)).toBe("C:/a.ssc#0");
        expect(mapSectionStoreKey("C:/a.ssc", 3)).toBe("C:/a.ssc#3");
    });

    it("compares section lists field by field", () => {
        const a = addSection([], { name: "Intro", start: 0, end: 1000 });
        const copy = a.map((s) => ({ ...s }));
        expect(sameSections(a, copy)).toBe(true);
        expect(sameSections(a, [])).toBe(false);
        expect(sameSections(a, [{ ...a[0], locked: !a[0].locked }])).toBe(
            false,
        );
        expect(sameSections(a, [{ ...a[0], end: 2000 }])).toBe(false);
        // Assigning a section is a change too
        const assigned = [
            { ...a[0], assignees: [{ uid: "ana", name: "Ana" }] },
        ];
        expect(sameSections(a, assigned)).toBe(false);
        expect(sameSections(assigned, assigned.map((s) => ({ ...s })))).toBe(
            true,
        );
        expect(sameSections(a, [{ ...a[0], assignees: [] }])).toBe(true);
    });

    it("drops selected ids of notes that no longer exist", () => {
        const chart = makeChart();
        const all = new Set([1, 2]);
        // Same object back when nothing changes, so React can skip work
        expect(pruneSelectedIds(chart, all)).toBe(all);
        const empty = new Set<number>();
        expect(pruneSelectedIds(chart, empty)).toBe(empty);
        expect([...pruneSelectedIds(chart, new Set([2, 9]))]).toEqual([2]);
    });

    it("replaces the raw text of .sm / .ssc charts only", () => {
        const osu = makeChart();
        expect(patchSmRawText(osu, "x")).toBe(osu);

        const [sm] = [
            makeChart({
                original: {
                    format: "sm",
                    rawText: "old",
                    chartIndex: 0,
                    stepType: "dance-single",
                    description: "",
                    difficultySlot: "Hard",
                    meter: 9,
                    radar: "0,0,0,0,0",
                    initialTitle: "T",
                    hasSubtitle: false,
                    hasStopsOrDelays: false,
                    initialTimingPoints: [],
                },
            }),
        ];
        const patched = patchSmRawText(sm, "new");
        expect(patched).not.toBe(sm);
        expect(patched.original).toMatchObject({
            format: "sm",
            rawText: "new",
        });
    });

    it("tells when another map took the place of the one being saved", () => {
        const started = { token: 3, entryKey: "C:/a.osu" };
        expect(isMapStillShown(started, 3, { entryKey: "C:/a.osu" })).toBe(true);
        expect(isMapStillShown(started, 4, { entryKey: "C:/b.osu" })).toBe(false);
        expect(isMapStillShown(started, 4, null)).toBe(false);
        // Closed and opened again: its history and saved chart are new ones
        expect(isMapStillShown(started, 5, { entryKey: "C:/a.osu" })).toBe(false);
        // The token moves a moment before the session does
        expect(isMapStillShown(started, 3, { entryKey: "C:/b.osu" })).toBe(false);
    });

    it("formats a clock time as HH:MM", () => {
        expect(formatClockHHMM(new Date(2026, 0, 1, 7, 5))).toBe("07:05");
        expect(formatClockHHMM(new Date(2026, 0, 1, 23, 59))).toBe("23:59");
    });
});
