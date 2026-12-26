import { describe, expect, it } from "vitest";
import {
    addRices,
    isRangeOccupied,
    mirrorNotes,
    pasteNotes,
    type ClipboardNote,
} from "./edit";
import { noteEnd, type Chart, type Note } from "./model";
import { rotateNotes, swapLanes } from "./patterns";
import {
    filterUnlockedIds,
    isRangeLocked,
    isTimeLocked,
    type ChartSection,
} from "./sections";

// The previous implementations: a full scan of every note per checked note.
// The indexed versions must give exactly the same charts.

function mirrorNotesLinear(
    chart: Chart,
    ids: ReadonlySet<number>,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0) return chart;
    let changed = false;
    for (const note of chart.notes) {
        if (!editable.has(note.id)) continue;
        const newLane = chart.keyCount - 1 - note.lane;
        if (newLane !== note.lane) changed = true;
        if (
            isRangeOccupied(
                chart.notes,
                newLane,
                note.time,
                noteEnd(note),
                editable,
            )
        ) {
            return chart;
        }
    }
    if (!changed) return chart;
    const notes = chart.notes.map((note) =>
        editable.has(note.id)
            ? { ...note, lane: chart.keyCount - 1 - note.lane }
            : note,
    );
    return { ...chart, notes };
}

function rotateNotesLinear(
    chart: Chart,
    ids: ReadonlySet<number>,
    delta: number,
    sections?: readonly ChartSection[],
): Chart {
    const k = chart.keyCount;
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0 || k <= 1) return chart;
    const shift = ((delta % k) + k) % k;
    if (shift === 0) return chart;
    for (const note of chart.notes) {
        if (!editable.has(note.id)) continue;
        const newLane = (note.lane + shift) % k;
        if (
            isRangeOccupied(
                chart.notes,
                newLane,
                note.time,
                noteEnd(note),
                editable,
            )
        ) {
            return chart;
        }
    }
    const notes = chart.notes.map((note) =>
        editable.has(note.id)
            ? { ...note, lane: (note.lane + shift) % k }
            : note,
    );
    return { ...chart, notes };
}

function swapLanesLinear(
    chart: Chart,
    ids: ReadonlySet<number>,
    laneA: number,
    laneB: number,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0 || laneA === laneB) return chart;
    let changed = false;
    for (const note of chart.notes) {
        if (!editable.has(note.id)) continue;
        if (note.lane !== laneA && note.lane !== laneB) continue;
        const newLane = note.lane === laneA ? laneB : laneA;
        changed = true;
        if (
            isRangeOccupied(
                chart.notes,
                newLane,
                note.time,
                noteEnd(note),
                editable,
            )
        ) {
            return chart;
        }
    }
    if (!changed) return chart;
    const notes = chart.notes.map((note) => {
        if (!editable.has(note.id)) return note;
        if (note.lane === laneA) return { ...note, lane: laneB };
        if (note.lane === laneB) return { ...note, lane: laneA };
        return note;
    });
    return { ...chart, notes };
}

// Rice/LN clipboards on an osu chart (no format adaptation involved)
function pasteNotesLinear(
    chart: Chart,
    clipboard: readonly ClipboardNote[],
    targetTime: number,
    sections?: readonly ChartSection[],
): Note[] {
    if (clipboard.length === 0 || targetTime < 0) return chart.notes;
    let nextId = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    const notes = [...chart.notes];
    for (const item of clipboard) {
        if (item.lane < 0 || item.lane >= chart.keyCount) continue;
        const isHold = item.type === "ln" || item.type === "roll";
        const start = targetTime + item.offsetMs;
        const end = isHold ? start + item.durationMs : start;
        if (start < 0) continue;
        if (isRangeLocked(sections, start, end)) continue;
        if (isRangeOccupied(notes, item.lane, start, end)) continue;
        const id = nextId++;
        notes.push(
            isHold
                ? { id, type: "ln", lane: item.lane, time: start, release: end }
                : { id, type: "rice", lane: item.lane, time: start },
        );
    }
    notes.sort((a, b) => a.time - b.time);
    return notes;
}

function addRicesLinear(
    chart: Chart,
    lane: number,
    times: number[],
    sections?: readonly ChartSection[],
): Note[] {
    let nextId = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    const notes = [...chart.notes];
    for (const time of times) {
        if (time < 0) continue;
        if (isTimeLocked(sections, time)) continue;
        if (isRangeOccupied(notes, lane, time, time)) continue;
        notes.push({ id: nextId++, type: "rice", lane, time });
    }
    notes.sort((a, b) => a.time - b.time);
    return notes;
}

