import {
    filterUnlockedIds,
    isNoteLocked,
    isRangeLocked,
    isTimeLocked,
    type ChartSection,
} from "./sections";
import {
    chartFormat,
    isHoldNote,
    isNoteTypeSupported,
    noteEnd,
    type Chart,
    type Note,
    type NoteType,
} from "./model";
import {
    smBeatsApart,
    smMoveClock,
    smMoveTouchesPause,
    smMoveTouchesWarp,
    smMovesByBeats,
    smSpanBeats,
    smSpotBeat,
    smStepSpot,
    smTouchesPause,
    smTouchesWarp,
    smWarpClock,
    withoutSmBeats,
    withSmBeats,
    type SmPlacedBeats,
} from "./smNotes";
import { chartGridPoints } from "./smGrid";
import { smNoteBeats, type SmNoteBeats } from "./smScroll";
import {
    beatToRow,
    getCachedSmBeatClock,
    type SmBeatClock,
} from "./smTiming";
import { SM_ROWS_PER_BEAT } from "./snaps";
import { snapStep, snapTime, stepSnap, timingPointAt } from "./timing";

const EPS = 1; // ms tolerance for time comparisons

export type ClipboardNote =
    | {
          type: "rice" | "mine" | "lift";
          lane: number;
          offsetMs: number;
          offsetBeats?: number;
          fromWarp?: boolean;
          fromPause?: boolean;
          fake?: boolean;
          hitSound?: number;
          sound?: string;
      }
    | {
          type: "ln" | "roll";
          lane: number;
          offsetMs: number;
          durationMs: number;
          // StepMania: the same in beats
          offsetBeats?: number;
          durationBeats?: number;
          // The copied notes touch a warp: only their beats tell them apart
          fromWarp?: boolean;
          // They were around a stop or delay: ms do not tell how many beats
          // apart they are
          fromPause?: boolean;
          hitSound?: number;
          sound?: string;
      };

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

// Rows of the range being checked, on a chart with StepMania warps: notes that
// only share its time do not occupy it (see smBeatsApart)
export interface RangeRows {
    clock: SmBeatClock;
    beats: SmNoteBeats;
}

// The rows of a range given by time (and by beat on a warp); undefined when the
// chart has no warps
export function rangeRows(
    chart: Pick<Chart, "smTiming">,
    start: number,
    end: number,
    at?: SmPlacedBeats,
): RangeRows | undefined {
    const clock = smWarpClock(chart.smTiming);
    return clock
        ? { clock, beats: smSpanBeats(clock, start, end, at) }
        : undefined;
}

export function noteRows(
    chart: Pick<Chart, "smTiming">,
    note: Note,
): RangeRows | undefined {
    const clock = smWarpClock(chart.smTiming);
    return clock ? { clock, beats: smNoteBeats(clock, note) } : undefined;
}

function isOnOtherRows(note: Note, rows: RangeRows | undefined): boolean {
    return (
        rows !== undefined &&
        smBeatsApart(rows.clock, rows.beats, smNoteBeats(rows.clock, note))
    );
}

// What goes on the range being checked when rices may sit on LN bodies (the
// "riceOnLn" setting): that pair alone is then no collision. Left out: every
// overlap is one.
export type StackedNote = "rice" | "hold";

export function stackedNote(
    type: NoteType,
    riceOnLn: boolean,
): StackedNote | undefined {
    if (!riceOnLn) return undefined;
    if (type === "ln" || type === "roll") return "hold";
    return type === "rice" ? "rice" : undefined;
}

// Strictly between both ends: the head and the tail are not the body
export function isInsideBody(
    time: number,
    start: number,
    end: number,
): boolean {
    return time > start + EPS && time < end - EPS;
}

function isRiceOnBody(
    note: Note,
    start: number,
    end: number,
    stacked: StackedNote | undefined,
): boolean {
    if (stacked === "rice") {
        return isHoldNote(note) && isInsideBody(start, note.time, note.release);
    }
    if (stacked === "hold") {
        return note.type === "rice" && isInsideBody(note.time, start, end);
    }
    return false;
}

// True if any note in that lane overlaps the range [start, end] (ms).
// Pass `excludeIds` to ignore one or more notes currently being moved or resized.
export function isRangeOccupied(
    notes: Note[],
    lane: number,
    start: number,
    end: number,
    excludeIds?: number | ReadonlySet<number>,
    rows?: RangeRows,
    stacked?: StackedNote,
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
            n.lane === lane &&
            n.time - EPS <= end &&
            start <= noteEnd(n) + EPS &&
            !isOnOtherRows(n, rows) &&
            !isRiceOnBody(n, start, end, stacked)
        );
    });
}

