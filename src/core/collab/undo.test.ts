import { describe, expect, it } from "vitest";
import { MAX_UNDO_STEPS } from "../history";
import type { ChartOp } from "./chartOps";
import {
    breakUndoMerge,
    createOpUndo,
    markRemote,
    pushEntry,
    recordEdit,
    takeEntry,
} from "./undo";

const sel = new Set<number>();
const move = (id: number, lane: number): ChartOp => ({
    kind: "noteUpdate",
    id,
    set: { lane },
});

describe("op undo stack", () => {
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
