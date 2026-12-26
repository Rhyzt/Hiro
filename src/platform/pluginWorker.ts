import {
    callPluginDifficultyApi,
    createPluginDifficultyApi,
} from "../core/plugins/difficultyApi";
import {
    sanitizeParamValues,
    validatePluginResult,
} from "../core/plugins/runner";
import type { Chart } from "../core/model";
import { chartGridPoints } from "../core/smGrid";
import { warpSpans } from "../core/smNotes";
import { getCachedSmBeatClock } from "../core/smTiming";
import type {
    PluginCategory,
    PluginKind,
    PluginMeta,
    PluginParamDef,
    PluginResult,
    PluginRunInput,
} from "../core/plugins/types";

const INSPECT_TIMEOUT_MS = 2500;
const RUN_TIMEOUT_MS = 6000;
// ctx.difficulty calls one run may make
const MAX_PLUGIN_CALLS = 32;

// Beat clock and snap grid of a StepMania chart as plain data, for the helpers
// below
export function pluginClockData(chart: Pick<Chart, "smTiming">) {
    if (!chart.smTiming) return null;
    const clock = getCachedSmBeatClock(chart.smTiming);
    const { states, timingPoints } = clock;
    return {
        states,
        warps: warpSpans(clock),
        timingPoints,
        grid: chartGridPoints({ timingPoints, smTiming: chart.smTiming }),
    };
}

