import type { BreakPeriod, Chart, Note } from "./model";
import { noteEnd } from "./model";

export const DEFAULT_AUTO_BREAK_GAP_MS = 5000;
export const DEFAULT_BREAK_LEAD_OUT_MS = 200;
export const DEFAULT_BREAK_LEAD_IN_MS = 650;
const FALLBACK_BREAK_DURATION_MS = 2000;

export interface BreakPatch {
    start?: number;
    end?: number;
}

export function breakHasConflict(
    notes: readonly Note[],
    br: BreakPeriod,
): boolean {
    return notes.some((n) => n.time <= br.end && noteEnd(n) >= br.start);
}

// Returns indices in `chart.breaks` that overlap at least one note.
export function breakConflictIndices(chart: Chart): Set<number> {
    const conflicts = new Set<number>();
    for (let i = 0; i < chart.breaks.length; i++) {
        if (breakHasConflict(chart.notes, chart.breaks[i])) {
            conflicts.add(i);
        }
    }
    return conflicts;
}

function overlapsOtherBreak(
    breaks: readonly BreakPeriod[],
    start: number,
    end: number,
    excludeIndex?: number,
): boolean {
    return breaks.some(
        (b, i) => i !== excludeIndex && b.start <= end && start <= b.end,
    );
}

// Adds a new break period [start, end] (ms). Rejects invalid or overlapping ranges.
export function addBreak(chart: Chart, start: number, end: number): Chart {
    if (!Number.isFinite(start) || !Number.isFinite(end)) return chart;
    const s = Math.max(0, Math.round(start));
    const e = Math.round(end);
    if (e <= s) return chart;
    if (overlapsOtherBreak(chart.breaks, s, e)) return chart;

    const breaks = [...chart.breaks, { start: s, end: e }].sort(
        (a, b) => a.start - b.start,
    );
    return { ...chart, breaks };
}

// Updates a break's start and/or end by index, keeping the list sorted and non-overlapping.
export function updateBreak(
    chart: Chart,
    index: number,
    patch: BreakPatch,
): Chart {
    const current = chart.breaks[index];
    if (!current) return chart;

    const nextStart =
        patch.start !== undefined && Number.isFinite(patch.start)
            ? Math.max(0, Math.round(patch.start))
            : current.start;
    const nextEnd =
        patch.end !== undefined && Number.isFinite(patch.end)
            ? Math.max(0, Math.round(patch.end))
            : current.end;

    if (nextEnd <= nextStart) return chart;
    if (nextStart === current.start && nextEnd === current.end) return chart;
    if (overlapsOtherBreak(chart.breaks, nextStart, nextEnd, index)) {
        return chart;
    }

    const breaks = [...chart.breaks];
    breaks[index] = { start: nextStart, end: nextEnd };
    breaks.sort((a, b) => a.start - b.start);
    return { ...chart, breaks };
}

export function removeBreak(chart: Chart, index: number): Chart {
    if (index < 0 || index >= chart.breaks.length) return chart;
    return {
        ...chart,
        breaks: chart.breaks.filter((_, i) => i !== index),
    };
}

// Suggests a clean break range around `cursorTime`, fitting into the gap
// between surrounding notes when possible.
export function suggestBreakAt(
    chart: Chart,
    cursorTime: number,
    maxTime: number,
): BreakPeriod {
    const cursor = Math.max(0, Math.round(cursorTime));
    const insideNote = chart.notes.some(
        (n) => n.time <= cursor && noteEnd(n) >= cursor,
    );

    if (!insideNote && chart.notes.length > 0) {
        let prevEnd: number | null = null;
        let nextStart: number | null = null;

        for (const n of chart.notes) {
            const end = noteEnd(n);
            if (end <= cursor) {
                prevEnd = prevEnd === null ? end : Math.max(prevEnd, end);
            }
            if (n.time >= cursor) {
                nextStart =
                    nextStart === null ? n.time : Math.min(nextStart, n.time);
            }
        }

        if (prevEnd !== null && nextStart !== null) {
            const paddedStart = Math.round(prevEnd + DEFAULT_BREAK_LEAD_OUT_MS);
            const paddedEnd = Math.round(nextStart - DEFAULT_BREAK_LEAD_IN_MS);
            if (paddedEnd > paddedStart) {
                return { start: paddedStart, end: paddedEnd };
            }
            // Tighter gap: keep a minimal 50 ms cushion so the break stays note-free
            const tightStart = Math.round(prevEnd + 50);
            const tightEnd = Math.round(nextStart - 50);
            if (tightEnd > tightStart) {
                return { start: tightStart, end: tightEnd };
            }
        } else if (prevEnd !== null) {
            const start = Math.max(
                cursor,
                Math.round(prevEnd + DEFAULT_BREAK_LEAD_OUT_MS),
            );
            const end = Math.max(
                start + 500,
                Math.min(
                    Math.round(maxTime),
                    start + FALLBACK_BREAK_DURATION_MS,
                ),
            );
            return { start, end };
        } else if (nextStart !== null) {
            const end = Math.round(nextStart - DEFAULT_BREAK_LEAD_IN_MS);
            if (end > 0) {
                const start = Math.max(
                    0,
                    Math.min(cursor, end - FALLBACK_BREAK_DURATION_MS),
                );
                if (end > start) return { start, end };
            }
        }
    }

    return {
        start: cursor,
        end: cursor + FALLBACK_BREAK_DURATION_MS,
    };
}

// Automatically detects breaks from empty gaps between consecutive notes
// (accounting for LN tails) whose duration is at least `minGapMs`.
export function autoDetectBreaks(
    chart: Chart,
    minGapMs: number = DEFAULT_AUTO_BREAK_GAP_MS,
    leadOutMs: number = DEFAULT_BREAK_LEAD_OUT_MS,
    leadInMs: number = DEFAULT_BREAK_LEAD_IN_MS,
): Chart {
    if (chart.notes.length < 2) return chart;

    const detected: BreakPeriod[] = [];
    let runningEnd = noteEnd(chart.notes[0]);

    for (let i = 1; i < chart.notes.length; i++) {
        const note = chart.notes[i];
        const gap = note.time - runningEnd;
        if (gap >= minGapMs) {
            const start = Math.max(0, Math.round(runningEnd + leadOutMs));
            const end = Math.round(note.time - leadInMs);
            if (end > start) {
                detected.push({ start, end });
            }
        }
        runningEnd = Math.max(runningEnd, noteEnd(note));
    }

    if (
        detected.length === chart.breaks.length &&
        detected.every(
            (b, i) =>
                b.start === chart.breaks[i].start &&
                b.end === chart.breaks[i].end,
        )
    ) {
        return chart;
    }

    return { ...chart, breaks: detected };
}
