import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { addNote, addRices } from "../edit";
import type { Chart } from "../model";
import { addSection } from "../sections";
import {
    addIdBlock,
    availableIds,
    createIdAllocator,
    ensureUniqueNoteIds,
    idFloorFor,
    remapNewNoteIds,
    remapNewSectionIds,
    takeIds,
} from "./noteIds";

describe("id allocator", () => {
    it("takes ids across blocks and never repeats them", () => {
        let alloc = createIdAllocator([
            { start: 100, size: 3 },
            { start: 500, size: 2 },
        ]);
        const first = takeIds(alloc, 4)!;
        expect(first.ids).toEqual([100, 101, 102, 500]);
        alloc = first.allocator;
        expect(availableIds(alloc)).toBe(1);
        expect(takeIds(alloc, 2)).toBeNull();
        alloc = addIdBlock(alloc, { start: 900, size: 10 });
        expect(takeIds(alloc, 2)!.ids).toEqual([501, 900]);
    });

    it("starts the session ids above every note and section id", () => {
        const chart: Chart = {
            ...demoChart,
            sections: [
                {
                    id: "sec-40",
                    name: "",
                    start: 0,
                    end: 10,
                    locked: false,
                    color: "",
                },
            ],
        };
        expect(idFloorFor(demoChart)).toBe(demoChart.notes.length + 1);
        expect(idFloorFor(chart)).toBe(41);
    });
});

describe("remapNewNoteIds", () => {
    const alloc = createIdAllocator([{ start: 1_000_000, size: 100 }]);

    it("gives notes created by an edit ids from the reserved block", () => {
        const next = addRices(demoChart, 1, [3000, 3250, 3500]);
        const remapped = remapNewNoteIds(demoChart, next, alloc)!;
        const created = remapped.chart.notes.filter(
            (n) => !demoChart.notes.includes(n),
        );
        expect(created.map((n) => n.id).sort()).toEqual([
            1_000_000, 1_000_001, 1_000_002,
        ]);
        // The tool's ids (max + 1...) map to the new ones
        const toolIds = next.notes
            .filter((n) => n.time >= 3000)
            .map((n) => n.id);
        for (const id of toolIds)
            expect(remapped.idMap.get(id)).toBeGreaterThanOrEqual(1_000_000);
        expect(availableIds(remapped.allocator)).toBe(97);
    });

    it("keeps existing notes and their ids", () => {
        const next = addNote(demoChart, 2, 3000, 3000);
        const remapped = remapNewNoteIds(demoChart, next, alloc)!;
        for (const n of demoChart.notes)
            expect(remapped.chart.notes).toContain(n);
    });

    it("also remaps an id repeated inside the edited chart", () => {
        const dup = { ...demoChart.notes[0], time: 9000 };
        const next = { ...demoChart, notes: [...demoChart.notes, dup] };
        const remapped = remapNewNoteIds(demoChart, next, alloc)!;
        const ids = remapped.chart.notes.map((n) => n.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("refuses when there are not enough ids", () => {
        const tiny = createIdAllocator([{ start: 50, size: 1 }]);
        const next = addRices(demoChart, 1, [3000, 3250]);
        expect(remapNewNoteIds(demoChart, next, tiny)).toBeNull();
    });
});

describe("remapNewSectionIds", () => {
    it("renames new sections with an allocated number", () => {
        const alloc = createIdAllocator([{ start: 7000, size: 10 }]);
        const next = {
            ...demoChart,
            sections: addSection([], { start: 0, end: 1000 }),
        };
        const remapped = remapNewSectionIds(demoChart, next, alloc)!;
        expect(remapped.chart.sections?.[0].id).toBe("sec-7000");
    });
});

describe("ensureUniqueNoteIds", () => {
    it("renumbers repeated ids above the max", () => {
        const max = demoChart.notes.length;
        const chart = {
            ...demoChart,
            notes: [...demoChart.notes, { ...demoChart.notes[0], time: 9000 }],
        };
        const fixed = ensureUniqueNoteIds(chart);
        expect(fixed.notes[fixed.notes.length - 1].id).toBe(max + 1);
        expect(ensureUniqueNoteIds(demoChart)).toBe(demoChart);
    });
});