// Notes of each lane sorted by start time, plus the longest note length in
// that lane. Built once per notes array (charts are immutable) so collision
// checks during a drag cost a binary search per moved note, not a full scan.
export interface LaneIndex {
    lanes: Map<number, { notes: Note[]; maxLength: number }>;
}

const laneIndexCache = new WeakMap<readonly Note[], LaneIndex>();

export function getLaneIndex(notes: readonly Note[]): LaneIndex {
    const cached = laneIndexCache.get(notes);
    if (cached) return cached;
    const lanes = new Map<number, { notes: Note[]; maxLength: number }>();
    for (const n of notes) {
        let entry = lanes.get(n.lane);
        if (!entry) {
            entry = { notes: [], maxLength: 0 };
            lanes.set(n.lane, entry);
        }
        entry.notes.push(n);
        const length = noteEnd(n) - n.time;
        if (length > entry.maxLength) entry.maxLength = length;
    }
    // Usually already in time order; sorting keeps the search correct if not
    for (const entry of lanes.values()) {
        entry.notes.sort((a, b) => a.time - b.time);
    }
    const index = { lanes };
    laneIndexCache.set(notes, index);
    return index;
}

// Same result as isRangeOccupied(notes, lane, start, end, excludeIds) for a
// set of excluded ids, using the lane index. Notes in a lane may overlap
// (imported maps), so the search starts `maxLength` before `start`.
export function isRangeOccupiedIndexed(
    index: LaneIndex,
    lane: number,
    start: number,
    end: number,
    excludeIds?: ReadonlySet<number>,
    rows?: RangeRows,
    stacked?: StackedNote,
): boolean {
    const entry = index.lanes.get(lane);
    if (!entry) return false;
    const list = entry.notes;
    const from = start - EPS - entry.maxLength;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].time < from) lo = mid + 1;
        else hi = mid;
    }
    for (let i = lo; i < list.length; i++) {
        const n = list[i];
        if (n.time - EPS > end) break;
        if (excludeIds !== undefined && excludeIds.has(n.id)) continue;
        if (
            start <= noteEnd(n) + EPS &&
            !isOnOtherRows(n, rows) &&
            !isRiceOnBody(n, start, end, stacked)
        ) {
            return true;
        }
    }
    return false;
}

// The rices on the body of a hold, in time order (see StackedNote)
export function ricesOnBody(index: LaneIndex, hold: Note): Note[] {
    const list = index.lanes.get(hold.lane)?.notes;
    if (!list || !isHoldNote(hold)) return [];
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].time < hold.time) lo = mid + 1;
        else hi = mid;
    }
    const rices: Note[] = [];
    for (let i = lo; i < list.length && list[i].time < hold.release; i++) {
        if (isRiceOnBody(list[i], hold.time, hold.release, "hold")) {
            rices.push(list[i]);
        }
    }
    return rices;
}

// Collision checks for one batch edit (paste, painting rices): the notes
// already in the chart plus the ones added so far, so a later item still
// collides with an earlier one of the same batch, as the previous scan over
// the growing notes array did.
interface BatchOccupancy {
    isOccupied(
        lane: number,
        start: number,
        end: number,
        rows?: RangeRows,
        stacked?: StackedNote,
    ): boolean;
    add(note: Note): void;
}

function createBatchOccupancy(notes: readonly Note[]): BatchOccupancy {
    const base = getLaneIndex(notes);
    const added: LaneIndex = { lanes: new Map() };
    return {
        isOccupied: (lane, start, end, rows, stacked) =>
            [base, added].some((index) =>
                isRangeOccupiedIndexed(
                    index,
                    lane,
                    start,
                    end,
                    undefined,
                    rows,
                    stacked,
                ),
            ),
        add: (note) => {
            let entry = added.lanes.get(note.lane);
            if (!entry) {
                entry = { notes: [], maxLength: 0 };
                added.lanes.set(note.lane, entry);
            }
            const list = entry.notes;
            let lo = 0;
            let hi = list.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (list[mid].time <= note.time) lo = mid + 1;
                else hi = mid;
            }
            list.splice(lo, 0, note);
            const length = noteEnd(note) - note.time;
            if (length > entry.maxLength) entry.maxLength = length;
        },
    };
}

