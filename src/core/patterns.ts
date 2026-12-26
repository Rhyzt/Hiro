import {
    noteEnd,
    isHoldNote,
    type Chart,
    type Note,
    type TimingPoint,
} from "./model";
import { timingPointAt } from "./timing";
import {
    getLaneIndex,
    isRangeOccupied,
    isRangeOccupiedIndexed,
    noteRows,
    noteSoundFields,
    ricesOnBody,
    stackedNote,
} from "./edit";
import {
    filterUnlockedIds,
    isRangeLocked,
    type ChartSection,
} from "./sections";
import { smTouchesWarp, smWarpClock, withSmBeats } from "./smNotes";
import { smNoteBeats, type SmNoteBeats } from "./smScroll";
import { beatToRow } from "./smTiming";
import { SM_ROWS_PER_BEAT } from "./snaps";

const EPS = 1; // ms tolerance for time comparisons

export interface ShuffleOptions {
    avoidMinijacks?: boolean;
    minJackDivisor?: number; // default 4 (avoid gaps shorter than 1/4 snap)
    riceOnLn?: boolean; // see StackedNote (only where no lane is free)
    rng?: () => number;
}

function stepMsAt(
    points: TimingPoint[],
    time: number,
    divisor: number,
): number {
    if (divisor <= 0) return 0;
    const tp = timingPointAt(points, time);
    const bpm = tp && tp.bpm > 0 ? tp.bpm : 120;
    return 60000 / bpm / divisor;
}

// Cyclically shifts all selected notes by `delta` lanes (wrapping around keyCount).
// Ignores the edit if any target collides with an unselected note.
// `riceOnLn`: see StackedNote.
export function rotateNotes(
    chart: Chart,
    ids: ReadonlySet<number>,
    delta: number,
    sections?: readonly ChartSection[],
    riceOnLn: boolean = false,
): Chart {
    const k = chart.keyCount;
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0 || k <= 1) return chart;
    const shift = ((delta % k) + k) % k;
    if (shift === 0) return chart;

    let changed = false;
    const index = getLaneIndex(chart.notes);
    for (const note of chart.notes) {
        if (!editable.has(note.id)) continue;
        const newLane = (note.lane + shift) % k;
        changed = true;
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
            ? { ...note, lane: (note.lane + shift) % k }
            : note,
    );
    return { ...chart, notes };
}

