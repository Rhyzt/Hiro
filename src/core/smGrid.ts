// The snap grid of a StepMania chart. `timingPoints` only says when its BPM
// changes: these points also say on which beat, so a BPM change, stop, delay or
// warp in the middle of a beat does not shift the lines after it.

import { DEFAULT_LINE_SOUND } from "./hitsounds";
import type { Chart, SmTimingData, TimingPoint } from "./model";
import { getCachedSmBeatClock, SM_BEAT_EPS } from "./smTiming";
import {
    gridSpanAt,
    gridSpanLineTime,
    hasGridBeats,
    sameTimingPoints,
    timingPointIndexAt,
    type GridPoint,
} from "./timing";

interface SmBar {
    beat: number; // where a bar of this length starts
    length: number; // in beats
    meter: number;
}

// Bars as smBeatPositionOf counts them
function smBars(timing: SmTimingData): SmBar[] {
    const bars: SmBar[] = [{ beat: 0, length: 4, meter: 4 }];
    const sigs = [...timing.timeSignatures]
        .filter((s) => s.beat >= 0 && s.numerator > 0 && s.denominator > 0)
        .sort((a, b) => a.beat - b.beat);
    for (const sig of sigs) {
        const bar: SmBar = {
            beat: sig.beat,
            length: (sig.numerator * 4) / sig.denominator,
            meter: sig.numerator,
        };
        if (sig.beat <= bars[bars.length - 1].beat) bars.pop();
        bars.push(bar);
    }
    return bars;
}

function buildSmGridPoints(timing: SmTimingData): GridPoint[] {
    const { states } = getCachedSmBeatClock(timing);
    const bars = smBars(timing);
    const points: GridPoint[] = [];
    let bar = 0;

    const add = (
        sec: number,
        beat: number,
        bpm: number,
        flags: Pick<GridPoint, "noRow" | "paused"> = {},
    ) => {
        while (
            bar + 1 < bars.length &&
            bars[bar + 1].beat <= beat + SM_BEAT_EPS
        ) {
            bar++;
        }
        const point: GridPoint = {
            time: sec * 1000,
            bpm,
            meter: bars[bar].meter,
            beat,
            ...flags,
            barBeat: bars[bar].beat,
            barLength: bars[bar].length,
        };
        const prev = points[points.length - 1];
        if (prev && point.time - prev.time < 1e-6) {
            // The end of a warp: its beats start here, but its first row does
            // too
            points.pop();
            const warpBeat = prev.warpBeat ?? (prev.noRow ? undefined : prev.beat);
            if (warpBeat !== undefined) point.warpBeat = warpBeat;
        }
        points.push(point);
    };

    states.forEach((st, i) => {
        const { beat, bpmAfter, warpedAfter } = st;
        if (st.noteSec > st.arriveSec) {
            add(st.arriveSec, beat, bpmAfter, { noRow: true, paused: true });
        }
        const halted = warpedAfter ? { paused: true } : {};
        if (st.departSec > st.noteSec) {
            // The slower BPM of the two around the stop: a very fast one has
            // no lines, and the row of the stop is one
            const bpmBefore = i > 0 ? states[i - 1].bpmAfter : bpmAfter;
            add(st.noteSec, beat, Math.min(bpmBefore, bpmAfter), {
                paused: true,
            });
            add(st.departSec, beat, bpmAfter, { noRow: true, ...halted });
        } else {
            add(st.noteSec, beat, bpmAfter, halted);
        }

        // Time signatures change the bars without a red line
        if (warpedAfter) return;
        const end = i + 1 < states.length ? states[i + 1].beat : Infinity;
        for (let k = bar + 1; k < bars.length; k++) {
            const at = bars[k].beat;
            if (at >= end - SM_BEAT_EPS) break;
            add(st.departSec + ((at - beat) * 60) / bpmAfter, at, bpmAfter);
        }
    });
    return points;
}

const gridCache = new WeakMap<
    readonly TimingPoint[],
    { timing: SmTimingData; grid: readonly GridPoint[] }
>();

// The points the snap lines of a chart come from. .osu / .qua: its red lines.
// The list is read-only on purpose: it must never be stored in `timingPoints`.
export function chartGridPoints(
    chart: Pick<Chart, "timingPoints" | "smTiming">,
): readonly GridPoint[] {
    const { timingPoints, smTiming } = chart;
    if (!smTiming) return timingPoints;
    const cached = gridCache.get(timingPoints);
    if (cached && cached.timing === smTiming) return cached.grid;
    // Red lines edited without the beats (by a plugin) decide until it is saved
    const inSync = sameTimingPoints(
        timingPoints,
        getCachedSmBeatClock(smTiming).timingPoints,
    );
    const grid = inSync ? buildSmGridPoints(smTiming) : timingPoints;
    gridCache.set(timingPoints, { timing: smTiming, grid });
    return grid;
}

// Bit of the effects of an .osu line: no bar line at the point itself
const EFFECT_OMIT_BAR_LINE = 8;
// ms: a beat this close to a line of the red line before it is on its grid
const RED_LINE_TOLERANCE = 1;

// Red lines for a StepMania chart exported to .osu / .qua, where every red line
// starts the grid again: one more, hidden, on the first whole beat after a
// change in the middle of a beat puts it back on the beats.
export function exportedRedLines(
    chart: Pick<Chart, "timingPoints" | "smTiming">,
    target: "osu" | "qua",
): TimingPoint[] {
    const grid = chartGridPoints(chart);
    if (!hasGridBeats(grid)) return chart.timingPoints;

    const reds = chart.timingPoints.map((tp) => {
        // `timingPoints` rounds the BPM to 3 decimals
        const { bpm } = grid[timingPointIndexAt(grid, tp.time + 1e-3)];
        return Math.abs(bpm - tp.bpm) <= 1e-3 ? { ...tp, bpm } : tp;
    });
    const hiddenLine =
        target === "osu"
            ? { sound: { ...DEFAULT_LINE_SOUND, effects: EFFECT_OMIT_BAR_LINE } }
            : { hidden: true };

    const out: TimingPoint[] = [];
    let next = 0;
    for (let i = 0; i < grid.length; i++) {
        const span = gridSpanAt(grid, i, 1);
        // Not the first row of a warp: the beats go on from its end
        const startsOnBeat =
            span.startLine !== undefined &&
            Math.abs(span.startOrigin + span.startLine - (grid[i].beat ?? 0)) <
                0.01;
        let beatMs: number;
        if (startsOnBeat) {
            beatMs = span.time;
        } else if (span.first <= span.last) {
            beatMs = gridSpanLineTime(span, span.first);
        } else {
            continue;
        }
        while (next < reds.length && reds[next].time <= beatMs + 1e-3) {
            out.push(reds[next++]);
        }
        const red = out[out.length - 1] ?? reds[0];
        const beats = ((beatMs - red.time) * red.bpm) / 60000;
        const offMs = (Math.abs(beats - Math.round(beats)) * 60000) / red.bpm;
        if (offMs <= RED_LINE_TOLERANCE) continue;
        out.push({
            time: Math.round(beatMs * 1000) / 1000,
            bpm: grid[i].bpm,
            meter: red.meter,
            ...hiddenLine,
        });
    }
    out.push(...reds.slice(next));
    return out;
}
