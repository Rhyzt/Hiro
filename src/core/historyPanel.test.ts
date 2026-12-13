import { describe, expect, it, vi } from "vitest";
import { demoChart } from "../demo";
import { addNote, moveNote, removeNote } from "./edit";
import {
    commitChart,
    commitSelection,
    createEditorHistory,
    historySteps,
    jumpHistory,
    mapHistorySteps,
    MAX_UNDO_STEPS,
    redo,
    stepLabel,
    stepLabelAt,
    undo,
} from "./history";
import { describeChartChange, describeOps } from "./historyLabels";
import type { Chart } from "./model";
import { createOpUndo, pushEntry, recordEdit, takeEntry } from "./collab/undo";

function base(): Chart {
    return demoChart;
}

describe("describeOps", () => {
    it("names note edits", () => {
        const c0 = base();
        const added = addNote(c0, 0, 9000, 9000);
        expect(describeChartChange(c0, added)).toBe("Add 1 note");
        const first = c0.notes[0];
        expect(describeChartChange(c0, removeNote(c0, first.id))).toBe(
            "Delete 1 note",
        );
        expect(
            describeChartChange(c0, moveNote(c0, first.id, first.lane + 1, first.time)),
        ).toBe("Move 1 note");
    });

    it("names timing, SV and metadata edits", () => {
        const c0 = base();
        const timing = {
            ...c0,
            timingPoints: [...c0.timingPoints, { time: 5000, bpm: 200, meter: 4 }],
        };
        expect(describeChartChange(c0, timing)).toBe("Edit timing");
        const meta = { ...c0, metadata: { ...c0.metadata, title: "X" } };
        expect(describeChartChange(c0, meta)).toBe("Edit metadata");
        expect(describeOps([])).toBe("Edit");
    });
});

