import type { Chart, SVPoint, TimingPoint } from "../../model";
import { clampSv, dominantBpm, roundSv } from "../../svEdit";
import { timingPointAt } from "../../timing";
import type { HiroPlugin } from "../types";

export type BaseBpmMode = "dominant" | "first" | "max" | "min" | "custom";
export type ExistingSvMode = "preserve" | "replace";

export interface NormalizeSvOptions {
    baseBpmMode: BaseBpmMode;
    customBpm: number;
    existingSvMode: ExistingSvMode;
    clampOsuLimits: boolean;
    omitNeutral: boolean;
    songEndMs: number;
}

export interface NormalizeSvReport {
    chart: Chart;
    targetBpm: number;
    effectiveRedLines: number;
    addedOrUpdatedCount: number;
    clampedCount: number;
}

const OSU_MIN_SV = 0.1;
const OSU_MAX_SV = 10;
const NEUTRAL_EPS = 0.0005;
const SAME_TIME_EPS = 0.05;

export function resolveTargetBpm(
    timingPoints: readonly TimingPoint[],
    mode: BaseBpmMode,
    customBpm: number,
    songEndMs: number,
): number {
    const valid = timingPoints.filter(
        (tp) => tp.bpm > 0 && Number.isFinite(tp.bpm),
    );
    if (valid.length === 0) return 120;

    switch (mode) {
        case "first":
            return valid[0].bpm;
        case "max":
            return valid.reduce((m, tp) => Math.max(m, tp.bpm), valid[0].bpm);
        case "min":
            return valid.reduce((m, tp) => Math.min(m, tp.bpm), valid[0].bpm);
        case "custom":
            return Number.isFinite(customBpm) && customBpm > 0
                ? customBpm
                : dominantBpm(valid, songEndMs);
        case "dominant":
        default:
            return dominantBpm(valid, songEndMs);
    }
}

// If multiple red lines share the exact same timestamp, only the last one takes effect.
function effectiveTimingPoints(
    timingPoints: readonly TimingPoint[],
): TimingPoint[] {
    const sorted = timingPoints
        .filter((tp) => tp.bpm > 0 && Number.isFinite(tp.bpm))
        .sort((a, b) => a.time - b.time);

    const collapsed: TimingPoint[] = [];
    for (const tp of sorted) {
        const prev = collapsed[collapsed.length - 1];
        if (prev && Math.abs(tp.time - prev.time) < SAME_TIME_EPS) {
            collapsed[collapsed.length - 1] = tp;
        } else {
            collapsed.push(tp);
        }
    }
    return collapsed;
}

function clampMultiplier(
    raw: number,
    clampOsuLimits: boolean,
): { value: number; clamped: boolean } {
    if (clampOsuLimits) {
        const clamped = raw < OSU_MIN_SV || raw > OSU_MAX_SV;
        const bounded = Math.min(OSU_MAX_SV, Math.max(OSU_MIN_SV, raw));
        return { value: roundSv(bounded), clamped };
    }
    const bounded = clampSv(raw);
    const clamped = Math.abs(bounded - roundSv(raw)) > 1e-4;
    return { value: bounded, clamped };
}

export function normalizeChartSvs(
    chart: Chart,
    opts: NormalizeSvOptions,
): NormalizeSvReport {
    const reds = effectiveTimingPoints(chart.timingPoints);
    if (reds.length === 0) {
        return {
            chart,
            targetBpm: 120,
            effectiveRedLines: 0,
            addedOrUpdatedCount: 0,
            clampedCount: 0,
        };
    }

    const targetBpm = resolveTargetBpm(
        reds,
        opts.baseBpmMode,
        opts.customBpm,
        opts.songEndMs,
    );

    let clampedCount = 0;
    const nextSvs: SVPoint[] = [];

    if (opts.existingSvMode === "preserve") {
        // Scale every existing green line by (targetBpm / activeBpm) to keep stylistic SV ratios.
        for (const sv of chart.svPoints) {
            const activeRed = timingPointAt(reds, sv.time) ?? reds[0];
            const rawMult = sv.multiplier * (targetBpm / activeRed.bpm);
            const { value, clamped } = clampMultiplier(
                rawMult,
                opts.clampOsuLimits,
            );
            if (clamped) clampedCount++;
            nextSvs.push({
                ...sv,
                multiplier: value,
                ...(sv.sound ? { sound: { ...sv.sound } } : {}),
            });
        }

        // Insert a normalizing green line on every red line that does not already have one.
        for (const tp of reds) {
            const hasGreenAtRed = nextSvs.some(
                (sv) => Math.abs(sv.time - tp.time) < SAME_TIME_EPS,
            );
            if (hasGreenAtRed) continue;

            const rawMult = targetBpm / tp.bpm;
            const { value, clamped } = clampMultiplier(
                rawMult,
                opts.clampOsuLimits,
            );
            if (opts.omitNeutral && Math.abs(value - 1) < NEUTRAL_EPS) {
                continue;
            }
            if (clamped) clampedCount++;
            nextSvs.push({
                time: tp.time,
                multiplier: value,
                ...(tp.sound ? { sound: { ...tp.sound } } : {}),
            });
        }
    } else {
        // Replace mode: rebuild green lines purely from red-line BPM ratios.
        for (const tp of reds) {
            const rawMult = targetBpm / tp.bpm;
            const { value, clamped } = clampMultiplier(
                rawMult,
                opts.clampOsuLimits,
            );
            if (opts.omitNeutral && Math.abs(value - 1) < NEUTRAL_EPS) {
                continue;
            }
            if (clamped) clampedCount++;
            nextSvs.push({
                time: tp.time,
                multiplier: value,
                ...(tp.sound ? { sound: { ...tp.sound } } : {}),
            });
        }
    }

    nextSvs.sort((a, b) => a.time - b.time);

    return {
        chart: { ...chart, svPoints: nextSvs },
        targetBpm: Math.round(targetBpm * 1000) / 1000,
        effectiveRedLines: reds.length,
        addedOrUpdatedCount: nextSvs.length,
        clampedCount,
    };
}

