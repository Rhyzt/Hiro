import type { Chart, TimingPoint } from "./model";
import { timingPointAt } from "./timing";
import { mergeLineSound, type LineSoundPatch } from "./hitsounds";

// IEEE-754 safe envelope so both `bpm` and `beatLength = 60000 / bpm` stay finite and non-zero
export const MIN_ABS_BPM = 1e-300;
export const MAX_ABS_BPM = 1e300;
export const MIN_BPM = -MAX_ABS_BPM;
export const MAX_BPM = MAX_ABS_BPM;
export const MIN_METER = 1;
export const MAX_METER = 16;

export interface TimingPatch {
    time?: number;
    bpm?: number;
    meter?: number;
    sound?: LineSoundPatch;
}

export function roundBpm(bpm: number): number {
    if (!Number.isFinite(bpm) || bpm === 0) return 0;
    const abs = Math.abs(bpm);
    if (abs >= 1e12) return bpm;
    if (abs < 1) return Number(bpm.toPrecision(6));
    return Math.round(bpm * 1000) / 1000;
}

export function formatBpm(bpm: number): string {
    if (!Number.isFinite(bpm) || bpm === 0) return "120";
    const r = roundBpm(bpm);
    const abs = Math.abs(r);
    if (abs >= 1e7 || abs < 1e-3) {
        return r
            .toExponential(2)
            .replace(/\.?0+e/, "e")
            .replace("e+", "e");
    }
    return String(r);
}

// Sanitizes a BPM value while allowing arbitrary positive, negative, tiny, or
// extreme values (e.g. 1e100). Returns null only for 0, NaN, or ±Infinity.
export function sanitizeBpm(bpm: number): number | null {
    if (!Number.isFinite(bpm) || bpm === 0) return null;
    const sign = bpm < 0 ? -1 : 1;
    const abs = Math.min(MAX_ABS_BPM, Math.max(MIN_ABS_BPM, Math.abs(bpm)));
    return roundBpm(sign * abs);
}

export function clampBpm(bpm: number): number {
    return sanitizeBpm(bpm) ?? 120;
}

export function clampMeter(meter: number): number {
    return Math.min(MAX_METER, Math.max(MIN_METER, Math.round(meter)));
}

// Adds a new red line at `time` (ms). Missing bpm/meter inherit from the active
// section at that time. Skips if another red line already exists at the same ms.
export function addTimingPoint(
    chart: Chart,
    time: number,
    bpm?: number,
    meter?: number,
): Chart {
    if (!Number.isFinite(time)) return chart;
    const roundedTime = Math.round(time);
    if (
        chart.timingPoints.some((tp) => Math.abs(tp.time - roundedTime) < 0.5)
    ) {
        return chart;
    }

    const base = timingPointAt(chart.timingPoints, roundedTime) ?? {
        bpm: 120,
        meter: 4,
    };

    const nextPoint: TimingPoint = {
        time: roundedTime,
        bpm: clampBpm(bpm ?? base.bpm),
        meter: clampMeter(meter ?? base.meter),
    };

    const timingPoints = [...chart.timingPoints, nextPoint].sort(
        (a, b) => a.time - b.time,
    );
    return { ...chart, timingPoints };
}

// Updates a timing point by index, preserving its sound metadata and keeping
// the array sorted by time.
export function updateTimingPoint(
    chart: Chart,
    index: number,
    patch: TimingPatch,
): Chart {
    const current = chart.timingPoints[index];
    if (!current) return chart;

    const nextTime =
        patch.time !== undefined && Number.isFinite(patch.time)
            ? Math.round(patch.time)
            : current.time;
    const parsedBpm =
        patch.bpm !== undefined ? sanitizeBpm(patch.bpm) : current.bpm;
    const nextBpm = parsedBpm ?? current.bpm;
    const nextMeter =
        patch.meter !== undefined && Number.isFinite(patch.meter)
            ? clampMeter(patch.meter)
            : current.meter;

    const nextSound = patch.sound
        ? mergeLineSound(current.sound, patch.sound)
        : current.sound;
    const soundChanged =
        patch.sound !== undefined &&
        (nextSound?.sampleSet !== current.sound?.sampleSet ||
            nextSound?.sampleIndex !== current.sound?.sampleIndex ||
            nextSound?.volume !== current.sound?.volume ||
            nextSound?.effects !== current.sound?.effects);

    if (
        nextTime === current.time &&
        nextBpm === current.bpm &&
        nextMeter === current.meter &&
        !soundChanged
    ) {
        return chart;
    }

    const updated: TimingPoint = {
        ...current,
        time: nextTime,
        bpm: nextBpm,
        meter: nextMeter,
        ...(nextSound ? { sound: nextSound } : {}),
    };

    const timingPoints = [...chart.timingPoints];
    timingPoints[index] = updated;
    timingPoints.sort((a, b) => a.time - b.time);
    return { ...chart, timingPoints };
}

// Removes a timing point by index. Never deletes the last remaining timing point.
export function removeTimingPoint(chart: Chart, index: number): Chart {
    if (chart.timingPoints.length <= 1) return chart;
    if (index < 0 || index >= chart.timingPoints.length) return chart;

    const timingPoints = chart.timingPoints.filter((_, i) => i !== index);
    return { ...chart, timingPoints };
}

// Computes average BPM from a sequence of tap timestamps (ms).
// Returns null until at least 2 taps have been recorded.
export function computeTapBpm(tapsMs: readonly number[]): number | null {
    if (tapsMs.length < 2) return null;
    const span = tapsMs[tapsMs.length - 1] - tapsMs[0];
    if (span <= 0) return null;
    const avgInterval = span / (tapsMs.length - 1);
    return clampBpm(60000 / avgInterval);
}
