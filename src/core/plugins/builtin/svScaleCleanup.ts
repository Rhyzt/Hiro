import type { Chart, SVPoint } from "../../model";
import type { HiroPlugin } from "../types";
import {
    clampSvForPlugin,
    nonGreenLineFormatWarning,
    SAME_TIME_EPS,
    sameSvLineSound,
    selectionTimeRange,
    type SvLineSound,
} from "./svHelpers";

export type SvToolOperation = "scale" | "intensity" | "cleanup";
export type SvToolScope = "all" | "selection";

export interface SvScaleCleanupOptions {
    operation: SvToolOperation;
    scope: SvToolScope;
    factor: number;
    intensityPercent: number;
    tolerance: number;
    preserveSoundLines: boolean;
    removeNeutralAtRed: boolean;
    clampOsuLimits: boolean;
    selectedIds: readonly number[];
}

export interface SvScaleCleanupReport {
    chart: Chart;
    affectedCount: number;
    removedCount: number;
    clampedCount: number;
}

const RANGE_EPS = 0.5;

export function applySvScaleOrCleanup(
    chart: Chart,
    opts: SvScaleCleanupOptions,
): SvScaleCleanupReport | { error: string } {
    if (chart.svPoints.length === 0) {
        return { error: "Chart has no green lines to process." };
    }

    let rangeStart = -Infinity;
    let rangeEnd = Infinity;
    if (opts.scope === "selection") {
        const range = selectionTimeRange(chart, opts.selectedIds);
        if (!range) {
            return {
                error: "Select at least one note to define a range, or switch Scope to 'Entire chart'.",
            };
        }
        rangeStart = range.startMs - RANGE_EPS;
        rangeEnd = range.endMs + RANGE_EPS;
    }

    const inScope = (time: number) => time >= rangeStart && time <= rangeEnd;

    if (opts.operation === "scale" || opts.operation === "intensity") {
        const factor = Number.isFinite(opts.factor) ? opts.factor : 1;
        const intensity =
            (Number.isFinite(opts.intensityPercent)
                ? opts.intensityPercent
                : 100) / 100;

        let affectedCount = 0;
        let clampedCount = 0;

        const svPoints: SVPoint[] = chart.svPoints.map((sv) => {
            if (!inScope(sv.time)) {
                return {
                    ...sv,
                    ...(sv.sound ? { sound: { ...sv.sound } } : {}),
                };
            }

            affectedCount++;
            const raw =
                opts.operation === "scale"
                    ? sv.multiplier * factor
                    : 1 + (sv.multiplier - 1) * intensity;
            const { value, clamped } = clampSvForPlugin(
                raw,
                opts.clampOsuLimits,
            );
            if (clamped) clampedCount++;
            return {
                ...sv,
                multiplier: value,
                ...(sv.sound ? { sound: { ...sv.sound } } : {}),
            };
        });

        if (affectedCount === 0) {
            return { error: "No green lines found in the selected range." };
        }

        return {
            chart: { ...chart, svPoints },
            affectedCount,
            removedCount: 0,
            clampedCount,
        };
    }

    // Cleanup / deduplicate pass: track red-line resets and active sound chronologically.
    const tolerance = Math.max(
        0,
        Number.isFinite(opts.tolerance) ? opts.tolerance : 0.001,
    );
    const reds = [...chart.timingPoints].sort((a, b) => a.time - b.time);
    const sortedSvs = [...chart.svPoints].sort((a, b) => a.time - b.time);

    let redIdx = 0;
    let activeSv = 1;
    let activeSound: SvLineSound | undefined = undefined;
    let removedCount = 0;
    const kept: SVPoint[] = [];

    for (let i = 0; i < sortedSvs.length; i++) {
        const sv = sortedSvs[i];
        let sharesRedTimestamp = false;

        while (
            redIdx < reds.length &&
            reds[redIdx].time <= sv.time + SAME_TIME_EPS
        ) {
            const red = reds[redIdx];
            if (Math.abs(red.time - sv.time) < SAME_TIME_EPS) {
                sharesRedTimestamp = true;
            }
            activeSv = 1;
            if (red.sound) activeSound = red.sound;
            redIdx++;
        }

        const copy: SVPoint = {
            ...sv,
            ...(sv.sound ? { sound: { ...sv.sound } } : {}),
        };

        if (!inScope(sv.time)) {
            kept.push(copy);
            activeSv = sv.multiplier;
            if (sv.sound) activeSound = sv.sound;
            continue;
        }

        const soundChanged =
            opts.preserveSoundLines &&
            sv.sound !== undefined &&
            !sameSvLineSound(activeSound, sv.sound);

        // If another green line follows at the exact same timestamp, this one is shadowed.
        const nextSv = sortedSvs[i + 1];
        const shadowedBySameTime =
            nextSv !== undefined &&
            Math.abs(nextSv.time - sv.time) < SAME_TIME_EPS;

        if (shadowedBySameTime && !soundChanged) {
            removedCount++;
            continue;
        }

        const svUnchanged = Math.abs(sv.multiplier - activeSv) <= tolerance;
        const redundantAtRed =
            sharesRedTimestamp &&
            Math.abs(sv.multiplier - 1) <= tolerance &&
            opts.removeNeutralAtRed;

        const isRedundant =
            (sharesRedTimestamp ? redundantAtRed : svUnchanged) &&
            !soundChanged;

        if (isRedundant) {
            removedCount++;
            continue;
        }

        kept.push(copy);
        activeSv = sv.multiplier;
        if (sv.sound) activeSound = sv.sound;
    }

    return {
        chart: { ...chart, svPoints: kept },
        affectedCount: kept.length,
        removedCount,
        clampedCount: 0,
    };
}

