import type { Note } from "./model";

// Distinct times (ms) of the notes with from <= time < to.
// `notes` must be sorted by time (the editor keeps them that way).
export function noteTimesInWindow(notes: Note[], from: number, to: number): number[] {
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
        if (times.length === 0 || t - times[times.length - 1] >= 0.5) times.push(t);
    }
    return times;
}