// Swaps `laneA` and `laneB` on all selected notes.
// Ignores the edit if any swapped note collides with an unselected note.
// `riceOnLn`: see StackedNote.
export function swapLanes(
    chart: Chart,
    ids: ReadonlySet<number>,
    laneA: number,
    laneB: number,
    sections?: readonly ChartSection[],
    riceOnLn: boolean = false,
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (
        editable.size === 0 ||
        laneA === laneB ||
        laneA < 0 ||
        laneB < 0 ||
        laneA >= chart.keyCount ||
        laneB >= chart.keyCount
    ) {
        return chart;
    }

    let changed = false;
    const index = getLaneIndex(chart.notes);
    for (const note of chart.notes) {
        if (!editable.has(note.id)) continue;
        if (note.lane !== laneA && note.lane !== laneB) continue;
        const newLane = note.lane === laneA ? laneB : laneA;
        changed = true;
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

    const notes = chart.notes.map((note) => {
        if (!editable.has(note.id)) return note;
        if (note.lane === laneA) return { ...note, lane: laneB };
        if (note.lane === laneB) return { ...note, lane: laneA };
        return note;
    });
    return { ...chart, notes };
}

// The two lanes a selection takes, or null when it takes any other number
export function selectedLanePair(
    notes: readonly Note[],
    ids: ReadonlySet<number>,
): [number, number] | null {
    const lanes = new Set<number>();
    for (const n of notes) {
        if (ids.has(n.id)) lanes.add(n.lane);
        if (lanes.size > 2) return null;
    }
    if (lanes.size !== 2) return null;
    const [a, b] = lanes;
    return a < b ? [a, b] : [b, a];
}

// Randomly reassigns lanes of selected notes chord-by-chord while preserving
// chord sizes, avoiding overlaps, and optionally avoiding minijacks shorter
// than `minJackDivisor` (default 1/4 snap).
export function shuffleNotes(
    chart: Chart,
    ids: ReadonlySet<number>,
    options: ShuffleOptions = {},
    sections?: readonly ChartSection[],
): Chart {
    const k = chart.keyCount;
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0 || k <= 1) return chart;

    const avoidMinijacks = options.avoidMinijacks ?? true;
    const minJackDivisor = options.minJackDivisor ?? 4;
    const rng = options.rng ?? Math.random;
    const riceOnLn = options.riceOnLn ?? false;

    const selected = chart.notes
        .filter((n) => editable.has(n.id))
        .sort((a, b) => a.time - b.time || a.lane - b.lane);
    if (selected.length === 0) return chart;

    const unselected = chart.notes.filter((n) => !editable.has(n.id));

    // Group notes occurring at the same timestamp into chords
    const chords: Note[][] = [];
    for (const note of selected) {
        const last = chords[chords.length - 1];
        if (last && Math.abs(note.time - last[0].time) < EPS) {
            last.push(note);
        } else {
            chords.push([note]);
        }
    }

    const originals = new Map(selected.map((n) => [n.id, n]));
    const assignedLane = new Map<number, number>();
    const laneBusyUntil = new Array<number>(k).fill(-Infinity);
    // Selected notes already given a lane
    const placed: Note[] = [];

    for (const chord of chords) {
        // Place longer LNs first so they have the most lane choices
        const ordered = [...chord].sort(
            (a, b) => noteEnd(b) - b.time - (noteEnd(a) - a.time),
        );
        const minGap = avoidMinijacks
            ? stepMsAt(chart.timingPoints, chord[0].time, minJackDivisor)
            : 0;

        const usedInChord = new Set<number>();
        const chordPlan = new Map<number, number>();
        let chordFailed = false;

        for (const note of ordered) {
            const start = note.time;
            const end = noteEnd(note);
            const clean: number[] = [];
            const fallback: { lane: number; gap: number }[] = [];
            const stackable: number[] = [];
            const stacked = stackedNote(note.type, riceOnLn);
            const fitsStacked = (notes: Note[], lane: number) =>
                !isRangeOccupied(
                    notes,
                    lane,
                    start,
                    end,
                    undefined,
                    undefined,
                    stacked,
                );

            for (let lane = 0; lane < k; lane++) {
                if (usedInChord.has(lane)) continue;
                if (
                    laneBusyUntil[lane] + EPS >= start ||
                    isRangeOccupied(unselected, lane, start, end)
                ) {
                    if (
                        stacked &&
                        fitsStacked(unselected, lane) &&
                        fitsStacked(placed, lane)
                    ) {
                        stackable.push(lane);
                    }
                    continue;
                }

                const gapFromPrev = start - laneBusyUntil[lane];
                const hitsUnselectedJack =
                    avoidMinijacks &&
                    unselected.some(
                        (u) =>
                            u.lane === lane &&
                            ((noteEnd(u) <= start &&
                                start - noteEnd(u) < minGap - EPS) ||
                                (u.time >= end && u.time - end < minGap - EPS)),
                    );

                if (
                    !avoidMinijacks ||
                    (gapFromPrev >= minGap - EPS && !hitsUnselectedJack)
                ) {
                    clean.push(lane);
                } else {
                    fallback.push({ lane, gap: gapFromPrev });
                }
            }

            let chosen = -1;
            if (clean.length > 0) {
                chosen = clean[Math.floor(rng() * clean.length)];
            } else if (fallback.length > 0) {
                // When a jack is unavoidable, pick among lanes with the widest gap
                const bestGap = Math.max(...fallback.map((f) => f.gap));
                const best = fallback.filter((f) => f.gap >= bestGap - EPS);
                chosen = best[Math.floor(rng() * best.length)].lane;
            } else if (stackable.length > 0) {
                chosen = stackable[Math.floor(rng() * stackable.length)];
            } else {
                chordFailed = true;
                break;
            }

            usedInChord.add(chosen);
            chordPlan.set(note.id, chosen);
        }

        if (chordFailed) {
            // Back to its own lanes. A note already moved onto one of them goes
            // back to its own too, and so on.
            placed.push(...chord);
            const back = [...chord];
            for (let note = back.pop(); note; note = back.pop()) {
                const { id, lane, time } = note;
                assignedLane.set(id, lane);
                placed[placed.findIndex((p) => p.id === id)] = note;
                const stacked = stackedNote(note.type, riceOnLn);
                for (const p of placed) {
                    const original = originals.get(p.id);
                    if (
                        original &&
                        original.lane !== p.lane &&
                        isRangeOccupied(
                            [p],
                            lane,
                            time,
                            noteEnd(note),
                            undefined,
                            undefined,
                            stacked,
                        )
                    ) {
                        back.push(original);
                    }
                }
            }
            laneBusyUntil.fill(-Infinity);
            for (const p of placed) {
                laneBusyUntil[p.lane] = Math.max(
                    laneBusyUntil[p.lane],
                    noteEnd(p),
                );
            }
        } else {
            for (const note of chord) {
                const lane = chordPlan.get(note.id) ?? note.lane;
                assignedLane.set(note.id, lane);
                placed.push({ ...note, lane });
                laneBusyUntil[lane] = Math.max(
                    laneBusyUntil[lane],
                    noteEnd(note),
                );
            }
        }
    }

    let changed = false;
    const notes = chart.notes.map((note) => {
        const nextLane = assignedLane.get(note.id);
        if (nextLane === undefined || nextLane === note.lane) return note;
        changed = true;
        return { ...note, lane: nextLane };
    });

    return changed ? { ...chart, notes } : chart;
}