describe("history step labels", () => {
    it("names steps lazily and keeps the first name of merged steps", () => {
        const c0 = base();
        const c1 = addNote(c0, 0, 9000, 9000);
        const c2 = addNote(c1, 1, 9000, 9000);
        const lazy = vi.fn(() => "Drag");
        let h = createEditorHistory(c0);
        h = commitChart(h, c1, { mergeKey: "drag", nowMs: 1000, label: lazy });
        h = commitChart(h, c2, {
            mergeKey: "drag",
            nowMs: 1100,
            label: "Second",
        });
        expect(lazy).not.toHaveBeenCalled();
        expect(stepLabel(h.present)).toBe("Drag");
        expect(stepLabel(h.present)).toBe("Drag");
        expect(lazy).toHaveBeenCalledTimes(1);
        expect(stepLabel(h.past[0])).toBeUndefined();
    });

    it("keeps names through selection changes, undo and redo", () => {
        const c0 = base();
        const c1 = addNote(c0, 0, 9000, 9000);
        let h = createEditorHistory(c0);
        h = commitChart(h, c1, { label: "Add" });
        h = commitSelection(h, new Set([1]));
        expect(stepLabel(h.present)).toBe("Add");
        h = redo(undo(h));
        expect(stepLabel(h.present)).toBe("Add");
    });

    it("names unlabelled steps from their change, only when shown", () => {
        const c0 = base();
        const c1 = addNote(c0, 0, 9000, 9000);
        const first = c1.notes.find((n) => n.time === 9000)!;
        const describe = vi.fn(describeChartChange);
        const name = (h: ReturnType<typeof createEditorHistory<Chart>>, i: number) =>
            stepLabelAt(historySteps(h), i, (o, n) => describe(o.chart, n.chart));
        let h = createEditorHistory(c0);
        h = commitChart(h, c1, { describeChart: describe });
        expect(describe).not.toHaveBeenCalled();
        expect(name(h, 1)).toBe("Add 1 note");
        expect(name(h, 1)).toBe("Add 1 note");
        // Described once (memoized), the opened map has no name
        expect(describe).toHaveBeenCalledTimes(1);
        expect(name(h, 0)).toBeUndefined();
        // An explicit label still wins
        h = commitChart(h, moveNote(c1, first.id, 2, 9000), {
            label: "Nudge",
            describeChart: describe,
        });
        expect(name(h, 2)).toBe("Nudge");
        // Kept through selection changes, undo and redo
        h = commitSelection(h, new Set([first.id]));
        expect(name(h, 2)).toBe("Nudge");
        h = redo(undo(undo(h)));
        expect(name(h, 1)).toBe("Add 1 note");
    });

    it("names a merged unlabelled step after its first edit", () => {
        const c0 = base();
        const c1 = addNote(c0, 0, 9000, 9000);
        const id = c1.notes.find((n) => n.time === 9000)!.id;
        const c2 = moveNote(c1, id, 1, 9000);
        const opts = { mergeKey: "k", describeChart: describeChartChange };
        let h = createEditorHistory(c0);
        h = commitChart(h, c1, { ...opts, nowMs: 0 });
        h = commitChart(h, c2, { ...opts, nowMs: 100 });
        expect(h.past).toHaveLength(1);
        // The first edit added the note (the whole step would read the same
        // here, but the name is fixed at the merge, not described later)
        expect(stepLabel(h.present)).toBe("Add 1 note");
        expect(
            stepLabelAt(historySteps(h), 1, (o, n) =>
                describeChartChange(o.chart, n.chart),
            ),
        ).toBe("Add 1 note");
    });

    it("names the oldest step before the one before it is dropped", () => {
        let chart = base();
        let h = createEditorHistory(chart);
        for (let i = 0; i <= MAX_UNDO_STEPS; i++) {
            chart = { ...chart, metadata: { ...chart.metadata, title: `T${i}` } };
            h = commitChart(h, chart, { describeChart: describeChartChange });
        }
        expect(h.past).toHaveLength(MAX_UNDO_STEPS);
        // Fixed as a name: its predecessor is gone
        expect(stepLabel(h.past[0])).toBe("Edit metadata");
        // The others are still described on demand
        expect(stepLabel(h.past[1])).toBeUndefined();
    });

    it("keeps names and memory costs when every version is rebuilt", () => {
        const c0 = base();
        const c1 = addNote(c0, 0, 9000, 9000);
        let h = createEditorHistory(c0);
        h = commitChart(h, c1, { label: "Add" });
        const c2 = addNote(c1, 1, 9500, 9500);
        h = commitChart(h, c2, { describeChart: describeChartChange });
        const rebuilt = mapHistorySteps(h, (snap) => ({
            ...snap,
            chart: { ...snap.chart },
        }));
        expect(rebuilt.present).not.toBe(h.present);
        expect(stepLabel(rebuilt.past[1])).toBe("Add");
        expect(
            stepLabelAt(historySteps(rebuilt), 2, (o, n) =>
                describeChartChange(o.chart, n.chart),
            ),
        ).toBe("Add 1 note");
    });

    it("jumps to any step", () => {
        const charts = [base()];
        for (let i = 0; i < 4; i++) {
            charts.push(
                addNote(charts[i], i % 4, 10000 + i, 10000 + i),
            );
        }
        let h = createEditorHistory(charts[0]);
        for (let i = 1; i < charts.length; i++) h = commitChart(h, charts[i]);
        const back = jumpHistory(h, 1);
        expect(back.present.chart).toBe(charts[1]);
        expect(historySteps(back).map((s) => s.chart)).toEqual(charts);
        const forward = jumpHistory(back, 3);
        expect(forward.present.chart).toBe(charts[3]);
        expect(forward.past).toHaveLength(3);
        expect(forward.future).toHaveLength(1);
        expect(jumpHistory(h, 99)).toBe(h);
        expect(jumpHistory(h, h.past.length)).toBe(h);
    });
});

describe("collab undo labels", () => {
    it("keep the label through merges and undo / redo", () => {
        const op = { kind: "noteRemove", id: 1 } as const;
        let stack = recordEdit(createOpUndo(), [op], new Set(), {
            mergeKey: "k",
            nowMs: 0,
            label: "Add 1 note",
        });
        stack = recordEdit(stack, [{ kind: "noteRemove", id: 2 }], new Set(), {
            mergeKey: "k",
            nowMs: 100,
            label: "Other",
        });
        expect(stack.undo).toHaveLength(1);
        expect(stack.undo[0].label).toBe("Add 1 note");
        const taken = takeEntry(stack, "undo");
        if (!taken) throw new Error("entry expected");
        const moved = pushEntry(
            taken.stack,
            "redo",
            [op],
            new Set(),
            taken.entry.label,
        );
        expect(moved.redo[0].label).toBe("Add 1 note");
    });
});
