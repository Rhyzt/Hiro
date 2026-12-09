import { describe, expect, it } from "vitest";
import {
    commitChart,
    createEditorHistory,
    estimateSnapshotBytes,
    MAX_UNDO_BYTES,
    MAX_UNDO_STEPS,
} from "./history";

interface MiniChart {
    notes: { id: number; time: number }[];
}

function denseChart(n: number, shift: number): MiniChart {
    return {
        notes: Array.from({ length: n }, (_, i) => ({ id: i, time: i * 10 + shift })),
    };
}

describe("undo memory budget", () => {
    it("costs little when notes are shared and a lot when all are copied", () => {
        const a = denseChart(10_000, 0);
        const shared = { notes: [...a.notes.slice(1), { id: 0, time: 5 }] };
        const copied = denseChart(10_000, 1);
        const small = estimateSnapshotBytes(
            { chart: a, selectedIds: new Set() },
            { chart: shared, selectedIds: new Set() },
        );
        const big = estimateSnapshotBytes(
            { chart: a, selectedIds: new Set() },
            { chart: copied, selectedIds: new Set() },
        );
        expect(small).toBeLessThan(big / 5);
    });

    it("drops the oldest steps once full copies exceed the budget", () => {
        let h = createEditorHistory<MiniChart>(denseChart(20_000, 0));
        // Every step copies all notes (like a plugin run on a dense chart)
        for (let i = 1; i <= 200; i++) {
            h = commitChart(h, denseChart(20_000, i));
        }
        expect(h.past.length).toBeLessThan(200);
        expect(h.past.length).toBeGreaterThan(10);
        expect(h.past.length).toBeLessThanOrEqual(MAX_UNDO_STEPS);
        const perStep = estimateSnapshotBytes(
            { chart: denseChart(20_000, 0), selectedIds: new Set() },
            { chart: denseChart(20_000, 1), selectedIds: new Set() },
        );
        expect(h.past.length * perStep).toBeLessThanOrEqual(
            MAX_UNDO_BYTES + perStep,
        );
    });

    it("still keeps up to the step limit for cheap edits", () => {
        const base = denseChart(1000, 0);
        let h = createEditorHistory<MiniChart>(base);
        let notes = base.notes;
        for (let i = 0; i < MAX_UNDO_STEPS + 20; i++) {
            notes = [...notes];
            h = commitChart(h, { notes });
        }
        expect(h.past.length).toBe(MAX_UNDO_STEPS);
    });
});
