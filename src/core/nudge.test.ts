import { describe, expect, it } from "vitest";
import { nudgeNotesBySnap } from "./edit";
import { osuTimeMs, osuWholeMsNotes } from "./formats/osu";
import type { Chart } from "./model";
import type { ChartSection } from "./sections";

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

describe("nudgeNotesBySnap", () => {
    it("shifts selected rice and hold notes forward and backward by one active snap step", () => {
        const chart = makeChart({
            notes: [
                { id: 1, type: "rice", lane: 0, time: 1000 },
                { id: 2, type: "ln", lane: 1, time: 1125, release: 1375 },
                { id: 3, type: "rice", lane: 2, time: 2000 },
            ],
        });

        // 120 BPM -> 1/4 snap = 125 ms
        const movedFwd = nudgeNotesBySnap(chart, new Set([1, 2]), 4, 1);
        expect(movedFwd.notes[0]).toMatchObject({ id: 1, time: 1125 });
        expect(movedFwd.notes[1]).toMatchObject({
            id: 2,
            time: 1250,
            release: 1500,
        });
        expect(movedFwd.notes[2]).toMatchObject({ id: 3, time: 2000 });

        const movedBack = nudgeNotesBySnap(movedFwd, new Set([1, 2]), 4, -1);
        expect(movedBack.notes[0]).toMatchObject({ id: 1, time: 1000 });
        expect(movedBack.notes[1]).toMatchObject({
            id: 2,
            time: 1125,
            release: 1375,
        });
    });

    it("preserves relative phase when nudging off-grid notes (e.g. 1/6 pattern by 1/4)", () => {
        const step6 = 60000 / 120 / 6; // 83.333... ms
        const t1 = 1000 + step6;
        const t2 = 1000 + step6 * 2;
        const chart = makeChart({
            notes: [
                { id: 1, type: "rice", lane: 0, time: t1 },
                { id: 2, type: "rice", lane: 1, time: t2 },
            ],
        });

        const fwd = nudgeNotesBySnap(chart, new Set([1, 2]), 4, 1);
        expect(fwd.notes[0].time).toBeCloseTo(t1 + 125, 6);
        expect(fwd.notes[1].time).toBeCloseTo(t2 + 125, 6);

        const back = nudgeNotesBySnap(fwd, new Set([1, 2]), 4, -1);
        expect(back.notes[0].time).toBeCloseTo(t1, 6);
        expect(back.notes[1].time).toBeCloseTo(t2, 6);
    });

    it("keeps whole-ms notes (.osu / .qua) on their snap lines", () => {
        const timingPoints = [{ time: 0, bpm: 185, meter: 4 }]; // 81.08 ms
        for (const format of ["osu", "qua"] as const) {
            let chart = makeChart({
                original: { format } as Chart["original"],
                timingPoints,
                notes: [{ id: 1, type: "rice", lane: 0, time: 0 }],
            });
            const step = 60000 / 185 / 4;
            const nudge = (direction: 1 | -1) => {
                chart = osuWholeMsNotes(
                    nudgeNotesBySnap(chart, new Set([1]), 4, direction),
                );
            };
            for (let i = 1; i <= 100; i++) {
                nudge(1);
                expect(chart.notes[0].time, `${format} +${i}`).toBe(
                    osuTimeMs(i * step),
                );
            }
            for (let i = 99; i >= 0; i--) {
                nudge(-1);
                expect(chart.notes[0].time, `${format} -${i}`).toBe(
                    osuTimeMs(i * step),
                );
            }
        }
    });

    it("respects BPM boundaries when stepping forward and backward", () => {
        const chart = makeChart({
            timingPoints: [
                { time: 0, bpm: 120, meter: 4 }, // 1/4 = 125 ms
                { time: 1000, bpm: 240, meter: 4 }, // 1/4 = 62.5 ms
            ],
            notes: [{ id: 1, type: "rice", lane: 0, time: 1000 }],
        });

        const fwd = nudgeNotesBySnap(chart, new Set([1]), 4, 1);
        expect(fwd.notes[0].time).toBeCloseTo(1062.5, 6);

        const back = nudgeNotesBySnap(chart, new Set([1]), 4, -1);
        expect(back.notes[0].time).toBeCloseTo(875, 6);
    });

    it("blocks moves below 0 ms, collisions, and locked sections", () => {
        const locked: ChartSection[] = [
            {
                id: "sec-1",
                name: "Locked",
                start: 1100,
                end: 1500,
                locked: true,
                color: "#f0a85a",
            },
        ];

        const atZero = makeChart({
            notes: [{ id: 1, type: "rice", lane: 0, time: 0 }],
        });
        expect(nudgeNotesBySnap(atZero, new Set([1]), 4, -1)).toBe(atZero);

        const collision = makeChart({
            notes: [
                { id: 1, type: "rice", lane: 0, time: 500 },
                { id: 2, type: "rice", lane: 0, time: 625 },
            ],
        });
        expect(nudgeNotesBySnap(collision, new Set([1]), 4, 1)).toBe(collision);

        const intoLock = makeChart({
            sections: locked,
            notes: [{ id: 1, type: "rice", lane: 0, time: 1000 }],
        });
        expect(nudgeNotesBySnap(intoLock, new Set([1]), 4, 1, locked)).toBe(
            intoLock,
        );

        const mixed = makeChart({
            sections: locked,
            notes: [
                { id: 1, type: "rice", lane: 0, time: 500 },
                { id: 2, type: "rice", lane: 1, time: 1200 },
            ],
        });
        const movedMixed = nudgeNotesBySnap(
            mixed,
            new Set([1, 2]),
            4,
            1,
            locked,
        );
        expect(movedMixed.notes.find((n) => n.id === 1)?.time).toBe(625);
        expect(movedMixed.notes.find((n) => n.id === 2)?.time).toBe(1200);
    });
});
