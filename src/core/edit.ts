import {
    filterUnlockedIds,
    isNoteLocked,
    isRangeLocked,
    isTimeLocked,
    type ChartSection,
} from "./sections";
import type { Chart, Note, NoteType } from "./model";
import { snapStep, snapTime, stepSnap, timingPointAt } from "./timing";

import { chartFormat, isHoldNote, isNoteTypeSupported, noteEnd } from "./model";

const EPS = 1; // ms tolerance for time comparisons

export type ClipboardNote =
    | {
          type: "rice" | "mine" | "lift";
          lane: number;
          offsetMs: number;
          fake?: boolean;
          hitSound?: number;
          sound?: string;
      }
    | {
          type: "ln" | "roll";
          lane: number;
          offsetMs: number;
          durationMs: number;
          hitSound?: number;
          sound?: string;
      };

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

// Distance in ms from `time` to the note's interval [note.time, noteEnd(note)].
// 0 means `time` is right on the note (or inside a long note's body).
function distanceToNote(note: Note, time: number): number {
    if (time < note.time) return note.time - time;
    const end = noteEnd(note);
    if (time > end) return time - end;
    return 0;
}

// Closest note under the given lane and time (ms), or undefined.
// halfMs is half the drawn note height converted to ms, so the
// whole drawn shape is clickable.
export function noteAt(
    notes: Note[],
    lane: number,
    time: number,
    halfMs: number,
): Note | undefined {
    let best: Note | undefined;
    let bestDist = Infinity;

    for (const n of notes) {
        if (n.lane !== lane) continue;
        const dist = distanceToNote(n, time);
        if (dist <= halfMs && dist < bestDist) {
            best = n;
            bestDist = dist;
        }
    }
    return best;
}

// All notes overlapping the lane range [minLane, maxLane] and time range
// [minTime, maxTime] (expanded by `padMs` so touching a visual head counts).
export function notesInBox(
    notes: Note[],
    minLane: number,
    maxLane: number,
    minTime: number,
    maxTime: number,
    padMs: number = 0,
): Note[] {
    return notes.filter(
        (n) =>
            n.lane >= minLane &&
            n.lane <= maxLane &&
            n.time - padMs <= maxTime &&
            noteEnd(n) + padMs >= minTime,
    );
}

// True if `time` is on the release (tail) handle of a long note.
// Requires the point to be closer to the release than to the head, so short
// LNs do not confuse their head with their tail.
export function isOnLnTail(note: Note, time: number, halfMs: number): boolean {
    if (!isHoldNote(note)) return false;
    const distTail = Math.abs(time - note.release);
    const distHead = Math.abs(time - note.time);
    return distTail <= halfMs && distTail <= distHead;
}

// Returns a new chart without the note that has the given id (unless locked).
export function removeNote(
    chart: Chart,
    id: number,
    sections?: readonly ChartSection[],
): Chart {
    const target = chart.notes.find((n) => n.id === id);
    if (!target || isNoteLocked(sections, target)) return chart;
    return { ...chart, notes: chart.notes.filter((n) => n.id !== id) };
}

// Returns a new chart without any unlocked note whose id is in `ids`.
export function removeNotes(
    chart: Chart,
    ids: ReadonlySet<number>,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0) return chart;
    const notes = chart.notes.filter((n) => !editable.has(n.id));
    if (notes.length === chart.notes.length) return chart;
    return { ...chart, notes };
}

// True if any note in that lane overlaps the range [start, end] (ms).
// Pass `excludeIds` to ignore one or more notes currently being moved or resized.
export function isRangeOccupied(
    notes: Note[],
    lane: number,
    start: number,
    end: number,
    excludeIds?: number | ReadonlySet<number>,
): boolean {
    return notes.some((n) => {
        if (excludeIds !== undefined) {
            if (typeof excludeIds === "number") {
                if (n.id === excludeIds) return false;
            } else if (excludeIds.has(n.id)) {
                return false;
            }
        }
        return (
            n.lane === lane && n.time - EPS <= end && start <= noteEnd(n) + EPS
        );
    });
}

