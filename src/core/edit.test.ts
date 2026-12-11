import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { breakConflicts } from "./checks";
import {
    breakMerge,
    commit,
    commitChart,
    commitSelection,
    createEditorHistory,
    createHistory,
    MAX_UNDO_STEPS,
    redo,
    undo,
} from "./history";
import {
    addNote,
    addRiceGrid,
    addRices,
    copyNotes,
    isOnLnTail,
    mirrorNotes,
    moveNote,
    moveNotes,
    moveNotesFrom,
    noteAt,
    notesInBox,
    pasteNotes,
    removeFakeNotes,
    removeNote,
    removeNotes,
    resizeNote,
    toggleNote,
} from "./edit";
import type { Chart } from "./model";

describe("removeFakeNotes", () => {
    const chart: Chart = {
        ...demoChart,
        notes: [
            { id: 1, type: "rice", lane: 0, time: 100, fake: true },
            { id: 2, type: "rice", lane: 1, time: 500, fake: true },
            { id: 3, type: "rice", lane: 2, time: 900 },
        ],
    };

    it("deletes every fake note and keeps the real ones", () => {
        const res = removeFakeNotes(chart);
        expect(res.removed).toBe(2);
        expect(res.locked).toBe(0);
        expect(res.chart.notes.map((n) => n.id)).toEqual([3]);
    });

    it("keeps fakes inside locked sections", () => {
        const res = removeFakeNotes(chart, [
            {
                id: "s",
                name: "Lock",
                start: 400,
                end: 600,
                locked: true,
                color: "#ffffff",
            },
        ]);
        expect(res.removed).toBe(1);
        expect(res.locked).toBe(1);
        expect(res.chart.notes.map((n) => n.id)).toEqual([2, 3]);
    });

    it("returns the same chart when there are no fakes", () => {
        const res = removeFakeNotes(demoChart);
        expect(res.chart).toBe(demoChart);
        expect(res.removed).toBe(0);
    });
});

describe("toggleNote", () => {
    it("places a rice on an empty spot and removes it on a second press", () => {
        const added = toggleNote(demoChart, 1, 625);
        expect(added.notes).toHaveLength(demoChart.notes.length + 1);

        const removed = toggleNote(added, 1, 625);
        expect(removed.notes).toHaveLength(demoChart.notes.length);
    });

    it("removes an existing LN when toggled on its body or head", () => {
        // Lane 0 has an LN covering 1500..2000
        const removed = toggleNote(demoChart, 0, 1750);
        expect(removed.notes).toHaveLength(demoChart.notes.length - 1);
    });
});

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

describe("addRices", () => {
    it("places rices at every free time and skips occupied spots", () => {
        // Lane 0 already has a rice at 500
        const chart = addRices(demoChart, 0, [500, 625, 750]);
        expect(chart.notes).toHaveLength(demoChart.notes.length + 2);
        expect(
            chart.notes.filter((n) => n.lane === 0 && n.time === 625),
        ).toHaveLength(1);
        expect(
            chart.notes.filter((n) => n.lane === 0 && n.time === 750),
        ).toHaveLength(1);
    });

    it("returns the same chart if every time is already taken", () => {
        expect(addRices(demoChart, 0, [500, 1700])).toBe(demoChart);
    });
});

describe("addRiceGrid", () => {
    it("fills every free lane × time pair as a single edit", () => {
        const empty = { ...demoChart, notes: [] };
        const chart = addRiceGrid(empty, [0, 1, 2, 3], [100, 200, 300, 400]);
        expect(chart.notes).toHaveLength(16);
        const ids = new Set(chart.notes.map((n) => n.id));
        expect(ids.size).toBe(16);
        expect(chart.notes.every((n) => n.type === "rice")).toBe(true);
    });

    it("skips occupied spots and lanes outside the keymode", () => {
        // Lane 0 already has a rice at 500
        const chart = addRiceGrid(demoChart, [0, 99], [500, 625], undefined, "mine");
        const added = chart.notes.length - demoChart.notes.length;
        expect(added).toBe(1);
        expect(
            chart.notes.filter(
                (n) => n.lane === 0 && n.time === 625 && n.type === "mine",
            ),
        ).toHaveLength(1);
    });

    it("returns the same chart when nothing can be placed", () => {
        expect(addRiceGrid(demoChart, [0], [500])).toBe(demoChart);
        expect(addRiceGrid(demoChart, [], [100])).toBe(demoChart);
    });
});

