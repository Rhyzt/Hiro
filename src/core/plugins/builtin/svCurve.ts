import type { Chart, SVPoint } from "../../model";
import { activeSvAt } from "../../svEdit";
import { snapTime } from "../../timing";
import { beatGrid } from "../helpers";
import type { HiroPlugin } from "../types";
import {
    advanceBeatsMs,
    clampSvForPlugin,
    mergeGeneratedSvs,
    nonGreenLineFormatWarning,
    roundTimeMs,
    SAME_TIME_EPS,
    selectionTimeRange,
} from "./svHelpers";

export type SvCurveScope = "selection" | "cursor";
export type SvCurveShape =
    | "linear"
    | "ease-in"
    | "ease-out"
    | "ease-in-out"
    | "exponential"
    | "sine";
export type SvBlendMode = "replace" | "multiply";

export interface SvCurveOptions {
    scope: SvCurveScope;
    durationBeats: number;
    snapDivisor: number;
    curve: SvCurveShape;
    power: number;
    cycles: number;
    startSv: number;
    endSv: number;
    blendMode: SvBlendMode;
    restoreAfter: boolean;
    restoreSv: number;
    clampOsuLimits: boolean;
    selectedIds: readonly number[];
    currentTime: number;
}

export interface SvCurveReport {
    chart: Chart;
    startMs: number;
    endMs: number;
    generatedCount: number;
    clampedCount: number;
}

export function evaluateCurve(
    shape: SvCurveShape,
    uRaw: number,
    startSv: number,
    endSv: number,
    power: number = 2,
    cycles: number = 1,
): number {
    const u = Math.min(1, Math.max(0, uRaw));
    const p = Math.max(1.01, Number.isFinite(power) ? power : 2);
    const c = Math.max(0.25, Number.isFinite(cycles) ? cycles : 1);

    switch (shape) {
        case "ease-in":
            return startSv + (endSv - startSv) * Math.pow(u, p);
        case "ease-out":
            return startSv + (endSv - startSv) * (1 - Math.pow(1 - u, p));
        case "ease-in-out": {
            const eased =
                u < 0.5
                    ? 0.5 * Math.pow(2 * u, p)
                    : 1 - 0.5 * Math.pow(2 * (1 - u), p);
            return startSv + (endSv - startSv) * eased;
        }
        case "exponential": {
            if (startSv > 0 && endSv > 0) {
                return startSv * Math.pow(endSv / startSv, u);
            }
            if (startSv < 0 && endSv < 0) {
                return (
                    -Math.abs(startSv) * Math.pow(Math.abs(endSv / startSv), u)
                );
            }
            return startSv + (endSv - startSv) * u;
        }
        case "sine": {
            const wave = 0.5 - 0.5 * Math.cos(2 * Math.PI * c * u);
            return startSv + (endSv - startSv) * wave;
        }
        case "linear":
        default:
            return startSv + (endSv - startSv) * u;
    }
}

export function buildBoundedTicks(
    chart: Chart,
    startMs: number,
    endMs: number,
    snapDivisor: number,
): number[] {
    const safeDiv =
        Number.isFinite(snapDivisor) && snapDivisor > 0 ? snapDivisor : 4;
    const raw = beatGrid(chart.timingPoints, startMs, endMs, safeDiv);
    const ticks: number[] = [];

    const pushUnique = (t: number) => {
        const clean = roundTimeMs(t);
        const prev = ticks[ticks.length - 1];
        if (prev === undefined || clean - prev > SAME_TIME_EPS) {
            ticks.push(clean);
        }
    };

    pushUnique(startMs);
    for (const t of raw) {
        if (t > startMs + SAME_TIME_EPS && t < endMs - SAME_TIME_EPS) {
            pushUnique(t);
        }
    }
    pushUnique(endMs);
    return ticks;
}

