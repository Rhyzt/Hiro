import type { Note } from "./model";

// Distinct times (ms) of the notes with from <= time < to.
// `notes` must be sorted by time (the editor keeps them that way).
export function noteTimesInWindow(
    notes: Note[],
    from: number,
    to: number,
): number[] {
    // Binary search: index of the first note with time >= from
    let lo = 0;
    let hi = notes.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (notes[mid].time < from) lo = mid + 1;
        else hi = mid;
    }

    // Walk forward until the window ends; a chord gives a single time
    const times: number[] = [];
    for (let i = lo; i < notes.length && notes[i].time < to; i++) {
        const t = notes[i].time;
        if (times.length === 0 || t - times[times.length - 1] >= 0.5)
            times.push(t);
    }
    return times;
}

export interface NoteChord {
    time: number;
    notes: Note[];
}

export interface ChordWindowResult {
    chords: NoteChord[];
    nextFrom: number;
}

// Note heads closer than this (ms) belong to the same chord
export const CHORD_TOLERANCE_MS = 1.5;

// Groups simultaneous note heads inside [from, to) into chords.
// Extends slightly past `to` if a chord straddles the boundary so a chord is
// never split across two lookahead frames, returning the updated `nextFrom`.
// `nextFrom` never goes back past `from`: a window that ends before the
// previous one did (ticks arriving in a burst) must not schedule again the
// notes of a chord that was already extended past its end.
export function noteChordsInWindow(
    notes: readonly Note[],
    from: number,
    to: number,
): ChordWindowResult {
    if (notes.length === 0 || to <= from) {
        return { chords: [], nextFrom: Math.max(from, to) };
    }

    let lo = 0;
    let hi = notes.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (notes[mid].time < from) lo = mid + 1;
        else hi = mid;
    }

    const chords: NoteChord[] = [];
    let i = lo;
    let nextFrom = to;

    while (i < notes.length && notes[i].time < to) {
        const startTime = notes[i].time;
        const group: Note[] = [notes[i]];
        i++;

        while (
            i < notes.length &&
            notes[i].time - startTime < CHORD_TOLERANCE_MS
        ) {
            group.push(notes[i]);
            i++;
        }

        const lastTime = group[group.length - 1].time;
        if (lastTime >= nextFrom) {
            nextFrom = lastTime + 0.01;
        }
        chords.push({ time: startTime, notes: group });
    }

    return { chords, nextFrom };
}