describe("removeNote, noteAt and isOnLnTail", () => {
    it("removes by id without touching the original chart", () => {
        expect(removeNote(demoChart, 1).notes).toHaveLength(7);
        expect(demoChart.notes).toHaveLength(8);
    });

    it("finds the note under a time, including the body of a long note", () => {
        expect(noteAt(demoChart.notes, 0, 1800, 20)?.type).toBe("ln");
        expect(noteAt(demoChart.notes, 0, 1200, 20)).toBeUndefined();
    });

    it("picks the closest note when hit areas overlap", () => {
        const tight = addNote(demoChart, 0, 530, 530); // notes at 500 and 530
        expect(noteAt(tight.notes, 0, 512, 20)?.time).toBe(500);
        expect(noteAt(tight.notes, 0, 518, 20)?.time).toBe(530);
    });

    it("detects clicks on an LN tail without confusing it with the head", () => {
        const ln = demoChart.notes[4]; // lane 0, 1500..2000
        expect(isOnLnTail(ln, 2000, 20)).toBe(true);
        expect(isOnLnTail(ln, 1500, 20)).toBe(false);
        expect(isOnLnTail(ln, 1750, 20)).toBe(false);
    });
});

describe("resizeNote", () => {
    it("converts a rice to an LN and back to a rice, keeping its sound data", () => {
        const withSound = {
            ...demoChart,
            notes: demoChart.notes.map((n) =>
                n.id === 1
                    ? { ...n, hitSound: 4, sound: "1:2:0:80:kick.wav" }
                    : n,
            ),
        };

        const asLn = resizeNote(withSound, 1, 900);
        expect(asLn.notes.find((n) => n.id === 1)).toEqual({
            id: 1,
            type: "ln",
            lane: 0,
            time: 500,
            release: 900,
            hitSound: 4,
            sound: "1:2:0:80:kick.wav",
        });

        // Dragging the tail back to the start turns it back into a rice
        const backToRice = resizeNote(asLn, 1, 500);
        expect(backToRice.notes.find((n) => n.id === 1)).toEqual({
            id: 1,
            type: "rice",
            lane: 0,
            time: 500,
            hitSound: 4,
            sound: "1:2:0:80:kick.wav",
        });
    });

    it("ignores a resize that would overlap another note", () => {
        // Note 1 is in lane 0 at 500; note 5 is an LN in lane 0 at 1500..2000
        expect(resizeNote(demoChart, 1, 1600)).toBe(demoChart);
        expect(resizeNote(demoChart, 1, 1500)).toBe(demoChart);
    });

    it("returns the same chart when nothing actually changes", () => {
        expect(resizeNote(demoChart, 1, 500)).toBe(demoChart);
        expect(resizeNote(demoChart, 5, 2000)).toBe(demoChart);
    });
});

