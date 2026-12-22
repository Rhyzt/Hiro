import { describe, expect, it } from "vitest";
import { MAX_UNDO_STEPS } from "../history";
import { opEntityKey, type ChartOp } from "./chartOps";
import {
    breakUndoMerge,
    createOpUndo,
    dropBatch,
    markRemote,
    pushEntry,
    rebaseBatches,
    recordEdit,
    remapBatchIds,
    settleBatch,
    takeEntry,
} from "./undo";

const sel = new Set<number>();
const move = (id: number, lane: number): ChartOp => ({
    kind: "noteUpdate",
    id,
    set: { lane },
});

describe("op undo stack", () => {
    it("forgets the step of a refused batch, keeping merged ones", () => {
        let stack = recordEdit(createOpUndo(), [move(1, 0)], sel, {
            batchId: 1,
        });
        // Two edits merged into one step (batches 2 and 3)
        stack = recordEdit(stack, [move(2, 0)], sel, {
            batchId: 2,
            mergeKey: "drag",
            nowMs: 0,
        });
        stack = recordEdit(stack, [move(2, 1)], sel, {
            batchId: 3,
            mergeKey: "drag",
            nowMs: 100,
        });
        expect(stack.undo.map((e) => e.batchIds)).toEqual([[1], [2, 3]]);
        // Refused alone: the step goes
        const dropped = dropBatch(stack, 1);
        expect(dropped.undo.map((e) => e.batchIds)).toEqual([[2, 3]]);
        // Part of a merged step: the step stays
        expect(dropBatch(stack, 3).undo.map((e) => e.batchIds)).toEqual([
            [1],
            [2],
        ]);
        expect(dropBatch(stack, 99)).toBe(stack);
    });

    it("puts back the step an Undo took when that Undo is refused", () => {
        const stack = recordEdit(createOpUndo(), [move(1, 0)], sel, {
            batchId: 1,
        });
        const taken = takeEntry(stack, "undo")!;
        const afterUndo = pushEntry(taken.stack, "redo", [move(1, 2)], sel, undefined, {
            batchId: 2,
            restore: { side: "undo", entry: taken.entry },
        });
        expect(afterUndo.undo).toHaveLength(0);
        const refused = dropBatch(afterUndo, 2);
        expect(refused.redo).toHaveLength(0);
        expect(refused.undo).toEqual([taken.entry]);
    });

    it("follows resent batches after a rejoin", () => {
        let stack = recordEdit(createOpUndo(), [move(1, 0)], sel, {
            batchId: 7,
        });
        stack = recordEdit(stack, [move(2, 0)], sel, { batchId: 8 });
        // 7 was confirmed, 8 was resent as batch 1
        const remapped = remapBatchIds(stack, new Map([[8, 1]]));
        expect(remapped.undo.map((e) => e.batchIds)).toEqual([undefined, [1]]);
        // A refused new batch 7 no longer matches the old step
        expect(dropBatch(remapped, 7)).toBe(remapped);
        expect(dropBatch(remapped, 1).undo).toHaveLength(1);
    });

    it("records edits and clears Redo", () => {
        let stack = recordEdit(createOpUndo(), [move(1, 0)], sel);
        stack = pushEntry(stack, "redo", [move(1, 2)], sel);
        stack = recordEdit(stack, [move(2, 0)], sel);
        expect(stack.undo).toHaveLength(2);
        expect(stack.redo).toHaveLength(0);
    });

    it("merges edits with the same key inside the window", () => {
        const first = new Set([1]);
        let stack = recordEdit(createOpUndo(), [move(1, 0)], first, {
            mergeKey: "drag",
            nowMs: 1000,
        });
        stack = recordEdit(stack, [move(1, 1)], new Set([1, 2]), {
            mergeKey: "drag",
            nowMs: 1300,
        });
        expect(stack.undo).toHaveLength(1);
        // Newest revert first, and the selection from before the first edit
        expect(stack.undo[0].ops).toEqual([move(1, 1), move(1, 0)]);
        expect(stack.undo[0].selection).toBe(first);

        stack = recordEdit(stack, [move(1, 2)], sel, {
            mergeKey: "drag",
            nowMs: 5000,
        });
        expect(stack.undo).toHaveLength(2);
    });

    it("does not merge across a break", () => {
        let stack = recordEdit(createOpUndo(), [move(1, 0)], sel, {
            mergeKey: "k",
            nowMs: 0,
        });
        stack = breakUndoMerge(stack);
        stack = recordEdit(stack, [move(1, 1)], sel, {
            mergeKey: "k",
            nowMs: 10,
        });
        expect(stack.undo).toHaveLength(2);
    });

    it("leaves out entities another mapper changed afterwards", () => {
        let stack = recordEdit(createOpUndo(), [move(1, 0), move(2, 0)], sel);
        stack = markRemote(stack, ["note:2", "note:99"]);
        const taken = takeEntry(stack, "undo")!;
        expect(taken.ops).toEqual([move(1, 0)]);
        expect(taken.stack.undo).toHaveLength(0);
    });

    it("works out pending batches again instead of leaving them out", () => {
        const merge = { mergeKey: "drag", nowMs: 0 };
        let stack = recordEdit(createOpUndo(), [move(1, 0)], sel, {
            ...merge,
            batchId: 1,
        });
        stack = recordEdit(stack, [move(1, 1)], sel, { ...merge, batchId: 2 });
        // Batch 1 is confirmed; the remote edit goes before batch 2
        stack = markRemote(stack, ["note:1"], new Set([2]));
        stack = rebaseBatches(stack, new Map([[2, [move(1, 3)]]]));
        expect(takeEntry(stack, "undo")!.ops).toEqual([move(1, 3)]);
        // Nothing left to revert in batch 2: only its part goes
        stack = settleBatch(rebaseBatches(stack, new Map([[2, []]])), 2);
        expect(stack.undo.map((e) => e.batchIds)).toEqual([[1]]);
    });

    it("does not merge into the step before one that went", () => {
        const merge = { mergeKey: "drag", nowMs: 0 };
        let stack = recordEdit(createOpUndo(), [move(1, 0)], sel, { batchId: 1 });
        stack = recordEdit(stack, [move(2, 0)], sel, { ...merge, batchId: 2 });
        stack = settleBatch(rebaseBatches(stack, new Map([[2, []]])), 2);
        expect(stack.undo).toHaveLength(1);
        stack = recordEdit(stack, [move(3, 0)], sel, { ...merge, batchId: 3 });
        expect(stack.undo).toHaveLength(2);
    });

    it("relates list items to the whole list another mapper wrote", () => {
        const sv = { time: 10, multiplier: 2 };
        const addSv: ChartOp = { kind: "listAdd", key: "svPoints", item: sv };
        const wholeSvs: ChartOp = { kind: "setList", key: "svPoints", value: [] };
        const stop: ChartOp = {
            kind: "listAdd",
            key: "smTiming.stops",
            item: { beat: 1, value: 1 },
        };
        const otherSv: ChartOp = {
            kind: "listRemove",
            key: "svPoints",
            item: { time: 99, multiplier: 1 },
        };
        // A remote whole list hits this step's items of it, and only them
        let stack = recordEdit(createOpUndo(), [addSv, stop, move(1, 0)], sel);
        stack = markRemote(stack, ["list:svPoints"]);
        expect(takeEntry(stack, "undo")!.ops).toEqual([stop, move(1, 0)]);
        // A remote whole smTiming hits its list items
        stack = markRemote(stack, ["field:smTiming"]);
        expect(takeEntry(stack, "undo")!.ops).toEqual([move(1, 0)]);
        // A remote item hits this step's whole list, not its other items
        let whole = recordEdit(createOpUndo(), [wholeSvs, addSv], sel);
        whole = markRemote(whole, [opEntityKey(otherSv)]);
        expect(takeEntry(whole, "undo")!.ops).toEqual([addSv]);
    });

    it("keeps at most MAX_UNDO_STEPS entries", () => {
        let stack = createOpUndo();
        for (let i = 0; i < MAX_UNDO_STEPS + 5; i++) {
            stack = recordEdit(stack, [move(i + 1, 0)], sel);
        }
        expect(stack.undo).toHaveLength(MAX_UNDO_STEPS);
    });

    it("takes nothing from an empty side", () => {
        expect(takeEntry(createOpUndo(), "redo")).toBeNull();
    });
});