export const svScaleCleanupPlugin: HiroPlugin = {
    meta: {
        id: "builtin.sv-scale-cleanup",
        name: "SV Scale & Cleanup",
        version: "1.0.0",
        author: "Hiro",
        description:
            "Multiplies SVs, scales SV intensity around 1.0x, or removes redundant green lines while preserving hitsounds and kiai.",
        category: "timing",
        kind: "transform",
        source: "builtin",
        params: [
            {
                key: "operation",
                label: "Operation",
                type: "select",
                default: "scale",
                options: [
                    { value: "scale", label: "Multiply SVs by factor" },
                    {
                        value: "intensity",
                        label: "Adjust SV intensity around 1.0x",
                    },
                    {
                        value: "cleanup",
                        label: "Remove redundant green lines",
                    },
                ],
            },
            {
                key: "scope",
                label: "Scope",
                type: "select",
                default: "all",
                options: [
                    { value: "all", label: "Entire chart" },
                    { value: "selection", label: "Selected notes range" },
                ],
            },
            {
                key: "factor",
                label: "Scale factor",
                type: "number",
                default: 1,
                min: -100,
                max: 100,
                step: 0.05,
                unit: "x",
                visibleWhen: { key: "operation", equals: "scale" },
            },
            {
                key: "intensityPercent",
                label: "Intensity",
                type: "number",
                default: 75,
                min: -200,
                max: 300,
                step: 5,
                unit: "%",
                description:
                    "100% keeps SVs unchanged, 50% halves deviations from 1.0x, 0% flattens to 1.0x.",
                visibleWhen: { key: "operation", equals: "intensity" },
            },
            {
                key: "tolerance",
                label: "Duplicate tolerance",
                type: "number",
                default: 0.001,
                min: 0,
                max: 0.5,
                step: 0.001,
                unit: "x",
                visibleWhen: { key: "operation", equals: "cleanup" },
            },
            {
                key: "preserveSoundLines",
                label: "Preserve volume / hitsound / kiai lines",
                type: "boolean",
                default: true,
                visibleWhen: { key: "operation", equals: "cleanup" },
            },
            {
                key: "removeNeutralAtRed",
                label: "Remove redundant 1.0x on red lines",
                type: "boolean",
                default: true,
                visibleWhen: { key: "operation", equals: "cleanup" },
            },
            {
                key: "clampOsuLimits",
                label: "Clamp to osu! limits (0.1x–10x)",
                type: "boolean",
                default: true,
                visibleWhen: {
                    key: "operation",
                    in: ["scale", "intensity"],
                },
            },
        ],
    },
    run(ctx, params) {
        const operation = (params.operation as SvToolOperation) ?? "scale";
        const res = applySvScaleOrCleanup(ctx.chart, {
            operation,
            scope: (params.scope as SvToolScope) ?? "all",
            factor: typeof params.factor === "number" ? params.factor : 1,
            intensityPercent:
                typeof params.intensityPercent === "number"
                    ? params.intensityPercent
                    : 75,
            tolerance:
                typeof params.tolerance === "number" ? params.tolerance : 0.001,
            preserveSoundLines: Boolean(params.preserveSoundLines),
            removeNeutralAtRed: Boolean(params.removeNeutralAtRed),
            clampOsuLimits: Boolean(params.clampOsuLimits),
            selectedIds: ctx.selectedIds,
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

        let summary: string;
        if (operation === "cleanup") {
            summary =
                res.removedCount === 0
                    ? "No redundant green lines found."
                    : `Removed ${res.removedCount} redundant green line(s) (${res.affectedCount} remaining).`;
        } else if (operation === "intensity") {
            summary = `Adjusted SV intensity to ${params.intensityPercent}% across ${res.affectedCount} green line(s).`;
        } else {
            summary = `Scaled ${res.affectedCount} green line(s) by ${params.factor}x.`;
        }

        return {
            type: "chart",
            chart: res.chart,
            summary,
            ...(warnings.length > 0 ? { warnings } : {}),
        };
    },
};
