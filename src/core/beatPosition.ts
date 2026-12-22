import type { Chart, SmTimingData, TimingPoint } from "./model";
import { getCachedSmBeatClock } from "./smTiming";
import { timingPointIndexAt } from "./timing";

// Where a moment falls in the bar grid: measure and beat, both 1-based (the
// beat keeps its fraction, e.g. 3.5 = halfway between beats 3 and 4)
export interface BeatPosition {
    measure: number;
    beat: number;
}

const EPS = 1e-6;

function safeMeter(meter: number): number {
    return Number.isFinite(meter) && meter >= 1 ? Math.round(meter) : 4;
}

// Measures started by each red line before its successor, as a prefix sum
// (a red line always starts a new measure, like the editor grid)
const measurePrefixCache = new WeakMap<readonly TimingPoint[], number[]>();

function measurePrefix(points: readonly TimingPoint[]): number[] {
    const cached = measurePrefixCache.get(points);
    if (cached) return cached;
    const prefix = [0];
    for (let i = 0; i + 1 < points.length; i++) {
        const tp = points[i];
        const beatLen = 60000 / Math.abs(tp.bpm);
        const span = points[i + 1].time - tp.time;
        let measures = 0;
        if (Number.isFinite(beatLen) && beatLen > 0 && span > 0) {
            measures = Math.ceil(span / beatLen / safeMeter(tp.meter) - EPS);
        }
        prefix.push(prefix[i] + Math.max(0, measures));
    }
    measurePrefixCache.set(points, prefix);
    return prefix;
}

// osu! / Quaver: measures restart at every red line with that line's meter
export function beatPositionAt(
    points: readonly TimingPoint[],
    t: number,
): BeatPosition | null {
    const idx = timingPointIndexAt(points, t);
    if (idx < 0) return null;
    const tp = points[idx];
    const beatLen = 60000 / Math.abs(tp.bpm);
    if (!Number.isFinite(beatLen) || beatLen <= 0) return null;
    const meter = safeMeter(tp.meter);
    const beats = (t - tp.time) / beatLen;
    // Round away float noise so a time on a beat line shows that beat
    const clean = Math.abs(beats - Math.round(beats)) < 1e-4
        ? Math.round(beats)
        : beats;
    const measureInSection = Math.floor(clean / meter + EPS);
    const beatInMeasure = Math.max(0, clean - measureInSection * meter);
    return {
        measure: measurePrefix(points)[idx] + measureInSection + 1,
        beat: beatInMeasure + 1,
    };
}

// StepMania / Etterna: beats from the beat clock (stops, delays and warps
// included), measures from #TIMESIGNATURES (4/4 when there are none)
export function smBeatPositionAt(
    timing: SmTimingData,
    ms: number,
): BeatPosition {
    return smBeatPositionOf(timing, getCachedSmBeatClock(timing).msToBeat(ms));
}

export function smBeatPositionOf(
    timing: SmTimingData,
    rawBeat: number,
): BeatPosition {
    const beat = Math.max(0, rawBeat);
    const sigs = [...timing.timeSignatures]
        .filter((s) => s.beat >= 0 && s.numerator > 0 && s.denominator > 0)
        .sort((a, b) => a.beat - b.beat);
    let measure = 0;
    let segStart = 0;
    let beatsPerMeasure = 4;
    for (const sig of sigs) {
        if (sig.beat > beat) break;
        if (sig.beat > segStart) {
            measure += Math.ceil((sig.beat - segStart) / beatsPerMeasure - EPS);
            segStart = sig.beat;
        }
        beatsPerMeasure = (sig.numerator * 4) / sig.denominator;
    }
    const inSeg = beat - segStart;
    const clean = Math.abs(inSeg - Math.round(inSeg)) < 1e-4
        ? Math.round(inSeg)
        : inSeg;
    const m = Math.floor(clean / beatsPerMeasure + EPS);
    return {
        measure: measure + m + 1,
        beat: Math.max(0, clean - m * beatsPerMeasure) + 1,
    };
}

export function chartBeatPositionAt(
    chart: Pick<Chart, "timingPoints" | "smTiming">,
    ms: number,
): BeatPosition | null {
    if (chart.smTiming) return smBeatPositionAt(chart.smTiming, ms);
    return beatPositionAt(chart.timingPoints, ms);
}

// "measure:beat", the beat with up to two decimals when off the beat
export function formatBeatPosition(pos: BeatPosition | null): string {
    if (!pos) return "–:–";
    const beat = Math.round(pos.beat * 100) / 100;
    const beatText = Number.isInteger(beat)
        ? String(beat)
        : beat.toFixed(2).replace(/0$/, "");
    return `${pos.measure}:${beatText}`;
}