// Pure helper runtime injected into the isolated Web Worker for user plugins.
const WORKER_HELPERS_SOURCE = `
const EPS = 0.5;
const SAME_TIME_EPS = 0.05;
const MAX_BEAT_GRID = 50000;

function toIdSet(ids) {
    return ids instanceof Set ? ids : new Set(ids || []);
}
function noteEnd(n) {
    return n && (n.type === "ln" || n.type === "roll") ? n.release : n.time;
}
function nextNoteId(notes) {
    let max = 0;
    for (const n of notes || []) if (n.id > max) max = n.id;
    return max + 1;
}
function selectedNotes(chart, ids) {
    const set = toIdSet(ids);
    if (set.size === 0) return [];
    return (chart.notes || []).filter((n) => set.has(n.id));
}
function notesInRange(notes, startMs, endMs) {
    const lo = Math.min(startMs, endMs), hi = Math.max(startMs, endMs);
    return (notes || []).filter((n) => n.time <= hi + EPS && noteEnd(n) >= lo - EPS);
}
function notesByLane(notes, keyCount) {
    const lanes = Array.from({ length: Math.max(1, keyCount || 1) }, () => []);
    for (const n of notes || []) {
        if (n.lane >= 0 && n.lane < lanes.length) lanes[n.lane].push(n);
    }
    for (const col of lanes) col.sort((a, b) => a.time - b.time || a.id - b.id);
    return lanes;
}
function groupByTime(notes, toleranceMs) {
    const list = notes || [];
    if (list.length === 0) return [];
    const tol = Math.max(0, toleranceMs === undefined ? 2 : toleranceMs);
    const sorted = [...list].sort((a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id);
    const groups = [];
    for (const n of sorted) {
        const prev = groups[groups.length - 1];
        if (prev && Math.abs(n.time - prev.time) <= tol) prev.notes.push(n);
        else groups.push({ time: n.time, notes: [n] });
    }
    return groups;
}
function isRangeOccupied(notes, lane, startMs, endMs, ignoreIds) {
    const lo = Math.min(startMs, endMs), hi = Math.max(startMs, endMs);
    const ignored = ignoreIds ? toIdSet(ignoreIds) : null;
    for (const n of notes || []) {
        if (n.lane !== lane) continue;
        if (ignored && ignored.has(n.id)) continue;
        if (n.time <= hi + EPS && noteEnd(n) >= lo - EPS) return true;
    }
    return false;
}
function isTimeLocked(sections, t) {
    if (!Array.isArray(sections)) return false;
    return sections.some((s) => s.locked && t >= s.start - EPS && t <= s.end + EPS);
}
function isRangeLocked(sections, start, end) {
    if (!Array.isArray(sections)) return false;
    const lo = Math.min(start, end), hi = Math.max(start, end);
    return sections.some((s) => s.locked && lo <= s.end + EPS && hi >= s.start - EPS);
}
function isNoteLocked(sections, note) {
    return isRangeLocked(sections, note.time, noteEnd(note));
}
function filterUnlockedNotes(notes, sections) {
    if (!Array.isArray(sections) || !sections.some((s) => s.locked)) return [...(notes || [])];
    return (notes || []).filter((n) => !isNoteLocked(sections, n));
}
// StepMania beat clock of the open chart (see pluginClockData): the same maths
// as Hiro's own, over its knots
const ROWS = 48;
const BEAT_EPS = 1e-6;
let smClock = null;
function setSmClock(data) {
    smClock = data && data.states && data.states.length > 0 ? data : null;
}
function lastIndex(n, pred) {
    let lo = 0, hi = n - 1, res = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (pred(mid)) { res = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return res;
}
function beatToMs(chart, beat) {
    if (!smClock) return undefined;
    const states = smClock.states;
    const i = lastIndex(states.length, (k) => states[k].beat <= beat + BEAT_EPS);
    if (i < 0) return (states[0].arriveSec + ((beat - states[0].beat) * 60) / states[0].bpmAfter) * 1000;
    const st = states[i];
    let sec;
    if (Math.abs(beat - st.beat) <= BEAT_EPS) sec = st.noteSec;
    else if (st.warpedAfter) sec = st.departSec;
    else sec = st.departSec + ((beat - st.beat) * 60) / st.bpmAfter;
    // A row comes after its own delay and before its own stop, also when their
    // beat is rounded (1.3333 for 4/3)
    const row = Math.round(beat * ROWS);
    if (Math.abs(beat * ROWS - row) <= 0.01) {
        const sameRow = (st) => st && Math.round(st.beat * ROWS) === row;
        for (let k = i; sameRow(states[k]); k--) {
            if (states[k].beat < beat - BEAT_EPS) sec -= states[k].departSec - states[k].noteSec;
        }
        for (let k = i + 1; sameRow(states[k]); k++) sec += states[k].noteSec - states[k].arriveSec;
    }
    return sec * 1000;
}
function msToBeat(chart, ms) {
    if (!smClock) return undefined;
    const states = smClock.states;
    const sec = ms / 1000;
    const first = states[0];
    if (sec <= first.arriveSec + BEAT_EPS) return first.beat + ((sec - first.arriveSec) * first.bpmAfter) / 60;
    const i = Math.max(0, lastIndex(states.length, (k) => states[k].arriveSec <= sec + BEAT_EPS));
    const st = states[i];
    if (sec <= st.departSec + BEAT_EPS || st.warpedAfter) return st.beat;
    const beat = st.beat + ((sec - st.departSec) * st.bpmAfter) / 60;
    return i + 1 < states.length ? Math.min(beat, states[i + 1].beat) : beat;
}
function beatOn(savedBeat, ms) {
    if (savedBeat !== undefined) {
        const savedMs = beatToMs(null, savedBeat);
        if (Math.abs(savedMs - ms) <= 1 || (ms <= 0 && savedMs < 0)) return savedBeat;
    }
    const beat = msToBeat(null, ms);
    const rowBeat = Math.round(beat * ROWS) / ROWS;
    return Math.abs(beatToMs(null, rowBeat) - ms) <= 1 ? rowBeat : beat;
}
function noteBeats(chart, note) {
    if (!smClock) return undefined;
    const head = beatOn(note.smBeat, note.time);
    return { head, tail: note.type === "ln" || note.type === "roll" ? beatOn(note.smEndBeat, note.release) : head };
}
function touchesWarp(from, to) {
    const warps = smClock.warps;
    const i = lastIndex(warps.length, (k) => warps[k].start <= to + BEAT_EPS);
    return i >= 0 && warps[i].end > from + BEAT_EPS;
}
// isRangeOccupied, but notes on different rows of a warp do not collide
function isSpotOccupied(notes, lane, startMs, endMs, ignored, beats) {
    if (!smClock || smClock.warps.length === 0) return isRangeOccupied(notes, lane, startMs, endMs, ignored);
    const span = beats || noteBeats(null, { type: "ln", time: startMs, release: endMs });
    const free = new Set(ignored || []);
    const rowOf = (b) => Math.round(b * ROWS);
    for (const n of notes || []) {
        if (n.lane !== lane) continue;
        const o = noteBeats(null, n);
        const apart = rowOf(o.tail) < rowOf(span.head) || rowOf(span.tail) < rowOf(o.head);
        if (apart && (touchesWarp(o.head, o.tail) || touchesWarp(span.head, span.tail))) free.add(n.id);
    }
    return isRangeOccupied(notes, lane, startMs, endMs, free);
}
function addNoteAtBeat(chart, lane, beat, endBeat) {
    if (!smClock || !Number.isFinite(beat) || beat < 0 || lane < 0 || lane >= chart.keyCount) return chart;
    const tail = Math.max(beat, Number.isFinite(endBeat) ? endBeat : beat);
    const time = Math.round(beatToMs(chart, beat)), release = Math.round(beatToMs(chart, tail));
    if (time < 0 || isRangeLocked(chart.sections, time, release)) return chart;
    if (isSpotOccupied(chart.notes, lane, time, release, null, { head: beat, tail })) return chart;
    const id = nextNoteId(chart.notes);
    const note = Math.round(tail * ROWS) > Math.round(beat * ROWS)
        ? { id, type: "ln", lane, time, release, smBeat: beat, smEndBeat: tail }
        : { id, type: "rice", lane, time, smBeat: beat };
    const notes = [...chart.notes, note].sort((a, b) => a.time - b.time || a.lane - b.lane);
    return Object.assign({}, chart, { notes });
}
function addNote(chart, lane, startMs, endMs) {
    const end = endMs === undefined ? startMs : endMs;
    if (lane < 0 || lane >= chart.keyCount || startMs < 0) return chart;
    if (isRangeLocked(chart.sections, startMs, end)) return chart;
    if (isSpotOccupied(chart.notes, lane, startMs, end)) return chart;
    const id = nextNoteId(chart.notes);
    const note = end - startMs < EPS
        ? { id, type: "rice", lane, time: startMs }
        : { id, type: "ln", lane, time: startMs, release: end };
    const notes = [...chart.notes, note].sort((a, b) => a.time - b.time || a.lane - b.lane);
    return Object.assign({}, chart, { notes });
}
function removeNotes(chart, ids) {
    const set = toIdSet(ids);
    if (set.size === 0) return chart;
    const notes = chart.notes.filter((n) => !set.has(n.id) || isNoteLocked(chart.sections, n));
    return notes.length === chart.notes.length ? chart : Object.assign({}, chart, { notes });
}
function moveNotes(chart, ids, deltaLane, deltaTime) {
    const set = toIdSet(ids);
    const movable = new Set();
    for (const n of chart.notes) {
        if (set.has(n.id) && !isNoteLocked(chart.sections, n)) movable.add(n.id);
    }
    if (movable.size === 0) return chart;
    for (const n of chart.notes) {
        if (!movable.has(n.id)) continue;
        const nl = n.lane + deltaLane;
        const nt = n.time + deltaTime;
        const ne = noteEnd(n) + deltaTime;
        if (nl < 0 || nl >= chart.keyCount || nt < 0) return chart;
        if (isRangeLocked(chart.sections, nt, ne)) return chart;
        if (isSpotOccupied(chart.notes, nl, nt, ne, movable, deltaTime === 0 ? noteBeats(chart, n) : undefined)) return chart;
    }
    const notes = chart.notes.map((n) => {
        if (!movable.has(n.id)) return n;
        const base = Object.assign({}, n, { lane: n.lane + deltaLane, time: n.time + deltaTime });
        if (base.type === "ln" || base.type === "roll") base.release = n.release + deltaTime;
        return base;
    }).sort((a, b) => a.time - b.time || a.lane - b.lane);
    return Object.assign({}, chart, { notes });
}
function mirrorNotes(chart, ids) {
    const set = toIdSet(ids);
    const movable = new Set();
    for (const n of chart.notes) {
        if (set.has(n.id) && !isNoteLocked(chart.sections, n)) movable.add(n.id);
    }
    if (movable.size === 0) return chart;
    for (const n of chart.notes) {
        if (!movable.has(n.id)) continue;
        const nl = chart.keyCount - 1 - n.lane;
        if (isSpotOccupied(chart.notes, nl, n.time, noteEnd(n), movable, noteBeats(chart, n))) return chart;
    }
    const notes = chart.notes.map((n) =>
        movable.has(n.id) ? Object.assign({}, n, { lane: chart.keyCount - 1 - n.lane }) : n
    ).sort((a, b) => a.time - b.time || a.lane - b.lane);
    return Object.assign({}, chart, { notes });
}
function resizeNote(chart, id, releaseTime) {
    const idx = chart.notes.findIndex((n) => n.id === id);
    if (idx === -1) return chart;
    const note = chart.notes[idx];
    // Mines and lifts have no length, and a roll stays a roll
    if (note.type === "mine" || note.type === "lift") return chart;
    if (isNoteLocked(chart.sections, note)) return chart;
    const base = { id: note.id, lane: note.lane, time: note.time };
    for (const key of ["hitSound", "sound", "smBeat"]) {
        if (note[key] !== undefined) base[key] = note[key];
    }
    let updated;
    if (releaseTime - note.time < EPS) {
        if (note.type === "rice") return chart;
        updated = Object.assign(base, { type: "rice" });
    } else {
        if (isRangeLocked(chart.sections, note.time, releaseTime)) return chart;
        const beats = smClock ? { head: noteBeats(chart, note).head, tail: beatOn(undefined, releaseTime) } : undefined;
        if (isSpotOccupied(chart.notes, note.lane, note.time, releaseTime, [id], beats)) return chart;
        updated = Object.assign(base, { type: note.type === "roll" ? "roll" : "ln", release: releaseTime });
    }
    const notes = [...chart.notes];
    notes[idx] = updated;
    return Object.assign({}, chart, { notes });
}
function timingPointAt(points, t) {
    if (!Array.isArray(points) || points.length === 0) return undefined;
    let lo = 0, hi = points.length - 1, res = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (points[mid].time <= t) { res = mid; lo = mid + 1; }
        else hi = mid - 1;
    }
    return points[res];
}
function snapStep(bpm, divisor) {
    return 60000 / bpm / divisor;
}
// Snap grid of a StepMania chart: the same maths as Hiro's own (core/timing.ts)
function gridPoints(chart) {
    const own = chart.timingPoints || [];
    if (!smClock) return own;
    const red = smClock.timingPoints;
    const same = own.length === red.length && own.every((tp, i) =>
        Math.abs(tp.time - red[i].time) <= 0.5 && Math.abs(tp.bpm - red[i].bpm) <= 1e-3);
    return same ? smClock.grid : own;
}
function hasGridBeats(points) {
    return Array.isArray(points) && points.length > 0 && points[0].beat !== undefined;
}
function wholeBeatBefore(beat) {
    return Math.floor(Math.round(beat * ROWS) / ROWS + 1e-6);
}
function lineOnRow(beat, divisor, origin) {
    const row = Math.round(beat * ROWS) / ROWS;
    const next = Math.ceil((Math.min(beat, row) - 1e-4 - origin) * divisor);
    return { next, onRow: next <= (Math.max(beat, row) + 1e-4 - origin) * divisor };
}
function gridSpanAt(points, index, divisor) {
    const point = points[Math.max(0, index)];
    const origin = wholeBeatBefore(point.beat);
    const { next, onRow } = lineOnRow(point.beat, divisor, origin);
    const step = snapStep(point.bpm, divisor);
    const span = { time: point.time, step, offset: (point.beat - origin) * divisor, onStart: false, first: Infinity, last: -Infinity };
    const usable = step >= 0.01 && Number.isFinite(step);
    if (index < 0) {
        if (usable) { span.first = -Infinity; span.last = next - 1; }
        return span;
    }
    if (onRow && !point.noRow) span.onStart = true;
    else if (point.warpBeat !== undefined) span.onStart = lineOnRow(point.warpBeat, divisor, wholeBeatBefore(point.warpBeat)).onRow;
    if (point.paused || !usable) return span;
    span.first = onRow ? next + 1 : next;
    const after = points[index + 1];
    span.last = after === undefined
        ? Infinity
        : lineOnRow(point.beat + (after.time - point.time) / (step * divisor), divisor, origin).next - 1;
    return span;
}
function gridSpanIndexAt(points, t) {
    return lastIndex(points.length, (k) => points[k].time <= t);
}
function gridLineBefore(points, t, divisor) {
    for (let i = gridSpanIndexAt(points, t); i >= -1; i--) {
        const span = gridSpanAt(points, i, divisor);
        const n = Math.min(span.last, Math.floor((t - span.time) / span.step + span.offset + 1e-6));
        if (n >= span.first) return span.time + (n - span.offset) * span.step;
        if (span.onStart && span.time <= t) return span.time;
    }
    return undefined;
}
function gridLineAfter(points, t, divisor) {
    for (let i = gridSpanIndexAt(points, t); i < points.length; i++) {
        const span = gridSpanAt(points, i, divisor);
        if (span.onStart && span.time > t) return span.time;
        const n = Math.max(span.first, Math.floor((t - span.time) / span.step + span.offset + 1e-6) + 1);
        if (n <= span.last) return span.time + (n - span.offset) * span.step;
    }
    return undefined;
}
function snapToGridBeat(points, t, divisor) {
    if (!(divisor > 0) || !Number.isFinite(t)) return t;
    const before = gridLineBefore(points, t, divisor);
    const after = gridLineAfter(points, t, divisor);
    if (before === undefined) return after === undefined ? t : after;
    if (after === undefined) return before;
    return after - t <= t - before ? after : before;
}
function stepGridBeat(points, t, divisor, direction) {
    const tol = Math.min(1, snapStep(timingPointAt(points, t).bpm, divisor) * 0.25);
    if (!(tol > 0) || !Number.isFinite(t)) return t + direction * 100;
    const line = direction === 1
        ? gridLineAfter(points, t + tol, divisor)
        : gridLineBefore(points, t - tol, divisor);
    return line === undefined ? t + direction * 100 : line;
}
function snapTime(points, t, divisor) {
    if (hasGridBeats(points)) return snapToGridBeat(points, t, divisor);
    const tp = timingPointAt(points, t);
    if (!tp) return t;
    const step = snapStep(tp.bpm, divisor);
    if (!(step > 0) || !Number.isFinite(step)) return t;
    const n = Math.round((t - tp.time) / step);
    let snapped = tp.time + n * step;
    const idx = points.indexOf(tp);
    const next = points[idx + 1];
    if (next) {
        if (snapped > next.time) {
            const lastBefore = tp.time + Math.floor((next.time - tp.time) / step) * step;
            snapped = Math.max(tp.time, lastBefore >= next.time - 1e-6 ? lastBefore - step : lastBefore);
        }
        if (Math.abs(next.time - t) < Math.abs(snapped - t)) return next.time;
    }
    return snapped;
}
function stepSnap(points, t, divisor, direction) {
    if (!Array.isArray(points) || points.length === 0) return t + direction * 100;
    if (hasGridBeats(points)) return stepGridBeat(points, t, divisor, direction);
    const owner = timingPointAt(points, t + direction);
    if (!owner) return t;
    const idx = points.indexOf(owner);
    const next = points[idx + 1];
    const step = snapStep(owner.bpm, divisor);
    if (!(step > 0) || !Number.isFinite(step)) return t + direction * 100;
    const tol = Math.min(1, step * 0.25);
    if (direction === 1) {
        const cand = owner.time + (Math.floor((t - owner.time + tol) / step) + 1) * step;
        if (next && cand >= next.time - tol) return next.time;
        return cand;
    }
    const cand = owner.time + (Math.ceil((t - owner.time - tol) / step) - 1) * step;
    if (idx > 0 && cand < owner.time - 1e-6) return stepSnap(points, owner.time, divisor, -1);
    return cand;
}
function beatGrid(points, startMs, endMs, divisor) {
    if (!Array.isArray(points) || points.length === 0 || !Number.isFinite(divisor) || divisor <= 0 || endMs < startMs) return [];
    const out = [];
    let t = snapTime(points, startMs, divisor);
    if (t < startMs - EPS) t = stepSnap(points, t, divisor, 1);
    while (t <= endMs + EPS && out.length < MAX_BEAT_GRID) {
        out.push(Math.round(t * 1000) / 1000);
        const next = stepSnap(points, t, divisor, 1);
        if (!Number.isFinite(next) || next <= t + 1e-4) break;
        t = next;
    }
    return out;
}
function addTimingPoint(chart, time, bpm, meter) {
    if (!Number.isFinite(time) || !Number.isFinite(bpm) || bpm <= 0) return chart;
    const timingPoints = [...chart.timingPoints, {
        time: Math.round(time * 1000) / 1000,
        bpm: Math.round(bpm * 1000) / 1000,
        meter: Math.min(16, Math.max(1, Math.round(meter === undefined ? 4 : meter))),
    }].sort((a, b) => a.time - b.time);
    return Object.assign({}, chart, { timingPoints });
}
function roundSv(multiplier) {
    if (!Number.isFinite(multiplier) || multiplier === 0) return 0;
    const abs = Math.abs(multiplier);
    if (abs >= 1e12) return multiplier;
    if (abs < 1e-3) return Number(multiplier.toPrecision(6));
    return Math.round(multiplier * 1000) / 1000;
}
function clampSv(multiplier) {
    if (!Number.isFinite(multiplier)) return 1;
    return roundSv(Math.min(1e150, Math.max(-1e150, multiplier)));
}
function dominantBpm(points, songEndMs) {
    if (!Array.isArray(points) || points.length === 0) return 120;
    if (points.length === 1) return points[0].bpm > 0 ? points[0].bpm : 120;
    const durs = new Map();
    for (let i = 0; i < points.length; i++) {
        const tp = points[i];
        const nextTime = i + 1 < points.length ? points[i + 1].time : Math.max(songEndMs, tp.time);
        const span = Math.max(0, nextTime - tp.time);
        const key = Math.round(tp.bpm * 1000) / 1000;
        durs.set(key, (durs.get(key) || 0) + span);
    }
    let bestBpm = points[0].bpm, bestDur = -1;
    for (const [bpm, dur] of durs) {
        if (dur > bestDur) { bestDur = dur; bestBpm = bpm; }
    }
    return bestBpm > 0 ? bestBpm : 120;
}
function activeSvAt(timingPoints, svPoints, time) {
    let lastRed = -Infinity;
    for (const tp of timingPoints || []) {
        if (tp.time <= time + EPS) lastRed = tp.time; else break;
    }
    let mult = 1, lastSv = -Infinity;
    for (const sv of svPoints || []) {
        if (sv.time <= time + EPS) { mult = sv.multiplier; lastSv = sv.time; } else break;
    }
    return lastSv >= lastRed - EPS ? mult : 1;
}
function buildSvTrack(timingPoints, svPoints, songEndMs) {
    const events = [];
    for (const tp of timingPoints || []) if (tp.bpm > 0) events.push({ time: tp.time, kind: "red", bpm: tp.bpm });
    for (const sv of svPoints || []) if (sv.multiplier > 0) events.push({ time: sv.time, kind: "green", multiplier: sv.multiplier });
    if (events.length === 0) return { initialSpeed: 1, segments: [{ startTime: 0, startPos: 0, speed: 1 }] };
    events.sort((a, b) => a.time - b.time || (a.kind === b.kind ? 0 : a.kind === "red" ? -1 : 1));
    const baseBpm = dominantBpm(timingPoints, songEndMs);
    const initialBpm = timingPoints[0] && timingPoints[0].bpm > 0 ? timingPoints[0].bpm : baseBpm;
    const initialSpeed = Math.max(0.001, initialBpm / baseBpm);
    const segments = [];
    let curBpm = initialBpm, curMult = 1, prevTime = events[0].time, prevSpeed = initialSpeed, pos = 0, i = 0;
    while (i < events.length) {
        const t = events[i].time;
        pos += (t - prevTime) * prevSpeed;
        while (i < events.length && Math.abs(events[i].time - t) < 1e-6) {
            const ev = events[i++];
            if (ev.kind === "red") { curBpm = ev.bpm; curMult = 1; }
            else curMult = ev.multiplier;
        }
        const speed = Math.max(0.001, (curBpm / baseBpm) * curMult);
        segments.push({ startTime: t, startPos: pos, speed });
        prevTime = t; prevSpeed = speed;
    }
    return { initialSpeed, segments };
}
function svTimeToPos(track, time) {
    const segs = track.segments;
    if (!segs || segs.length === 0) return time;
    if (time < segs[0].startTime) return segs[0].startPos + (time - segs[0].startTime) * track.initialSpeed;
    let lo = 0, hi = segs.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid].startTime <= time) lo = mid; else hi = mid - 1; }
    return segs[lo].startPos + (time - segs[lo].startTime) * segs[lo].speed;
}
function svPosToTime(track, pos) {
    const segs = track.segments;
    if (!segs || segs.length === 0) return pos;
    if (pos < segs[0].startPos) return segs[0].startTime + (pos - segs[0].startPos) / track.initialSpeed;
    let lo = 0, hi = segs.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid].startPos <= pos) lo = mid; else hi = mid - 1; }
    return segs[lo].startTime + (pos - segs[lo].startPos) / segs[lo].speed;
}
function addSvPoint(chart, time, multiplier) {
    if (!Number.isFinite(time)) return chart;
    const t = Math.round(time * 1000) / 1000;
    const mult = multiplier !== undefined ? multiplier : activeSvAt(chart.timingPoints, chart.svPoints, t);
    const svPoints = [...chart.svPoints.filter((s) => Math.abs(s.time - t) >= SAME_TIME_EPS), { time: t, multiplier: clampSv(mult) }].sort((a, b) => a.time - b.time);
    return Object.assign({}, chart, { svPoints });
}
function setSvRange(chart, points, replaceStartMs, replaceEndMs) {
    const incoming = [];
    for (const p of points || []) {
        if (!Number.isFinite(p.time) || !Number.isFinite(p.multiplier)) continue;
        incoming.push({ time: Math.round(p.time * 1000) / 1000, multiplier: clampSv(p.multiplier), ...(p.sound ? { sound: Object.assign({}, p.sound) } : {}) });
    }
    let kept;
    if (replaceStartMs !== undefined && replaceEndMs !== undefined && Number.isFinite(replaceStartMs) && Number.isFinite(replaceEndMs)) {
        const lo = Math.min(replaceStartMs, replaceEndMs) - SAME_TIME_EPS;
        const hi = Math.max(replaceStartMs, replaceEndMs) + SAME_TIME_EPS;
        kept = chart.svPoints.filter((sv) => sv.time < lo || sv.time > hi);
    } else {
        kept = chart.svPoints.filter((sv) => !incoming.some((inc) => Math.abs(inc.time - sv.time) < SAME_TIME_EPS));
    }
    const svPoints = [...kept, ...incoming].sort((a, b) => a.time - b.time);
    return Object.assign({}, chart, { svPoints });
}
function addBookmark(chart, time) {
    if (!Number.isFinite(time) || time < 0) return chart;
    const rounded = Math.round(time);
    const prev = chart.bookmarks || [];
    if (prev.includes(rounded)) return chart;
    return Object.assign({}, chart, { bookmarks: [...prev, rounded].sort((a, b) => a - b) });
}
function addBreak(chart, start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return chart;
    const s = Math.round(start), e = Math.round(end);
    if ((chart.breaks || []).some((b) => s < b.end && e > b.start)) return chart;
    const breaks = [...(chart.breaks || []), { start: s, end: e }].sort((a, b) => a.start - b.start);
    return Object.assign({}, chart, { breaks });
}
function sampleWaveformSlice(data, startMs, endMs) {
    if (!data || !data.peaks || data.peaks.length === 0 || !(data.bucketMs > 0)) {
        return { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
    }
    const t0 = Math.min(startMs, endMs);
    const t1 = Math.max(startMs, endMs);
    if (t1 < 0 || t0 > data.durationMs) {
        return { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
    }
    const count = data.peaks.length;
    const i0 = Math.max(0, Math.floor(t0 / data.bucketMs));
    const i1 = Math.min(count - 1, Math.floor(t1 / data.bucketMs));
    if (i1 < i0) return { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
    const span = i1 - i0 + 1;
    const stride = span > 32 ? Math.floor(span / 32) : 1;
    let maxPeak = 0, maxRms = 0, maxLow = 0, maxMid = 0, maxHigh = 0;
    const { peaks, rms, low, mid, high } = data;
    for (let i = i0; i <= i1; i += stride) {
        if (peaks[i] > maxPeak) maxPeak = peaks[i];
        if (rms && rms[i] > maxRms) maxRms = rms[i];
        if (low && low[i] > maxLow) maxLow = low[i];
        if (mid && mid[i] > maxMid) maxMid = mid[i];
        if (high && high[i] > maxHigh) maxHigh = high[i];
    }
    return {
        peak: maxPeak / 255,
        rms: maxRms / 255,
        low: maxLow / 255,
        mid: maxMid / 255,
        high: maxHigh / 255,
    };
}
function sampleWaveformAt(waveform, timeMs, windowMs) {
    if (!waveform || !Number.isFinite(timeMs)) {
        return { peak: 0, rms: 0, low: 0, mid: 0, high: 0 };
    }
    const half = Math.max(1, (Number.isFinite(windowMs) ? windowMs : 24) / 2);
    const offset = Number.isFinite(waveform.audioOffsetMs) ? waveform.audioOffsetMs : 0;
    return sampleWaveformSlice(waveform, timeMs + offset - half, timeMs + offset + half);
}
function spectralPositionFromBands(low, mid, high) {
    const wLow = Math.max(0, low);
    const wMid = Math.max(0, mid) * 1.35;
    const wHigh = Math.max(0, high) * 1.9;
    const total = wLow + wMid + wHigh;
    if (total <= 1e-4) return 0.5;
    return Math.min(1, Math.max(0, (0.5 * wMid + wHigh) / total));
}
function spectralPositionAt(waveform, timeMs, windowMs) {
    if (!waveform || !waveform.low || !waveform.mid || !waveform.high) return 0.5;
    const s = sampleWaveformAt(waveform, timeMs, windowMs === undefined ? 30 : windowMs);
    return spectralPositionFromBands(s.low, s.mid, s.high);
}
const HIRO_HELPERS = {
    noteEnd, nextNoteId, selectedNotes, notesInRange, notesByLane, groupByTime, isRangeOccupied,
    addNote, removeNotes, moveNotes, mirrorNotes, resizeNote,
    gridPoints, timingPointAt, snapStep, snapTime, stepSnap, beatGrid, addTimingPoint,
    beatToMs, msToBeat, noteBeats, addNoteAtBeat,
    dominantBpm, activeSvAt, roundSv, clampSv, buildSvTrack, svTimeToPos, svPosToTime, addSvPoint, setSvRange,
    addBookmark, addBreak, isNoteLocked, isRangeLocked, isTimeLocked, filterUnlockedNotes,
    sampleWaveformAt, spectralPositionFromBands, spectralPositionAt,
};
`;