// Small deterministic PRNG so failures are reproducible
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

function randomChart(
    rand: () => number,
    keyCount: number,
    count: number,
): Chart {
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

function randomIds(rand: () => number, chart: Chart): Set<number> {
    const ids = new Set<number>();
    const pick = 1 + Math.floor(rand() * 10);
    for (let k = 0; k < pick; k++) {
        ids.add(chart.notes[Math.floor(rand() * chart.notes.length)].id);
    }
    return ids;
}

function randomClipboard(rand: () => number, keyCount: number): ClipboardNote[] {
    const items: ClipboardNote[] = [];
    const count = 1 + Math.floor(rand() * 12);
    for (let i = 0; i < count; i++) {
        // Lanes slightly out of range on purpose; repeated spots collide
        const lane = Math.floor(rand() * (keyCount + 1));
        const offsetMs = Math.floor(rand() * 16) * 125;
        if (rand() < 0.35) {
            const durationMs = (1 + Math.floor(rand() * 6)) * 125;
            items.push({ type: "ln", lane, offsetMs, durationMs });
        } else {
            items.push({ type: "rice", lane, offsetMs });
        }
    }
    return items;
}

const LOCKED: ChartSection[] = [
    {
        id: "s1",
        name: "Locked",
        start: 3000,
        end: 3500,
        locked: true,
        color: "#fff",
    },
];

describe("batch edits with the lane index", () => {
    it("mirror, rotate and swap match the full-scan implementations", () => {
        const rand = rng(7);
        let checked = 0;
        for (let round = 0; round < 60; round++) {
            const keyCount = 4 + Math.floor(rand() * 4);
            const chart = randomChart(
                rand,
                keyCount,
                40 + Math.floor(rand() * 80),
            );
            for (let probe = 0; probe < 15; probe++) {
                const ids = randomIds(rand, chart);
                const secs = probe % 3 === 0 ? LOCKED : undefined;
                const delta = Math.floor(rand() * 9) - 4;
                const laneA = Math.floor(rand() * keyCount);
                const laneB = Math.floor(rand() * keyCount);
                expect(mirrorNotes(chart, ids, secs)).toEqual(
                    mirrorNotesLinear(chart, ids, secs),
                );
                expect(rotateNotes(chart, ids, delta, secs)).toEqual(
                    rotateNotesLinear(chart, ids, delta, secs),
                );
                expect(swapLanes(chart, ids, laneA, laneB, secs)).toEqual(
                    swapLanesLinear(chart, ids, laneA, laneB, secs),
                );
                checked++;
            }
        }
        expect(checked).toBe(900);
    });

    it("paste matches the full-scan implementation, including collisions inside the batch", () => {
        const rand = rng(11);
        let checked = 0;
        for (let round = 0; round < 60; round++) {
            const keyCount = 4 + Math.floor(rand() * 4);
            const chart = randomChart(
                rand,
                keyCount,
                20 + Math.floor(rand() * 60),
            );
            for (let probe = 0; probe < 15; probe++) {
                const clipboard = randomClipboard(rand, keyCount);
                const target = (Math.floor(rand() * 70) - 4) * 62.5;
                const secs = probe % 3 === 0 ? LOCKED : undefined;
                expect(
                    pasteNotes(chart, clipboard, target, secs).chart.notes,
                ).toEqual(pasteNotesLinear(chart, clipboard, target, secs));
                checked++;
            }
        }
        expect(checked).toBe(900);
    });

    it("addRices matches the full-scan implementation, including repeated times", () => {
        const rand = rng(23);
        let checked = 0;
        for (let round = 0; round < 60; round++) {
            const keyCount = 4 + Math.floor(rand() * 4);
            const chart = randomChart(
                rand,
                keyCount,
                20 + Math.floor(rand() * 60),
            );
            for (let probe = 0; probe < 15; probe++) {
                const lane = Math.floor(rand() * keyCount);
                const times: number[] = [];
                const count = 1 + Math.floor(rand() * 16);
                for (let i = 0; i < count; i++) {
                    // Unsorted, repeated and almost-equal times on purpose
                    times.push(
                        Math.floor(rand() * 64) * 125 - 250 + (rand() < 0.2 ? 0.5 : 0),
                    );
                }
                const secs = probe % 3 === 0 ? LOCKED : undefined;
                const result = addRices(chart, lane, times, secs);
                const expected = addRicesLinear(chart, lane, times, secs);
                if (expected.length === chart.notes.length) {
                    expect(result).toBe(chart);
                } else {
                    expect(result.notes).toEqual(expected);
                }
                checked++;
            }
        }
        expect(checked).toBe(900);
    });
});
