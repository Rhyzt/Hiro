import { describe, expect, it } from "vitest";
import {
    addNote,
    addRiceGrid,
    copyNotes,
    moveNotes,
    pasteNotes,
    removeNotes,
    resizeNote,
} from "./edit";
import type { Chart, ChartFormat, Note, SmTimingData } from "./model";
import type { ChartSection } from "./sections";
import {
    countNotesPastSongEnd,
    keepNotesInSong,
    movesPastSongEnd,
    trimNotesPastSongEnd,
} from "./songEnd";

const END = 10000;

const smTiming: SmTimingData = {
    offsetSec: 0,
    bpms: [{ beat: 0, value: 120 }],
    stops: [],
    delays: [],
    warps: [],
    scrolls: [],
    speeds: [],
    fakes: [],
    tickcounts: [],
    combos: [],
    timeSignatures: [],
};

function chartOf(notes: Note[], format: ChartFormat = "osu"): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "",
            artist: "",
            mapper: "",
            diffName: "",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        original: { format } as Chart["original"],
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
        ...(format === "sm" || format === "ssc" ? { smTiming } : {}),
    };
}

const inside: Note = { id: 1, type: "rice", lane: 0, time: 9500 };
const crossing: Note = {
    id: 2,
    type: "ln",
    lane: 1,
    time: 9000,
    release: 12000,
    hitSound: 2,
};
const outside: Note = { id: 3, type: "rice", lane: 2, time: 11000 };

describe("notes after the end of the song", () => {
    it("counts notes and long note tails past the end", () => {
        const chart = chartOf([crossing, inside, outside]);
        expect(countNotesPastSongEnd(chart, END)).toBe(2);
        // No song loaded: nothing to compare with
        expect(countNotesPastSongEnd(chart, 0)).toBe(0);
        // Rounding to whole ms is not past the end
        const edge = chartOf([{ ...inside, time: 10001 }]);
        expect(countNotesPastSongEnd(edge, 10000.4)).toBe(0);
    });

    it("removes the notes and shortens the long notes", () => {
        const chart = chartOf([crossing, inside, outside]);
        const res = trimNotesPastSongEnd(chart, 10000.7);
        expect(res).toMatchObject({ removed: 1, shortened: 1, locked: 0 });
        expect(res.chart.notes).toEqual([{ ...crossing, release: 10000 }, inside]);
        expect(countNotesPastSongEnd(res.chart, 10000.7)).toBe(0);
        // Nothing left to do: the same chart
        expect(trimNotesPastSongEnd(res.chart, 10000.7).chart).toBe(res.chart);
    });

    it("makes a normal note of a hold that starts at the very end", () => {
        const chart = chartOf([{ ...crossing, time: 10000 }]);
        const [note] = trimNotesPastSongEnd(chart, END).chart.notes;
        expect(note).toEqual({
            id: 2,
            type: "rice",
            lane: 1,
            time: 10000,
            hitSound: 2,
        });
    });

    it("ends StepMania holds on a row inside the song", () => {
        const chart = chartOf([{ ...crossing, smEndBeat: 24 }], "sm");
        // Rows are 10.4 ms apart: 10005 is between 10000 and 10010.4
        const [note] = trimNotesPastSongEnd(chart, 10005).chart.notes;
        expect(note).toMatchObject({ type: "ln", time: 9000 });
        expect((note as { release: number }).release).toBeCloseTo(10000, 6);
        expect(note.smEndBeat).toBeUndefined();
    });

    it("keeps the notes of locked sections", () => {
        const section = {
            id: "s",
            name: "End",
            start: 10500,
            end: 12500,
            color: "#fff",
            locked: true,
        } as unknown as ChartSection;
        const chart = chartOf([inside, outside]);
        const res = trimNotesPastSongEnd(chart, END, [section]);
        expect(res).toMatchObject({ removed: 0, shortened: 0, locked: 1 });
        expect(res.chart).toBe(chart);
    });
});

describe("keepNotesInSong", () => {
    const keep = (prev: Chart, next: Chart) => keepNotesInSong(prev, next, END);

    it("refuses to place a note after the end", () => {
        const chart = chartOf([inside]);
        expect(keep(chart, addNote(chart, 1, 11000, 11000))).toBe(chart);
        const ok = addNote(chart, 1, 9800, 9800);
        expect(keep(chart, ok)).toBe(ok);
        // Without a song there is no end to respect
        const free = addNote(chart, 1, 11000, 11000);
        expect(keepNotesInSong(chart, free, 0)).toBe(free);
    });

    it("keeps the part of a painted column that fits", () => {
        const chart = chartOf([]);
        const next = addRiceGrid(chart, [0], [9500, 10000, 10500, 11000]);
        expect(keep(chart, next).notes.map((n) => n.time)).toEqual([
            9500, 10000,
        ]);
    });

    it("ends a long note at the end of the song", () => {
        const chart = chartOf([inside]);
        const placed = keep(chart, addNote(chart, 1, 9000, 13000));
        expect(placed.notes.find((n) => n.lane === 1)).toMatchObject({
            time: 9000,
            release: 10000,
        });
        const stretched = keep(chart, resizeNote(chart, 1, 13000));
        expect(stretched.notes[0]).toMatchObject({ type: "ln", release: 10000 });
        // Already there: pulling the tail further changes nothing
        expect(keep(stretched, resizeNote(stretched, 1, 14000))).toBe(stretched);
    });

    it("refuses a move that takes a note out of the song", () => {
        const other: Note = { id: 5, type: "rice", lane: 3, time: 5000 };
        const chart = chartOf([other, inside]);
        const ids = new Set([1, 5]);
        expect(keep(chart, moveNotes(chart, ids, 0, 1000))).toBe(chart);
        const ln = chartOf([{ ...crossing, release: 9900 }]);
        expect(keep(ln, moveNotes(ln, new Set([2]), 0, 500))).toBe(ln);
        const ok = moveNotes(chart, ids, 0, 500);
        expect(keep(chart, ok)).toBe(ok);
    });

    it("pastes only what fits", () => {
        const chart = chartOf([
            { id: 1, type: "rice", lane: 0, time: 1000 },
            { id: 2, type: "rice", lane: 1, time: 2000 },
        ]);
        const clip = copyNotes(chart.notes, new Set([1, 2]));
        const partly = keep(chart, pasteNotes(chart, clip, 9500).chart);
        expect(partly.notes.map((n) => n.time)).toEqual([1000, 2000, 9500]);
        expect(keep(chart, pasteNotes(chart, clip, 12000).chart)).toBe(chart);
    });

    it("leaves notes that were already outside alone", () => {
        const chart = chartOf([crossing, inside, outside]);
        const other = addNote(chart, 3, 500, 500);
        expect(keep(chart, other)).toBe(other);
        const deleted = removeNotes(chart, new Set([3]));
        expect(keep(chart, deleted)).toBe(deleted);
        const back = moveNotes(chart, new Set([3]), 0, -500);
        expect(keep(chart, back)).toBe(back);
    });

    it("tells the ghosts of a move the same thing", () => {
        const by = (ms: number) => (n: Note) => ({ ...n, time: n.time + ms });
        expect(movesPastSongEnd([inside], by(1000), END)).toBe(true);
        expect(movesPastSongEnd([inside], by(200), END)).toBe(false);
        expect(movesPastSongEnd([outside], by(200), END)).toBe(false);
        expect(movesPastSongEnd([inside], by(1000), 0)).toBe(false);
    });
});
