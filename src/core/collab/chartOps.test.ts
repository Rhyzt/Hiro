import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { addNote, moveNote, removeNote } from "../edit";
import type { Chart, Note } from "../model";
import {
    applyOps,
    compareNotesCanonical,
    diffChart,
    diffChartWithInverse,
    invertOps,
    opEntityKey,
    sameData,
    validateOp,
    type ChartOp,
} from "./chartOps";

const host = { fromHost: true };
const guest = { fromHost: false };

function roundTrip<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

// Same content, whatever the order of notes with equal time
function expectSameChart(a: Chart, b: Chart) {
    const sort = (c: Chart) => ({
        ...c,
        notes: [...c.notes].sort(compareNotesCanonical),
    });
    expect(sameData(sort(a), sort(b))).toBe(true);
}

describe("sameData", () => {
    it("treats undefined keys as missing", () => {
        expect(sameData({ a: 1, b: undefined }, { a: 1 })).toBe(true);
        expect(sameData({ a: 1 }, { a: 1, b: 2 })).toBe(false);
        expect(sameData([1, { x: [2] }], [1, { x: [2] }])).toBe(true);
        expect(sameData([1, 2], [2, 1])).toBe(false);
    });
});

describe("diffChart / applyOps", () => {
    it("returns no ops for the same chart", () => {
        expect(diffChart(demoChart, demoChart)).toEqual([]);
        expect(applyOps(demoChart, [])).toBe(demoChart);
    });

    it("turns note add, move and remove into per-note ops", () => {
        const added = addNote(demoChart, 2, 3000, 3000);
        const ops = diffChart(demoChart, added);
        expect(ops).toHaveLength(1);
        expect(ops[0].kind).toBe("noteAdd");

        const moved = moveNote(added, 1, 3, 600);
        const moveOps = diffChart(added, moved);
        expect(moveOps).toEqual([
            { kind: "noteUpdate", id: 1, set: { time: 600, lane: 3 } },
        ]);

        const removed = removeNote(moved, 2);
        expect(diffChart(moved, removed)).toEqual([
            { kind: "noteRemove", id: 2 },
        ]);
    });

    it("rebuilds the edited chart from the ops", () => {
        let next = addNote(demoChart, 2, 3000, 3600);
        next = moveNote(next, 3, 0, 1100);
        next = removeNote(next, 4);
        next = {
            ...next,
            metadata: { ...next.metadata, title: "Changed", tags: ["a", "b"] },
            svPoints: [{ time: 100, multiplier: 1.5 }],
            bookmarks: [500, 1500],
            sections: [
                {
                    id: "sec-1",
                    name: "Intro",
                    start: 0,
                    end: 1000,
                    locked: false,
                    color: "#fff",
                },
            ],
            backgroundFile: "other.jpg",
        };
        const ops = roundTrip(diffChart(demoChart, next));
        const applied = applyOps(demoChart, ops, host);
        expectSameChart(applied, next);
    });

    it("keeps untouched note objects and sorts notes canonically", () => {
        const next = addNote(demoChart, 0, 1500, 1500);
        const applied = applyOps(demoChart, diffChart(demoChart, next));
        const kept = demoChart.notes.filter((n) => applied.notes.includes(n));
        expect(kept).toHaveLength(demoChart.notes.length);
        const sorted = [...applied.notes].sort(compareNotesCanonical);
        expect(applied.notes).toEqual(sorted);
    });

    it("diffs only the note fields that changed, including removed ones", () => {
        const ln = demoChart.notes.find((n) => n.type === "ln")!;
        const { release: _release, ...rest } = ln as Note & { release: number };
        const asRice: Note = { ...rest, type: "rice" };
        const next = {
            ...demoChart,
            notes: demoChart.notes.map((n) => (n.id === ln.id ? asRice : n)),
        };
        const { ops, inverse } = diffChartWithInverse(demoChart, next);
        expect(ops).toEqual([
            {
                kind: "noteUpdate",
                id: ln.id,
                set: { type: "rice" },
                unset: ["release"],
            },
        ]);
        expect(
            applyOps(applyOps(demoChart, ops), inverse).notes,
        ).toContainEqual(ln);
    });

    it("inverts ops back to the original chart", () => {
        const next = moveNote(addNote(demoChart, 1, 4000, 4000), 1, 2, 520);
        const ops = diffChart(demoChart, next);
        const after = applyOps(demoChart, ops);
        const back = applyOps(after, invertOps(demoChart, ops));
        expectSameChart(back, demoChart);
    });

    it("removes optional chart keys and sections when cleared", () => {
        const withExtras: Chart = {
            ...demoChart,
            bookmarks: [1],
            sections: [
                {
                    id: "sec-1",
                    name: "A",
                    start: 0,
                    end: 10,
                    locked: true,
                    color: "#000",
                },
            ],
        };
        const cleared: Chart = { ...demoChart };
        delete cleared.backgroundFile;
        const applied = applyOps(withExtras, diffChart(withExtras, cleared));
        expect("bookmarks" in applied).toBe(false);
        expect("sections" in applied).toBe(false);
        expect("backgroundFile" in applied).toBe(false);
    });
});

