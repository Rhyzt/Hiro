import { describe, expect, it, vi } from "vitest";
import { demoChart } from "../demo";
import { addNote, moveNote, removeNote } from "./edit";
import {
    commitChart,
    commitSelection,
    createEditorHistory,
    historySteps,
    jumpHistory,
    redo,
    stepLabel,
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
