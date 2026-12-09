import { describe, expect, it } from "vitest";
import type { Note } from "../core/model";
import { forEachNoteInRanges } from "./field";

describe("hold lookup per frame", () => {
    // One 3-minute LN plus a dense stream of short LNs
    const notes: Note[] = [
        { id: 1, type: "ln", lane: 0, time: 0, release: 180_000 },
    ];
    for (let i = 0; i < 2000; i++) {
        const t = 1000 + i * 80;
        notes.push({ id: 2 + i, type: "ln", lane: 1 + (i % 3), time: t, release: t + 40 });
    }
    notes.sort((a, b) => a.time - b.time);

    it("visits the long LN and only the short holds near the range", () => {
        const visited: number[] = [];
        forEachNoteInRanges(notes, [{ start: 100_000, end: 101_000 }], (n) =>
            visited.push(n.id),
        );
        expect(visited[0]).toBe(1);
        // ~1000 ms / 80 ms of short holds, not the ~1250 that started earlier
        expect(visited.length).toBeLessThan(20);
        // Ascending time order (draw order) and no duplicates
        const times = visited.map((id) => notes.find((n) => n.id === id)!.time);
        expect([...times].sort((a, b) => a - b)).toEqual(times);
        expect(new Set(visited).size).toBe(visited.length);
    });

    it("visits a hold spanning two ranges once", () => {
        const visited: number[] = [];
        forEachNoteInRanges(
            notes,
            [
                { start: 50_000, end: 50_010 },
                { start: 150_000, end: 150_010 },
            ],
            (n) => visited.push(n.id),
        );
        expect(visited.filter((id) => id === 1)).toHaveLength(1);
    });
});