// Adds a note covering [start, end]. Single-point types (mine/lift) always
// ignore `end`; hold types become a rice if shorter than EPS.
export function addNote(
    chart: Chart,
    lane: number,
    start: number,
    end: number,
    sections?: readonly ChartSection[],
    noteType?: NoteType,
): Chart {
    const isSinglePoint = noteType === "mine" || noteType === "lift";
    const effectiveEnd = isSinglePoint ? start : end;
    if (isRangeLocked(sections, start, effectiveEnd)) return chart;
    if (isRangeOccupied(chart.notes, lane, start, effectiveEnd)) return chart;

    const id = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    let note: Note;
    if (noteType === "mine" || noteType === "lift") {
        note = { id, type: noteType, lane, time: start };
    } else if (effectiveEnd - start < EPS) {
        note = { id, type: "rice", lane, time: start };
    } else {
        note = {
            id,
            type: noteType === "roll" ? "roll" : "ln",
            lane,
            time: start,
            release: effectiveEnd,
        };
    }

    const notes = [...chart.notes, note].sort((a, b) => a.time - b.time);
    return { ...chart, notes };
}

// Adds a single-point note (rice by default, or mine/lift) at every free,
// unlocked time in `times` as a single edit.
export function addRices(
    chart: Chart,
    lane: number,
    times: number[],
    sections?: readonly ChartSection[],
    noteType: "rice" | "mine" | "lift" = "rice",
): Chart {
    if (lane < 0 || lane >= chart.keyCount || times.length === 0) return chart;

    let nextId = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    const notes = [...chart.notes];
    let added = false;

    for (const time of times) {
        if (time < 0) continue;
        if (isTimeLocked(sections, time)) continue;
        if (isRangeOccupied(notes, lane, time, time)) continue;
        notes.push({ id: nextId++, type: noteType, lane, time });
        added = true;
    }

    if (!added) return chart;
    notes.sort((a, b) => a.time - b.time);
    return { ...chart, notes };
}

// Changes the release time of an existing note (rice -> LN/roll, hold -> hold,
// or hold -> rice when released at or before its start). Mines and lifts cannot
// be stretched. Preserves sound data and ignores overlapping ranges.
export function resizeNote(
    chart: Chart,
    id: number,
    releaseTime: number,
    sections?: readonly ChartSection[],
    holdType?: "ln" | "roll",
): Chart {
    const index = chart.notes.findIndex((n) => n.id === id);
    if (index === -1) return chart;
    const note = chart.notes[index];
    if (note.type === "mine" || note.type === "lift") return chart;
    if (isNoteLocked(sections, note)) return chart;

    if (releaseTime - note.time < EPS) {
        if (note.type === "rice") return chart;
        const asRice: Note = {
            id: note.id,
            type: "rice",
            lane: note.lane,
            time: note.time,
            ...(note.hitSound !== undefined ? { hitSound: note.hitSound } : {}),
            ...(note.sound !== undefined ? { sound: note.sound } : {}),
        };
        const notes = [...chart.notes];
        notes[index] = asRice;
        return { ...chart, notes };
    }

    const targetHoldType: "ln" | "roll" =
        holdType ?? (note.type === "roll" ? "roll" : "ln");

    if (
        note.type === targetHoldType &&
        Math.abs(note.release - releaseTime) < 1e-6
    ) {
        return chart;
    }

    if (isRangeLocked(sections, note.time, releaseTime)) return chart;

    if (
        isRangeOccupied(chart.notes, note.lane, note.time, releaseTime, note.id)
    ) {
        return chart;
    }

    const asHold: Note = {
        id: note.id,
        type: targetHoldType,
        lane: note.lane,
        time: note.time,
        release: releaseTime,
        ...(note.hitSound !== undefined ? { hitSound: note.hitSound } : {}),
        ...(note.sound !== undefined ? { sound: note.sound } : {}),
    };
    const notes = [...chart.notes];
    notes[index] = asHold;
    return { ...chart, notes };
}

// Toggles all unlocked selected hold notes between LN and Roll.
export function toggleHoldType(
    chart: Chart,
    ids: ReadonlySet<number>,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0) return chart;

    const firstHold = chart.notes.find(
        (n) => editable.has(n.id) && isHoldNote(n),
    );
    if (!firstHold) return chart;

    const target: "ln" | "roll" = firstHold.type === "roll" ? "ln" : "roll";
    let changed = false;
    const notes = chart.notes.map((n) => {
        if (!editable.has(n.id) || !isHoldNote(n) || n.type === target) {
            return n;
        }
        changed = true;
        return { ...n, type: target };
    });
    return changed ? { ...chart, notes } : chart;
}

// Toggles the explicit StepMania 'F' fake flag on unlocked selected rice notes.
export function toggleFakeNotes(
    chart: Chart,
    ids: ReadonlySet<number>,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0) return chart;

    const firstRice = chart.notes.find(
        (n) => editable.has(n.id) && n.type === "rice",
    );
    if (!firstRice) return chart;

    const targetFake = !firstRice.fake;
    let changed = false;
    const notes = chart.notes.map((n) => {
        if (!editable.has(n.id) || n.type !== "rice") return n;
        if (Boolean(n.fake) === targetFake) return n;
        changed = true;
        if (targetFake) {
            return { ...n, fake: true };
        }
        const { fake: _removed, ...rest } = n;
        return rest;
    });
    return changed ? { ...chart, notes } : chart;
}