// Runs before any plugin code: removes network access, script loading, nested
// workers and storage from the worker. The real barrier is the app CSP (which
// blob: workers inherit); this is defense in depth.
const WORKER_LOCKDOWN_SOURCE = `
(function () {
    "use strict";
    const blocked = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "indexedDB"];
    for (const name of blocked) {
        let proto = self;
        while (proto) {
            if (Object.prototype.hasOwnProperty.call(proto, name)) {
                try { delete proto[name]; } catch (_) {}
            }
            proto = Object.getPrototypeOf(proto);
        }
        try {
            Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false });
        } catch (_) {}
    }
})();
`;

const WORKER_BOOTSTRAP = `
// Only Hiro's bootstrap may answer the editor: plugin code (which runs later,
// when the factory is called) cannot post its own messages, so every reply
// goes through the JSON size check on the main thread
const __hiroPost = self.postMessage.bind(self);
try {
    Object.defineProperty(self, "postMessage", { value: undefined, writable: false, configurable: false });
} catch (_) {}

function loadPluginModule() {
    const module = { exports: {} };
    const exports = module.exports;
    __hiroPluginFactory(module, exports);
    const exported = module.exports && module.exports.default ? module.exports.default : module.exports;
    if (!exported || typeof exported !== "object") {
        throw new Error("Plugin must export an object (module.exports = { ... }).");
    }
    return exported;
}

// ctx.difficulty: asks the editor and waits for its answer
const __hiroCalls = new Map();
let __hiroCallSeq = 0;
function hiroCall(method, options) {
    return new Promise((resolve, reject) => {
        const id = ++__hiroCallSeq;
        const optionsJson = JSON.stringify(options === undefined ? null : options);
        __hiroCalls.set(id, { resolve, reject });
        __hiroPost({ call: { id, method, optionsJson } });
    });
}
const HIRO_DIFFICULTY = {
    rating: (options) => hiroCall("difficulty.rating", options),
    overTime: (options) => hiroCall("difficulty.overTime", options),
};

self.onmessage = async (event) => {
    const msg = event.data;
    if (msg.op === "callResult") {
        const pending = __hiroCalls.get(msg.id);
        if (!pending) return;
        __hiroCalls.delete(msg.id);
        if (msg.ok) pending.resolve(msg.value);
        else pending.reject(new Error(msg.error));
        return;
    }
    try {
        const plugin = loadPluginModule();
        if (msg.op === "inspect") {
            if (typeof plugin.run !== "function") {
                throw new Error("Plugin must define a run(ctx, params) function.");
            }
            __hiroPost({
                ok: true,
                meta: {
                    id: plugin.id,
                    name: plugin.name,
                    version: plugin.version,
                    author: plugin.author,
                    description: plugin.description,
                    category: plugin.category,
                    kind: plugin.kind,
                    requiresSelection: plugin.requiresSelection,
                    respectLockedSections: plugin.respectLockedSections,
                    params: plugin.params,
                    requiresWaveform: plugin.requiresWaveform,
                },
            });
            return;
        }
        if (msg.op === "run") {
            if (typeof plugin.run !== "function") {
                throw new Error("Plugin does not export a run(ctx, params) function.");
            }
            setSmClock(msg.smClock);
            const ctx = Object.assign({}, msg.ctx, { helpers: HIRO_HELPERS, difficulty: HIRO_DIFFICULTY });
            const result = await plugin.run(ctx, msg.params);
            // Sent as text: the editor measures it before parsing anything
            __hiroPost({ ok: true, resultJson: JSON.stringify(result === undefined ? null : result) });
        }
    } catch (err) {
        __hiroPost({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
        });
    }
};
`;

