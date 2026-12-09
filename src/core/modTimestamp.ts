import { osuTimeMs } from "./formats/osu";
import type { Note } from "./model";

// osu! modding timestamps, as copied from the osu! editor:
//   "01:24:500 (84500|2,84750|3) - "
// mm:ss:mmm, then an optional list of "time|column" (osu!mania, 0-based
// columns), then anything after a dash (the modder's comment).

export interface ModTimestampNote {
    time: number;
    lane: number;
}

export interface ParsedModTimestamp {
    timeMs: number;
    notes: ModTimestampNote[];
}

const TIMESTAMP_RE =
    /^:?\s*(\d{1,3}):(\d{2}):(\d{3})\s*(?:\(([^)]*)\))?\s*(?:-.*)?$/s;
const NOTE_RE = /^\s*(\d+)\|(\d+)\s*$/;

// null when `raw` is not a timestamp. List items that are not "time|column"
// (e.g. combo numbers from osu!standard) are skipped.
export function parseModTimestamp(raw: string): ParsedModTimestamp | null {
    const match = TIMESTAMP_RE.exec(raw.trim());
    if (!match) return null;
    const seconds = Number(match[2]);
    if (seconds >= 60) return null;
    const timeMs = Number(match[1]) * 60000 + seconds * 1000 + Number(match[3]);

    const notes: ModTimestampNote[] = [];
    if (match[4]) {
        for (const part of match[4].split(",")) {
            const note = NOTE_RE.exec(part);
            if (note) {
                notes.push({ time: Number(note[1]), lane: Number(note[2]) });
            }
        }
    }
    return { timeMs, notes };
}

// Text typed or pasted into the time readout: an osu! timestamp, "mm:ss.mmm",
// "mm:ss" or plain milliseconds
export function parseSeekInput(raw: string): ParsedModTimestamp | null {
    const stamp = parseModTimestamp(raw);
    if (stamp) return stamp;
    const text = raw.trim();
    const clock = /^(\d{1,3}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(text);
    if (clock) {
        const seconds = Number(clock[2]);
        if (seconds >= 60) return null;
        const millis = clock[3] ? Number(clock[3].padEnd(3, "0")) : 0;
        return {
            timeMs: Number(clock[1]) * 60000 + seconds * 1000 + millis,
            notes: [],
        };
    }
    if (/^\d+$/.test(text)) return { timeMs: Number(text), notes: [] };
    return null;
}

// Where a timestamp sends the cursor: its first listed note, or the
// timestamp's own time when it lists none
export function timestampSeekTime(stamp: ParsedModTimestamp): number {
    if (stamp.notes.length === 0) return stamp.timeMs;
    return Math.min(...stamp.notes.map((n) => n.time));
}

function pad(value: number, length: number): string {
    return String(value).padStart(length, "0");
}

// Timestamp of the earliest note, listing every note by time then column.
// `osuTimes`: the open map is a .osu, so times are truncated like the file
// stores them (see osuTimeMs); other formats keep rounding.
export function formatModTimestamp(
    notes: readonly ModTimestampNote[],
    osuTimes: boolean = false,
): string {
    if (notes.length === 0) return "";
    const toMs = (t: number) =>
        Math.max(0, osuTimes ? osuTimeMs(t) : Math.round(t));
    const sorted = [...notes].sort(
        (a, b) => a.time - b.time || a.lane - b.lane,
    );
    const first = toMs(sorted[0].time);
    const stamp = `${pad(Math.floor(first / 60000), 2)}:${pad(
        Math.floor((first % 60000) / 1000),
        2,
    )}:${pad(first % 1000, 3)}`;
    const list = sorted.map((n) => `${toMs(n.time)}|${n.lane}`).join(",");
    return `${stamp} (${list}) - `;
}

// Ids of the notes a timestamp lists. Times in timestamps are whole
// milliseconds, so each note matches within `toleranceMs`.
export function noteIdsForTimestamp(
    notes: readonly Note[],
    refs: readonly ModTimestampNote[],
    toleranceMs: number = 1,
): number[] {
    if (refs.length === 0) return [];
    const ids: number[] = [];
    for (const note of notes) {
        if (
            refs.some(
                (r) =>
                    r.lane === note.lane &&
                    Math.abs(r.time - note.time) <= toleranceMs,
            )
        ) {
            ids.push(note.id);
        }
    }
    return ids;
}
