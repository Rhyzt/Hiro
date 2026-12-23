// Notes after the end of the song: the song stops there, so they can never be
// played. `songEndMs` is the length of the audio; 0 means there is none (or it
// is still loading), and then nothing is past the end.

import { osuTimeMs, usesWholeMsNotes } from "./formats/osu";
import { isHoldNote, noteEnd, type Chart, type Note } from "./model";
import { isNoteLocked, type ChartSection } from "./sections";
import { getCachedSmBeatClock } from "./smTiming";
import { SM_ROWS_PER_BEAT } from "./snaps";

// Files store whole ms, so a note at the very end may land just after it
const SONG_END_EPS_MS = 1;

export function isPastSongEnd(timeMs: number, songEndMs: number): boolean {
    return songEndMs > 0 && timeMs > songEndMs + SONG_END_EPS_MS;
}

export function countNotesPastSongEnd(chart: Chart, songEndMs: number): number {
    let count = 0;
    for (const n of chart.notes) {
        if (isPastSongEnd(noteEnd(n), songEndMs)) count++;
    }
    return count;
}

// Last time inside the song a long note can end on: a whole ms, or a row in
// StepMania (it would be saved on the next one, after the end)
export function lastHoldEndInSong(
    chart: Pick<Chart, "original" | "smTiming">,
    songEndMs: number,
): number {
    if (chart.smTiming) {
        const clock = getCachedSmBeatClock(chart.smTiming);
        const row = Math.floor(
            clock.msToBeat(songEndMs) * SM_ROWS_PER_BEAT + 1e-6,
        );
        return clock.beatToMs(row / SM_ROWS_PER_BEAT);
    }
    return usesWholeMsNotes(chart) ? osuTimeMs(songEndMs) : songEndMs;
}

// The note with its tail at `release` (a normal note when nothing is left)
function shortenHold(note: Note, release: number): Note {
    if (!isHoldNote(note)) return note;
    const { release: _release, smEndBeat: _smEndBeat, ...head } = note;
    if (release - note.time < 1) return { ...head, type: "rice" };
    return { ...head, type: note.type, release };
}

// Deletes the notes that start after the end and shortens the long notes that
// cross it. `locked` counts the ones kept because their section is locked.
export function trimNotesPastSongEnd(
    chart: Chart,
    songEndMs: number,
    sections?: readonly ChartSection[],
): { chart: Chart; removed: number; shortened: number; locked: number } {
    let removed = 0;
    let shortened = 0;
    let locked = 0;
    const notes: Note[] = [];
    for (const n of chart.notes) {
        if (!isPastSongEnd(noteEnd(n), songEndMs)) {
            notes.push(n);
        } else if (isNoteLocked(sections, n)) {
            locked++;
            notes.push(n);
        } else if (isPastSongEnd(n.time, songEndMs)) {
            removed++;
        } else {
            shortened++;
            notes.push(shortenHold(n, lastHoldEndInSong(chart, songEndMs)));
        }
    }
    return {
        chart: removed + shortened > 0 ? { ...chart, notes } : chart,
        removed,
        shortened,
        locked,
    };
}

// True if `move` takes a note that is inside the song past its end
export function movesPastSongEnd(
    notes: readonly Note[],
    move: (note: Note) => Note,
    songEndMs: number,
): boolean {
    return notes.some(
        (n) =>
            !isPastSongEnd(noteEnd(n), songEndMs) &&
            isPastSongEnd(noteEnd(move(n)), songEndMs),
    );
}

// The result `next` of placing, resizing, moving or pasting notes on `prev`,
// without anything new after the end of the song: new notes there are left
// out, tails stop at the end, and a move that takes a note out is refused
// (returns `prev`). Notes that were already outside are not touched.
export function keepNotesInSong(
    prev: Chart,
    next: Chart,
    songEndMs: number,
): Chart {
    if (next.notes === prev.notes) return next;
    if (!next.notes.some((n) => isPastSongEnd(noteEnd(n), songEndMs))) {
        return next;
    }

    const before = new Map(prev.notes.map((n) => [n.id, n]));
    const notes: Note[] = [];
    for (const n of next.notes) {
        const old = before.get(n.id);
        if (n === old || !isPastSongEnd(noteEnd(n), songEndMs)) {
            notes.push(n);
            continue;
        }
        const resized =
            old !== undefined &&
            old.time === n.time &&
            noteEnd(old) !== noteEnd(n);
        if (old !== undefined && !resized) {
            if (!isPastSongEnd(noteEnd(old), songEndMs)) return prev;
            notes.push(n);
            continue;
        }
        if (isPastSongEnd(n.time, songEndMs)) {
            if (old !== undefined) notes.push(n);
            continue;
        }
        const short = shortenHold(n, lastHoldEndInSong(next, songEndMs));
        const same =
            old !== undefined &&
            old.type === short.type &&
            noteEnd(old) === noteEnd(short);
        notes.push(same ? old : short);
    }

    const sameAs = (other: readonly Note[]) =>
        notes.length === other.length && notes.every((n, i) => n === other[i]);
    if (sameAs(next.notes)) return next;
    return sameAs(prev.notes) ? prev : { ...next, notes };
}