// StepMania beat of a head that stays in place: on a warp, only it tells the row
function headBeatFields(note: Note): Pick<Note, "warped" | "smBeat"> {
    const { warped, smBeat } = note;
    return {
        ...(warped !== undefined ? { warped } : {}),
        ...(smBeat !== undefined ? { smBeat } : {}),
    };
}

function toRowBeat(beat: number): number {
    return beatToRow(beat) / SM_ROWS_PER_BEAT;
}

// True when the new tail of a hold lands on one of the rices of its body
function endsOnRice(chart: Chart, hold: Note, rices: Note[]): boolean {
    return isRangeOccupied(
        rices,
        hold.lane,
        hold.time,
        noteEnd(hold),
        undefined,
        noteRows(chart, hold),
        stackedNote("ln", true),
    );
}

// Converts every selected note into a Full LN ending `gapDivisor` snap before
// the next note in the same lane. Leaves the last note of each lane untouched
// and keeps notes that are closer than the chosen gap as rices. The rices on
// the body of an LN stay as they are and do not cut it. Next to a StepMania
// warp both the next note and the gap go by beats.
export function convertToFullLn(
    chart: Chart,
    ids: ReadonlySet<number>,
    gapDivisor: number,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0 || gapDivisor <= 0) return chart;

    // Group all chart notes by lane (sorted by time) to locate each note's successor
    const byLane = new Map<number, Note[]>();
    for (const note of chart.notes) {
        let list = byLane.get(note.lane);
        if (!list) {
            list = [];
            byLane.set(note.lane, list);
        }
        list.push(note);
    }
    const clock = smWarpClock(chart.smTiming);
    const headBeat = (n: Note) => (clock ? smNoteBeats(clock, n).head : 0);
    for (const list of byLane.values()) {
        list.sort((a, b) => a.time - b.time || headBeat(a) - headBeat(b));
    }

    const index = getLaneIndex(chart.notes);
    const ricesById = new Map<number, Note[]>();
    const stackedIds = new Set<number>();
    for (const note of chart.notes) {
        const rices = ricesOnBody(index, note);
        if (rices.length === 0) continue;
        ricesById.set(note.id, rices);
        for (const rice of rices) stackedIds.add(rice.id);
    }

    const nextById = new Map<number, Note>();
    for (const list of byLane.values()) {
        for (let i = 0; i < list.length - 1; i++) {
            const own = ricesById.get(list[i].id);
            let next = i + 1;
            while (own?.includes(list[next])) next++;
            if (next < list.length) nextById.set(list[i].id, list[next]);
        }
    }

    let changed = false;
    const notes = chart.notes.map((note) => {
        if (
            !editable.has(note.id) ||
            stackedIds.has(note.id) ||
            note.type === "mine" ||
            note.type === "lift"
        ) {
            return note;
        }
        const next = nextById.get(note.id);
        if (next === undefined) return note;

        let beats: SmNoteBeats | null = null;
        if (clock) {
            const head = headBeat(note);
            const nextHead = headBeat(next);
            if (smTouchesWarp(clock, head, nextHead)) {
                beats = { head, tail: toRowBeat(nextHead - 1 / gapDivisor) };
            }
        }
        const gapMs = stepMsAt(chart.timingPoints, next.time, gapDivisor);
        const targetRelease =
            clock && beats
                ? Math.max(note.time, clock.beatToMs(beats.tail))
                : next.time - gapMs;
        const isTap = beats
            ? beatToRow(beats.tail) <= beatToRow(beats.head)
            : targetRelease - note.time < EPS;

        if (!isTap && isRangeLocked(sections, note.time, targetRelease)) {
            return note;
        }

        if (isTap) {
            if (note.type === "rice") return note;
            changed = true;
            return {
                id: note.id,
                type: "rice" as const,
                lane: note.lane,
                time: note.time,
                ...headBeatFields(note),
                ...noteSoundFields(note),
            };
        }

        const holdType: "ln" | "roll" = note.type === "roll" ? "roll" : "ln";
        if (
            note.type === holdType &&
            Math.abs(note.release - targetRelease) < 1e-6 &&
            (!clock ||
                !beats ||
                beatToRow(smNoteBeats(clock, note).tail) ===
                    beatToRow(beats.tail))
        ) {
            return note;
        }
        const full: Note = {
            id: note.id,
            type: holdType,
            lane: note.lane,
            time: note.time,
            release: targetRelease,
            ...headBeatFields(note),
            ...noteSoundFields(note),
        };
        const placed = clock && beats ? withSmBeats(clock, full, beats) : full;
        if (endsOnRice(chart, placed, ricesById.get(note.id) ?? [])) {
            return note;
        }
        changed = true;
        return placed;
    });

    return changed ? { ...chart, notes } : chart;
}

