import { addBreak as addChartBreak } from "../breakEdit";
import {
    addNote as addChartNote,
    mirrorNotes as mirrorChartNotes,
    moveNotes as moveChartNotes,
    removeNotes as removeChartNotes,
    resizeNote as resizeChartNote,
} from "../edit";
import {
    noteEnd,
    type Chart,
    type Note,
    type SVPoint,
} from "../model";
import {
    isNoteLocked,
    isRangeLocked,
    isTimeLocked,
    type ChartSection,
} from "../sections";
import {
    sampleWaveformAt as sampleWaveformWindow,
    spectralPositionAt as spectralPosWindow,
    spectralPositionFromBands,
} from "../waveform";
import {
    activeSvAt,
    addSvPoint as addChartSvPoint,
    buildSvTrack,
    clampSv,
    dominantBpm,
    roundSv,
    svPosToTime,
    svTimeToPos,
} from "../svEdit";
import { smNoteBeats } from "../smScroll";
import { getCachedSmBeatClock } from "../smTiming";
import { chartGridPoints } from "../smGrid";
import {
    snapStep,
    snapTime,
    stepSnap,
    timingPointAt,
    type GridPoint,
} from "../timing";
import type { NoteChordGroup, PluginHelpers } from "./types";

const MAX_BEAT_GRID = 50_000;
const EPS = 0.5;
const SAME_TIME_EPS = 0.05;

function toIdSet(ids: Iterable<number>): Set<number> {
    return ids instanceof Set ? ids : new Set(ids);
}

export function nextNoteId(notes: readonly Note[]): number {
    let max = 0;
    for (const n of notes) {
        if (n.id > max) max = n.id;
    }
    return max + 1;
}

export function selectedNotes(
    chart: Chart,
    selectedIds: Iterable<number>,
): Note[] {
    const set = toIdSet(selectedIds);
    if (set.size === 0) return [];
    return chart.notes.filter((n) => set.has(n.id));
}

export function notesInRange(
    notes: readonly Note[],
    startMs: number,
    endMs: number,
): Note[] {
    const lo = Math.min(startMs, endMs);
    const hi = Math.max(startMs, endMs);
    return notes.filter((n) => n.time <= hi + EPS && noteEnd(n) >= lo - EPS);
}

export function notesByLane(
    notes: readonly Note[],
    keyCount: number,
): Note[][] {
    const lanes: Note[][] = Array.from(
        { length: Math.max(1, keyCount) },
        () => [],
    );
    for (const n of notes) {
        if (n.lane >= 0 && n.lane < lanes.length) {
            lanes[n.lane].push(n);
        }
    }
    for (const col of lanes) {
        col.sort((a, b) => a.time - b.time || a.id - b.id);
    }
    return lanes;
}