// True if every unlocked note in `ids` can shift by (deltaLane, deltaTime)
// without leaving the field, entering a locked section, or colliding.
export function canMoveNotes(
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
        if (newLane < 0 || newLane >= chart.keyCount || newTime < 0)
            return false;
        if (isRangeLocked(sections, newTime, newEnd)) return false;
        if (isRangeOccupied(chart.notes, newLane, newTime, newEnd, movable)) {
            return false;
        }
    }
    return found;
}

// Moves all unlocked notes in `ids` together by (deltaLane, deltaTime).
// Locked notes stay untouched; ignores the move if any target is invalid.
export function moveNotes(
    chart: Chart,
    ids: ReadonlySet<number>,
    deltaLane: number,
    deltaTime: number,
    sections?: readonly ChartSection[],
): Chart {
    const movable = filterUnlockedIds(chart.notes, ids, sections);
    if (movable.size === 0 || (deltaLane === 0 && Math.abs(deltaTime) < 1e-6)) {
        return chart;
    }
    if (!canMoveNotes(chart, movable, deltaLane, deltaTime, sections)) {
        return chart;
    }

    const notes = chart.notes.map((note) => {
        if (!movable.has(note.id)) return note;
        const lane = note.lane + deltaLane;
        const time = note.time + deltaTime;
        return isHoldNote(note)
            ? { ...note, lane, time, release: note.release + deltaTime }
            : { ...note, lane, time };
    });
    notes.sort((a, b) => a.time - b.time);
    return { ...chart, notes };
}

const NUDGE_GRID_TOLERANCE = 0.5; // ms: treat anchor as snapped when within half a ms

// Shifts all unlocked notes in `ids` forward (direction = 1) or backward (-1)
// by one step of the active snap divisor. Anchors to the earliest movable note:
// - If the anchor lies on the active snap grid, steps to the exact next/prev
//   grid line (eliminating float drift and respecting BPM boundaries).
// - If the anchor is off-grid (e.g. a 1/6 pattern nudged by 1/4), shifts by
//   one local beat/divisor step so relative timing and phase are preserved.
export function nudgeNotesBySnap(
    chart: Chart,
    ids: ReadonlySet<number>,
    divisor: number,
    direction: 1 | -1,
    sections?: readonly ChartSection[],
): Chart {
    if (!(divisor > 0) || !Number.isFinite(divisor)) return chart;
    const movable = filterUnlockedIds(chart.notes, ids, sections);
    if (movable.size === 0) return chart;

    let anchorTime = Infinity;
    for (const note of chart.notes) {
        if (movable.has(note.id) && note.time < anchorTime) {
            anchorTime = note.time;
        }
    }
    if (!Number.isFinite(anchorTime)) return chart;

    let deltaTime: number;
    if (chart.timingPoints.length === 0) {
        deltaTime = direction * 100;
    } else {
        const snapped = snapTime(chart.timingPoints, anchorTime, divisor);
        const onGrid = Math.abs(anchorTime - snapped) <= NUDGE_GRID_TOLERANCE;
        const tp = timingPointAt(chart.timingPoints, anchorTime);
        const localStep = tp ? snapStep(tp.bpm, divisor) : NaN;

        if (onGrid || !(localStep >= 0.01) || !Number.isFinite(localStep)) {
            let target = stepSnap(
                chart.timingPoints,
                anchorTime,
                divisor,
                direction,
            );
            if (target < 0 && target > -1e-6) target = 0;
            deltaTime = target - anchorTime;
        } else {
            deltaTime = direction * localStep;
        }
    }

    if (anchorTime + deltaTime < 0 && anchorTime + deltaTime > -1e-6) {
        deltaTime = -anchorTime;
    }

    return moveNotes(chart, movable, 0, deltaTime, sections);
}

// Moves a single unlocked note to a new lane and start time.
export function moveNote(
    chart: Chart,
    id: number,
    newLane: number,
    newTime: number,
    sections?: readonly ChartSection[],
): Chart {
    const note = chart.notes.find((n) => n.id === id);
    if (!note) return chart;
    return moveNotes(
        chart,
        new Set([id]),
        newLane - note.lane,
        newTime - note.time,
        sections,
    );
}

