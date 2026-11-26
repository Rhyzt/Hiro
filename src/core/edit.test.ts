import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { breakConflicts } from "./checks";
import { addNote, noteAt, removeNote } from "./edit";
import { commit, createHistory, redo, undo } from "./history";

describe("addNote", () => {
    it("adds a rice with a new id and keeps the notes sorted", () => {
        const chart = addNote(demoChart, 0, 600, 600);
        const added = chart.notes.find((n) => n.time === 600);
        expect(added).toMatchObject({ type: "rice", lane: 0, id: 9 });
        const times = chart.notes.map((n) => n.time);
        expect(times).toEqual([...times].sort((a, b) => a - b));
    });

    it("creates a long note when the range has length", () => {
        const chart = addNote(demoChart, 3, 1500, 2000);
        const ln = chart.notes.find((n) => n.lane === 3 && n.time === 1500);
        expect(ln).toMatchObject({ type: "ln", release: 2000 });
    });

    it("ignores a note on top of another one, or inside a long note", () => {
        expect(addNote(demoChart, 0, 500, 500)).toBe(demoChart); // same spot
        expect(addNote(demoChart, 0, 1700, 1700)).toBe(demoChart); // inside the long note
    });
});

describe("removeNote and noteAt", () => {
    it("removes by id without touching the original chart", () => {
        expect(removeNote(demoChart, 1).notes).toHaveLength(7);
        expect(demoChart.notes).toHaveLength(8);
    });

    it("finds the note under a time, including the body of a long note", () => {
        expect(noteAt(demoChart.notes, 0, 1800, 20)?.type).toBe("ln");
        expect(noteAt(demoChart.notes, 0, 1200, 20)).toBeUndefined();
    });
});

describe("history", () => {
    it("undoes and redoes", () => {
        let h = createHistory(1);
        h = commit(h, 2);
        h = commit(h, 3);
        h = undo(h);
        expect(h.present).toBe(2);
        h = redo(h);
        expect(h.present).toBe(3);
    });

    it("clears the future after a new edit", () => {
        let h = createHistory("a");
        h = commit(h, "b");
        h = undo(h);
        h = commit(h, "c");
        expect(h.present).toBe("c");
        expect(h.future).toEqual([]);
    });

    it("ignores an edit that changed nothing", () => {
        const h = createHistory(demoChart);
        expect(commit(h, demoChart)).toBe(h);
    });

    it("keeps at most 200 undo steps", () => {
        let h = createHistory(0);
        for (let i = 1; i <= 250; i++) h = commit(h, i);
        expect(h.past).toHaveLength(200);
    });
});

describe("breakConflicts", () => {
    it("finds the breaks that contain notes", () => {
        expect(breakConflicts(demoChart)).toEqual([]);
        const bad = { ...demoChart, breaks: [{ start: 2000, end: 2600 }] };
        expect(breakConflicts(bad)).toEqual([{ start: 2000, end: 2600 }]);
    });
});