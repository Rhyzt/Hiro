import type {
    Chart,
    Note,
    SmBeatValue,
    SmComboSegment,
    SmSpeedSegment,
    SmTimeSignature,
    SmTimingData,
    TimingPoint,
} from "./model";
import { SM_ROWS_PER_BEAT } from "./snaps";
import {
    buildSvTrack,
    buildSvTrackFromSpeedSegments,
    dominantBpm,
    type SvScrollTrack,
} from "./svEdit";

export const SM_BEAT_EPS = 1e-6;
// How far from a row (in rows) a beat rounded to 4 decimals can be
const ROW_ROUNDING_TOLERANCE = 0.01;
const SPEED_RAMP_STEP_MS = 25;
const MAX_RAMP_STEPS = 32;

export interface SmKnotState {
    beat: number;
    arriveSec: number; // before #DELAYS at this beat
    noteSec: number; // after #DELAYS, before #STOPS (when notes on this beat hit)
    departSec: number; // after #STOPS (when beat resumes advancing)
    bpmAfter: number;
    warpedAfter: boolean;
}

export interface SmBeatClock {
    states: readonly SmKnotState[];
    beatToMs: (beat: number) => number;
    msToBeat: (ms: number) => number;
    isBeatWarped: (beat: number) => boolean;
    isBeatFake: (beat: number) => boolean;
    isBeatUnjudgeable: (beat: number) => boolean;
    timingPoints: TimingPoint[];
}

export type SmGimmickMarkerKind =
    | "stop"
    | "delay"
    | "warp"
    | "scroll"
    | "speed"
    | "fake";

export interface SmGimmickMarker {
    kind: SmGimmickMarkerKind;
    beat: number;
    timeMs: number;
    endTimeMs?: number; // for stops, delays, fakes
    value: number;
    label: string;
}

export function createEmptySmTiming(
    offsetSec: number = 0,
    bpm: number = 120,
): SmTimingData {
    return {
        offsetSec,
        bpms: [{ beat: 0, value: bpm }],
        stops: [],
        delays: [],
        warps: [],
        scrolls: [],
        speeds: [],
        fakes: [],
        tickcounts: [],
        combos: [],
        timeSignatures: [],
    };
}

export function cloneSmTiming(t: SmTimingData): SmTimingData {
    return {
        offsetSec: t.offsetSec,
        bpms: t.bpms.map((x) => ({ ...x })),
        stops: t.stops.map((x) => ({ ...x })),
        delays: t.delays.map((x) => ({ ...x })),
        warps: t.warps.map((x) => ({ ...x })),
        scrolls: t.scrolls.map((x) => ({ ...x })),
        speeds: t.speeds.map((x) => ({ ...x })),
        fakes: t.fakes.map((x) => ({ ...x })),
        tickcounts: t.tickcounts.map((x) => ({ ...x })),
        combos: t.combos.map((x) => ({ ...x })),
        timeSignatures: t.timeSignatures.map((x) => ({ ...x })),
        ...(t.splitTiming !== undefined ? { splitTiming: t.splitTiming } : {}),
        ...(t.displayBpm !== undefined ? { displayBpm: t.displayBpm } : {}),
    };
}

export function hasSmGimmicks(t: SmTimingData | undefined): boolean {
    if (!t) return false;
    return (
        t.stops.length > 0 ||
        t.delays.length > 0 ||
        t.warps.length > 0 ||
        t.scrolls.some((s) => Math.abs(s.value - 1) > 1e-6) ||
        t.speeds.some((s) => Math.abs(s.ratio - 1) > 1e-6 || s.duration > 0) ||
        t.fakes.length > 0
    );
}

// --- Tag parsers & formatters ---

export function roundSmBeat(beat: number): number {
    const r = Math.round(beat * 10000) / 10000;
    return Object.is(r, -0) ? 0 : r;
}

// StepMania keeps notes and timing segments on 1/48 rows, whatever the
// decimals of the beat in the file
export function beatToRow(beat: number): number {
    return Math.round(beat * SM_ROWS_PER_BEAT);
}

export function parseSmBeatValueList(raw: string): SmBeatValue[] {
    if (!raw.trim()) return [];
    const byBeat = new Map<number, number>();
    for (const part of raw.split(",")) {
        const eq = part.indexOf("=");
        if (eq === -1) continue;
        const beat = Number(part.slice(0, eq).trim());
        const value = Number(part.slice(eq + 1).trim());
        if (Number.isFinite(beat) && Number.isFinite(value)) {
            byBeat.set(roundSmBeat(beat), value);
        }
    }
    return [...byBeat.entries()]
        .map(([beat, value]) => ({ beat, value }))
        .sort((a, b) => a.beat - b.beat);
}

