import {
    noteEnd,
    type Chart,
    type SVPoint,
    type TimingPoint,
} from "../../model";
import { clampSv, roundSv } from "../../svEdit";
import { timingPointAt } from "../../timing";
import { selectedNotes } from "../helpers";

export const OSU_MIN_SV = 0.1;
export const OSU_MAX_SV = 10;
export const SAME_TIME_EPS = 0.05;

export type SvLineSound = NonNullable<SVPoint["sound"]>;

export function roundTimeMs(timeMs: number): number {
    return Math.round(timeMs * 1000) / 1000;
}

export function clampSvForPlugin(
    raw: number,
    clampOsuLimits: boolean,
): { value: number; clamped: boolean } {
    if (!Number.isFinite(raw)) {
        return { value: 1, clamped: true };
    }
    if (clampOsuLimits) {
        const clamped = raw < OSU_MIN_SV || raw > OSU_MAX_SV;
        const bounded = Math.min(OSU_MAX_SV, Math.max(OSU_MIN_SV, raw));
        return { value: roundSv(bounded), clamped };
    }
    const bounded = clampSv(raw);
    const clamped = Math.abs(bounded - roundSv(raw)) > 1e-4;
    return { value: bounded, clamped };
}

export function selectionTimeRange(
    chart: Chart,
    selectedIds: readonly number[],
): { startMs: number; endMs: number } | null {
    const notes = selectedNotes(chart, selectedIds);
    if (notes.length === 0) return null;

    let startMs = Infinity;
    let endMs = -Infinity;
    for (const n of notes) {
        if (n.time < startMs) startMs = n.time;
        const end = noteEnd(n);
        if (end > endMs) endMs = end;
    }
    return { startMs, endMs };
}

// Advances `beats` beats forward from `startMs`, respecting any BPM changes along the way.
export function advanceBeatsMs(
    timingPoints: readonly TimingPoint[],
    startMs: number,
    beats: number,
): number {
    if (!Number.isFinite(startMs) || !Number.isFinite(beats) || beats <= 0) {
        return startMs;
    }

    const reds = timingPoints
        .filter((tp) => Number.isFinite(tp.bpm) && tp.bpm > 0)
        .sort((a, b) => a.time - b.time);

    if (reds.length === 0) {
        return roundTimeMs(startMs + beats * 500);
    }

    let t = startMs;
    let remaining = beats;
    let activeBpm = (timingPointAt(reds, t) ?? reds[0]).bpm;

    for (const tp of reds) {
        if (tp.time <= t + 1e-6) continue;
        const beatMs = 60000 / activeBpm;
        const spanBeats = (tp.time - t) / beatMs;
        if (spanBeats >= remaining) {
            return roundTimeMs(t + remaining * beatMs);
        }
        remaining -= spanBeats;
        t = tp.time;
        activeBpm = tp.bpm;
    }

    return roundTimeMs(t + remaining * (60000 / activeBpm));
}

export function sameSvLineSound(a?: SvLineSound, b?: SvLineSound): boolean {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return (
        a.sampleSet === b.sampleSet &&
        a.sampleIndex === b.sampleIndex &&
        a.volume === b.volume &&
        a.effects === b.effects
    );
}

// Replaces SVs inside [replaceStartMs, replaceEndMs] with `generated`, while
// preserving any `sound` metadata (volume/hitsounds/kiai) from existing green lines.
export function mergeGeneratedSvs(
    existing: readonly SVPoint[],
    generated: readonly SVPoint[],
    replaceStartMs: number,
    replaceEndMs: number,
    evalAt?: (timeMs: number) => number,
): SVPoint[] {
    const lo = Math.min(replaceStartMs, replaceEndMs) - SAME_TIME_EPS;
    const hi = Math.max(replaceStartMs, replaceEndMs) + SAME_TIME_EPS;

    // Deduplicate generated points sharing the exact same timestamp (last wins).
    const sortedGen = [...generated].sort((a, b) => a.time - b.time);
    const dedupGen: SVPoint[] = [];
    for (const g of sortedGen) {
        const clean: SVPoint = {
            time: roundTimeMs(g.time),
            multiplier: g.multiplier,
            ...(g.sound ? { sound: { ...g.sound } } : {}),
        };
        const prev = dedupGen[dedupGen.length - 1];
        if (prev && Math.abs(clean.time - prev.time) < SAME_TIME_EPS) {
            dedupGen[dedupGen.length - 1] = clean;
        } else {
            dedupGen.push(clean);
        }
    }

    const kept: SVPoint[] = [];
    const preservedSoundPoints: SVPoint[] = [];

    for (const sv of existing) {
        if (sv.time < lo || sv.time > hi) {
            kept.push({
                ...sv,
                ...(sv.sound ? { sound: { ...sv.sound } } : {}),
            });
            continue;
        }

        if (!sv.sound) continue;

        const match = dedupGen.find(
            (g) => Math.abs(g.time - sv.time) < SAME_TIME_EPS,
        );
        if (match) {
            if (!match.sound) {
                match.sound = { ...sv.sound };
            }
        } else {
            const mult = evalAt ? evalAt(sv.time) : sv.multiplier;
            preservedSoundPoints.push({
                time: sv.time,
                multiplier: mult,
                sound: { ...sv.sound },
            });
        }
    }

    return [...kept, ...dedupGen, ...preservedSoundPoints].sort(
        (a, b) => a.time - b.time,
    );
}

export function nonGreenLineFormatWarning(chart: Chart): string | null {
    const fmt = chart.original?.format;
    if (fmt === "sm" || fmt === "ssc") {
        return "Green-line SVs are saved in .osu and .qua charts; .sm/.ssc charts serialize #SCROLLS/#SPEEDS instead.";
    }
    return null;
}
