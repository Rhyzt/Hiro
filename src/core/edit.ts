import type { Chart, Note } from "./model";
import { noteEnd } from "./model";

const EPS = 1; // ms tolerance for time comparisons

// True if some note in that lane covers the given time.
export function isLaneOccupied(
    notes: Note[],
    lane: number,
    time: number,
): boolean {
    return notes.some(
        (n) =>
            n.lane === lane && n.time - EPS <= time && time <= noteEnd(n) + EPS,
    );
}

// Returns a new chart with a rice note added, or the same chart if the spot is taken.
export function addRice(chart: Chart, lane: number, time: number): Chart {
    if (isLaneOccupied(chart.notes, lane, time)) return chart;

    const id = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    const note: Note = { id, type: "rice", lane, time };
    const notes = [...chart.notes, note].sort((a, b) => a.time - b.time);
    return { ...chart, notes };
}

// Note under the given lane and time (ms), or undefined.
// halfMs is half the drawn note height converted to ms, so the
// whole drawn shape is clickable.
export function noteAt(
    notes: Note[],
    lane: number,
    time: number,
    halfMs: number,
): Note | undefined {
    return notes.find(
        (n) =>
            n.lane === lane &&
            n.time - halfMs <= time &&
            time <= noteEnd(n) + halfMs,
    );
}

// Returns a new chart without the note that has the given id.
export function removeNote(chart: Chart, id: number): Chart {
    return { ...chart, notes: chart.notes.filter((n) => n.id !== id) };
}

// True if any note in that lane overlaps the range [start, end] (ms).
export function isRangeOccupied(
    notes: Note[],
    lane: number,
    start: number,
    end: number,
): boolean {
    return notes.some(
        (n) =>
            n.lane === lane && n.time - EPS <= end && start <= noteEnd(n) + EPS,
    );
}

// Adds a note covering [start, end]. If the range is a single point it
// becomes a rice; otherwise a long note. Same chart back if the spot is taken.
export function addNote(
    chart: Chart,
    lane: number,
    start: number,
    end: number,
): Chart {
    if (isRangeOccupied(chart.notes, lane, start, end)) return chart;

    const id = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    const note: Note =
        end - start < EPS
            ? { id, type: "rice", lane, time: start }
            : { id, type: "ln", lane, time: start, release: end };

    const notes = [...chart.notes, note].sort((a, b) => a.time - b.time);
    return { ...chart, notes };
}
