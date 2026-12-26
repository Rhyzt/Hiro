import {
    chartFormat,
    isHoldNote,
    type Chart,
    type ChartFormat,
    type Note,
    type SmBeatValue,
    type SmComboSegment,
    type SmSpeedSegment,
    type SmTimeSignature,
    type SmTimingData,
} from "./model";
import { smNoteBeats } from "./smScroll";
import { formatSnapDivisor, smSnapBpmFactor, SM_ROWS_PER_BEAT } from "./snaps";
import {
    beatToRow,
    buildSmBeatClock,
    cloneSmTiming,
    createEmptySmTiming,
    getCachedSmBeatClock,
    noteBeatOn,
    resolveSmImplicitWarps,
    roundSmBeat,
    SM_BEAT_EPS,
    type SmBeatClock,
} from "./smTiming";

export type SmBeatValueField =
    | "bpms"
    | "stops"
    | "delays"
    | "warps"
    | "scrolls"
    | "fakes"
    | "tickcounts";

export interface SmBpmEditOptions {
    lockTimeMs?: boolean;
}

const TICKS_PER_BEAT = 48;

function ensureSmTiming(chart: Chart): SmTimingData {
    if (chart.smTiming) return chart.smTiming;
    const first = chart.timingPoints[0];
    const offsetSec = first ? -first.time / 1000 : 0;
    const bpm = first && first.bpm > 0 ? first.bpm : 120;
    return createEmptySmTiming(offsetSec, bpm);
}

// Converts a cursor timestamp (ms) into the nearest StepMania 1/48-beat tick.
export function cursorBeatForChart(chart: Chart, timeMs: number): number {
    const clock = getCachedSmBeatClock(ensureSmTiming(chart));
    const raw = Math.max(0, clock.msToBeat(timeMs));
    return roundSmBeat(Math.round(raw * TICKS_PER_BEAT) / TICKS_PER_BEAT);
}

// Beat for a stop or delay placed at the cursor. Every beat of a warp shares one
// time, which cursorBeatForChart reads as its last beat: a pause goes on the
// first one, before the jump ("stop, then warp").
export function cursorBeatForPause(chart: Chart, timeMs: number): number {
    const timing = ensureSmTiming(chart);
    const clock = getCachedSmBeatClock(timing);
    let beat = cursorBeatForChart(chart, timeMs);
    for (;;) {
        // Again from its start: another warp may end right there
        const warp = timing.warps.find(
            (w) =>
                w.beat < beat - SM_BEAT_EPS &&
                beatToRow(beat) <= beatToRow(w.beat) + beatToRow(w.value) &&
                Math.abs(clock.beatToMs(w.beat) - clock.beatToMs(beat)) < 0.5,
        );
        if (!warp) return beat;
        beat = warp.beat;
    }
}