describe("moveNote", () => {
    it("moves a rice or LN to another lane and time, keeping LN length", () => {
        // Move LN (id 5: lane 0, 1500..2000) to lane 3 at 3000
        const moved = moveNote(demoChart, 5, 3, 3000);
        expect(moved.notes.find((n) => n.id === 5)).toMatchObject({
            type: "ln",
            lane: 3,
            time: 3000,
            release: 3500,
        });
    });

    it("ignores a move that overlaps another note or leaves the field", () => {
        // Lane 1 has a rice at 750
        expect(moveNote(demoChart, 1, 1, 750)).toBe(demoChart);
        expect(moveNote(demoChart, 1, 4, 750)).toBe(demoChart);
        expect(moveNote(demoChart, 1, 0, -50)).toBe(demoChart);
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

    it("keeps at most MAX_UNDO_STEPS, dropping the oldest steps", () => {
        let h = createHistory(0);
        for (let i = 1; i <= MAX_UNDO_STEPS; i++) h = commit(h, i);
        expect(h.past).toHaveLength(MAX_UNDO_STEPS);
        expect(h.past[0]).toBe(0);

        for (let i = 1; i <= 20; i++) h = commit(h, MAX_UNDO_STEPS + i);
        expect(h.past).toHaveLength(MAX_UNDO_STEPS);
        expect(h.past[0]).toBe(20);
        expect(h.present).toBe(MAX_UNDO_STEPS + 20);

        // Undoing everything stops at the oldest kept step
        for (let i = 0; i < MAX_UNDO_STEPS + 50; i++) h = undo(h);
        expect(h.present).toBe(20);
        expect(h.future).toHaveLength(MAX_UNDO_STEPS);
    });

    it("coalesces rapid commits with the same mergeKey into a single undo step", () => {
        let h = createHistory(5);
        h = commit(h, 6, { mergeKey: "diff:hp", nowMs: 1000 });
        h = commit(h, 7, { mergeKey: "diff:hp", nowMs: 1150 });
        h = commit(h, 8, { mergeKey: "diff:hp", nowMs: 1300 });
        expect(h.past).toEqual([5]);
        expect(h.present).toBe(8);

        // Different key or expired window starts a new step
        h = commit(h, 9, { mergeKey: "diff:hp", nowMs: 2500 });
        expect(h.past).toEqual([5, 8]);
        h = commit(h, 10, { mergeKey: "diff:od", nowMs: 2600 });
        expect(h.past).toEqual([5, 8, 9]);

        // Undo reverts the merged drag in one step and clears the merge window
        h = undo(h);
        expect(h.present).toBe(9);
        h = undo(h);
        expect(h.present).toBe(8);
        h = undo(h);
        expect(h.present).toBe(5);
    });

    it("breaks merge window explicitly so saved checkpoints stay undoable", () => {
        let h = createHistory(1);
        h = commit(h, 2, { mergeKey: "diff:hp", nowMs: 1000 });
        h = breakMerge(h);
        h = commit(h, 3, { mergeKey: "diff:hp", nowMs: 1050 });
        expect(h.past).toEqual([1, 2]);
        expect(h.present).toBe(3);
    });
});

describe("breakConflicts", () => {
    it("finds the breaks that contain notes", () => {
        expect(breakConflicts(demoChart)).toEqual([]);
        const bad = { ...demoChart, breaks: [{ start: 2000, end: 2600 }] };
        expect(breakConflicts(bad)).toEqual([{ start: 2000, end: 2600 }]);
    });
});

describe("selection and batch editing", () => {
    it("finds notes inside a lane/time box, including LN bodies", () => {
        // Lanes 0..1 between 450..1800 cover note 1 (lane 0, 500),
        // note 2 (lane 1, 750) and LN note 5 (lane 0, 1500..2000)
        const found = notesInBox(demoChart.notes, 0, 1, 450, 1800);
        expect(found.map((n) => n.id)).toEqual([1, 2, 5]);
    });

    it("removes multiple notes at once", () => {
        const next = removeNotes(demoChart, new Set([1, 2, 3]));
        expect(next.notes).toHaveLength(demoChart.notes.length - 3);
        expect(removeNotes(demoChart, new Set([999]))).toBe(demoChart);
    });

    it("moves a group of notes together and rejects overlaps or out-of-bounds", () => {
        // Move notes 1 (lane 0, 500) and 2 (lane 1, 750) -> +1 lane, +2500 ms
        const moved = moveNotes(demoChart, new Set([1, 2]), 1, 2500);
        expect(moved.notes.find((n) => n.id === 1)).toMatchObject({
            lane: 1,
            time: 3000,
        });
        expect(moved.notes.find((n) => n.id === 2)).toMatchObject({
            lane: 2,
            time: 3250,
        });

        // Out of bounds (lane 0 -> -1)
        expect(moveNotes(demoChart, new Set([1, 2]), -1, 0)).toBe(demoChart);
        // Collision: note 2 (lane 1, 750) moved by (+1, +250) lands on note 3 (lane 2, 1000)
        expect(moveNotes(demoChart, new Set([1, 2]), 1, 250)).toBe(demoChart);
    });

    it("moves from the drag-start position even if a note moved meanwhile", () => {
        const origins = demoChart.notes.filter((n) => n.id === 1 || n.id === 2);
        // Untouched since the drag started: same as moveNotes
        expect(moveNotesFrom(demoChart, origins, 1, 2500)).toEqual(
            moveNotes(demoChart, new Set([1, 2]), 1, 2500),
        );
        // Note 1 was moved elsewhere by someone else during the drag
        const meanwhile = moveNote(demoChart, 1, 3, 4000);
        const moved = moveNotesFrom(meanwhile, origins, 1, 2500);
        expect(moved.notes.find((n) => n.id === 1)).toMatchObject({
            lane: 1,
            time: 3000,
        });
        // A refused move leaves the notes where they are now
        expect(moveNotesFrom(meanwhile, origins, -1, 0)).toBe(meanwhile);
        expect(moveNotesFrom(meanwhile, origins, 0, 0)).toBe(meanwhile);
    });

    it("keeps a resize made meanwhile when moving a hold", () => {
        // Note 5: LN lane 0, 1500-2000; someone stretched it to 2400
        const origins = demoChart.notes.filter((n) => n.id === 5);
        const stretched = resizeNote(demoChart, 5, 2400);
        const moved = moveNotesFrom(stretched, origins, 0, 3000);
        expect(moved.notes.find((n) => n.id === 5)).toMatchObject({
            lane: 0,
            time: 4500,
            release: 5400,
        });
    });

    it("mirrors selected notes horizontally and avoids colliding with unselected notes", () => {
        // Mirror notes 1 (lane 0, 500) and 4 (lane 3, 1250) -> lanes 3 and 0
        const mirrored = mirrorNotes(demoChart, new Set([1, 4]));
        expect(mirrored.notes.find((n) => n.id === 1)?.lane).toBe(3);
        expect(mirrored.notes.find((n) => n.id === 4)?.lane).toBe(0);

        // Collision: add an unselected note at lane 3, time 500, then try to mirror only note 1
        const crowded = addNote(demoChart, 3, 500, 500);
        expect(mirrorNotes(crowded, new Set([1]))).toBe(crowded);

        // Center lane in odd keymode (7K lane 3 -> 3) returns the same chart
        const oddChart = {
            ...demoChart,
            keyCount: 7,
            notes: [{ id: 1, type: "rice" as const, lane: 3, time: 500 }],
        };
        expect(mirrorNotes(oddChart, new Set([1]))).toBe(oddChart);
    });

    it("copies and pastes notes relative to the first note, keeping LN lengths and sounds", () => {
        const withSound = {
            ...demoChart,
            notes: demoChart.notes.map((n) =>
                n.id === 5
                    ? { ...n, hitSound: 2, sound: "1:0:0:80:snare.wav" }
                    : n,
            ),
        };
        // Copy note 5 (LN lane 0, 1500..2000) and note 6 (rice lane 2, 1500)
        const clip = copyNotes(withSound.notes, new Set([5, 6]));
        expect(clip).toHaveLength(2);

        const { chart: pasted, pastedIds } = pasteNotes(withSound, clip, 4000);
        expect(pastedIds).toHaveLength(2);
        expect(pasted.notes.find((n) => n.id === pastedIds[0])).toMatchObject({
            type: "ln",
            lane: 0,
            time: 4000,
            release: 4500,
            hitSound: 2,
            sound: "1:0:0:80:snare.wav",
        });
        expect(pasted.notes.find((n) => n.id === pastedIds[1])).toMatchObject({
            type: "rice",
            lane: 2,
            time: 4000,
        });

        // Pasting right on top of the original notes skips occupied spots
        const duplicate = pasteNotes(withSound, clip, 1500);
        expect(duplicate.pastedIds).toEqual([]);
        expect(duplicate.chart).toBe(withSound);
    });

    it("changes selection without taking undo steps or changing chart identity", () => {
        const baseChart = demoChart;
        let h = createEditorHistory(baseChart);

        // Selecting and clearing with Ctrl+D keeps exact same chart reference (not dirty)
        h = commitSelection(h, new Set([1, 2]));
        expect(h.present.chart).toBe(baseChart);
        expect([...h.present.selectedIds]).toEqual([1, 2]);
        expect(h.past).toHaveLength(0);

        // Duplicate selection is ignored as a no-op
        expect(commitSelection(h, new Set([2, 1]))).toBe(h);

        h = commitSelection(h, new Set());
        expect(h.present.chart).toBe(baseChart);
        expect(h.present.selectedIds.size).toBe(0);
        expect(h.past).toHaveLength(0);
        expect(undo(h)).toBe(h);
    });

    it("restores the selection an edit was made with when that edit is undone", () => {
        const c1 = demoChart;
        const c2 = addNote(c1, 0, 625, 625);
        let h = createEditorHistory(c1);
        h = commitSelection(h, new Set([1]));
        h = commitSelection(h, new Set([1, 2]));
        h = commitChart(h, c2);
        h = commitSelection(h, new Set());
        expect(h.past).toHaveLength(1);

        h = undo(h);
        expect(h.present.chart).toBe(c1);
        expect([...h.present.selectedIds]).toEqual([1, 2]);
    });

    it("closes the merge window on a selection change", () => {
        const c1 = demoChart;
        const c2 = addNote(c1, 0, 625, 625);
        const c3 = { ...c2 };
        let h = createEditorHistory(c1);
        h = commitChart(h, c2, { mergeKey: "nudge", nowMs: 1000 });
        h = commitSelection(h, new Set([1]));
        h = commitChart(h, c3, { mergeKey: "nudge", nowMs: 1100 });
        expect(h.past).toHaveLength(2);
    });

    it("preserves pending chart Redo stack when changing selection after Undo", () => {
        const c1 = demoChart;
        const c2 = addNote(c1, 0, 625, 625);
        let h = createEditorHistory(c1);
        h = commitSelection(h, new Set([1]));
        h = commitChart(h, c2);

        // Undo the chart edit -> c2 is now in `future`
        h = undo(h);
        expect(h.present.chart).toBe(c1);
        expect(h.future).toHaveLength(1);

        // Clearing selection while `future` holds a chart edit keeps the Redo stack
        h = commitSelection(h, new Set());
        expect(h.present.selectedIds.size).toBe(0);
        expect(h.future).toHaveLength(1);

        // Redo still brings back c2 cleanly
        h = redo(h);
        expect(h.present.chart).toBe(c2);
        expect([...h.present.selectedIds]).toEqual([1]);
    });

    it("applies chart + selection updates atomically in a single Undo/Redo step", () => {
        const c1 = demoChart;
        const c2 = removeNotes(c1, new Set([1, 2]));
        let h = createEditorHistory(c1, new Set([1, 2]));
        h = commitChart(h, c2, { selectedIds: new Set() });

        expect(h.present.chart).toBe(c2);
        expect(h.present.selectedIds.size).toBe(0);

        // One Ctrl+Z restores both the deleted notes and their selection
        h = undo(h);
        expect(h.present.chart).toBe(c1);
        expect([...h.present.selectedIds]).toEqual([1, 2]);
    });

    it("shares one selection Set across edits that keep the same selection", () => {
        const c1 = demoChart;
        const c2 = addNote(c1, 0, 625, 625);
        const c3 = addNote(c2, 1, 625, 625);
        let h = createEditorHistory(c1, new Set([1, 2]));
        const kept = h.present.selectedIds;

        // Same ids in a new Set object: no copy is stored
        h = commitChart(h, c2, { selectedIds: new Set([2, 1]) });
        expect(h.present.selectedIds).toBe(kept);
        h = commitChart(h, c3, { selectedIds: kept });
        expect(h.present.selectedIds).toBe(kept);
        expect(h.past.every((s) => s.selectedIds === kept)).toBe(true);

        // A different selection is still copied, not aliased
        const changed = new Set([1]);
        h = commitChart(h, c1, { selectedIds: changed });
        expect(h.present.selectedIds).not.toBe(changed);
        expect([...h.present.selectedIds]).toEqual([1]);
    });
});