export function parseSmTimeSignatures(raw: string): SmTimeSignature[] {
    if (!raw.trim()) return [];
    const byBeat = new Map<number, SmTimeSignature>();
    for (const part of raw.split(",")) {
        const pieces = part.split("=").map((s) => Number(s.trim()));
        if (
            pieces.length >= 2 &&
            Number.isFinite(pieces[0]) &&
            Number.isFinite(pieces[1])
        ) {
            const beat = roundSmBeat(pieces[0]);
            const numerator = Math.min(16, Math.max(1, Math.round(pieces[1])));
            const denominator =
                pieces.length >= 3 &&
                Number.isFinite(pieces[2]) &&
                pieces[2] >= 1
                    ? Math.min(32, Math.max(1, Math.round(pieces[2])))
                    : 4;
            byBeat.set(beat, { beat, numerator, denominator });
        }
    }
    return [...byBeat.values()].sort((a, b) => a.beat - b.beat);
}

export function parseSmSpeeds(raw: string): SmSpeedSegment[] {
    if (!raw.trim()) return [];
    const byBeat = new Map<number, SmSpeedSegment>();
    for (const part of raw.split(",")) {
        const pieces = part.split("=").map((s) => Number(s.trim()));
        if (
            pieces.length >= 3 &&
            Number.isFinite(pieces[0]) &&
            Number.isFinite(pieces[1]) &&
            Number.isFinite(pieces[2])
        ) {
            const beat = roundSmBeat(pieces[0]);
            const unitRaw = pieces.length >= 4 ? pieces[3] : 0;
            byBeat.set(beat, {
                beat,
                ratio: pieces[1],
                duration: Math.max(0, pieces[2]),
                unit: unitRaw === 1 ? "seconds" : "beats",
            });
        }
    }
    return [...byBeat.values()].sort((a, b) => a.beat - b.beat);
}

export function parseSmCombos(raw: string): SmComboSegment[] {
    if (!raw.trim()) return [];
    const byBeat = new Map<number, SmComboSegment>();
    for (const part of raw.split(",")) {
        const pieces = part.split("=").map((s) => Number(s.trim()));
        if (
            pieces.length >= 2 &&
            Number.isFinite(pieces[0]) &&
            Number.isFinite(pieces[1])
        ) {
            const beat = roundSmBeat(pieces[0]);
            const hit = Math.max(0, Math.round(pieces[1]));
            const miss =
                pieces.length >= 3 && Number.isFinite(pieces[2])
                    ? Math.max(0, Math.round(pieces[2]))
                    : hit;
            byBeat.set(beat, { beat, hit, miss });
        }
    }
    return [...byBeat.values()].sort((a, b) => a.beat - b.beat);
}

// Written with 6 decimals (StepMania 5 does the same): 3 decimals would round
// short stops / warps and drift every later note
const SM_DECIMALS = 6;

export function formatSmBeatValueList(
    items: readonly SmBeatValue[],
    decimals: number = SM_DECIMALS,
): string {
    return items
        .map(
            (x) =>
                `${x.beat.toFixed(SM_DECIMALS)}=${x.value.toFixed(decimals)}`,
        )
        .join(",");
}

export function formatSmTimeSignatures(
    items: readonly SmTimeSignature[],
): string {
    return items
        .map(
            (x) =>
                `${x.beat.toFixed(SM_DECIMALS)}=${x.numerator}=${x.denominator}`,
        )
        .join(",");
}

export function formatSmSpeeds(items: readonly SmSpeedSegment[]): string {
    return items
        .map(
            (x) =>
                `${x.beat.toFixed(SM_DECIMALS)}=${x.ratio.toFixed(SM_DECIMALS)}=${x.duration.toFixed(SM_DECIMALS)}=${x.unit === "seconds" ? 1 : 0}`,
        )
        .join(",");
}

export function formatSmCombos(items: readonly SmComboSegment[]): string {
    return items
        .map((x) =>
            x.hit === x.miss
                ? `${x.beat.toFixed(SM_DECIMALS)}=${x.hit}`
                : `${x.beat.toFixed(SM_DECIMALS)}=${x.hit}=${x.miss}`,
        )
        .join(",");
}

// --- Search helpers ---