// The plugin code is part of the worker script itself (no eval / new
// Function), so the app CSP never needs 'unsafe-eval'. Plugin code stays
// sloppy-mode like before; Hiro's helpers keep running in strict mode. A
// syntax error in the plugin now surfaces through worker.onerror.
export function buildPluginWorkerSource(code: string): string {
    const normalized = String(code).replace(
        /^\s*export\s+default\s+/m,
        "module.exports = ",
    );
    return `${WORKER_LOCKDOWN_SOURCE}
function __hiroPluginFactory(module, exports) {
${normalized}
}
(function () {
"use strict";
${WORKER_HELPERS_SOURCE}
${WORKER_BOOTSTRAP}
})();
`;
}

// JSON text size a plugin run may return (chars ≈ bytes for this data)
const MAX_PLUGIN_RESULT_CHARS = 64_000_000;

// Answers the API calls a plugin makes while it runs
type PluginCallHandler = (method: unknown, options: unknown) => Promise<unknown>;

function runWorkerRequest<T>(
    code: string,
    payload: unknown,
    timeoutMs: number,
    onCall?: PluginCallHandler,
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const blob = new Blob([buildPluginWorkerSource(code)], {
            type: "application/javascript",
        });
        const url = URL.createObjectURL(blob);
        let worker: Worker;
        try {
            worker = new Worker(url);
        } catch (e) {
            URL.revokeObjectURL(url);
            reject(
                new Error(
                    `Could not start plugin sandbox worker: ${e instanceof Error ? e.message : String(e)}`,
                ),
            );
            return;
        }
        URL.revokeObjectURL(url);

        let settled = false;
        // The limit is for the plugin's own time: it stops counting while
        // Hiro works on one of its calls
        let timer = 0;
        let timerStartedAt = 0;
        let timeLeftMs = timeoutMs;
        let callCount = 0;
        let callsInFlight = 0;

        const startTimer = () => {
            timerStartedAt = performance.now();
            timer = window.setTimeout(() => {
                if (settled) return;
                settled = true;
                worker.terminate();
                reject(
                    new Error(
                        `Plugin timed out after ${(timeoutMs / 1000).toFixed(1)}s and was stopped.`,
                    ),
                );
            }, timeLeftMs);
        };
        const pauseTimer = () => {
            window.clearTimeout(timer);
            timeLeftMs = Math.max(
                0,
                timeLeftMs - (performance.now() - timerStartedAt),
            );
        };
        startTimer();

        const cleanup = () => {
            window.clearTimeout(timer);
            worker.terminate();
        };

        const answerCall = async (call: Record<string, unknown>) => {
            const { id, method, optionsJson } = call;
            if (callsInFlight++ === 0) pauseTimer();
            let reply: Record<string, unknown>;
            try {
                if (!onCall) throw new Error("Not available here.");
                if (++callCount > MAX_PLUGIN_CALLS) {
                    throw new Error(
                        `A plugin can make up to ${MAX_PLUGIN_CALLS} calls per run.`,
                    );
                }
                const options: unknown =
                    typeof optionsJson === "string" && optionsJson.length < 10_000
                        ? JSON.parse(optionsJson)
                        : null;
                reply = { ok: true, value: await onCall(method, options) };
            } catch (err) {
                reply = {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                };
            }
            callsInFlight--;
            if (settled) return;
            if (callsInFlight === 0) startTimer();
            worker.postMessage({ op: "callResult", id, ...reply });
        };

        worker.onmessage = (e: MessageEvent) => {
            if (settled) return;
            const call = (e.data as { call?: unknown } | null)?.call;
            if (call && typeof call === "object") {
                void answerCall(call as Record<string, unknown>);
                return;
            }
            settled = true;
            cleanup();
            const data = e.data as {
                ok?: boolean;
                error?: string;
                resultJson?: unknown;
            } & T;
            if (!data || !data.ok) {
                reject(
                    new Error(
                        typeof data?.error === "string"
                            ? data.error.slice(0, 2000)
                            : "Plugin execution failed.",
                    ),
                );
                return;
            }
            if (data.resultJson !== undefined) {
                // Run results arrive as JSON text: refuse oversized output
                // before parsing it on the main thread
                if (typeof data.resultJson !== "string") {
                    reject(new Error("Plugin returned an invalid result."));
                    return;
                }
                if (data.resultJson.length > MAX_PLUGIN_RESULT_CHARS) {
                    reject(
                        new Error(
                            `Plugin output is too large (${Math.round(data.resultJson.length / 1_000_000)} MB, limit ${MAX_PLUGIN_RESULT_CHARS / 1_000_000} MB).`,
                        ),
                    );
                    return;
                }
                try {
                    const result: unknown = JSON.parse(data.resultJson);
                    resolve({ ...data, result } as T);
                } catch {
                    reject(new Error("Plugin returned a result that is not valid data."));
                }
                return;
            }
            resolve(data);
        };

        worker.onerror = (e) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(e.message || "Plugin crashed inside sandbox."));
        };

        worker.postMessage(payload);
    });
}