// Flips all unlocked notes in `ids` horizontally across the lanes.
// Locked notes remain untouched and act as collision obstacles.
export function mirrorNotes(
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

// Copies the notes in `ids` into a relative clipboard starting at 0 ms.
export function copyNotes(
    notes: Note[],
    ids: ReadonlySet<number>,
): ClipboardNote[] {
    const selected = notes.filter((n) => ids.has(n.id));
    if (selected.length === 0) return [];

    const baseTime = selected.reduce(
        (min, n) => Math.min(min, n.time),
        Infinity,
    );
    return selected.map((n) => {
        const soundFields = {
            ...(n.hitSound !== undefined ? { hitSound: n.hitSound } : {}),
            ...(n.sound !== undefined ? { sound: n.sound } : {}),
        };
        if (isHoldNote(n)) {
            return {
                type: n.type,
                lane: n.lane,
                offsetMs: n.time - baseTime,
                durationMs: n.release - n.time,
                ...soundFields,
            };
        }
        return {
            type: n.type,
            lane: n.lane,
            offsetMs: n.time - baseTime,
            ...(n.type === "rice" && n.fake ? { fake: true } : {}),
            ...soundFields,
        };
    });
}

export interface PasteOptions {
    smartAdapt?: boolean;
}

// Pastes clipboard notes starting at `targetTime`, adapting to the destination
// chart format (omitting unsupported mines/lifts, and degrading rolls to LNs
// or stripping fake flags only when `smartAdapt` is enabled) while skipping
// out-of-bounds, locked, or occupied spots.
export function pasteNotes(
    chart: Chart,
    clipboard: readonly ClipboardNote[],
    targetTime: number,
    sections?: readonly ChartSection[],
    options?: PasteOptions,
): { chart: Chart; pastedIds: number[] } {
    if (clipboard.length === 0 || targetTime < 0) {
        return { chart, pastedIds: [] };
    }

    const format = chartFormat(chart);
    const supportsFake = format === "sm" || format === "ssc";
    const smartAdapt = options?.smartAdapt ?? true;
    let nextId = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    const notes = [...chart.notes];
    const pastedIds: number[] = [];

    for (const item of clipboard) {
        if (item.lane < 0 || item.lane >= chart.keyCount) continue;
        if (
            (item.type === "mine" || item.type === "lift") &&
            !isNoteTypeSupported(format, item.type)
        ) {
            continue;
        }
        if (
            item.type === "roll" &&
            !isNoteTypeSupported(format, "roll") &&
            !smartAdapt
        ) {
            continue;
        }
        if (item.type === "rice" && item.fake && !supportsFake && !smartAdapt) {
            continue;
        }

        const isHold = item.type === "ln" || item.type === "roll";
        const start = targetTime + item.offsetMs;
        const end = isHold ? start + item.durationMs : start;
        if (start < 0) continue;
        if (isRangeLocked(sections, start, end)) continue;
        if (isRangeOccupied(notes, item.lane, start, end)) continue;

        const id = nextId++;
        const soundFields = {
            ...(item.hitSound !== undefined ? { hitSound: item.hitSound } : {}),
            ...(item.sound !== undefined ? { sound: item.sound } : {}),
        };

        let note: Note;
        if (isHold && end - start >= EPS) {
            const holdType: "ln" | "roll" =
                item.type === "roll" && isNoteTypeSupported(format, "roll")
                    ? "roll"
                    : "ln";
            note = {
                id,
                type: holdType,
                lane: item.lane,
                time: start,
                release: end,
                ...soundFields,
            };
        } else if (item.type === "mine" || item.type === "lift") {
            note = {
                id,
                type: item.type,
                lane: item.lane,
                time: start,
                ...soundFields,
            };
        } else {
            note = {
                id,
                type: "rice",
                lane: item.lane,
                time: start,
                ...(item.type === "rice" && item.fake && supportsFake
                    ? { fake: true }
                    : {}),
                ...soundFields,
            };
        }

        notes.push(note);
        pastedIds.push(id);
    }

    if (pastedIds.length === 0) return { chart, pastedIds: [] };
    notes.sort((a, b) => a.time - b.time);
    return { chart: { ...chart, notes }, pastedIds };
}

// Toggles a note at `time` in `lane`: removes any note covering that exact
// spot (within EPS), or places a single-point note if the spot is empty.
export function toggleNote(
    chart: Chart,
    lane: number,
    time: number,
    sections?: readonly ChartSection[],
    noteType: "rice" | "mine" | "lift" = "rice",
): Chart {
    if (lane < 0 || lane >= chart.keyCount || time < 0) return chart;
    const existing = noteAt(chart.notes, lane, time, EPS);
    if (existing) return removeNote(chart, existing.id, sections);
    return addNote(chart, lane, time, time, sections, noteType);
}