describe("validation", () => {
    it("skips invalid ops instead of throwing", () => {
        const bad: unknown[] = [
            {
                kind: "noteAdd",
                note: { id: 99, type: "rice", lane: 9, time: 0 },
            },
            {
                kind: "noteAdd",
                note: { id: 98, type: "rice", lane: 0, time: Number.NaN },
            },
            {
                kind: "noteAdd",
                note: { id: 97, type: "ln", lane: 0, time: 10 },
            },
            {
                kind: "noteAdd",
                note: { id: 96, type: "rice", lane: 0, time: 0, evil: 1 },
            },
            {
                kind: "noteAdd",
                note: { id: 1, type: "rice", lane: 0, time: 0 },
            },
            { kind: "noteUpdate", id: 1, unset: ["time"] },
            { kind: "noteUpdate", id: 1, set: { lane: 4 } },
            {
                kind: "setField",
                key: "backgroundFile",
                value: "../../secret.png",
            },
            { kind: "setField", key: "videoFile", value: "C:\\x.mp4" },
            { kind: "setList", key: "timingPoints" },
            { kind: "setMeta", key: "title", value: 5 },
            { kind: "unknown" },
            null,
        ];
        const applied = applyOps(demoChart, bad as ChartOp[]);
        expect(applied).toBe(demoChart);
    });

    it("accepts host-only fields only from the host", () => {
        const op: ChartOp = { kind: "setHostField", key: "keyCount", value: 7 };
        expect(validateOp(op, guest)).toBe(false);
        expect(applyOps(demoChart, [op], guest)).toBe(demoChart);
        expect(applyOps(demoChart, [op], host).keyCount).toBe(7);
    });

    it("ignores updates to notes that no longer exist", () => {
        const op: ChartOp = { kind: "noteUpdate", id: 12345, set: { lane: 1 } };
        expect(applyOps(demoChart, [op])).toBe(demoChart);
    });

    it("rejects inherited keys as metadata or note fields", () => {
        const bad = [
            { kind: "setMeta", key: "toString", value: "x" },
            { kind: "setMeta", key: "hasOwnProperty", value: "x" },
            { kind: "noteUpdate", id: 1, unset: ["constructor"] },
            { kind: "noteUpdate", id: 1, set: { constructor: 1 } },
            {
                kind: "noteAdd",
                note: { id: 999, type: "rice", time: 0, lane: 0, toString: "x" },
            },
        ];
        for (const op of bad) expect(validateOp(op, guest)).toBe(false);
        expect(applyOps(demoChart, bad as ChartOp[], guest)).toBe(demoChart);
    });
});

describe("opEntityKey", () => {
    it("gives every op the key of what it writes", () => {
        expect(opEntityKey({ kind: "noteRemove", id: 4 })).toBe("note:4");
        expect(
            opEntityKey({ kind: "setList", key: "svPoints", value: [] }),
        ).toBe("list:svPoints");
        expect(opEntityKey({ kind: "setMeta", key: "title", value: "x" })).toBe(
            "meta:title",
        );
    });
});

describe("performance", () => {
    it("diffs and applies a small edit on a dense chart quickly", () => {
        const notes: Note[] = [];
        for (let i = 0; i < 20_000; i++) {
            notes.push({ id: i + 1, type: "rice", lane: i % 4, time: i * 10 });
        }
        const dense: Chart = { ...demoChart, notes };
        const next = moveNote(dense, 10_000, 2, 99_995);
        const start = performance.now();
        for (let k = 0; k < 10; k++) {
            const ops = diffChart(dense, next);
            applyOps(dense, ops);
        }
        const perEdit = (performance.now() - start) / 10;
        // Generous bound for slow CI machines; locally it is a few ms
        expect(perEdit).toBeLessThan(50);
    });
});
