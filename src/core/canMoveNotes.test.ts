import { describe, expect, it } from "vitest";
import { canMoveNotes, isRangeOccupied } from "./edit";
import { noteEnd, type Chart, type Note } from "./model";
import { filterUnlockedIds, isRangeLocked, type ChartSection } from "./sections";

// The previous implementation: a full scan of every note per moved note
function canMoveNotesLinear(
    chart: Chart,
    ids: ReadonlySet<number>,
    deltaLane: number,
    deltaTime: number,
    sections?: readonly ChartSection[],
): boolean {
    const movable = filterUnlockedIds(chart.notes, ids, sections);
    if (movable.size === 0) return false;
    let found = false;
    for (const note of chart.notes) {
        if (!movable.has(note.id)) continue;
        found = true;
        const newLane = note.lane + deltaLane;
        const newTime = note.time + deltaTime;
        const newEnd = noteEnd(note) + deltaTime;
        if (newLane < 0 || newLane >= chart.keyCount || newTime < 0) {
            return false;
        }
        if (isRangeLocked(sections, newTime, newEnd)) return false;
        if (isRangeOccupied(chart.notes, newLane, newTime, newEnd, movable)) {
            return false;
        }
    }
    return found;
}

// Small deterministic PRNG so failures are reproducible
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

function randomChart(rand: () => number, keyCount: number, count: number): Chart {
    const notes: Note[] = [];
    for (let id = 1; id <= count; id++) {
        const lane = Math.floor(rand() * keyCount);
        // Coarse grid so collisions are frequent; some notes overlap on purpose
        const time = Math.floor(rand() * 60) * 125;
        if (rand() < 0.3) {
            const release = time + (1 + Math.floor(rand() * 8)) * 125;
            notes.push({ id, type: "ln", lane, time, release });
        } else {
            notes.push({ id, type: "rice", lane, time });
        }
    }
    notes.sort((a, b) => a.time - b.time);
    return {
        keyCount,
        metadata: {
            title: "",
            artist: "",
            mapper: "",
            diffName: "",
            source: "",
            tags: [],
        },
        audioFile: "",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
    };
}

describe("canMoveNotes (lane index)", () => {
    it("matches the full-scan implementation on random charts", () => {
        const rand = rng(42);
        const sections: ChartSection[] = [
            {
                id: "s1",
                name: "Locked",
                start: 3000,
                end: 3500,
                locked: true,
                color: "#fff",
            },
        ];
        let checked = 0;
        for (let round = 0; round < 60; round++) {
            const keyCount = 4 + Math.floor(rand() * 4);
            const chart = randomChart(rand, keyCount, 40 + Math.floor(rand() * 80));
            for (let probe = 0; probe < 25; probe++) {
                const ids = new Set<number>();
                const pick = 1 + Math.floor(rand() * 6);
                for (let k = 0; k < pick; k++) {
                    ids.add(chart.notes[Math.floor(rand() * chart.notes.length)].id);
                }
                const deltaLane = Math.floor(rand() * 5) - 2;
                const deltaTime = (Math.floor(rand() * 17) - 8) * 62.5;
                const secs = probe % 3 === 0 ? sections : undefined;
                expect(
                    canMoveNotes(chart, ids, deltaLane, deltaTime, secs),
                ).toBe(canMoveNotesLinear(chart, ids, deltaLane, deltaTime, secs));
                checked++;
            }
        }
        expect(checked).toBe(1500);
    });

    it("finds a collision with a long note that starts well before the target", () => {
        const chart = randomChart(rng(1), 4, 0);
        chart.notes = [
            { id: 1, type: "ln", lane: 0, time: 0, release: 10000 },
            { id: 2, type: "rice", lane: 1, time: 5000 },
        ];
        expect(canMoveNotes(chart, new Set([2]), -1, 0)).toBe(false);
        expect(canMoveNotes(chart, new Set([2]), 1, 0)).toBe(true);
    });
});