function sanitizeVisibleWhen(
    raw: unknown,
): PluginParamDef["visibleWhen"] | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const c = raw as Record<string, unknown>;
    if (typeof c.key !== "string" || !c.key.trim()) return undefined;
    return {
        key: c.key.trim(),
        ...(c.equals !== undefined ? { equals: c.equals } : {}),
        ...(c.notEquals !== undefined ? { notEquals: c.notEquals } : {}),
        ...(Array.isArray(c.in) ? { in: c.in } : {}),
    };
}

function sanitizeParamDefs(raw: unknown): PluginParamDef[] {
    if (!Array.isArray(raw)) return [];
    const out: PluginParamDef[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const p = item as Record<string, unknown>;
        if (typeof p.key !== "string" || !p.key.trim()) continue;
        const visibleWhen = sanitizeVisibleWhen(p.visibleWhen);
        const key = p.key.trim();
        const label =
            typeof p.label === "string" && p.label.trim()
                ? p.label.trim()
                : key;
        const description =
            typeof p.description === "string" ? p.description : undefined;

        if (p.type === "number") {
            out.push({
                key,
                label,
                type: "number",
                default:
                    typeof p.default === "number" && Number.isFinite(p.default)
                        ? p.default
                        : 0,
                ...(typeof p.min === "number" ? { min: p.min } : {}),
                ...(typeof p.max === "number" ? { max: p.max } : {}),
                ...(typeof p.step === "number" ? { step: p.step } : {}),
                ...(typeof p.unit === "string" ? { unit: p.unit } : {}),
                ...(description ? { description } : {}),
                ...(visibleWhen ? { visibleWhen } : {}),
            });
        } else if (p.type === "boolean") {
            out.push({
                key,
                label,
                type: "boolean",
                default: Boolean(p.default),
                ...(description ? { description } : {}),
                ...(visibleWhen ? { visibleWhen } : {}),
            });
        } else if (p.type === "select" && Array.isArray(p.options)) {
            const options = p.options
                .filter(
                    (o): o is { value: string; label: string } =>
                        Boolean(o) &&
                        typeof o === "object" &&
                        typeof (o as { value?: unknown }).value === "string" &&
                        typeof (o as { label?: unknown }).label === "string",
                )
                .map((o) => ({ value: o.value, label: o.label }));
            if (options.length > 0) {
                const def =
                    typeof p.default === "string" &&
                    options.some((o) => o.value === p.default)
                        ? p.default
                        : options[0].value;
                out.push({
                    key,
                    label,
                    type: "select",
                    default: def,
                    options,
                    ...(description ? { description } : {}),
                    ...(visibleWhen ? { visibleWhen } : {}),
                });
            }
        } else if (p.type === "text") {
            out.push({
                key,
                label,
                type: "text",
                default: typeof p.default === "string" ? p.default : "",
                ...(typeof p.placeholder === "string"
                    ? { placeholder: p.placeholder }
                    : {}),
                ...(description ? { description } : {}),
                ...(visibleWhen ? { visibleWhen } : {}),
            });
        } else if (p.type === "snap") {
            out.push({
                key,
                label,
                type: "snap",
                default:
                    typeof p.default === "number" && p.default > 0
                        ? p.default
                        : 4,
                ...(description ? { description } : {}),
                ...(visibleWhen ? { visibleWhen } : {}),
            });
        } else if (p.type === "lane") {
            out.push({
                key,
                label,
                type: "lane",
                default:
                    typeof p.default === "number" && p.default >= 1
                        ? Math.round(p.default)
                        : 1,
                ...(description ? { description } : {}),
                ...(visibleWhen ? { visibleWhen } : {}),
            });
        }
    }
    return out;
}