export function groupByTime(
    notes: readonly Note[],
    toleranceMs: number = 2,
): NoteChordGroup[] {
    if (notes.length === 0) return [];
    const tol = Math.max(0, toleranceMs);
    const sorted = [...notes].sort(
        (a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id,
    );
    const groups: NoteChordGroup[] = [];
    for (const n of sorted) {
        const prev = groups[groups.length - 1];
        if (prev && Math.abs(n.time - prev.time) <= tol) {
            prev.notes.push(n);
        } else {
            groups.push({ time: n.time, notes: [n] });
        }
    }
    return groups;
}

export function isLaneRangeOccupied(
    notes: readonly Note[],
    lane: number,
    startMs: number,
    endMs: number,
    ignoreIds?: Iterable<number>,
): boolean {
    const lo = Math.min(startMs, endMs);
    const hi = Math.max(startMs, endMs);
    const ignored = ignoreIds ? toIdSet(ignoreIds) : null;
    for (const n of notes) {
        if (n.lane !== lane) continue;
        if (ignored && ignored.has(n.id)) continue;
        if (n.time <= hi + EPS && noteEnd(n) >= lo - EPS) return true;
    }
    return false;
}

export function beatGrid(
    points: readonly GridPoint[],
    startMs: number,
    endMs: number,
    divisor: number,
): number[] {
    if (
        points.length === 0 ||
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        !Number.isFinite(divisor) ||
        divisor <= 0 ||
        endMs < startMs
    ) {
        return [];
    }

    const out: number[] = [];
    let t = snapTime(points, startMs, divisor);
    if (t < startMs - EPS) {
        t = stepSnap(points, t, divisor, 1);
    }

    while (t <= endMs + EPS && out.length < MAX_BEAT_GRID) {
        out.push(Math.round(t * 1000) / 1000);
        const next = stepSnap(points, t, divisor, 1);
        if (!Number.isFinite(next) || next <= t + 1e-4) break;
        t = next;
    }
    return out;
}

function addTimingPointToChart(
    chart: Chart,
    time: number,
    bpm: number,
    meter: number = 4,
): Chart {
    if (!Number.isFinite(time) || !Number.isFinite(bpm) || bpm <= 0) {
        return chart;
    }
    const cleanTime = Math.round(time * 1000) / 1000;
    const cleanBpm = Math.round(bpm * 1000) / 1000;
    const cleanMeter = Math.min(16, Math.max(1, Math.round(meter)));
    const timingPoints = [
        ...chart.timingPoints,
        { time: cleanTime, bpm: cleanBpm, meter: cleanMeter },
    ].sort((a, b) => a.time - b.time);
    return { ...chart, timingPoints };
}

export function setSvRangeOnChart(
    chart: Chart,
    points: readonly Pick<SVPoint, "time" | "multiplier" | "sound">[],
    replaceStartMs?: number,
    replaceEndMs?: number,
): Chart {
    const incoming: SVPoint[] = [];
    for (const p of points) {
        if (!Number.isFinite(p.time) || !Number.isFinite(p.multiplier)) {
            continue;
        }
        incoming.push({
            time: Math.round(p.time * 1000) / 1000,
            multiplier: clampSv(p.multiplier),
            ...(p.sound ? { sound: { ...p.sound } } : {}),
        });
    }

    let kept: SVPoint[];
    if (
        replaceStartMs !== undefined &&
        replaceEndMs !== undefined &&
        Number.isFinite(replaceStartMs) &&
        Number.isFinite(replaceEndMs)
    ) {
        const lo = Math.min(replaceStartMs, replaceEndMs) - SAME_TIME_EPS;
        const hi = Math.max(replaceStartMs, replaceEndMs) + SAME_TIME_EPS;
        kept = chart.svPoints.filter((sv) => sv.time < lo || sv.time > hi);
    } else {
        kept = chart.svPoints.filter(
            (sv) =>
                !incoming.some(
                    (inc) => Math.abs(inc.time - sv.time) < SAME_TIME_EPS,
                ),
        );
    }

    const svPoints = [...kept, ...incoming].sort((a, b) => a.time - b.time);
    return { ...chart, svPoints };
}

function addNoteAtBeat(
    chart: Chart,
    lane: number,
    beat: number,
    endBeat: number = beat,
): Chart {
    if (!chart.smTiming || !Number.isFinite(beat) || !Number.isFinite(endBeat)) {
        return chart;
    }
    if (lane < 0 || lane >= chart.keyCount || beat < 0) return chart;
    const clock = getCachedSmBeatClock(chart.smTiming);
    const end = Math.max(beat, endBeat);
    const startMs = Math.round(clock.beatToMs(beat));
    if (startMs < 0) return chart;
    return addChartNote(
        chart,
        lane,
        startMs,
        Math.round(clock.beatToMs(end)),
        chart.sections,
        undefined,
        { beat, endBeat: end },
    );
}

function addBookmarkToChart(chart: Chart, time: number): Chart {
    if (!Number.isFinite(time) || time < 0) return chart;
    const rounded = Math.round(time);
    const prev = chart.bookmarks ?? [];
    if (prev.includes(rounded)) return chart;
    return {
        ...chart,
        bookmarks: [...prev, rounded].sort((a, b) => a - b),
    };
}

export function filterUnlockedNotes(
    notes: readonly Note[],
    sections: readonly ChartSection[] | undefined,
): Note[] {
    if (!sections || !sections.some((s) => s.locked)) return [...notes];
    return notes.filter((n) => !isNoteLocked(sections, n));
}

export function createPluginHelpers(): PluginHelpers {
    return {
        noteEnd,
        nextNoteId,
        selectedNotes,
        notesInRange,
        notesByLane,
        groupByTime,
        isRangeOccupied: isLaneRangeOccupied,

        addNote: (chart, lane, startMs, endMs) =>
            addChartNote(
                chart,
                lane,
                startMs,
                endMs ?? startMs,
                chart.sections,
            ),
        removeNotes: (chart, ids) =>
            removeChartNotes(chart, toIdSet(ids), chart.sections),
        moveNotes: (chart, ids, deltaLane, deltaTime) =>
            moveChartNotes(
                chart,
                toIdSet(ids),
                deltaLane,
                deltaTime,
                chart.sections,
            ),
        mirrorNotes: (chart, ids) =>
            mirrorChartNotes(chart, toIdSet(ids), chart.sections),
        resizeNote: (chart, id, releaseTime) =>
            resizeChartNote(chart, id, releaseTime, chart.sections),

        gridPoints: chartGridPoints,
        timingPointAt,
        snapStep,
        snapTime,
        stepSnap,
        beatGrid,
        addTimingPoint: addTimingPointToChart,

        beatToMs: (chart, beat) =>
            chart.smTiming
                ? getCachedSmBeatClock(chart.smTiming).beatToMs(beat)
                : undefined,
        msToBeat: (chart, ms) =>
            chart.smTiming
                ? getCachedSmBeatClock(chart.smTiming).msToBeat(ms)
                : undefined,
        noteBeats: (chart, note) =>
            chart.smTiming
                ? smNoteBeats(getCachedSmBeatClock(chart.smTiming), note)
                : undefined,
        addNoteAtBeat,

        dominantBpm,
        activeSvAt,
        roundSv,
        clampSv,
        buildSvTrack,
        svTimeToPos,
        svPosToTime,
        addSvPoint: addChartSvPoint,
        setSvRange: setSvRangeOnChart,

        addBookmark: addBookmarkToChart,
        addBreak: addChartBreak,
        isNoteLocked,
        isRangeLocked,
        isTimeLocked,
        filterUnlockedNotes,
        sampleWaveformAt: (waveform, timeMs, windowMs) =>
            sampleWaveformWindow(
                waveform,
                timeMs,
                windowMs,
                waveform?.audioOffsetMs ?? 0,
            ),
        spectralPositionFromBands,
        spectralPositionAt: (waveform, timeMs, windowMs) =>
            spectralPosWindow(
                waveform,
                timeMs,
                windowMs,
                waveform?.audioOffsetMs ?? 0,
            ),
    };
}