// Last index i in [0, n) where `pred(i)` holds, for a predicate that is true
// on a prefix and false after it; -1 when it holds nowhere
export function lastIndexWhere(
    n: number,
    pred: (i: number) => boolean,
): number {
    let lo = 0;
    let hi = n - 1;
    let result = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (pred(mid)) {
            result = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return result;
}

// beat -> true when its row is in some range r (warps, fakes), from the row of
// r.beat up to the one r.value later (not included). Ranges sorted by start
// plus a running max of their ends: one binary search per query instead of
// scanning every range.
function rangeMembership(
    ranges: readonly SmBeatValue[],
): (beat: number) => boolean {
    const sorted = ranges
        .map((r) => ({
            start: beatToRow(r.beat),
            end: beatToRow(r.beat) + beatToRow(r.value),
        }))
        .sort((a, b) => a.start - b.start);
    const maxEnd: number[] = [];
    let running = -Infinity;
    for (const r of sorted) {
        running = Math.max(running, r.end);
        maxEnd.push(running);
    }
    return (beat: number) => {
        const row = beatToRow(beat);
        const i = lastIndexWhere(sorted.length, (k) => sorted[k].start <= row);
        return i >= 0 && row < maxEnd[i];
    };
}

// --- Negative BPMs and stops (.sm) ---

// StepMania's own limits: a BPM above the first one takes no time at all, and
// a warp that never ends gets the second one as its end
const SM_FAST_BPM_WARP = 9_999_999;
const SM_ENDLESS_WARP_BEAT = 99_999_999;

// True when the timing holds negative BPMs or stops: old .sm files warp with
// them. StepMania ignores them in .ssc files, so the .ssc reader drops them.
export function hasImplicitSmWarps(
    timing: Pick<SmTimingData, "bpms" | "stops">,
): boolean {
    return (
        timing.bpms.some((b) => b.value < 0) ||
        timing.stops.some((s) => s.value < 0)
    );
}

// The timing StepMania plays for a .sm: its negative BPMs and stops turned
// into #WARPS (SMLoader::ProcessBPMsAndStops). Any other timing is returned
// as is.
export function resolveSmImplicitWarps(timing: SmTimingData): SmTimingData {
    if (!hasImplicitSmWarps(timing)) return timing;

    const byBeat = (a: SmBeatValue, b: SmBeatValue) => a.beat - b.beat;
    const bpms = timing.bpms.filter((b) => b.value !== 0).sort(byBeat);
    const stops = timing.stops.filter((s) => s.value !== 0).sort(byBeat);
    const outBpms = new Map<number, number>();
    const outStops = new Map<number, number>();
    const outWarps = timing.warps.map((w) => ({ ...w }));
    const addWarp = (beat: number, end: number) => {
        outWarps.push({
            beat,
            value: Math.round((end - beat) * 1e6) / 1e6,
        });
    };

    let offsetSec = timing.offsetSec;
    let stopIdx = 0;
    while (stopIdx < stops.length && stops[stopIdx].beat < 0) {
        offsetSec -= stops[stopIdx++].value;
    }
    let bpmIdx = 0;
    let bpm = 0;
    while (bpmIdx < bpms.length && bpms[bpmIdx].beat <= 0) {
        bpm = bpms[bpmIdx++].value;
    }
    if (bpm === 0) bpm = bpms[bpmIdx]?.value ?? 120;
    if (bpm > 0 && bpm <= SM_FAST_BPM_WARP) outBpms.set(0, bpm);

    let prevBeat = 0;
    let warpStart: number | null = null;
    let preWarpBpm = 0;
    // Seconds since the warp started: it ends once they are positive again
    let elapsedSec = 0;

    while (bpmIdx < bpms.length || stopIdx < stops.length) {
        // BPMs go first when both fall on the same beat
        const isBpm =
            stopIdx >= stops.length ||
            (bpmIdx < bpms.length &&
                bpms[bpmIdx].beat <= stops[stopIdx].beat);
        const change = isBpm ? bpms[bpmIdx++] : stops[stopIdx++];

        if (bpm <= SM_FAST_BPM_WARP) {
            elapsedSec += ((change.beat - prevBeat) * 60) / bpm;
            if (warpStart !== null && bpm > 0 && elapsedSec > 0) {
                addWarp(warpStart, change.beat - (elapsedSec * bpm) / 60);
                // A BPM that changed during the warp counts from its start
                if (bpm !== preWarpBpm) outBpms.set(warpStart, bpm);
                warpStart = null;
            }
        }
        prevBeat = change.beat;

        if (isBpm) {
            if (warpStart === null) {
                if (change.value < 0 || change.value > SM_FAST_BPM_WARP) {
                    warpStart = change.beat;
                    preWarpBpm = bpm;
                    elapsedSec = 0;
                } else {
                    outBpms.set(change.beat, change.value);
                }
            }
            bpm = change.value;
        } else if (warpStart === null) {
            if (change.value < 0) {
                warpStart = change.beat;
                preWarpBpm = bpm;
                elapsedSec = change.value;
            } else {
                outStops.set(change.beat, change.value);
            }
        } else {
            elapsedSec += change.value;
            if (change.value > 0 && elapsedSec > 0) {
                // The stop outlasts the warp: what is left of it is a stop
                addWarp(warpStart, change.beat);
                outStops.set(change.beat, elapsedSec);
                if (bpm < 0 || bpm > SM_FAST_BPM_WARP) {
                    warpStart = change.beat;
                    elapsedSec = 0;
                } else {
                    if (bpm !== preWarpBpm) outBpms.set(warpStart, bpm);
                    warpStart = null;
                }
            }
        }
    }

    if (warpStart !== null) {
        const endless = bpm < 0 || bpm > SM_FAST_BPM_WARP;
        addWarp(
            warpStart,
            endless ? SM_ENDLESS_WARP_BEAT : prevBeat - (elapsedSec * bpm) / 60,
        );
        if (!endless && bpm !== preWarpBpm) outBpms.set(warpStart, bpm);
    }

    const toList = (map: ReadonlyMap<number, number>): SmBeatValue[] =>
        [...map].map(([beat, value]) => ({ beat, value })).sort(byBeat);
    return {
        ...cloneSmTiming(timing),
        offsetSec,
        bpms: toList(outBpms),
        stops: toList(outStops),
        warps: outWarps.sort(byBeat),
    };
}

// --- Beat <-> Millisecond clock ---

// Builds an exact piecewise-linear beat <-> ms mapper honoring StepMania's
// #OFFSET, #BPMS, #STOPS, #DELAYS, #WARPS, and #FAKES, plus Hiro TimingPoints.
export function buildSmBeatClock(
    rawTiming: SmTimingData,
    offsetMs: number = 0,
): SmBeatClock {
    const timing = resolveSmImplicitWarps(rawTiming);
    const bpms = timing.bpms.filter((b) => b.value > 0);
    if (bpms.length === 0) {
        bpms.push({ beat: 0, value: 120 });
    }
    const stops = timing.stops.filter((s) => s.value > 0);
    const delays = timing.delays.filter((d) => d.value > 0);
    const warps = timing.warps.filter((w) => w.value > 0);
    const fakes = timing.fakes.filter((f) => f.value > 0);

    // All lookups below are binary searches or forward sweeps: gimmick charts
    // with thousands of BPM / stop / warp entries made the old linear scans
    // quadratic on every open and timing edit
    const sigs = timing.timeSignatures;
    const meterAt = (beat: number): number => {
        const i = lastIndexWhere(
            sigs.length,
            (k) => sigs[k].beat <= beat + SM_BEAT_EPS,
        );
        return i < 0 ? 4 : sigs[i].numerator;
    };

    // A row inside a warp with a stop or delay on it is still judged, as in
    // StepMania (TimingData::IsWarpAtRow)
    const isInsideWarp = rangeMembership(warps);
    const pausedRows = new Set<number>();
    for (const s of stops) pausedRows.add(beatToRow(s.beat));
    for (const d of delays) pausedRows.add(beatToRow(d.beat));
    const isBeatWarped = (beat: number): boolean =>
        isInsideWarp(beat) && !pausedRows.has(beatToRow(beat));
    const isBeatFake = rangeMembership(fakes);

    const pointSet = new Set<number>([0]);
    for (const b of bpms) pointSet.add(b.beat);
    for (const s of stops) pointSet.add(s.beat);
    for (const d of delays) pointSet.add(d.beat);
    for (const w of warps) {
        pointSet.add(w.beat);
        // An endless warp has no end to resume from: every later time stays
        // on its first beat instead of jumping to a beat far past the song
        const end = roundSmBeat(w.beat + w.value);
        if (end < SM_ENDLESS_WARP_BEAT) pointSet.add(end);
    }
    const knots = [...pointSet].sort((a, b) => a - b);

    const stopMap = new Map<number, number>();
    for (const s of stops) {
        stopMap.set(s.beat, (stopMap.get(s.beat) ?? 0) + s.value);
    }
    const delayMap = new Map<number, number>();
    for (const d of delays) {
        delayMap.set(d.beat, (delayMap.get(d.beat) ?? 0) + d.value);
    }

    // Knots ascend, so the active BPM and the warps covering each knot's
    // midpoint are found with forward sweeps
    let bpmPrefix = 0; // leading BPM entries already at or before the beat
    const sortedWarps = [...warps].sort((a, b) => a.beat - b.beat);
    let warpIdx = 0;
    let startedWarpMaxEnd = -Infinity;
    // Same as scanning from the start until the first later BPM: that prefix
    // only grows as the beat grows
    const bpmAt = (beat: number): number => {
        while (
            bpmPrefix < bpms.length &&
            bpms[bpmPrefix].beat <= beat + SM_BEAT_EPS
        ) {
            bpmPrefix++;
        }
        return bpms[Math.max(0, bpmPrefix - 1)].value;
    };
    // Some warp w has w.beat < mid < w.beat + w.value
    const isMidWarped = (midBeat: number): boolean => {
        while (
            warpIdx < sortedWarps.length &&
            sortedWarps[warpIdx].beat < midBeat
        ) {
            const w = sortedWarps[warpIdx++];
            startedWarpMaxEnd = Math.max(startedWarpMaxEnd, w.beat + w.value);
        }
        return startedWarpMaxEnd > midBeat;
    };

    const states: SmKnotState[] = [];
    let tSec = 0;
    for (let i = 0; i < knots.length; i++) {
        const b = knots[i];
        if (i > 0) {
            const prev = states[i - 1];
            const deltaBeats = b - prev.beat;
            if (!prev.warpedAfter && deltaBeats > 0) {
                tSec += (deltaBeats * 60) / prev.bpmAfter;
            }
        }
        const delayHere = delayMap.get(b) ?? 0;
        const stopHere = stopMap.get(b) ?? 0;
        const arriveSec = tSec;
        tSec += delayHere;
        const noteSec = tSec;
        tSec += stopHere;
        const departSec = tSec;

        const nextBeat = i + 1 < knots.length ? knots[i + 1] : b + 1;
        const midBeat = (b + nextBeat) / 2;
        states.push({
            beat: b,
            arriveSec,
            noteSec,
            departSec,
            bpmAfter: bpmAt(b),
            warpedAfter: isMidWarped(midBeat),
        });
    }

    const zeroKnot = states.find((s) => Math.abs(s.beat) < SM_BEAT_EPS);
    const shiftSec =
        -timing.offsetSec + offsetMs / 1000 - (zeroKnot?.noteSec ?? 0);
    for (const s of states) {
        s.arriveSec += shiftSec;
        s.noteSec += shiftSec;
        s.departSec += shiftSec;
    }

    const knotBeatToMs = (beat: number): number => {
        if (beat <= states[0].beat + SM_BEAT_EPS) {
            const first = states[0];
            if (Math.abs(beat - first.beat) <= SM_BEAT_EPS) {
                return first.noteSec * 1000;
            }
            const sec =
                first.arriveSec + ((beat - first.beat) * 60) / first.bpmAfter;
            return sec * 1000;
        }

        let lo = 0;
        let hi = states.length - 1;
        let idx = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (states[mid].beat <= beat + SM_BEAT_EPS) {
                idx = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }

        const st = states[idx];
        if (Math.abs(beat - st.beat) <= SM_BEAT_EPS) {
            return st.noteSec * 1000;
        }
        if (st.warpedAfter) {
            return st.departSec * 1000;
        }
        const sec = st.departSec + ((beat - st.beat) * 60) / st.bpmAfter;
        return sec * 1000;
    };

    // Stops and delays whose beat is not exactly their row (1.3333 for the row
    // at 4/3), by row
    const offRowPauses = new Map<number, SmKnotState[]>();
    for (const st of states) {
        if (st.departSec <= st.arriveSec) continue;
        const row = beatToRow(st.beat);
        if (Math.abs(st.beat - row / SM_ROWS_PER_BEAT) <= SM_BEAT_EPS) continue;
        const list = offRowPauses.get(row);
        if (list) list.push(st);
        else offRowPauses.set(row, [st]);
    }

    const beatToMs = (beat: number): number => {
        const ms = knotBeatToMs(beat);
        if (offRowPauses.size === 0) return ms;
        const row = beatToRow(beat);
        const pauses = offRowPauses.get(row);
        if (
            !pauses ||
            Math.abs(beat * SM_ROWS_PER_BEAT - row) > ROW_ROUNDING_TOLERANCE
        ) {
            return ms;
        }
        // A row comes after its own delay and before its own stop, whichever
        // side of it the rounded beat falls on
        let shiftedSec = 0;
        for (const st of pauses) {
            if (st.beat < beat - SM_BEAT_EPS) {
                shiftedSec -= st.departSec - st.noteSec;
            } else if (st.beat > beat + SM_BEAT_EPS) {
                shiftedSec += st.noteSec - st.arriveSec;
            }
        }
        return ms + shiftedSec * 1000;
    };

    const msToBeat = (ms: number): number => {
        const sec = ms / 1000;
        if (sec <= states[0].arriveSec + SM_BEAT_EPS) {
            const first = states[0];
            return first.beat + ((sec - first.arriveSec) * first.bpmAfter) / 60;
        }

        let lo = 0;
        let hi = states.length - 1;
        let idx = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (states[mid].arriveSec <= sec + SM_BEAT_EPS) {
                idx = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }

        const st = states[idx];
        if (sec <= st.departSec + SM_BEAT_EPS || st.warpedAfter) {
            return st.beat;
        }
        const beat = st.beat + ((sec - st.departSec) * st.bpmAfter) / 60;
        if (idx + 1 < states.length) {
            return Math.min(beat, states[idx + 1].beat);
        }
        return beat;
    };

    const tpByTime = new Map<number, TimingPoint>();
    const addTp = (timeMs: number, bpm: number, beat: number) => {
        const rounded = Math.round(timeMs * 1000) / 1000;
        tpByTime.set(rounded, {
            time: rounded,
            bpm: Math.round(bpm * 1000) / 1000,
            meter: meterAt(beat),
        });
    };

    // First knot within SM_BEAT_EPS of `beat` (states ascend by beat), as
    // states.find(...) did, by binary search
    const stateNear = (beat: number): SmKnotState | undefined => {
        const i = lastIndexWhere(
            states.length,
            (k) => states[k].beat <= beat - SM_BEAT_EPS,
        );
        const st = states[i + 1];
        return st && Math.abs(st.beat - beat) < SM_BEAT_EPS ? st : undefined;
    };

    for (const b of bpms) {
        const st = stateNear(b.beat);
        const ms = st ? st.departSec * 1000 : beatToMs(b.beat);
        addTp(ms, b.value, b.beat);
    }
    for (const s of stops) {
        const st = stateNear(s.beat);
        if (st) addTp(st.departSec * 1000, st.bpmAfter, s.beat);
    }
    for (const d of delays) {
        const st = stateNear(d.beat);
        if (st) addTp(st.noteSec * 1000, st.bpmAfter, d.beat);
    }

    const timingPoints = [...tpByTime.values()].sort((a, b) => a.time - b.time);
    if (timingPoints.length === 0) {
        timingPoints.push({
            time: Math.round(-timing.offsetSec * 1000 + offsetMs),
            bpm: 120,
            meter: 4,
        });
    }

    return {
        states,
        beatToMs,
        msToBeat,
        isBeatWarped,
        isBeatFake,
        isBeatUnjudgeable: (beat: number) =>
            isBeatWarped(beat) || isBeatFake(beat),
        timingPoints,
    };
}

// --- Scroll track integration (#BPMS, #STOPS, #DELAYS, #SCROLLS, #SPEEDS) ---

interface ResolvedSpeedRamp {
    startMs: number;
    endMs: number;
    fromRatio: number;
    toRatio: number;
}

function buildSpeedRamps(
    speeds: readonly SmSpeedSegment[],
    beatToMs: (beat: number) => number,
): ResolvedSpeedRamp[] {
    if (speeds.length === 0) return [];
    const sorted = [...speeds].sort((a, b) => a.beat - b.beat);
    const ramps: ResolvedSpeedRamp[] = [];
    let prevRatio = 1;

    for (const seg of sorted) {
        const startMs = beatToMs(seg.beat);
        const endMs =
            seg.duration <= 0
                ? startMs
                : seg.unit === "seconds"
                  ? startMs + seg.duration * 1000
                  : beatToMs(seg.beat + seg.duration);
        ramps.push({
            startMs,
            endMs: Math.max(startMs, endMs),
            fromRatio: prevRatio,
            toRatio: seg.ratio,
        });
        prevRatio = seg.ratio;
    }
    return ramps;
}

// Only the last ramp that started by `ms` decides the ratio (ramps start in
// beat order, so their start times never decrease): found by binary search
function speedRatioAtMs(
    ramps: readonly ResolvedSpeedRamp[],
    ms: number,
): number {
    const i = lastIndexWhere(ramps.length, (k) => ms >= ramps[k].startMs - 1e-4);
    if (i < 0) return 1;
    const r = ramps[i];
    if (r.endMs <= r.startMs + 1e-4 || ms >= r.endMs - 1e-4) {
        return r.toRatio;
    }
    const frac = (ms - r.startMs) / (r.endMs - r.startMs);
    return r.fromRatio + (r.toRatio - r.fromRatio) * frac;
}

function scrollMultAtBeat(
    scrolls: readonly SmBeatValue[],
    beat: number,
): number {
    const i = lastIndexWhere(
        scrolls.length,
        (k) => scrolls[k].beat <= beat + SM_BEAT_EPS,
    );
    return i < 0 ? 1 : scrolls[i].value;
}

// Builds a Hiro SvScrollTrack from StepMania/Etterna timing data, honoring
// #BPMS, #STOPS (freeze after beat), #DELAYS (freeze before beat), #SCROLLS
// (instant multipliers including 0x and negative), and #SPEEDS (instant or
// linear ramps in beats/seconds).
export function buildSmSvTrack(
    timing: SmTimingData,
    songEndMs: number,
    offsetMs: number = 0,
): SvScrollTrack {
    const clock = buildSmBeatClock(timing, offsetMs);
    const baseBpm = dominantBpm(clock.timingPoints, songEndMs);
    const scrolls = [...timing.scrolls].sort((a, b) => a.beat - b.beat);
    const speedRamps = buildSpeedRamps(timing.speeds, clock.beatToMs);

    // Collect all time boundaries in ms where effective scroll speed can change
    const timeKnots = new Set<number>();
    for (const st of clock.states) {
        timeKnots.add(st.arriveSec * 1000);
        timeKnots.add(st.noteSec * 1000);
        timeKnots.add(st.departSec * 1000);
    }
    for (const sc of scrolls) {
        timeKnots.add(clock.beatToMs(sc.beat));
    }
    for (const ramp of speedRamps) {
        timeKnots.add(ramp.startMs);
        timeKnots.add(ramp.endMs);
        const span = ramp.endMs - ramp.startMs;
        if (span > 1) {
            const steps = Math.min(
                MAX_RAMP_STEPS,
                Math.max(4, Math.ceil(span / SPEED_RAMP_STEP_MS)),
            );
            for (let s = 1; s < steps; s++) {
                timeKnots.add(ramp.startMs + (span * s) / steps);
            }
        }
    }

    const sortedTimes = [...timeKnots].sort((a, b) => a - b);
    const dedupTimes: number[] = [];
    for (const t of sortedTimes) {
        if (
            dedupTimes.length === 0 ||
            t - dedupTimes[dedupTimes.length - 1] > 1e-4
        ) {
            dedupTimes.push(t);
        }
    }

    // Knot times never decrease (arrive <= note <= depart <= next arrive),
    // so the pause windows are disjoint and sorted: only the last one that
    // starts before `midSec` can contain it. Binary searches instead of
    // scanning every knot for every boundary.
    const states = clock.states;
    const isPausedInterval = (midSec: number): boolean => {
        const i = lastIndexWhere(
            states.length,
            (k) => states[k].arriveSec + 1e-6 < midSec,
        );
        if (i < 0) return false;
        const st = states[i];
        return st.departSec > st.arriveSec + 1e-6 && midSec < st.departSec - 1e-6;
    };

    const bpmAtTimeMs = (midMs: number): number => {
        const midSec = midMs / 1000;
        const i = lastIndexWhere(
            states.length,
            (k) => states[k].departSec <= midSec + 1e-6,
        );
        return i < 0 ? (states[0]?.bpmAfter ?? baseBpm) : states[i].bpmAfter;
    };

    const effectiveSpeedAtMid = (midMs: number): number => {
        if (isPausedInterval(midMs / 1000)) return 0;
        const bpm = bpmAtTimeMs(midMs);
        const beat = clock.msToBeat(midMs);
        const scrollMult = scrollMultAtBeat(scrolls, beat);
        const speedMult = speedRatioAtMs(speedRamps, midMs);
        return (bpm / baseBpm) * scrollMult * speedMult;
    };

    const firstMs = dedupTimes[0] ?? 0;
    const initialSpeed = effectiveSpeedAtMid(firstMs - 10);

    const rawSegs: { startTime: number; speed: number }[] = [];
    for (let i = 0; i < dedupTimes.length; i++) {
        const t0 = dedupTimes[i];
        const midMs =
            i + 1 < dedupTimes.length ? (t0 + dedupTimes[i + 1]) / 2 : t0 + 10;
        const speed = effectiveSpeedAtMid(midMs);
        const prev = rawSegs[rawSegs.length - 1];
        if (!prev || Math.abs(prev.speed - speed) > 1e-9) {
            rawSegs.push({ startTime: t0, speed });
        }
    }

    return buildSvTrackFromSpeedSegments(initialSpeed, rawSegs);
}

// Unified entry point: uses StepMania gimmick scroll when `chart.smTiming` is
// present, otherwise uses standard osu!/Quaver timingPoints + svPoints.
export function buildChartSvTrack(
    chart: Chart,
    songEndMs: number,
): SvScrollTrack {
    if (chart.smTiming) {
        return buildSmSvTrack(chart.smTiming, songEndMs, 0);
    }
    return buildSvTrack(chart.timingPoints, chart.svPoints, songEndMs);
}

// True if a note is an explicit 'F' fake or falls inside a #FAKES region.
export function isNoteFake(note: Note, clock?: SmBeatClock): boolean {
    if (note.fake) return true;
    if (!clock) return false;
    return clock.isBeatFake(clock.msToBeat(note.time));
}

// Projects StepMania gimmicks into ms-space markers for playfield/minimap overlays.
export function resolveSmGimmickMarkers(
    rawTiming: SmTimingData,
    offsetMs: number = 0,
): SmGimmickMarker[] {
    const timing = resolveSmImplicitWarps(rawTiming);
    const clock = buildSmBeatClock(timing, offsetMs);
    const markers: SmGimmickMarker[] = [];

    for (const s of timing.stops) {
        if (!(s.value > 0)) continue;
        const st = clock.states.find(
            (k) => Math.abs(k.beat - s.beat) < SM_BEAT_EPS,
        );
        const startMs = st ? st.noteSec * 1000 : clock.beatToMs(s.beat);
        const endMs = st ? st.departSec * 1000 : startMs + s.value * 1000;
        markers.push({
            kind: "stop",
            beat: s.beat,
            timeMs: startMs,
            endTimeMs: endMs,
            value: s.value,
            label: `STOP ${s.value.toFixed(3).replace(/\.?0+$/, "")}s`,
        });
    }

    for (const d of timing.delays) {
        if (!(d.value > 0)) continue;
        const st = clock.states.find(
            (k) => Math.abs(k.beat - d.beat) < SM_BEAT_EPS,
        );
        const startMs = st
            ? st.arriveSec * 1000
            : clock.beatToMs(d.beat) - d.value * 1000;
        const endMs = st ? st.noteSec * 1000 : clock.beatToMs(d.beat);
        markers.push({
            kind: "delay",
            beat: d.beat,
            timeMs: startMs,
            endTimeMs: endMs,
            value: d.value,
            label: `DELAY ${d.value.toFixed(3).replace(/\.?0+$/, "")}s`,
        });
    }

    for (const w of timing.warps) {
        if (!(w.value > 0)) continue;
        const timeMs = clock.beatToMs(w.beat);
        markers.push({
            kind: "warp",
            beat: w.beat,
            timeMs,
            value: w.value,
            label: `WARP ${w.value.toFixed(3).replace(/\.?0+$/, "")}b`,
        });
    }

    for (const sc of timing.scrolls) {
        markers.push({
            kind: "scroll",
            beat: sc.beat,
            timeMs: clock.beatToMs(sc.beat),
            value: sc.value,
            label: `SCROLL ${sc.value.toFixed(3).replace(/\.?0+$/, "")}x`,
        });
    }

    for (const sp of timing.speeds) {
        const startMs = clock.beatToMs(sp.beat);
        const endMs =
            sp.duration > 0
                ? sp.unit === "seconds"
                    ? startMs + sp.duration * 1000
                    : clock.beatToMs(sp.beat + sp.duration)
                : undefined;
        const durPart =
            sp.duration > 0
                ? ` / ${sp.duration.toFixed(2).replace(/\.?0+$/, "")}${sp.unit === "seconds" ? "s" : "b"}`
                : "";
        markers.push({
            kind: "speed",
            beat: sp.beat,
            timeMs: startMs,
            ...(endMs !== undefined && endMs > startMs
                ? { endTimeMs: endMs }
                : {}),
            value: sp.ratio,
            label: `SPEED ${sp.ratio.toFixed(2).replace(/\.?0+$/, "")}x${durPart}`,
        });
    }

    for (const f of timing.fakes) {
        if (!(f.value > 0)) continue;
        const startMs = clock.beatToMs(f.beat);
        const endMs = clock.beatToMs(f.beat + f.value);
        markers.push({
            kind: "fake",
            beat: f.beat,
            timeMs: startMs,
            endTimeMs: Math.max(startMs, endMs),
            value: f.value,
            label: `FAKE ${f.value.toFixed(2).replace(/\.?0+$/, "")}b`,
        });
    }

    markers.sort((a, b) => a.timeMs - b.timeMs || a.beat - b.beat);
    return markers;
}

const gimmickMarkerCache = new WeakMap<SmTimingData, SmGimmickMarker[]>();

// resolveSmGimmickMarkers with no offset, computed once per timing object
// (timing data is immutable, so a new object means it changed). Used by the
// playfield and minimap render loops, which run every frame.
export function getCachedSmGimmickMarkers(
    timing: SmTimingData,
): readonly SmGimmickMarker[] {
    let markers = gimmickMarkerCache.get(timing);
    if (!markers) {
        markers = resolveSmGimmickMarkers(timing);
        gimmickMarkerCache.set(timing, markers);
    }
    return markers;
}

const beatClockCache = new WeakMap<SmTimingData, SmBeatClock>();

export function getCachedSmBeatClock(timing: SmTimingData): SmBeatClock {
    let clock = beatClockCache.get(timing);
    if (!clock) {
        clock = buildSmBeatClock(timing, 0);
        beatClockCache.set(timing, clock);
    }
    return clock;
}

// Beat a note head / tail sits on: the beat read from disk while it still
// matches the note's time (warped rows share one time), else its time's beat:
// the 1/48 row there, unless the note is off the rows by more than the
// rounding of its time to whole ms
export function noteBeatOn(
    clock: SmBeatClock,
    savedBeat: number | undefined,
    ms: number,
): number {
    if (
        savedBeat !== undefined &&
        Math.abs(clock.beatToMs(savedBeat) - ms) <= 1
    ) {
        return savedBeat;
    }
    const beat = clock.msToBeat(ms);
    const rowBeat = beatToRow(beat) / SM_ROWS_PER_BEAT;
    return Math.abs(clock.beatToMs(rowBeat) - ms) <= 1 ? rowBeat : beat;
}

// How much a hit on `beat` adds to the combo (#COMBOS). As in StepMania, the
// first segment also covers the beats before it.
export function comboHitAtBeat(
    combos: readonly SmComboSegment[],
    beat: number,
): number {
    if (combos.length === 0) return 1;
    const row = beatToRow(beat);
    const i = lastIndexWhere(
        combos.length,
        (k) => beatToRow(combos[k].beat) <= row,
    );
    return combos[Math.max(0, i)].hit;
}

// True if `note` is an explicit 'F' fake, sits inside a #WARPS range (unless
// its row has a stop or delay), or falls inside a #FAKES region.
export function isChartNoteUnjudgeable(
    chart: Pick<Chart, "smTiming">,
    note: Note,
): boolean {
    if (note.fake || note.warped) return true;
    if (!chart.smTiming || chart.smTiming.fakes.length === 0) {
        return false;
    }
    const clock = getCachedSmBeatClock(chart.smTiming);
    return clock.isBeatFake(noteBeatOn(clock, note.smBeat, note.time));
}