const VALID_KINDS = new Set<PluginKind>([
    "transform",
    "new-difficulty",
    "analysis",
    "showcase",
]);
const VALID_CATEGORIES = new Set<PluginCategory>([
    "conversion",
    "timing",
    "patterns",
    "analysis",
    "custom",
]);

export async function inspectUserPlugin(
    fileName: string,
    code: string,
): Promise<PluginMeta> {
    const res = await runWorkerRequest<{ meta: Record<string, unknown> }>(
        code,
        { op: "inspect" },
        INSPECT_TIMEOUT_MS,
    );
    const raw = res.meta;
    const stem = fileName.replace(/\.js$/i, "");
    const id =
        typeof raw.id === "string" && raw.id.trim()
            ? raw.id.trim()
            : `user.${stem}`;
    const name =
        typeof raw.name === "string" && raw.name.trim()
            ? raw.name.trim()
            : stem;
    const kind: PluginKind = VALID_KINDS.has(raw.kind as PluginKind)
        ? (raw.kind as PluginKind)
        : "analysis";
    const category: PluginCategory = VALID_CATEGORIES.has(
        raw.category as PluginCategory,
    )
        ? (raw.category as PluginCategory)
        : "custom";

    return {
        id,
        name,
        version:
            typeof raw.version === "string" && raw.version.trim()
                ? raw.version.trim()
                : "1.0.0",
        author:
            typeof raw.author === "string" && raw.author.trim()
                ? raw.author.trim()
                : "User",
        description:
            typeof raw.description === "string" ? raw.description.trim() : "",
        category,
        kind,
        source: "user",
        fileName,
        requiresSelection: Boolean(raw.requiresSelection),
        requiresWaveform: Boolean(raw.requiresWaveform),
        respectLockedSections: raw.respectLockedSections !== false,
        params: sanitizeParamDefs(raw.params),
    };
}

