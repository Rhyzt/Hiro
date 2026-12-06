import {
    isHoldNote,
    noteEnd,
    type Chart,
    type Note,
    type SmBeatValue,
    type SmComboSegment,
    type SmSpeedSegment,
    type SmTimeSignature,
    type SmTimingData,
} from "./model";
import {
    buildSmBeatClock,
    cloneSmTiming,
    createEmptySmTiming,
    getCachedSmBeatClock,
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

export function ensureSmTiming(chart: Chart): SmTimingData {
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

function remapNotesForClock(
    notes: readonly Note[],
    oldClock: SmBeatClock,
    newClock: SmBeatClock,
): Note[] {
    if (notes.length === 0) return [...notes];
    const remapped = notes.map((note) => {
        const headBeat = oldClock.msToBeat(note.time);
        const time = Math.max(0, Math.round(newClock.beatToMs(headBeat)));
        const isWarped = newClock.isBeatWarped(headBeat);
        const { warped: _prevWarped, ...rest } = note;
        const warpPatch = isWarped ? { warped: true as const } : {};

        if (isHoldNote(note)) {
            const tailBeat = oldClock.msToBeat(note.release);
            const release = Math.max(
                time + 1,
                Math.round(newClock.beatToMs(tailBeat)),
            );
            return { ...rest, ...warpPatch, time, release } as Note;
        }
        return { ...rest, ...warpPatch, time } as Note;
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

function sanitizeBeatFieldValue(
    field: SmBeatValueField,
    value: number,
): number {
    if (!Number.isFinite(value)) {
        if (field === "bpms") return 120;
        if (field === "scrolls") return 1;
        if (field === "tickcounts") return 4;
        return 0.5;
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

    for (const ev of events) {
        if (ev.sec > curSec + 1e-9) {
            curBeat += ((ev.sec - curSec) * curBpm) / 60;
            curSec = ev.sec;
        }
        const beat = clampBeat(curBeat);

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
            curBeat += ev.value;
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

    // Keep notes untouched at their exact ms (preserving warped flags as well)
    return {
        ...chart,
        smTiming: next,
        timingPoints: newClock.timingPoints,
    };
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

    const sanitizedVal = sanitizeBeatFieldValue(field, defaultVal);

    if (field === "bpms" && options?.lockTimeMs) {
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
    const nextVal =
        patch.value !== undefined
            ? sanitizeBeatFieldValue(field, patch.value)
            : cur.value;
    if (
        Math.abs(nextBeat - cur.beat) < 1e-6 &&
        Math.abs(nextVal - cur.value) < 1e-6
    ) {
        return chart;
    }

    if (field === "bpms" && options?.lockTimeMs) {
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
        value: sanitizeBeatFieldValue("bpms", bpmVal),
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
        const bStart = Math.max(0, clock.msToBeat(n.time));
        const bEnd = Math.max(bStart, clock.msToBeat(noteEnd(n)));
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