export function generateSvCurve(
    chart: Chart,
    opts: SvCurveOptions,
): SvCurveReport | { error: string } {
    if (chart.timingPoints.length === 0) {
        return { error: "Chart has no red timing points." };
    }

    const snapDivisor =
        Number.isFinite(opts.snapDivisor) && opts.snapDivisor > 0
            ? opts.snapDivisor
            : 4;

    let startMs: number;
    let endMs: number;

    if (opts.scope === "selection") {
        const range = selectionTimeRange(chart, opts.selectedIds);
        if (!range || range.endMs - range.startMs <= 0.5) {
            return {
                error: "Select at least two notes at different times (or a single LN), or switch Scope to 'From cursor (beats)'.",
            };
        }
        startMs = roundTimeMs(range.startMs);
        endMs = roundTimeMs(range.endMs);
    } else {
        const beats =
            Number.isFinite(opts.durationBeats) && opts.durationBeats > 0
                ? opts.durationBeats
                : 4;
        const snappedStart = snapTime(
            chart.timingPoints,
            Math.max(0, opts.currentTime),
            snapDivisor,
        );
        startMs = roundTimeMs(Math.max(0, snappedStart));
        endMs = advanceBeatsMs(chart.timingPoints, startMs, beats);
        if (endMs - startMs <= 0.5) {
            return { error: "Curve duration must be greater than 0." };
        }
    }

    const ticks = buildBoundedTicks(chart, startMs, endMs, snapDivisor);
    if (ticks.length < 2) {
        return { error: "Range is too short for the selected snap divisor." };
    }

    let clampedCount = 0;
    const generated: SVPoint[] = [];

    const evalAtTime = (t: number): number => {
        const span = Math.max(1e-6, endMs - startMs);
        const u = (t - startMs) / span;
        const raw = evaluateCurve(
            opts.curve,
            u,
            opts.startSv,
            opts.endSv,
            opts.power,
            opts.cycles,
        );
        const combined =
            opts.blendMode === "multiply"
                ? activeSvAt(chart.timingPoints, chart.svPoints, t) * raw
                : raw;
        return clampSvForPlugin(combined, opts.clampOsuLimits).value;
    };

    if (opts.restoreAfter) {
        const rampTicks = ticks.slice(0, -1);
        const denom = Math.max(1, rampTicks.length - 1);
        for (let i = 0; i < rampTicks.length; i++) {
            const t = rampTicks[i];
            const u = rampTicks.length === 1 ? 0 : i / denom;
            const raw = evaluateCurve(
                opts.curve,
                u,
                opts.startSv,
                opts.endSv,
                opts.power,
                opts.cycles,
            );
            const combined =
                opts.blendMode === "multiply"
                    ? activeSvAt(chart.timingPoints, chart.svPoints, t) * raw
                    : raw;
            const { value, clamped } = clampSvForPlugin(
                combined,
                opts.clampOsuLimits,
            );
            if (clamped) clampedCount++;
            generated.push({ time: t, multiplier: value });
        }

        const endClamp = clampSvForPlugin(opts.restoreSv, opts.clampOsuLimits);
        if (endClamp.clamped) clampedCount++;
        generated.push({
            time: ticks[ticks.length - 1],
            multiplier: endClamp.value,
        });
    } else {
        const denom = Math.max(1, ticks.length - 1);
        for (let i = 0; i < ticks.length; i++) {
            const t = ticks[i];
            const u = i / denom;
            const raw = evaluateCurve(
                opts.curve,
                u,
                opts.startSv,
                opts.endSv,
                opts.power,
                opts.cycles,
            );
            const combined =
                opts.blendMode === "multiply"
                    ? activeSvAt(chart.timingPoints, chart.svPoints, t) * raw
                    : raw;
            const { value, clamped } = clampSvForPlugin(
                combined,
                opts.clampOsuLimits,
            );
            if (clamped) clampedCount++;
            generated.push({ time: t, multiplier: value });
        }
    }

    const svPoints = mergeGeneratedSvs(
        chart.svPoints,
        generated,
        startMs,
        endMs,
        evalAtTime,
    );

    return {
        chart: { ...chart, svPoints },
        startMs,
        endMs,
        generatedCount: generated.length,
        clampedCount,
    };
}