// Moves the notes with their beats onto a new clock. Each one keeps the beat it
// was moved by: notes placed in Hiro have none yet, and inside a warp the time
// alone no longer tells their row.
function remapNotesForClock(
    notes: readonly Note[],
    oldClock: SmBeatClock,
    newClock: SmBeatClock,
): Note[] {
    if (notes.length === 0) return [...notes];
    const remapped = notes.map((note) => {
        const headBeat = noteBeatOn(oldClock, note.smBeat, note.time);
        const time = Math.max(0, Math.round(newClock.beatToMs(headBeat)));
        const isWarped = newClock.isBeatWarped(headBeat);
        const { warped: _prevWarped, ...rest } = note;
        const warpPatch = isWarped ? { warped: true as const } : {};

        if (isHoldNote(note)) {
            const tailBeat = noteBeatOn(oldClock, note.smEndBeat, note.release);
            // No time passes between the ends of a hold inside a warp
            const release = Math.max(
                tailBeat > headBeat ? time : time + 1,
                Math.round(newClock.beatToMs(tailBeat)),
            );
            return {
                ...rest,
                ...warpPatch,
                time,
                release,
                smBeat: headBeat,
                smEndBeat: tailBeat,
            } as Note;
        }
        return { ...rest, ...warpPatch, time, smBeat: headBeat } as Note;
    });
    remapped.sort((a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id);
    return remapped;
}

function applySmTiming(
    chart: Chart,
    nextTiming: SmTimingData,
    remapNotes: boolean,
): Chart {
    const prevTiming = ensureSmTiming(chart);
    const oldClock = buildSmBeatClock(prevTiming, 0);
    const newClock = buildSmBeatClock(nextTiming, 0);
    const notes = remapNotes
        ? remapNotesForClock(chart.notes, oldClock, newClock)
        : chart.notes;

    return {
        ...chart,
        smTiming: nextTiming,
        timingPoints: newClock.timingPoints,
        notes,
    };
}

function clampBeat(beat: number): number {
    if (!Number.isFinite(beat)) return 0;
    return roundSmBeat(Math.max(0, beat));
}

// Old .sm files warp with negative BPMs and stops. StepMania ignores them in a
// .ssc, and no other tag can have them.
export function allowsNegativeSmValue(
    format: ChartFormat,
    field: SmBeatValueField,
): boolean {
    return format === "sm" && (field === "bpms" || field === "stops");
}

function sanitizeBeatFieldValue(
    chart: Chart,
    field: SmBeatValueField,
    value: number,
): number {
    if (!Number.isFinite(value)) {
        if (field === "bpms") return 120;
        if (field === "scrolls") return 1;
        if (field === "tickcounts") return 4;
        return 0.5;
    }
    if (value < 0 && allowsNegativeSmValue(chartFormat(chart), field)) {
        return -sanitizeBeatFieldValue(chart, field, -value);
    }
    switch (field) {
        case "bpms":
            return (
                Math.round(Math.min(100000, Math.max(1, value)) * 1000) / 1000
            );
        case "stops":
        case "delays":
            return (
                Math.round(Math.min(600, Math.max(0.001, value)) * 1000) / 1000
            );
        case "warps":
        case "fakes":
            return (
                Math.round(Math.min(10000, Math.max(0.001, value)) * 1000) /
                1000
            );
        case "scrolls":
            return (
                Math.round(Math.min(1000, Math.max(-1000, value)) * 1000) / 1000
            );
        case "tickcounts":
            return Math.min(64, Math.max(0, Math.round(value)));
    }
}

function fieldAffectsClock(field: SmBeatValueField): boolean {
    return (
        field === "bpms" ||
        field === "stops" ||
        field === "delays" ||
        field === "warps"
    );
}

interface TargetBpmEntry {
    sec: number;
    value: number;
    origBeat: number;
    fixedBeat?: number;
}

type SweepEvent =
    | {
          kind: "delay";
          prio: 0;
          sec: number;
          origBeat: number;
          value: number;
      }
    | {
          kind: "bpm";
          prio: 1;
          sec: number;
          origBeat: number;
          value: number;
      }
    | {
          kind: "stop";
          prio: 2;
          sec: number;
          origBeat: number;
          value: number;
      }
    | {
          kind: "warp";
          prio: 3;
          sec: number;
          origBeat: number;
          value: number;
      };

function knotForBeat(clock: SmBeatClock, beat: number) {
    return clock.states.find((s) => Math.abs(s.beat - beat) < SM_BEAT_EPS);
}

// Recomputes beat positions of all downstream BPM changes, clock gimmicks, and
// non-clock tags so every event and note stays anchored at its real timestamp (ms).
function reanchorTimingForBpms(
    chart: Chart,
    prev: SmTimingData,
    targetBpms: readonly TargetBpmEntry[],
): Chart {
    if (targetBpms.length === 0) return chart;

    const oldClock = buildSmBeatClock(prev, 0);
    const zeroNoteSec = -prev.offsetSec;

    const sortedTargets = [...targetBpms].sort(
        (a, b) => a.sec - b.sec || a.origBeat - b.origBeat,
    );

    const events: SweepEvent[] = [];
    const anchoredZeroDelays: SmBeatValue[] = [];

    for (const b of sortedTargets) {
        events.push({
            kind: "bpm",
            prio: 1,
            sec: Math.max(zeroNoteSec, b.sec),
            origBeat: b.origBeat,
            value: b.value,
        });
    }

    for (const d of prev.delays) {
        if (Math.abs(d.beat) < SM_BEAT_EPS) {
            anchoredZeroDelays.push({ ...d });
            continue;
        }
        const st = knotForBeat(oldClock, d.beat);
        const arriveSec = st
            ? st.arriveSec
            : oldClock.beatToMs(d.beat) / 1000 - d.value;
        events.push({
            kind: "delay",
            prio: 0,
            sec: Math.max(zeroNoteSec, arriveSec),
            origBeat: d.beat,
            value: d.value,
        });
    }

    for (const s of prev.stops) {
        const st = knotForBeat(oldClock, s.beat);
        const noteSec = st ? st.noteSec : oldClock.beatToMs(s.beat) / 1000;
        events.push({
            kind: "stop",
            prio: 2,
            sec: Math.max(zeroNoteSec, noteSec),
            origBeat: s.beat,
            value: s.value,
        });
    }

    for (const w of prev.warps) {
        const st = knotForBeat(oldClock, w.beat);
        const departSec = st ? st.departSec : oldClock.beatToMs(w.beat) / 1000;
        events.push({
            kind: "warp",
            prio: 3,
            sec: Math.max(zeroNoteSec, departSec),
            origBeat: w.beat,
            value: w.value,
        });
    }

    events.sort(
        (a, b) => a.sec - b.sec || a.origBeat - b.origBeat || a.prio - b.prio,
    );

    // Determine initial BPM active at beat 0
    let curBpm = sortedTargets[0].value;
    for (const b of sortedTargets) {
        if (b.sec <= zeroNoteSec + 1e-6) curBpm = b.value;
        else break;
    }

    let curBeat = 0;
    let curSec = zeroNoteSec;

    const newBpms: SmBeatValue[] = [];
    const newStops: SmBeatValue[] = [];
    const newDelays: SmBeatValue[] = [...anchoredZeroDelays];
    const newWarps: SmBeatValue[] = [];
    const movedWarps: MovedWarp[] = [];

    for (const ev of events) {
        if (ev.sec > curSec + 1e-9) {
            curBeat += ((ev.sec - curSec) * curBpm) / 60;
            curSec = ev.sec;
        }
        // Every beat of a warp has the same time: what is inside one keeps its
        // distance to the start of it
        const beat = beatInMovedWarp(movedWarps, ev.origBeat) ?? clampBeat(curBeat);

        if (ev.kind === "delay") {
            newDelays.push({ beat, value: ev.value });
            curSec += ev.value;
        } else if (ev.kind === "bpm") {
            const last = newBpms[newBpms.length - 1];
            if (last && Math.abs(last.beat - beat) < 1e-4) {
                last.value = ev.value;
            } else {
                newBpms.push({ beat, value: ev.value });
            }
            curBpm = ev.value;
        } else if (ev.kind === "stop") {
            newStops.push({ beat, value: ev.value });
            curSec += ev.value;
        } else {
            newWarps.push({ beat, value: ev.value });
            if (ev.value > 0) {
                movedWarps.push({
                    from: ev.origBeat,
                    to: beat,
                    length: ev.value,
                });
            }
            curBeat = Math.max(curBeat, beat + ev.value);
        }
    }

    newBpms.sort((a, b) => a.beat - b.beat);
    newStops.sort((a, b) => a.beat - b.beat);
    newDelays.sort((a, b) => a.beat - b.beat);
    newWarps.sort((a, b) => a.beat - b.beat);

    const next = cloneSmTiming(prev);
    next.bpms = newBpms.length > 0 ? newBpms : [{ beat: 0, value: 120 }];
    next.stops = newStops;
    next.delays = newDelays;
    next.warps = newWarps;

    // Project non-clock beat tags onto the new beat clock so they keep their ms
    const newClock = buildSmBeatClock(next, 0);
    const remapBeat = (oldBeat: number): number => {
        if (Math.abs(oldBeat) < SM_BEAT_EPS) return 0;
        const inWarp = beatInMovedWarp(movedWarps, oldBeat);
        if (inWarp !== undefined) return inWarp;
        const ms = oldClock.beatToMs(oldBeat);
        return clampBeat(newClock.msToBeat(ms));
    };

    next.scrolls = prev.scrolls
        .map((x) => ({ ...x, beat: remapBeat(x.beat) }))
        .sort((a, b) => a.beat - b.beat);
    next.speeds = prev.speeds
        .map((x) => ({ ...x, beat: remapBeat(x.beat) }))
        .sort((a, b) => a.beat - b.beat);
    next.fakes = prev.fakes
        .map((x) => ({ ...x, beat: remapBeat(x.beat) }))
        .sort((a, b) => a.beat - b.beat);
    next.tickcounts = prev.tickcounts
        .map((x) => ({ ...x, beat: remapBeat(x.beat) }))
        .sort((a, b) => a.beat - b.beat);
    next.combos = prev.combos
        .map((x) => ({ ...x, beat: remapBeat(x.beat) }))
        .sort((a, b) => a.beat - b.beat);
    next.timeSignatures = prev.timeSignatures
        .map((x) => ({ ...x, beat: remapBeat(x.beat) }))
        .sort((a, b) => a.beat - b.beat);

    // Notes stay at their exact ms (preserving warped flags as well); only the
    // saved beats inside a warp follow it to its new beat
    return {
        ...chart,
        smTiming: next,
        timingPoints: newClock.timingPoints,
        notes: moveWarpedNoteBeats(chart.notes, oldClock, movedWarps),
    };
}

interface MovedWarp {
    from: number;
    to: number;
    length: number;
}

// Where a beat of a moved warp (both ends included) goes with it
function beatInMovedWarp(
    movedWarps: readonly MovedWarp[],
    beat: number,
): number | undefined {
    const warp = movedWarps.find(
        (w) =>
            beat >= w.from - SM_BEAT_EPS &&
            beat <= w.from + w.length + SM_BEAT_EPS,
    );
    return warp && roundSmBeat(warp.to + (beat - warp.from));
}

// Rows inside a warp share one time, so their saved beat is the only record of
// which row each note sits on: it moves along with the warp
function moveWarpedNoteBeats(
    notes: Note[],
    oldClock: SmBeatClock,
    movedWarps: readonly MovedWarp[],
): Note[] {
    if (movedWarps.length === 0) return notes;

    const movedBeat = (
        savedBeat: number | undefined,
        ms: number,
    ): number | undefined => {
        if (
            savedBeat === undefined ||
            noteBeatOn(oldClock, savedBeat, ms) !== savedBeat
        ) {
            return savedBeat;
        }
        return beatInMovedWarp(movedWarps, savedBeat) ?? savedBeat;
    };

    let changed = false;
    const moved = notes.map((note): Note => {
        const smBeat = movedBeat(note.smBeat, note.time);
        const smEndBeat = isHoldNote(note)
            ? movedBeat(note.smEndBeat, note.release)
            : note.smEndBeat;
        if (smBeat === note.smBeat && smEndBeat === note.smEndBeat) return note;
        changed = true;
        return {
            ...note,
            ...(smBeat !== undefined ? { smBeat } : {}),
            ...(smEndBeat !== undefined ? { smEndBeat } : {}),
        };
    });
    return changed ? moved : notes;
}

export function updateSmOffset(chart: Chart, offsetSec: number): Chart {
    if (!Number.isFinite(offsetSec)) return chart;
    const prev = ensureSmTiming(chart);
    const nextSec =
        Math.round(Math.min(3600, Math.max(-3600, offsetSec)) * 10000) / 10000;
    const clean = Object.is(nextSec, -0) ? 0 : nextSec;
    if (Math.abs(clean - prev.offsetSec) < 1e-6) return chart;
    const next = cloneSmTiming(prev);
    next.offsetSec = clean;
    return applySmTiming(chart, next, true);
}

export function setSmSplitTiming(chart: Chart, splitTiming: boolean): Chart {
    const prev = ensureSmTiming(chart);
    if (Boolean(prev.splitTiming) === splitTiming) return chart;
    const next = cloneSmTiming(prev);
    next.splitTiming = splitTiming;
    return { ...chart, smTiming: next };
}

// StepMania applies the first #SCROLLS, #SPEEDS and #COMBOS entry to the beats
// before it too. Its editor always keeps a 1x one on beat 0: so does adding the
// first entry here, or it would apply from the start of the song.
function needsBaseEntry(list: readonly unknown[], beat: number): boolean {
    return list.length === 0 && beat > 0;
}

export function addSmBeatValue(
    chart: Chart,
    field: SmBeatValueField,
    beat: number,
    value?: number,
    options?: SmBpmEditOptions,
): Chart {
    const prev = ensureSmTiming(chart);
    const safeBeat = clampBeat(beat);
    if (prev[field].some((item) => Math.abs(item.beat - safeBeat) < 1e-4)) {
        return chart;
    }

    let defaultVal = value;
    if (defaultVal === undefined) {
        if (field === "bpms") {
            let active = 120;
            for (const b of prev.bpms) {
                if (b.beat <= safeBeat + 1e-4) active = b.value;
            }
            defaultVal = active;
        } else if (field === "stops" || field === "delays") {
            defaultVal = 0.25;
        } else if (field === "warps" || field === "fakes") {
            defaultVal = 1;
        } else if (field === "scrolls") {
            defaultVal = 1;
        } else {
            defaultVal = 4;
        }
    }

    const sanitizedVal = sanitizeBeatFieldValue(chart, field, defaultVal);

    // A negative BPM warps: the notes cannot keep their times
    if (field === "bpms" && options?.lockTimeMs && sanitizedVal > 0) {
        const oldClock = buildSmBeatClock(prev, 0);
        const targets: TargetBpmEntry[] = prev.bpms.map((b) => ({
            sec: oldClock.beatToMs(b.beat) / 1000,
            value: b.value,
            origBeat: b.beat,
        }));
        targets.push({
            sec: oldClock.beatToMs(safeBeat) / 1000,
            value: sanitizedVal,
            origBeat: safeBeat,
        });
        return reanchorTimingForBpms(chart, prev, targets);
    }

    const next = cloneSmTiming(prev);
    if (field === "scrolls" && needsBaseEntry(next.scrolls, safeBeat)) {
        next.scrolls.push({ beat: 0, value: 1 });
    }
    next[field].push({ beat: safeBeat, value: sanitizedVal });
    next[field].sort((a, b) => a.beat - b.beat);
    return applySmTiming(chart, next, fieldAffectsClock(field));
}

export function updateSmBeatValue(
    chart: Chart,
    field: SmBeatValueField,
    index: number,
    patch: Partial<SmBeatValue>,
    options?: SmBpmEditOptions,
): Chart {
    const prev = ensureSmTiming(chart);
    const cur = prev[field][index];
    if (!cur) return chart;

    const nextBeat =
        patch.beat !== undefined ? clampBeat(patch.beat) : cur.beat;
    // The value it already has may have more decimals than an edit keeps
    const nextVal =
        patch.value !== undefined && patch.value !== cur.value
            ? sanitizeBeatFieldValue(chart, field, patch.value)
            : cur.value;
    if (
        Math.abs(nextBeat - cur.beat) < 1e-6 &&
        Math.abs(nextVal - cur.value) < 1e-6
    ) {
        return chart;
    }

    if (field === "bpms" && options?.lockTimeMs && nextVal > 0) {
        const oldClock = buildSmBeatClock(prev, 0);
        const beatChanged = Math.abs(nextBeat - cur.beat) >= 1e-6;

        let movedSec = oldClock.beatToMs(cur.beat) / 1000;
        if (beatChanged) {
            if (prev.bpms.length > 1) {
                const withoutCur = cloneSmTiming(prev);
                withoutCur.bpms = prev.bpms.filter((_, i) => i !== index);
                const tempClock = buildSmBeatClock(withoutCur, 0);
                movedSec = tempClock.beatToMs(nextBeat) / 1000;
            } else {
                movedSec = oldClock.beatToMs(nextBeat) / 1000;
            }
        }

        const targets: TargetBpmEntry[] = prev.bpms.map((b, i) =>
            i === index
                ? { sec: movedSec, value: nextVal, origBeat: nextBeat }
                : {
                      sec: oldClock.beatToMs(b.beat) / 1000,
                      value: b.value,
                      origBeat: b.beat,
                  },
        );
        return reanchorTimingForBpms(chart, prev, targets);
    }

    const next = cloneSmTiming(prev);
    next[field][index] = { beat: nextBeat, value: nextVal };
    next[field].sort((a, b) => a.beat - b.beat);
    return applySmTiming(chart, next, fieldAffectsClock(field));
}

export function removeSmBeatValue(
    chart: Chart,
    field: SmBeatValueField,
    index: number,
    options?: SmBpmEditOptions,
): Chart {
    const prev = ensureSmTiming(chart);
    if (index < 0 || index >= prev[field].length) return chart;
    if (field === "bpms" && prev.bpms.length <= 1) return chart;

    if (field === "bpms" && options?.lockTimeMs) {
        const oldClock = buildSmBeatClock(prev, 0);
        const targets: TargetBpmEntry[] = prev.bpms
            .filter((_, i) => i !== index)
            .map((b) => ({
                sec: oldClock.beatToMs(b.beat) / 1000,
                value: b.value,
                origBeat: b.beat,
            }));
        return reanchorTimingForBpms(chart, prev, targets);
    }

    const next = cloneSmTiming(prev);
    next[field] = next[field].filter((_, i) => i !== index);
    return applySmTiming(chart, next, fieldAffectsClock(field));
}

// Adds a new #BPMS entry at `timeMs`. When `lockTimeMs` is true, keeps notes
// and later BPMs anchored at their current timestamps.
export function addSmBpmAtTime(
    chart: Chart,
    timeMs: number,
    value?: number,
    options?: SmBpmEditOptions,
): Chart {
    if (!options?.lockTimeMs) {
        return addSmBeatValue(
            chart,
            "bpms",
            cursorBeatForChart(chart, timeMs),
            value,
        );
    }

    const prev = ensureSmTiming(chart);
    const oldClock = buildSmBeatClock(prev, 0);
    const targetSec = Math.max(-prev.offsetSec, timeMs / 1000);

    // Avoid duplicating a BPM already sitting at this exact timestamp
    if (
        prev.bpms.some(
            (b) => Math.abs(oldClock.beatToMs(b.beat) - targetSec * 1000) < 0.5,
        )
    ) {
        return chart;
    }

    let bpmVal = value;
    if (bpmVal === undefined) {
        const beatAtCursor = oldClock.msToBeat(targetSec * 1000);
        let active = prev.bpms[0]?.value ?? 120;
        for (const b of prev.bpms) {
            if (b.beat <= beatAtCursor + 1e-4) active = b.value;
        }
        bpmVal = active;
    }

    const targets: TargetBpmEntry[] = prev.bpms.map((b) => ({
        sec: oldClock.beatToMs(b.beat) / 1000,
        value: b.value,
        origBeat: b.beat,
    }));
    targets.push({
        sec: targetSec,
        value: Math.abs(sanitizeBeatFieldValue(chart, "bpms", bpmVal)),
        origBeat: oldClock.msToBeat(targetSec * 1000),
    });

    return reanchorTimingForBpms(chart, prev, targets);
}

// Moves an existing #BPMS entry to `timeMs` ("Here"). When `lockTimeMs` is true,
// places it at `timeMs` directly while keeping notes and other BPMs fixed in ms.
export function moveSmBpmToTime(
    chart: Chart,
    index: number,
    timeMs: number,
    options?: SmBpmEditOptions,
): Chart {
    if (!options?.lockTimeMs) {
        return updateSmBeatValue(chart, "bpms", index, {
            beat: cursorBeatForChart(chart, timeMs),
        });
    }

    const prev = ensureSmTiming(chart);
    const cur = prev.bpms[index];
    if (!cur) return chart;

    const oldClock = buildSmBeatClock(prev, 0);
    const targetSec = Math.max(-prev.offsetSec, timeMs / 1000);
    if (Math.abs(oldClock.beatToMs(cur.beat) - targetSec * 1000) < 0.5) {
        return chart;
    }
    if (
        prev.bpms.some(
            (b, i) =>
                i !== index &&
                Math.abs(oldClock.beatToMs(b.beat) - targetSec * 1000) < 0.5,
        )
    ) {
        return chart;
    }

    const targets: TargetBpmEntry[] = prev.bpms.map((b, i) =>
        i === index
            ? {
                  sec: targetSec,
                  value: b.value,
                  origBeat: oldClock.msToBeat(targetSec * 1000),
              }
            : {
                  sec: oldClock.beatToMs(b.beat) / 1000,
                  value: b.value,
                  origBeat: b.beat,
              },
    );
    return reanchorTimingForBpms(chart, prev, targets);
}

export function addSmSpeed(
    chart: Chart,
    beat: number,
    ratio: number = 1,
    duration: number = 0,
    unit: "beats" | "seconds" = "beats",
): Chart {
    const prev = ensureSmTiming(chart);
    const safeBeat = clampBeat(beat);
    if (prev.speeds.some((s) => Math.abs(s.beat - safeBeat) < 1e-4)) {
        return chart;
    }
    const next = cloneSmTiming(prev);
    if (needsBaseEntry(next.speeds, safeBeat)) {
        next.speeds.push({ beat: 0, ratio: 1, duration: 0, unit: "beats" });
    }
    next.speeds.push({
        beat: safeBeat,
        ratio: Math.round(Math.min(100, Math.max(0, ratio)) * 1000) / 1000,
        duration: Math.round(Math.max(0, duration) * 1000) / 1000,
        unit,
    });
    next.speeds.sort((a, b) => a.beat - b.beat);
    return { ...chart, smTiming: next };
}

export function updateSmSpeed(
    chart: Chart,
    index: number,
    patch: Partial<SmSpeedSegment>,
): Chart {
    const prev = ensureSmTiming(chart);
    const cur = prev.speeds[index];
    if (!cur) return chart;

    const updated: SmSpeedSegment = {
        beat: patch.beat !== undefined ? clampBeat(patch.beat) : cur.beat,
        ratio:
            patch.ratio !== undefined && Number.isFinite(patch.ratio)
                ? Math.round(Math.min(100, Math.max(0, patch.ratio)) * 1000) /
                  1000
                : cur.ratio,
        duration:
            patch.duration !== undefined && Number.isFinite(patch.duration)
                ? Math.round(Math.max(0, patch.duration) * 1000) / 1000
                : cur.duration,
        unit: patch.unit ?? cur.unit,
    };

    if (
        updated.beat === cur.beat &&
        updated.ratio === cur.ratio &&
        updated.duration === cur.duration &&
        updated.unit === cur.unit
    ) {
        return chart;
    }

    const next = cloneSmTiming(prev);
    next.speeds[index] = updated;
    next.speeds.sort((a, b) => a.beat - b.beat);
    return { ...chart, smTiming: next };
}

export function removeSmSpeed(chart: Chart, index: number): Chart {
    const prev = ensureSmTiming(chart);
    if (index < 0 || index >= prev.speeds.length) return chart;
    const next = cloneSmTiming(prev);
    next.speeds = next.speeds.filter((_, i) => i !== index);
    return { ...chart, smTiming: next };
}

export function addSmTimeSignature(
    chart: Chart,
    beat: number,
    numerator: number = 4,
    denominator: number = 4,
): Chart {
    const prev = ensureSmTiming(chart);
    const safeBeat = clampBeat(beat);
    if (prev.timeSignatures.some((s) => Math.abs(s.beat - safeBeat) < 1e-4)) {
        return chart;
    }
    const next = cloneSmTiming(prev);
    next.timeSignatures.push({
        beat: safeBeat,
        numerator: Math.min(16, Math.max(1, Math.round(numerator))),
        denominator: Math.min(32, Math.max(1, Math.round(denominator))),
    });
    next.timeSignatures.sort((a, b) => a.beat - b.beat);
    return applySmTiming(chart, next, false);
}

export function updateSmTimeSignature(
    chart: Chart,
    index: number,
    patch: Partial<SmTimeSignature>,
): Chart {
    const prev = ensureSmTiming(chart);
    const cur = prev.timeSignatures[index];
    if (!cur) return chart;

    const updated: SmTimeSignature = {
        beat: patch.beat !== undefined ? clampBeat(patch.beat) : cur.beat,
        numerator:
            patch.numerator !== undefined && Number.isFinite(patch.numerator)
                ? Math.min(16, Math.max(1, Math.round(patch.numerator)))
                : cur.numerator,
        denominator:
            patch.denominator !== undefined &&
            Number.isFinite(patch.denominator)
                ? Math.min(32, Math.max(1, Math.round(patch.denominator)))
                : cur.denominator,
    };

    if (
        updated.beat === cur.beat &&
        updated.numerator === cur.numerator &&
        updated.denominator === cur.denominator
    ) {
        return chart;
    }

    const next = cloneSmTiming(prev);
    next.timeSignatures[index] = updated;
    next.timeSignatures.sort((a, b) => a.beat - b.beat);
    return applySmTiming(chart, next, false);
}

export function removeSmTimeSignature(chart: Chart, index: number): Chart {
    const prev = ensureSmTiming(chart);
    if (index < 0 || index >= prev.timeSignatures.length) return chart;
    const next = cloneSmTiming(prev);
    next.timeSignatures = next.timeSignatures.filter((_, i) => i !== index);
    return applySmTiming(chart, next, false);
}

export function addSmCombo(
    chart: Chart,
    beat: number,
    hit: number = 1,
    miss: number = 1,
): Chart {
    const prev = ensureSmTiming(chart);
    const safeBeat = clampBeat(beat);
    if (prev.combos.some((c) => Math.abs(c.beat - safeBeat) < 1e-4)) {
        return chart;
    }
    const next = cloneSmTiming(prev);
    if (needsBaseEntry(next.combos, safeBeat)) {
        next.combos.push({ beat: 0, hit: 1, miss: 1 });
    }
    next.combos.push({
        beat: safeBeat,
        hit: Math.max(0, Math.round(hit)),
        miss: Math.max(0, Math.round(miss)),
    });
    next.combos.sort((a, b) => a.beat - b.beat);
    return { ...chart, smTiming: next };
}

export function updateSmCombo(
    chart: Chart,
    index: number,
    patch: Partial<SmComboSegment>,
): Chart {
    const prev = ensureSmTiming(chart);
    const cur = prev.combos[index];
    if (!cur) return chart;

    const updated: SmComboSegment = {
        beat: patch.beat !== undefined ? clampBeat(patch.beat) : cur.beat,
        hit:
            patch.hit !== undefined && Number.isFinite(patch.hit)
                ? Math.max(0, Math.round(patch.hit))
                : cur.hit,
        miss:
            patch.miss !== undefined && Number.isFinite(patch.miss)
                ? Math.max(0, Math.round(patch.miss))
                : cur.miss,
    };
    if (
        updated.beat === cur.beat &&
        updated.hit === cur.hit &&
        updated.miss === cur.miss
    ) {
        return chart;
    }

    const next = cloneSmTiming(prev);
    next.combos[index] = updated;
    next.combos.sort((a, b) => a.beat - b.beat);
    return { ...chart, smTiming: next };
}

export function removeSmCombo(chart: Chart, index: number): Chart {
    const prev = ensureSmTiming(chart);
    if (index < 0 || index >= prev.combos.length) return chart;
    const next = cloneSmTiming(prev);
    next.combos = next.combos.filter((_, i) => i !== index);
    return { ...chart, smTiming: next };
}

// Creates a #WARPS or #FAKES range spanning all currently selected notes.
export function addSmRangeFromSelection(
    chart: Chart,
    field: "warps" | "fakes",
    selectedIds: ReadonlySet<number>,
): Chart {
    if (selectedIds.size === 0) return chart;
    const selected = chart.notes.filter((n) => selectedIds.has(n.id));
    if (selected.length === 0) return chart;

    const clock = getCachedSmBeatClock(ensureSmTiming(chart));
    let minBeat = Infinity;
    let maxBeat = -Infinity;
    for (const n of selected) {
        const { head, tail } = smNoteBeats(clock, n);
        const bStart = Math.max(0, head);
        const bEnd = Math.max(bStart, tail);
        if (bStart < minBeat) minBeat = bStart;
        if (bEnd > maxBeat) maxBeat = bEnd;
    }
    if (!Number.isFinite(minBeat)) return chart;

    const startBeat = roundSmBeat(
        Math.round(minBeat * TICKS_PER_BEAT) / TICKS_PER_BEAT,
    );
    const endBeat = roundSmBeat(
        Math.round(maxBeat * TICKS_PER_BEAT) / TICKS_PER_BEAT,
    );
    const minStep = 1 / TICKS_PER_BEAT;
    const lengthBeats =
        endBeat - startBeat >= minStep
            ? roundSmBeat(endBeat - startBeat + minStep)
            : 1;

    return addSmBeatValue(chart, field, startBeat, lengthBeats);
}

// --- Snap BPM segments ---
//
// StepMania stores 48 rows per beat, so snaps like 1/11 cannot be saved. A
// segment of N measures at BPM * (divisor / r) puts the exact 1/r grid on the
// old 1/divisor lines (see smSnapBpmFactor). Every note and timing event keeps
// its real time: beats inside the segment are stretched and everything after
// it moves by a whole number of beats.

export const SNAP_BPM_MAX_MEASURES = 64;
const SEG_EPS = 1e-6;

export interface SmSnapBpmPlan {
    divisor: number;
    placeDivisor: number;
    multiplier: number;
    measures: number;
    startBeat: number; // segment start (original beats)
    endBeat: number; // segment end (original beats)
    baseBpm: number;
    newBpm: number;
    startMs: number;
    endMs: number;
    // Notes inside the segment that would no longer sit on a 1/192 row
    offGridNotes: number;
}

export type SmSnapBpmPlanResult =
    | { ok: true; plan: SmSnapBpmPlan }
    | { ok: false; reason: string };

function round6(value: number): number {
    const r = Math.round(value * 1e6) / 1e6;
    return Object.is(r, -0) ? 0 : r;
}

function formatBeatLabel(beat: number): string {
    return String(Math.round(beat * 1000) / 1000);
}

function isOnSmRow(beat: number): boolean {
    const rows = beat * SM_ROWS_PER_BEAT;
    return Math.abs(rows - Math.round(rows)) < 1e-4;
}

// Plans a snap BPM segment of `measures` measures (4 beats each) starting at
// the row under `timeMs`. Refused when the range is not a plain stretch of
// one BPM (BPM changes, stops, delays or warps inside), so the times of
// everything can be kept exactly.
export function planSmSnapBpmSegment(
    chart: Chart,
    timeMs: number,
    divisor: number,
    measures: number,
): SmSnapBpmPlanResult {
    const label = formatSnapDivisor(divisor);
    const factor = smSnapBpmFactor(divisor);
    if (!factor) {
        return {
            ok: false,
            reason: `${label} cannot be reached with a BPM change. Use a whole divisor such as 1/5 or 1/11.`,
        };
    }
    const timing = ensureSmTiming(chart);
    const clock = buildSmBeatClock(timing, 0);
    const count = Math.min(
        SNAP_BPM_MAX_MEASURES,
        Math.max(1, Math.round(Number.isFinite(measures) ? measures : 1)),
    );

    const rawBeat = Math.max(0, clock.msToBeat(timeMs));
    const startBeat = Math.round(rawBeat * TICKS_PER_BEAT) / TICKS_PER_BEAT;
    const endBeat = startBeat + count * 4;
    const inside = (beat: number) =>
        beat > startBeat + SEG_EPS && beat < endBeat - SEG_EPS;

    const bpmInside = timing.bpms.find((b) => inside(b.beat));
    if (bpmInside) {
        return {
            ok: false,
            reason: `The segment crosses a BPM change at beat ${formatBeatLabel(bpmInside.beat)}. Move the cursor or use fewer measures.`,
        };
    }
    const stopInside = [...timing.stops, ...timing.delays].find((s) =>
        inside(s.beat),
    );
    if (stopInside) {
        return {
            ok: false,
            reason: `The segment crosses a stop or delay at beat ${formatBeatLabel(stopInside.beat)}. Move the cursor or use fewer measures.`,
        };
    }
    const warpInside = resolveSmImplicitWarps(timing).warps.find(
        (w) =>
            w.value > 0 &&
            w.beat < endBeat - SEG_EPS &&
            w.beat + w.value > startBeat + SEG_EPS,
    );
    if (warpInside) {
        return {
            ok: false,
            reason: `The segment overlaps a warp at beat ${formatBeatLabel(warpInside.beat)}. Move the cursor or use fewer measures.`,
        };
    }

    let baseBpm = timing.bpms[0]?.value ?? 120;
    for (const b of timing.bpms) {
        if (b.beat <= startBeat + SEG_EPS) baseBpm = b.value;
        else break;
    }
    if (!(baseBpm > 0)) {
        return {
            ok: false,
            reason: "The BPM at the cursor is not positive, so no snap segment can start there.",
        };
    }
    const newBpm = round6(baseBpm * factor.multiplier);
    if (newBpm > 100_000) {
        return {
            ok: false,
            reason: `${label} would need ${newBpm} BPM here, which StepMania cannot handle.`,
        };
    }

    // Existing notes inside the segment whose stretched beat falls between rows
    let offGridNotes = 0;
    const stretched = (beat: number) =>
        startBeat + (beat - startBeat) * factor.multiplier;
    for (const n of chart.notes) {
        const head = noteBeatOn(clock, n.smBeat, n.time);
        let off = inside(head) && !isOnSmRow(stretched(head));
        if (!off && isHoldNote(n)) {
            const tail = noteBeatOn(clock, n.smEndBeat, n.release);
            off = inside(tail) && !isOnSmRow(stretched(tail));
        }
        if (off) offGridNotes++;
    }

    return {
        ok: true,
        plan: {
            divisor,
            placeDivisor: factor.placeDivisor,
            multiplier: factor.multiplier,
            measures: count,
            startBeat,
            endBeat,
            baseBpm,
            newBpm,
            startMs: clock.beatToMs(startBeat),
            endMs: clock.beatToMs(endBeat),
            offGridNotes,
        },
    };
}

export interface ApplySmSnapBpmOptions {
    // .ssc: add #SCROLLS so XMod players see the segment at the old speed
    compensateScroll?: boolean;
    // The file has no #DISPLAYBPM: write the original BPM range so the song
    // select does not show the segment's BPM
    setDisplayBpm?: boolean;
}

function formatBpmLabel(bpm: number): string {
    return String(Math.round(bpm * 1000) / 1000);
}

// Value of the last entry at or before `beat` (entries sorted by beat)
function activeValueAt(
    items: readonly SmBeatValue[],
    beat: number,
    fallback: number,
    strict = false,
): number {
    let value = fallback;
    for (const item of items) {
        const before = strict
            ? item.beat < beat - SEG_EPS
            : item.beat <= beat + SEG_EPS;
        if (before) value = item.value;
        else break;
    }
    return value;
}

// Drops the entry at `beat` when it repeats the value of the entry before it
// (two contiguous segments of the same snap become one)
function dropRedundantAt(items: SmBeatValue[], beat: number): SmBeatValue[] {
    const idx = items.findIndex((x) => Math.abs(x.beat - beat) < SEG_EPS);
    if (idx <= 0) return items;
    if (Math.abs(items[idx].value - items[idx - 1].value) > SEG_EPS) {
        return items;
    }
    return items.filter((_, i) => i !== idx);
}

// Inserts the segment planned by planSmSnapBpmSegment. Notes keep their
// times; their saved beats follow the new timing.
export function applySmSnapBpmSegment(
    chart: Chart,
    plan: SmSnapBpmPlan,
    options: ApplySmSnapBpmOptions = {},
): Chart {
    const prev = ensureSmTiming(chart);
    const S = plan.startBeat;
    const E = plan.endBeat;
    const k = plan.multiplier;
    const shift = (E - S) * (k - 1);
    const newEnd = round6(E + shift);
    const f = (beat: number): number => {
        if (beat <= S + SEG_EPS) return beat;
        if (beat >= E - SEG_EPS) return round6(beat + shift);
        return round6(S + (beat - S) * k);
    };
    const moveAll = <T extends { beat: number }>(items: readonly T[]): T[] =>
        items.map((x) => ({ ...x, beat: f(x.beat) }));

    const next = cloneSmTiming(prev);

    // #BPMS: the segment BPM at its start, the old BPM back at its end
    let bpms = moveAll(prev.bpms);
    const atStart = bpms.find((b) => Math.abs(b.beat - S) < SEG_EPS);
    if (atStart) atStart.value = plan.newBpm;
    else bpms.push({ beat: S, value: plan.newBpm });
    if (!bpms.some((b) => Math.abs(b.beat - newEnd) < SEG_EPS)) {
        bpms.push({ beat: newEnd, value: plan.baseBpm });
    }
    bpms.sort((a, b) => a.beat - b.beat);
    bpms = dropRedundantAt(bpms, newEnd);
    bpms = dropRedundantAt(bpms, S);
    next.bpms = bpms;

    // Clock events sit outside the segment (the plan refused any inside)
    next.stops = moveAll(prev.stops);
    next.delays = moveAll(prev.delays);
    next.warps = moveAll(prev.warps);
    // Ranges measured in beats keep their real length
    next.fakes = prev.fakes.map((x) => ({
        beat: f(x.beat),
        value: round6(f(x.beat + x.value) - f(x.beat)),
    }));
    next.speeds = prev.speeds.map((x) => ({
        ...x,
        beat: f(x.beat),
        ...(x.unit === "beats"
            ? { duration: round6(f(x.beat + x.duration) - f(x.beat)) }
            : {}),
    }));
    next.tickcounts = moveAll(prev.tickcounts);
    next.combos = moveAll(prev.combos);
    next.timeSignatures = moveAll(prev.timeSignatures);

    // #SCROLLS: unchanged unless compensating the faster / slower scroll
    let scrolls = moveAll(prev.scrolls);
    if (options.compensateScroll) {
        const startValue = activeValueAt(prev.scrolls, S, 1);
        const endValue = activeValueAt(prev.scrolls, E, 1, true);
        const hadEnd = prev.scrolls.some((x) => Math.abs(x.beat - E) < SEG_EPS);
        scrolls = scrolls.map((x) =>
            x.beat >= S - SEG_EPS && x.beat < newEnd - SEG_EPS
                ? { ...x, value: round6(x.value / k) }
                : x,
        );
        if (!scrolls.some((x) => Math.abs(x.beat - S) < SEG_EPS)) {
            scrolls.push({ beat: S, value: round6(startValue / k) });
        }
        if (!hadEnd) scrolls.push({ beat: newEnd, value: endValue });
        scrolls.sort((a, b) => a.beat - b.beat);
        scrolls = dropRedundantAt(scrolls, newEnd);
        scrolls = dropRedundantAt(scrolls, S);
    }
    next.scrolls = scrolls;

    // #DISPLAYBPM: the BPM range before the first segment
    if (options.setDisplayBpm && prev.displayBpm === undefined) {
        let lo = Infinity;
        let hi = -Infinity;
        for (const b of prev.bpms) {
            if (!(b.value > 0)) continue;
            if (b.value < lo) lo = b.value;
            if (b.value > hi) hi = b.value;
        }
        if (Number.isFinite(lo)) {
            next.displayBpm =
                Math.abs(hi - lo) < 1e-3
                    ? formatBpmLabel(lo)
                    : `${formatBpmLabel(lo)}:${formatBpmLabel(hi)}`;
        }
    }

    const notes = chart.notes.map((n) => {
        if (n.smBeat === undefined && n.smEndBeat === undefined) return n;
        return {
            ...n,
            ...(n.smBeat !== undefined ? { smBeat: f(n.smBeat) } : {}),
            ...(n.smEndBeat !== undefined ? { smEndBeat: f(n.smEndBeat) } : {}),
        };
    });

    const clock = buildSmBeatClock(next, 0);
    return {
        ...chart,
        smTiming: next,
        timingPoints: clock.timingPoints,
        notes,
    };
}

// True when the chart scrolls with .ssc tags (#SCROLLS is .ssc only)
export function smChartSupportsScrolls(chart: Chart): boolean {
    return chartFormat(chart) === "ssc";
}