// `cancelKey`: as in runBuiltinPlugin (the plugin never sees it)
export async function executeUserPlugin(
    code: string,
    meta: PluginMeta,
    input: PluginRunInput,
    rawParams: Record<string, unknown>,
    cancelKey?: string,
): Promise<PluginResult> {
    if (meta.requiresSelection && input.selectedIds.length === 0) {
        return {
            type: "error",
            message: "Select at least one note before running this plugin.",
        };
    }
    if (meta.requiresWaveform && !input.waveform) {
        return {
            type: "error",
            message:
                "Open a chart with loaded audio before running this plugin.",
        };
    }

    const params = sanitizeParamValues(
        meta.params,
        rawParams,
        input.chart.keyCount,
    );
    try {
        const difficulty = createPluginDifficultyApi(
            input.chart,
            input.playbackRate,
            cancelKey,
        );
        const res = await runWorkerRequest<{ result: unknown }>(
            code,
            {
                op: "run",
                ctx: input,
                params,
                smClock: pluginClockData(input.chart),
            },
            RUN_TIMEOUT_MS,
            (method, options) =>
                callPluginDifficultyApi(difficulty, method, options),
        );
        return validatePluginResult(meta, input.chart, res.result);
    } catch (e) {
        return {
            type: "error",
            message: e instanceof Error ? e.message : String(e),
        };
    }
}