// Adds a note covering [start, end]. Single-point types (mine/lift) always
// ignore `end`; hold types become a rice if shorter than EPS. `at` gives the
// beats of the ends that are on a StepMania warp (a hold there may take beats
// but no time). `riceOnLn`: see StackedNote.
export function addNote(
    chart: Chart,
    lane: number,
    start: number,
    end: number,
    sections?: readonly ChartSection[],
    noteType?: NoteType,
    at?: SmPlacedBeats,
    riceOnLn: boolean = false,
): Chart {
    const isSinglePoint = noteType === "mine" || noteType === "lift";
    const effectiveEnd = isSinglePoint ? start : end;
    if (isRangeLocked(sections, start, effectiveEnd)) return chart;
    const rows = rangeRows(
        chart,
        start,
        effectiveEnd,
        isSinglePoint ? { beat: at?.beat, endBeat: at?.beat } : at,
    );
    const onWarp =
        rows !== undefined &&
        (at?.beat !== undefined || at?.endBeat !== undefined);
    const takesBeats =
        onWarp && beatToRow(rows.beats.tail) > beatToRow(rows.beats.head);
    const isTap = onWarp ? !takesBeats : effectiveEnd - start < EPS;
    const placedType: NoteType =
        noteType === "mine" || noteType === "lift"
            ? noteType
            : isTap
              ? "rice"
              : noteType === "roll"
                ? "roll"
                : "ln";
    if (
        isRangeOccupied(
            chart.notes,
            lane,
            start,
            effectiveEnd,
            undefined,
            rows,
            stackedNote(placedType, riceOnLn),
        )
    ) {
        return chart;
    }

    const id = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    let note: Note =
        placedType === "ln" || placedType === "roll"
            ? { id, type: placedType, lane, time: start, release: effectiveEnd }
            : { id, type: placedType, lane, time: start };
    if (onWarp) note = withSmBeats(rows.clock, note, rows.beats);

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
    const occupancy = createBatchOccupancy(chart.notes);
    let added = false;

    for (const time of times) {
        if (time < 0) continue;
        if (isTimeLocked(sections, time)) continue;
        const rows = rangeRows(chart, time, time);
        if (occupancy.isOccupied(lane, time, time, rows)) continue;
        const note: Note = { id: nextId++, type: noteType, lane, time };
        notes.push(note);
        occupancy.add(note);
        added = true;
    }

    if (!added) return chart;
    notes.sort((a, b) => a.time - b.time);
    return { ...chart, notes };
}

// Ctrl+drag fill across several columns: a single-point note at every free,
// unlocked (lane, time) pair of the grid, as one edit (one undo step).
// `beats[i]` is the beat of `times[i]` when it is on a StepMania warp.
// `riceOnLn` lets rices (not mines or lifts) go on top of LN bodies.
export function addRiceGrid(
    chart: Chart,
    lanes: readonly number[],
    times: readonly number[],
    sections?: readonly ChartSection[],
    noteType: "rice" | "mine" | "lift" = "rice",
    beats?: readonly (number | undefined)[],
    riceOnLn: boolean = false,
): Chart {
    const validLanes = lanes.filter((l) => l >= 0 && l < chart.keyCount);
    if (validLanes.length === 0 || times.length === 0) return chart;

    let nextId = chart.notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
    const notes = [...chart.notes];
    const occupancy = createBatchOccupancy(chart.notes);
    const stacked = stackedNote(noteType, riceOnLn);
    let added = false;

    for (const lane of validLanes) {
        for (let i = 0; i < times.length; i++) {
            const time = times[i];
            const beat = beats?.[i];
            if (time < 0) continue;
            if (isTimeLocked(sections, time)) continue;
            const rows = rangeRows(chart, time, time, { beat });
            if (occupancy.isOccupied(lane, time, time, rows, stacked)) continue;
            let note: Note = { id: nextId++, type: noteType, lane, time };
            if (rows && beat !== undefined) {
                note = withSmBeats(rows.clock, note, rows.beats);
            }
            notes.push(note);
            occupancy.add(note);
            added = true;
        }
    }

    if (!added) return chart;
    notes.sort((a, b) => a.time - b.time);
    return { ...chart, notes };
}

