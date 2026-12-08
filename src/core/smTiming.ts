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
import {
    buildSvTrack,
    buildSvTrackFromSpeedSegments,
    dominantBpm,
    type SvScrollTrack,
} from "./svEdit";

export const SM_BEAT_EPS = 1e-6;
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

export function formatSmBeatValueList(
    items: readonly SmBeatValue[],
    decimals: number = 3,
): string {
    return items
        .map((x) => `${x.beat.toFixed(3)}=${x.value.toFixed(decimals)}`)
        .join(",");
}

export function formatSmTimeSignatures(
    items: readonly SmTimeSignature[],
): string {
    return items
        .map((x) => `${x.beat.toFixed(3)}=${x.numerator}=${x.denominator}`)
        .join(",");
}

export function formatSmSpeeds(items: readonly SmSpeedSegment[]): string {
    return items
        .map(
            (x) =>
                `${x.beat.toFixed(3)}=${x.ratio.toFixed(3)}=${x.duration.toFixed(3)}=${x.unit === "seconds" ? 1 : 0}`,
        )
        .join(",");
}

export function formatSmCombos(items: readonly SmComboSegment[]): string {
    return items
        .map((x) =>
            x.hit === x.miss
                ? `${x.beat.toFixed(3)}=${x.hit}`
                : `${x.beat.toFixed(3)}=${x.hit}=${x.miss}`,
        )
        .join(",");
}

// --- Beat <-> Millisecond clock ---

// Builds an exact piecewise-linear beat <-> ms mapper honoring StepMania's
// #OFFSET, #BPMS, #STOPS, #DELAYS, #WARPS, and #FAKES, plus Hiro TimingPoints.
export function buildSmBeatClock(
    timing: SmTimingData,
    offsetMs: number = 0,
): SmBeatClock {
    const bpms = timing.bpms.filter((b) => b.value > 0);
    if (bpms.length === 0) {
        bpms.push({ beat: 0, value: 120 });
    }
    const stops = timing.stops.filter((s) => s.value > 0);
    const delays = timing.delays.filter((d) => d.value > 0);
    const warps = timing.warps.filter((w) => w.value > 0);
    const fakes = timing.fakes.filter((f) => f.value > 0);

    const meterAt = (beat: number): number => {
        let m = 4;
        for (const sig of timing.timeSignatures) {
            if (sig.beat <= beat + SM_BEAT_EPS) m = sig.numerator;
            else break;
        }
        return m;
    };

    const isBeatWarped = (beat: number): boolean =>
        warps.some(
            (w) =>
                beat >= w.beat - SM_BEAT_EPS &&
                beat < w.beat + w.value - SM_BEAT_EPS,
        );

    const isBeatFake = (beat: number): boolean =>
        fakes.some(
            (f) =>
                beat >= f.beat - SM_BEAT_EPS &&
                beat < f.beat + f.value - SM_BEAT_EPS,
        );

    const isMidWarped = (midBeat: number): boolean =>
        warps.some((w) => midBeat > w.beat && midBeat < w.beat + w.value);

    const bpmAt = (beat: number): number => {
        let active = bpms[0].value;
        for (const b of bpms) {
            if (b.beat <= beat + SM_BEAT_EPS) active = b.value;
            else break;
        }
        return active;
    };

    const pointSet = new Set<number>([0]);
    for (const b of bpms) pointSet.add(b.beat);
    for (const s of stops) pointSet.add(s.beat);
    for (const d of delays) pointSet.add(d.beat);
    for (const w of warps) {
        pointSet.add(w.beat);
        pointSet.add(roundSmBeat(w.beat + w.value));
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

    const beatToMs = (beat: number): number => {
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

    for (const b of bpms) {
        const st = states.find((s) => Math.abs(s.beat - b.beat) < SM_BEAT_EPS);
        const ms = st ? st.departSec * 1000 : beatToMs(b.beat);
        addTp(ms, b.value, b.beat);
    }
    for (const s of stops) {
        const st = states.find((k) => Math.abs(k.beat - s.beat) < SM_BEAT_EPS);
        if (st) addTp(st.departSec * 1000, st.bpmAfter, s.beat);
    }
    for (const d of delays) {
        const st = states.find((k) => Math.abs(k.beat - d.beat) < SM_BEAT_EPS);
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

function speedRatioAtMs(
    ramps: readonly ResolvedSpeedRamp[],
    ms: number,
): number {
    if (ramps.length === 0) return 1;
    let ratio = 1;
    for (const r of ramps) {
        if (ms < r.startMs - 1e-4) break;
        if (r.endMs <= r.startMs + 1e-4 || ms >= r.endMs - 1e-4) {
            ratio = r.toRatio;
        } else {
            const frac = (ms - r.startMs) / (r.endMs - r.startMs);
            ratio = r.fromRatio + (r.toRatio - r.fromRatio) * frac;
        }
    }
    return ratio;
}

function scrollMultAtBeat(
    scrolls: readonly SmBeatValue[],
    beat: number,
): number {
    if (scrolls.length === 0) return 1;
    let mult = 1;
    for (const sc of scrolls) {
        if (sc.beat <= beat + SM_BEAT_EPS) mult = sc.value;
        else break;
    }
    return mult;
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

    const isPausedInterval = (midSec: number): boolean => {
        for (const st of clock.states) {
            if (
                st.departSec > st.arriveSec + 1e-6 &&
                midSec > st.arriveSec + 1e-6 &&
                midSec < st.departSec - 1e-6
            ) {
                return true;
            }
        }
        return false;
    };

    const bpmAtTimeMs = (midMs: number): number => {
        const midSec = midMs / 1000;
        let bpm = clock.states[0]?.bpmAfter ?? baseBpm;
        for (const st of clock.states) {
            if (st.departSec <= midSec + 1e-6) bpm = st.bpmAfter;
            else break;
        }
        return bpm;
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
    timing: SmTimingData,
    offsetMs: number = 0,
): SmGimmickMarker[] {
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

// True if `note` is an explicit 'F' fake, sits inside a #WARPS range, or falls
// inside a #FAKES region.
export function isChartNoteUnjudgeable(
    chart: Pick<Chart, "smTiming">,
    note: Note,
): boolean {
    if (note.fake || note.warped) return true;
    if (!chart.smTiming || chart.smTiming.fakes.length === 0) {
        return false;
    }
    const clock = getCachedSmBeatClock(chart.smTiming);
    return clock.isBeatFake(clock.msToBeat(note.time));
}