export const svNormalizerPlugin: HiroPlugin = {
    meta: {
        id: "builtin.sv-normalizer",
        name: "SV Normalizer",
        version: "1.0.0",
        author: "Hiro",
        description:
            "Cancels BPM changes automatically using green lines so scroll velocity stays constant across red lines.",
        category: "timing",
        kind: "transform",
        source: "builtin",
        params: [
            {
                key: "baseBpmMode",
                label: "Base BPM",
                type: "select",
                default: "dominant",
                options: [
                    { value: "dominant", label: "Dominant BPM (osu! 1.0x)" },
                    { value: "first", label: "First red line" },
                    { value: "max", label: "Highest BPM" },
                    { value: "min", label: "Lowest BPM" },
                    { value: "custom", label: "Custom BPM" },
                ],
                description:
                    "Reference BPM whose scroll speed becomes the constant target speed.",
            },
            {
                key: "customBpm",
                label: "Custom BPM",
                type: "number",
                default: 180,
                min: 1,
                max: 10000,
                step: 1,
                unit: "BPM",
                description: "Used only when Base BPM is set to Custom BPM.",
                visibleWhen: { key: "baseBpmMode", equals: "custom" },
            },
            {
                key: "existingSvMode",
                label: "Existing SVs",
                type: "select",
                default: "preserve",
                options: [
                    {
                        value: "preserve",
                        label: "Preserve & scale existing SVs",
                    },
                    { value: "replace", label: "Replace all green lines" },
                ],
                description:
                    "Preserve multiplies existing SV effects on top of the normalized speed; Replace rebuilds green lines from scratch.",
            },
            {
                key: "clampOsuLimits",
                label: "Clamp to osu! limits (0.1x–10x)",
                type: "boolean",
                default: true,
                description:
                    "Keeps generated multipliers inside osu!stable's native 0.1x–10x green line range.",
            },
            {
                key: "omitNeutral",
                label: "Omit redundant 1.0x lines",
                type: "boolean",
                default: true,
                description:
                    "Skips inserting 1.0x green lines on red lines that already match the base BPM.",
            },
        ],
    },
    run(ctx, params) {
        if (ctx.chart.timingPoints.length === 0) {
            return {
                type: "error",
                message: "Chart has no red timing points to normalize.",
            };
        }

        const report = normalizeChartSvs(ctx.chart, {
            baseBpmMode: (params.baseBpmMode as BaseBpmMode) ?? "dominant",
            customBpm:
                typeof params.customBpm === "number" ? params.customBpm : 180,
            existingSvMode:
                (params.existingSvMode as ExistingSvMode) ?? "preserve",
            clampOsuLimits: Boolean(params.clampOsuLimits),
            omitNeutral: Boolean(params.omitNeutral),
            songEndMs: ctx.maxTime,
        });

        const warnings: string[] = [];
        if (report.clampedCount > 0) {
            warnings.push(
                `${report.clampedCount} green line(s) hit SV clamp bounds (extreme BPM ratio).`,
            );
        }

        const summary =
            report.effectiveRedLines <= 1 &&
            params.baseBpmMode !== "custom" &&
            report.addedOrUpdatedCount === ctx.chart.svPoints.length
                ? `Chart already uses a single BPM (${report.targetBpm} BPM).`
                : `Normalized ${report.effectiveRedLines} red line(s) to ${report.targetBpm} BPM (${report.addedOrUpdatedCount} green line${report.addedOrUpdatedCount === 1 ? "" : "s"}).`;

        return {
            type: "chart",
            chart: report.chart,
            summary,
            ...(warnings.length > 0 ? { warnings } : {}),
        };
    },
};