// Sounds (and Quaver layer) a note keeps when its type changes
export function noteSoundFields(
    note: Note,
): Pick<Note, "hitSound" | "sound" | "quaKeySounds" | "quaEditorLayer"> {
    const { hitSound, sound, quaKeySounds, quaEditorLayer } = note;
    return {
        ...(hitSound !== undefined ? { hitSound } : {}),
        ...(sound !== undefined ? { sound } : {}),
        ...(quaKeySounds !== undefined ? { quaKeySounds } : {}),
        ...(quaEditorLayer !== undefined ? { quaEditorLayer } : {}),
    };
}

// Changes the release time of an existing note (rice -> LN/roll, hold -> hold,
// or hold -> rice when released at or before its start). Mines and lifts cannot
// be stretched. Preserves sound data and ignores overlapping ranges.
// `releaseBeat` is the beat of the new end when it is on a StepMania warp; a
// head that is on one keeps its beat. `riceOnLn` lets the body cover rices.
export function resizeNote(
    chart: Chart,
    id: number,
    releaseTime: number,
    sections?: readonly ChartSection[],
    holdType?: "ln" | "roll",
    releaseBeat?: number,
    riceOnLn: boolean = false,
): Chart {
    const index = chart.notes.findIndex((n) => n.id === id);
    if (index === -1) return chart;
    const note = chart.notes[index];
    if (note.type === "mine" || note.type === "lift") return chart;
    if (isNoteLocked(sections, note)) return chart;

    const clock = smWarpClock(chart.smTiming);
    let beats: SmNoteBeats | null = null;
    if (clock) {
        const { head } = smNoteBeats(clock, note);
        const tail =
            releaseBeat ??
            (releaseTime - note.time < EPS
                ? head
                : smSpotBeat(clock, { time: releaseTime }));
        // Away from warps the times decide, as in any other chart
        if (smTouchesWarp(clock, head, Math.max(head, tail))) {
            beats = { head, tail };
        }
    }
    const isTap = beats
        ? beatToRow(beats.tail) <= beatToRow(beats.head)
        : releaseTime - note.time < EPS;

    if (isTap) {
        if (note.type === "rice") return chart;
        let asRice: Note = {
            id: note.id,
            type: "rice",
            lane: note.lane,
            time: note.time,
            ...noteSoundFields(note),
        };
        if (clock && beats) {
            asRice = withSmBeats(clock, asRice, {
                head: beats.head,
                tail: beats.head,
            });
        }
        const notes = [...chart.notes];
        notes[index] = asRice;
        return { ...chart, notes };
    }

    const targetHoldType: "ln" | "roll" =
        holdType ?? (note.type === "roll" ? "roll" : "ln");

    if (
        note.type === targetHoldType &&
        Math.abs(note.release - releaseTime) < 1e-6 &&
        (!clock ||
            !beats ||
            beatToRow(smNoteBeats(clock, note).tail) === beatToRow(beats.tail))
    ) {
        return chart;
    }

    if (isRangeLocked(sections, note.time, releaseTime)) return chart;

    if (
        isRangeOccupied(
            chart.notes,
            note.lane,
            note.time,
            releaseTime,
            note.id,
            clock && beats
                ? { clock, beats }
                : rangeRows(chart, note.time, releaseTime),
            stackedNote(targetHoldType, riceOnLn),
        )
    ) {
        return chart;
    }

    let asHold: Note = {
        id: note.id,
        type: targetHoldType,
        lane: note.lane,
        time: note.time,
        release: releaseTime,
        ...noteSoundFields(note),
    };
    if (clock && beats) asHold = withSmBeats(clock, asHold, beats);
    const notes = [...chart.notes];
    notes[index] = asHold;
    return { ...chart, notes };
}