// Converts all selected long notes to rice notes (NLN), preserving sound data.
export function convertToRice(
    chart: Chart,
    ids: ReadonlySet<number>,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0) return chart;
    let changed = false;
    const notes = chart.notes.map((note) => {
        if (!editable.has(note.id) || !isHoldNote(note)) return note;
        changed = true;
        return {
            id: note.id,
            type: "rice" as const,
            lane: note.lane,
            time: note.time,
            ...headBeatFields(note),
            ...noteSoundFields(note),
        };
    });

    return changed ? { ...chart, notes } : chart;
}

// Shortens all selected long notes by one step of `stepDivisor`.
// Any LN shortened down to its head becomes a rice note. One that would end on
// a rice of its body stays as it is.
export function shortenLns(
    chart: Chart,
    ids: ReadonlySet<number>,
    stepDivisor: number,
    sections?: readonly ChartSection[],
): Chart {
    const editable = filterUnlockedIds(chart.notes, ids, sections);
    if (editable.size === 0 || stepDivisor <= 0) return chart;
    const clock = smWarpClock(chart.smTiming);
    const index = getLaneIndex(chart.notes);
    let changed = false;
    const notes = chart.notes.map((note) => {
        if (!editable.has(note.id) || !isHoldNote(note)) return note;
        const step = stepMsAt(chart.timingPoints, note.release, stepDivisor);
        const nextRelease = note.release - step;
        // Next to a StepMania warp the step is taken in beats
        let beats: SmNoteBeats | null = null;
        if (clock) {
            const { head, tail } = smNoteBeats(clock, note);
            if (smTouchesWarp(clock, head, tail)) {
                beats = { head, tail: toRowBeat(tail - 1 / stepDivisor) };
            }
        }

        if (
            beats
                ? beatToRow(beats.tail) <= beatToRow(beats.head)
                : nextRelease - note.time < EPS
        ) {
            changed = true;
            return {
                id: note.id,
                type: "rice" as const,
                lane: note.lane,
                time: note.time,
                ...headBeatFields(note),
                ...noteSoundFields(note),
            };
        }
        const shorter =
            clock && beats
                ? withSmBeats(clock, note, beats)
                : { ...note, release: nextRelease };
        if (endsOnRice(chart, shorter, ricesOnBody(index, note))) return note;
        changed = true;
        return shorter;
    });

    return changed ? { ...chart, notes } : chart;
}