export const svCurvePlugin: HiroPlugin = {
    meta: {
        id: "builtin.sv-curve",
        name: "SV Curve / Ramp Generator",
        version: "1.0.0",
        author: "Hiro",
        description:
            "Generates smooth SV ramps, easing curves, or sine oscillations across the selected range or from the cursor.",
        category: "timing",
        kind: "transform",
        source: "builtin",
        params: [
            {
                key: "scope",
                label: "Scope",
                type: "select",
                default: "selection",
                options: [
                    { value: "selection", label: "Selected notes range" },
                    { value: "cursor", label: "From cursor (beats)" },
                ],
                description:
                    "Span between the first and last selected notes, or start at the playback cursor.",
            },
            {
                key: "durationBeats",
                label: "Duration",
                type: "number",
                default: 4,
                min: 0.25,
                max: 256,
                step: 0.25,
                unit: "beats",
                visibleWhen: { key: "scope", equals: "cursor" },
            },
            {
                key: "snapDivisor",
                label: "Step snap",
                type: "snap",
                default: 4,
                description:
                    "Grid resolution at which green lines are placed along the curve.",
            },
            {
                key: "curve",
                label: "Curve shape",
                type: "select",
                default: "linear",
                options: [
                    { value: "linear", label: "Linear" },
                    { value: "ease-in", label: "Ease-In (accelerate)" },
                    { value: "ease-out", label: "Ease-Out (decelerate)" },
                    { value: "ease-in-out", label: "Ease-In-Out (S-curve)" },
                    { value: "exponential", label: "Exponential (geometric)" },
                    { value: "sine", label: "Sine wave (oscillate)" },
                ],
            },
            {
                key: "power",
                label: "Curve power",
                type: "number",
                default: 2,
                min: 1.1,
                max: 6,
                step: 0.1,
                description: "Higher values create sharper acceleration.",
                visibleWhen: {
                    key: "curve",
                    in: ["ease-in", "ease-out", "ease-in-out"],
                },
            },
            {
                key: "cycles",
                label: "Sine cycles",
                type: "number",
                default: 1,
                min: 0.5,
                max: 32,
                step: 0.5,
                visibleWhen: { key: "curve", equals: "sine" },
            },
            {
                key: "startSv",
                label: "Start SV",
                type: "number",
                default: 0.5,
                min: -100,
                max: 100,
                step: 0.05,
                unit: "x",
            },
            {
                key: "endSv",
                label: "End / Peak SV",
                type: "number",
                default: 2,
                min: -100,
                max: 100,
                step: 0.05,
                unit: "x",
            },
            {
                key: "blendMode",
                label: "Existing SVs",
                type: "select",
                default: "replace",
                options: [
                    { value: "replace", label: "Replace SVs in range" },
                    {
                        value: "multiply",
                        label: "Multiply over existing SVs",
                    },
                ],
            },
            {
                key: "restoreAfter",
                label: "Restore SV at end",
                type: "boolean",
                default: true,
                description:
                    "Places a final reset green line at the end timestamp so normal scroll resumes.",
            },
            {
                key: "restoreSv",
                label: "Restore SV value",
                type: "number",
                default: 1,
                min: -100,
                max: 100,
                step: 0.05,
                unit: "x",
                visibleWhen: { key: "restoreAfter", equals: true },
            },
            {
                key: "clampOsuLimits",
                label: "Clamp to osu! limits (0.1x–10x)",
                type: "boolean",
                default: true,
                description:
                    "Uncheck for Quaver 0x/negative SVs or extreme multipliers.",
            },
        ],
    },
    run(ctx, params) {
        const res = generateSvCurve(ctx.chart, {
            scope: (params.scope as SvCurveScope) ?? "selection",
            durationBeats:
                typeof params.durationBeats === "number"
                    ? params.durationBeats
                    : 4,
            snapDivisor:
                typeof params.snapDivisor === "number"
                    ? params.snapDivisor
                    : ctx.snapDivisor,
            curve: (params.curve as SvCurveShape) ?? "linear",
            power: typeof params.power === "number" ? params.power : 2,
            cycles: typeof params.cycles === "number" ? params.cycles : 1,
            startSv: typeof params.startSv === "number" ? params.startSv : 0.5,
            endSv: typeof params.endSv === "number" ? params.endSv : 2,
            blendMode: (params.blendMode as SvBlendMode) ?? "replace",
            restoreAfter: Boolean(params.restoreAfter),
            restoreSv:
                typeof params.restoreSv === "number" ? params.restoreSv : 1,
            clampOsuLimits: Boolean(params.clampOsuLimits),
            selectedIds: ctx.selectedIds,
            currentTime: ctx.currentTime,
        });

        if ("error" in res) {
            return { type: "error", message: res.error };
        }

        const warnings: string[] = [];
        const fmtWarn = nonGreenLineFormatWarning(ctx.chart);
        if (fmtWarn) warnings.push(fmtWarn);
        if (res.clampedCount > 0) {
            warnings.push(
                `${res.clampedCount} green line(s) hit SV clamp bounds.`,
            );
        }

        return {
            type: "chart",
            chart: res.chart,
            summary: `Generated ${res.generatedCount} SV curve points (${Math.round(res.startMs)}–${Math.round(res.endMs)} ms).`,
            ...(warnings.length > 0 ? { warnings } : {}),
        };
    },
};