// Turns a hold into a rice on its head (Rice tool click), keeping its sounds.
export function holdToRice(
    chart: Chart,
    id: number,
    sections?: readonly ChartSection[],
): Chart {
    const note = chart.notes.find((n) => n.id === id);
    if (!note || !isHoldNote(note)) return chart;
    return resizeNote(chart, id, note.time, sections);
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

// Deletes every fake note outside locked sections (used when the map's
// format cannot mark notes as fake). `locked` counts the fakes kept.
export function removeFakeNotes(
    chart: Chart,
    sections?: readonly ChartSection[],
): { chart: Chart; removed: number; locked: number } {
    const fakeIds = new Set<number>();
    for (const n of chart.notes) {
        if (n.fake) fakeIds.add(n.id);
    }
    if (fakeIds.size === 0) return { chart, removed: 0, locked: 0 };

    const editable = filterUnlockedIds(chart.notes, fakeIds, sections);
    const locked = fakeIds.size - editable.size;
    if (editable.size === 0) return { chart, removed: 0, locked };
    return {
        chart: {
            ...chart,
            notes: chart.notes.filter((n) => !editable.has(n.id)),
        },
        removed: editable.size,
        locked,
    };
}

// What a move does to each note (also for the ghosts that preview it). `deltaBeats` (StepMania) replaces the time
// when the move starts, ends or passes on a warp, stop or delay, for the whole
// group: it keeps the shape it has on the field.
export function noteMover(
    chart: Chart,
    movable: ReadonlySet<number>,
    deltaLane: number,
    deltaTime: number,
    deltaBeats: number | undefined,
): (note: Note) => Note {
    const clock = smMoveClock(chart.smTiming);
    const byTime = (note: Note): Note => {
        const lane = note.lane + deltaLane;
        const time = note.time + deltaTime;
        return isHoldNote(note)
            ? { ...note, lane, time, release: note.release + deltaTime }
            : { ...note, lane, time };
    };
    if (!clock) return byTime;

    const staysOnBeat = Math.abs(deltaBeats ?? 0) <= 1e-6;
    const byBeats =
        deltaBeats !== undefined &&
        (!staysOnBeat || Math.abs(deltaTime) >= 1e-6) &&
        smMovesByBeats(
            clock,
            chart.notes.filter((n) => movable.has(n.id)),
            deltaBeats,
        );
    if (byBeats && staysOnBeat) {
        // Dragged inside a stop or delay: still on the same row
        return (note) =>
            deltaLane === 0 ? note : { ...note, lane: note.lane + deltaLane };
    }
    if (byBeats) {
        const shift = (beat: number) =>
            beatToRow(beat + deltaBeats) / SM_ROWS_PER_BEAT;
        return (note) => {
            const { head, tail } = smNoteBeats(clock, note);
            return withSmBeats(
                clock,
                { ...note, lane: note.lane + deltaLane },
                { head: shift(head), tail: shift(tail) },
            );
        };
    }
    // The beats of the old place do not apply to the new one
    return (note) =>
        Math.abs(deltaTime) < 1e-6
            ? byTime(note)
            : byTime(note.smBeat !== undefined ? withoutSmBeats(note) : note);
}

// True if every unlocked note in `ids` can shift by (deltaLane, deltaTime)
// without leaving the field, entering a locked section, or colliding.
// `deltaBeats`: see noteMover. `riceOnLn`: see StackedNote.
export function canMoveNotes(
    chart: Chart,
    ids: ReadonlySet<number>,
    deltaLane: number,
    deltaTime: number,
    sections?: readonly ChartSection[],
    deltaBeats?: number,
    riceOnLn: boolean = false,
): boolean {
    const movable = filterUnlockedIds(chart.notes, ids, sections);
    if (movable.size === 0) return false;
    let found = false;
    const index = getLaneIndex(chart.notes);
    const move = noteMover(chart, movable, deltaLane, deltaTime, deltaBeats);

    for (const note of chart.notes) {
        if (!movable.has(note.id)) continue;
        found = true;
        const moved = move(note);
        const newLane = moved.lane;
        const newTime = moved.time;
        const newEnd = noteEnd(moved);
        if (newLane < 0 || newLane >= chart.keyCount || newTime < 0)
            return false;
        if (isRangeLocked(sections, newTime, newEnd)) return false;
        if (
            isRangeOccupiedIndexed(
                index,
                newLane,
                newTime,
                newEnd,
                movable,
                noteRows(chart, moved),
                stackedNote(moved.type, riceOnLn),
            )
        ) {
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
    deltaBeats?: number,
    riceOnLn: boolean = false,
): Chart {
    const movable = filterUnlockedIds(chart.notes, ids, sections);
    if (
        movable.size === 0 ||
        (deltaLane === 0 &&
            Math.abs(deltaTime) < 1e-6 &&
            Math.abs(deltaBeats ?? 0) < 1e-6)
    ) {
        return chart;
    }
    if (
        !canMoveNotes(
            chart,
            movable,
            deltaLane,
            deltaTime,
            sections,
            deltaBeats,
            riceOnLn,
        )
    ) {
        return chart;
    }

    const move = noteMover(chart, movable, deltaLane, deltaTime, deltaBeats);
    const notes = chart.notes.map((note) =>
        movable.has(note.id) ? move(note) : note,
    );
    if (notes.every((note, i) => note === chart.notes[i])) return chart;
    notes.sort((a, b) => a.time - b.time);
    return { ...chart, notes };
}

// Moves the notes of `origins` (as they were when a drag started) to their
// drag-start position + (deltaLane, deltaTime). Alone this is moveNotes; in
// a collab session another mapper may have moved one of them meanwhile, and
// it still lands where this drag put it. A hold keeps its current length,
// so a resize made meanwhile is kept too.
export function moveNotesFrom(
    chart: Chart,
    origins: readonly Note[],
    deltaLane: number,
    deltaTime: number,
    sections?: readonly ChartSection[],
    deltaBeats?: number,
    riceOnLn: boolean = false,
): Chart {
    const clock = smMoveClock(chart.smTiming);
    const originById = new Map(origins.map((n) => [n.id, n]));
    const ids = new Set(originById.keys());
    let rebased = false;
    const notes = chart.notes.map((note) => {
        const origin = originById.get(note.id);
        if (
            origin === undefined ||
            (origin.time === note.time &&
                origin.lane === note.lane &&
                (!clock || origin.smBeat === note.smBeat))
        ) {
            return note;
        }
        rebased = true;
        if (clock) {
            const from = smNoteBeats(clock, origin);
            const now = smNoteBeats(clock, note);
            if (
                smTouchesWarp(clock, from.head, from.tail) ||
                smTouchesWarp(clock, now.head, now.tail) ||
                smTouchesPause(clock, from.head, from.tail) ||
                smTouchesPause(clock, now.head, now.tail)
            ) {
                return withSmBeats(
                    clock,
                    { ...note, lane: origin.lane },
                    { head: from.head, tail: from.head + now.tail - now.head },
                );
            }
        }
        const shift = origin.time - note.time;
        return isHoldNote(note)
            ? {
                  ...note,
                  lane: origin.lane,
                  time: origin.time,
                  release: note.release + shift,
              }
            : { ...note, lane: origin.lane, time: origin.time };
    });
    const moveFrom = (c: Chart) =>
        moveNotes(
            c,
            ids,
            deltaLane,
            deltaTime,
            sections,
            deltaBeats,
            riceOnLn,
        );
    if (!rebased) return moveFrom(chart);
    const atOrigin: Chart = { ...chart, notes };
    const moved = moveFrom(atOrigin);
    // Refused (or no move at all): the notes stay where they are now
    return moved === atOrigin ? chart : moved;
}

// ms: treat the anchor as snapped when this close to a line. .osu / .qua notes
// are truncated to whole ms (see osuTimeMs), up to 1 ms before their line.
const NUDGE_GRID_TOLERANCE = 1;

// Shifts all unlocked notes in `ids` forward (direction = 1) or backward (-1)
// by one step of the active snap divisor. Anchors to the earliest movable note:
// - If the anchor lies on the active snap grid, steps to the exact next/prev
//   grid line (eliminating float drift and respecting BPM boundaries).
// - If the anchor is off-grid (e.g. a 1/6 pattern nudged by 1/4), shifts by
//   one local beat/divisor step so relative timing and phase are preserved.
// StepMania warps are stepped through line by line, and a group with a stop or
// delay among its notes moves by beats.
export function nudgeNotesBySnap(
    chart: Chart,
    ids: ReadonlySet<number>,
    divisor: number,
    direction: 1 | -1,
    sections?: readonly ChartSection[],
    riceOnLn: boolean = false,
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

    const grid = chartGridPoints(chart);
    const clock = smMoveClock(chart.smTiming);
    if (clock && grid.length > 0) {
        const moving = chart.notes.filter((n) => movable.has(n.id));
        const anchor = moving.reduce(
            (min, n) => Math.min(min, smNoteBeats(clock, n).head),
            Infinity,
        );
        const target = smStepSpot(
            clock,
            grid,
            divisor,
            anchor,
            direction,
        );
        let targetTime = target.time;
        let targetBeat = smSpotBeat(clock, target);
        if (beatToRow(targetBeat) === beatToRow(anchor)) {
            // Inside the stop or delay of the anchor's row: on to the next one
            const line =
                direction === 1
                    ? Math.floor(anchor * divisor + 1e-6) + 1
                    : Math.ceil(anchor * divisor - 1e-6) - 1;
            targetBeat = beatToRow(line / divisor) / SM_ROWS_PER_BEAT;
            targetTime = clock.beatToMs(targetBeat);
        }
        const deltaBeats = targetBeat - anchor;
        const from = clock.beatToMs(anchor);
        if (smMoveTouchesWarp(clock, moving, deltaBeats)) {
            return moveNotes(
                chart,
                movable,
                0,
                targetTime - from,
                sections,
                deltaBeats,
                riceOnLn,
            );
        }
        const onGrid =
            Math.abs(from - snapTime(grid, from, divisor)) <=
            NUDGE_GRID_TOLERANCE;
        const stepBeats = onGrid ? deltaBeats : direction / divisor;
        if (smMoveTouchesPause(clock, moving, stepBeats)) {
            return moveNotes(
                chart,
                movable,
                0,
                clock.beatToMs(anchor + stepBeats) - from,
                sections,
                stepBeats,
                riceOnLn,
            );
        }
    }

    let deltaTime: number;
    if (grid.length === 0) {
        deltaTime = direction * 100;
    } else {
        const snapped = snapTime(grid, anchorTime, divisor);
        const onGrid = Math.abs(anchorTime - snapped) <= NUDGE_GRID_TOLERANCE;
        const tp = timingPointAt(grid, anchorTime);
        const localStep = tp ? snapStep(tp.bpm, divisor) : NaN;

        if (onGrid || !(localStep >= 0.01) || !Number.isFinite(localStep)) {
            let target = stepSnap(
                grid,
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

    return moveNotes(
        chart,
        movable,
        0,
        deltaTime,
        sections,
        undefined,
        riceOnLn,
    );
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
    riceOnLn: boolean = false,
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0) return chart;

    let changed = false;
    const index = getLaneIndex(chart.notes);
    for (const note of chart.notes) {
        if (!editable.has(note.id)) continue;
        const newLane = chart.keyCount - 1 - note.lane;
        if (newLane !== note.lane) changed = true;
        if (
            isRangeOccupiedIndexed(
                index,
                newLane,
                note.time,
                noteEnd(note),
                editable,
                noteRows(chart, note),
                stackedNote(note.type, riceOnLn),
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

// Copies the notes in `ids` into a relative clipboard starting at 0 ms (and,
// from a StepMania chart, at beat 0).
export function copyNotes(
    notes: Note[],
    ids: ReadonlySet<number>,
    smTiming?: Chart["smTiming"],
): ClipboardNote[] {
    const selected = notes.filter((n) => ids.has(n.id));
    if (selected.length === 0) return [];

    const baseTime = selected.reduce(
        (min, n) => Math.min(min, n.time),
        Infinity,
    );
    const clock = smTiming ? getCachedSmBeatClock(smTiming) : null;
    const beatsOf = new Map<Note, SmNoteBeats>();
    let baseBeat = Infinity;
    let lastBeat = -Infinity;
    if (clock) {
        for (const n of selected) {
            const beats = smNoteBeats(clock, n);
            beatsOf.set(n, beats);
            baseBeat = Math.min(baseBeat, beats.head);
            lastBeat = Math.max(lastBeat, beats.tail);
        }
    }
    const fromWarp =
        clock !== null && smTouchesWarp(clock, baseBeat, lastBeat);
    const fromPause =
        clock !== null && smTouchesPause(clock, baseBeat, lastBeat);
    return selected.map((n) => {
        const beats = beatsOf.get(n);
        const beatFields = beats
            ? {
                  offsetBeats: beats.head - baseBeat,
                  ...(fromWarp ? { fromWarp: true } : {}),
                  ...(fromPause ? { fromPause: true } : {}),
              }
            : {};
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
                ...beatFields,
                ...(beats ? { durationBeats: beats.tail - beats.head } : {}),
                ...soundFields,
            };
        }
        return {
            type: n.type,
            lane: n.lane,
            offsetMs: n.time - baseTime,
            ...beatFields,
            ...(n.type === "rice" && n.fake ? { fake: true } : {}),
            ...soundFields,
        };
    });
}

export interface PasteOptions {
    smartAdapt?: boolean;
    // See StackedNote
    riceOnLn?: boolean;
}

// Pastes clipboard notes starting at `targetTime`, adapting to the destination
// chart format (omitting unsupported mines/lifts, and degrading rolls to LNs
// or stripping fake flags only when `smartAdapt` is enabled) while skipping
// out-of-bounds, locked, or occupied spots. In a StepMania chart, notes copied
// from a warp, stop or delay or landing on one keep their beats instead of
// their times.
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
    const occupancy = createBatchOccupancy(chart.notes);
    const pastedIds: number[] = [];
    const clock =
        chart.smTiming &&
        clipboard.every((item) => item.offsetBeats !== undefined)
            ? getCachedSmBeatClock(chart.smTiming)
            : null;
    const targetBeat = clock ? smSpotBeat(clock, { time: targetTime }) : 0;
    const lastBeat = clipboard.reduce(
        (max, item) =>
            Math.max(
                max,
                targetBeat +
                    (item.offsetBeats ?? 0) +
                    ("durationBeats" in item ? (item.durationBeats ?? 0) : 0),
            ),
        targetBeat,
    );
    const byBeats =
        clock !== null &&
        (clipboard.some((item) => item.fromWarp || item.fromPause) ||
            smTouchesWarp(clock, targetBeat, lastBeat) ||
            smTouchesPause(clock, targetBeat, lastBeat));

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
        let start = targetTime + item.offsetMs;
        let end = isHold ? start + item.durationMs : start;
        let beats: SmNoteBeats | null = null;
        if (byBeats) {
            const toRow = (beat: number) => beatToRow(beat) / SM_ROWS_PER_BEAT;
            const head = targetBeat + (item.offsetBeats ?? 0);
            const length = isHold ? (item.durationBeats ?? 0) : 0;
            beats = { head: toRow(head), tail: toRow(head + length) };
            start = clock.beatToMs(beats.head);
            end = clock.beatToMs(beats.tail);
        }
        if (start < 0) continue;
        if (isRangeLocked(sections, start, end)) continue;
        const rows = rangeRows(
            chart,
            start,
            end,
            beats ? { beat: beats.head, endBeat: beats.tail } : undefined,
        );
        const stacked = stackedNote(item.type, options?.riceOnLn ?? false);
        if (occupancy.isOccupied(item.lane, start, end, rows, stacked)) continue;

        const id = nextId++;
        const soundFields = {
            ...(item.hitSound !== undefined ? { hitSound: item.hitSound } : {}),
            ...(item.sound !== undefined ? { sound: item.sound } : {}),
        };

        let note: Note;
        if (
            isHold &&
            (beats ? beats.tail > beats.head : end - start >= EPS)
        ) {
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

        if (clock && beats) note = withSmBeats(clock, note, beats);
        notes.push(note);
        occupancy.add(note);
        pastedIds.push(id);
    }

    if (pastedIds.length === 0) return { chart, pastedIds: [] };
    notes.sort((a, b) => a.time - b.time);
    return { chart: { ...chart, notes }, pastedIds };
}

// Note of the lane at that exact time (within EPS): a rice on top of an LN body
// goes before the LN. Where a StepMania warp puts several there, the one on the
// row the song is on. `placing` leaves out the LN whose body that note can go on
// (see StackedNote).
export function noteAtTime(
    chart: Chart,
    lane: number,
    time: number,
    placing?: StackedNote,
): Note | undefined {
    const rows = rangeRows(chart, time, time);
    const notes = chart.notes.filter(
        (n) =>
            n.lane === lane &&
            !isOnOtherRows(n, rows) &&
            !isRiceOnBody(n, time, time, placing),
    );
    const rices = notes.filter((n) => n.type === "rice");
    return noteAt(rices, lane, time, EPS) ?? noteAt(notes, lane, time, EPS);
}

// Toggles a note at `time` in `lane`: removes any note covering that exact
// spot (within EPS), or places a single-point note if the spot is empty. With
// `riceOnLn` an LN body is an empty spot for a rice.
export function toggleNote(
    chart: Chart,
    lane: number,
    time: number,
    sections?: readonly ChartSection[],
    noteType: "rice" | "mine" | "lift" = "rice",
    riceOnLn: boolean = false,
): Chart {
    if (lane < 0 || lane >= chart.keyCount || time < 0) return chart;
    const existing = noteAtTime(
        chart,
        lane,
        time,
        stackedNote(noteType, riceOnLn),
    );
    if (existing) return removeNote(chart, existing.id, sections);
    return addNote(
        chart,
        lane,
        time,
        time,
        sections,
        noteType,
        undefined,
        riceOnLn,
    );
}
