import type { Chart, SVPoint } from "../../model";
import { snapTime } from "../../timing";
import { groupByTime, selectedNotes } from "../helpers";
import type { HiroPlugin } from "../types";
import { buildBoundedTicks } from "./svCurve";
import {
    advanceBeatsMs,
    clampSvForPlugin,
    mergeGeneratedSvs,
    nonGreenLineFormatWarning,
    roundTimeMs,
    selectionTimeRange,
} from "./svHelpers";

export type SvStutterTriggerMode =
    | "selection-notes"
    | "selection-grid"
    | "cursor-grid";
export type SvStutterEffect = "stutter" | "stop-teleport";
export type SvTeleportMode = "before-next" | "after-hit";

export interface SvStutterOptions {
    triggerMode: SvStutterTriggerMode;
    durationBeats: number;
    snapDivisor: number;
    effect: SvStutterEffect;
    pulseSv: number;
    dutyCycle: number; // percentage 5..95
    stopSv: number;
    teleportMode: SvTeleportMode;
    teleportWidthMs: number;
    averageSv: number;
    restoreSv: number;
    clampOsuLimits: boolean;
    selectedIds: readonly number[];
    currentTime: number;
}

export interface SvStutterReport {
    chart: Chart;
    intervalsCount: number;
    generatedCount: number;
    clampedCount: number;
}

const MIN_INTERVAL_MS = 4;

export function generateSvStutter(
    chart: Chart,
    opts: SvStutterOptions,
): SvStutterReport | { error: string } {
    if (chart.timingPoints.length === 0) {
        return { error: "Chart has no red timing points." };
    }

    const snapDivisor =
        Number.isFinite(opts.snapDivisor) && opts.snapDivisor > 0
            ? opts.snapDivisor
            : 2;

    let boundaries: number[];

    if (opts.triggerMode === "selection-notes") {
        const sel = selectedNotes(chart, opts.selectedIds);
        const groups = groupByTime(sel, 2);
        if (groups.length < 2) {
            return {
                error: "Select at least two notes at different times, or switch Trigger mode to a beat grid.",
            };
        }
        boundaries = groups.map((g) => roundTimeMs(g.time));
    } else if (opts.triggerMode === "selection-grid") {
        const range = selectionTimeRange(chart, opts.selectedIds);
        if (!range || range.endMs - range.startMs <= MIN_INTERVAL_MS) {
            return {
                error: "Select at least two notes at different times (or a single LN), or use 'Beat grid from cursor'.",
            };
        }
        boundaries = buildBoundedTicks(
            chart,
            roundTimeMs(range.startMs),
            roundTimeMs(range.endMs),
            snapDivisor,
        );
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
        const startMs = roundTimeMs(Math.max(0, snappedStart));
        const endMs = advanceBeatsMs(chart.timingPoints, startMs, beats);
        if (endMs - startMs <= MIN_INTERVAL_MS) {
            return { error: "Duration is too short to generate intervals." };
        }
        boundaries = buildBoundedTicks(chart, startMs, endMs, snapDivisor);
    }

    if (boundaries.length < 2) {
        return { error: "Could not build at least one valid interval." };
    }

    const averageSv = Number.isFinite(opts.averageSv) ? opts.averageSv : 1;
    const duty = Math.min(
        0.95,
        Math.max(
            0.05,
            (Number.isFinite(opts.dutyCycle) ? opts.dutyCycle : 25) / 100,
        ),
    );
    const reqTpWidth = Math.max(
        1,
        Number.isFinite(opts.teleportWidthMs) ? opts.teleportWidthMs : 10,
    );

    let intervalsCount = 0;
    let clampedCount = 0;
    const generated: SVPoint[] = [];

    for (let i = 0; i < boundaries.length - 1; i++) {
        const tA = boundaries[i];
        const tB = boundaries[i + 1];
        const span = tB - tA;
        if (span < MIN_INTERVAL_MS) continue;

        intervalsCount++;

        if (opts.effect === "stutter") {
            const rawV1 = opts.pulseSv;
            const rawV2 = (averageSv - duty * rawV1) / (1 - duty);
            const tMid = roundTimeMs(tA + span * duty);

            const c1 = clampSvForPlugin(rawV1, opts.clampOsuLimits);
            const c2 = clampSvForPlugin(rawV2, opts.clampOsuLimits);
            if (c1.clamped) clampedCount++;
            if (c2.clamped) clampedCount++;

            generated.push({ time: tA, multiplier: c1.value });
            if (tMid > tA + 0.1 && tMid < tB - 0.1) {
                generated.push({ time: tMid, multiplier: c2.value });
            }
        } else {
            const tpDur = Math.min(reqTpWidth, span * 0.45);
            const stopDur = span - tpDur;
            const rawStop = opts.stopSv;
            const rawTp = (averageSv * span - rawStop * stopDur) / tpDur;

            const cStop = clampSvForPlugin(rawStop, opts.clampOsuLimits);
            const cTp = clampSvForPlugin(rawTp, opts.clampOsuLimits);
            if (cStop.clamped) clampedCount++;
            if (cTp.clamped) clampedCount++;

            if (opts.teleportMode === "before-next") {
                const tTp = roundTimeMs(tB - tpDur);
                generated.push({ time: tA, multiplier: cStop.value });
                if (tTp > tA + 0.1 && tTp < tB - 0.1) {
                    generated.push({ time: tTp, multiplier: cTp.value });
                }
            } else {
                const tStop = roundTimeMs(tA + tpDur);
                generated.push({ time: tA, multiplier: cTp.value });
                if (tStop > tA + 0.1 && tStop < tB - 0.1) {
                    generated.push({ time: tStop, multiplier: cStop.value });
                }
            }
        }
    }

    if (intervalsCount === 0) {
        return {
            error: "All intervals were shorter than 4 ms; nothing generated.",
        };
    }

    const endMs = boundaries[boundaries.length - 1];
    const endClamp = clampSvForPlugin(opts.restoreSv, opts.clampOsuLimits);
    if (endClamp.clamped) clampedCount++;
    generated.push({ time: endMs, multiplier: endClamp.value });

    const evalGeneratedAt = (t: number): number => {
        let active = generated[0]?.multiplier ?? 1;
        for (const g of generated) {
            if (g.time <= t + 0.05) active = g.multiplier;
            else break;
        }
        return active;
    };

    const svPoints = mergeGeneratedSvs(
        chart.svPoints,
        generated,
        boundaries[0],
        endMs,
        evalGeneratedAt,
    );

    return {
        chart: { ...chart, svPoints },
        intervalsCount,
        generatedCount: generated.length,
        clampedCount,
    };
}

export const svStutterPlugin: HiroPlugin = {
    meta: {
        id: "builtin.sv-stutter",
        name: "SV Stutter & Teleport Generator",
        version: "1.0.0",
        author: "Hiro",
        description:
            "Builds distance-preserving SV stutters or stop-and-teleport bursts synced to selected notes or a beat grid.",
        category: "timing",
        kind: "transform",
        source: "builtin",
        params: [
            {
                key: "triggerMode",
                label: "Trigger mode",
                type: "select",
                default: "selection-notes",
                options: [
                    {
                        value: "selection-notes",
                        label: "Between selected notes",
                    },
                    {
                        value: "selection-grid",
                        label: "Beat grid over selection",
                    },
                    { value: "cursor-grid", label: "Beat grid from cursor" },
                ],
                description:
                    "Choose whether each pulse aligns to selected note timestamps or uniform snap intervals.",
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
                visibleWhen: { key: "triggerMode", equals: "cursor-grid" },
            },
            {
                key: "snapDivisor",
                label: "Interval snap",
                type: "snap",
                default: 2,
                visibleWhen: {
                    key: "triggerMode",
                    in: ["selection-grid", "cursor-grid"],
                },
            },
            {
                key: "effect",
                label: "Effect style",
                type: "select",
                default: "stutter",
                options: [
                    { value: "stutter", label: "Stutter (pulse + compensate)" },
                    { value: "stop-teleport", label: "Stop + teleport burst" },
                ],
            },
            {
                key: "pulseSv",
                label: "Pulse SV",
                type: "number",
                default: 2,
                min: -100,
                max: 100,
                step: 0.05,
                unit: "x",
                description:
                    "Initial speed of each stutter; the second half compensates automatically.",
                visibleWhen: { key: "effect", equals: "stutter" },
            },
            {
                key: "dutyCycle",
                label: "Pulse length",
                type: "number",
                default: 25,
                min: 5,
                max: 95,
                step: 5,
                unit: "%",
                description:
                    "Percentage of each interval spent at Pulse SV before compensating.",
                visibleWhen: { key: "effect", equals: "stutter" },
            },
            {
                key: "stopSv",
                label: "Stop SV",
                type: "number",
                default: 0.1,
                min: -100,
                max: 10,
                step: 0.05,
                unit: "x",
                description:
                    "Scroll speed during the freeze (0.1x for osu!, 0x for Quaver).",
                visibleWhen: { key: "effect", equals: "stop-teleport" },
            },
            {
                key: "teleportMode",
                label: "Teleport placement",
                type: "select",
                default: "before-next",
                options: [
                    {
                        value: "before-next",
                        label: "Before next beat/note (freeze → snap)",
                    },
                    {
                        value: "after-hit",
                        label: "Right after hit (snap → freeze)",
                    },
                ],
                visibleWhen: { key: "effect", equals: "stop-teleport" },
            },
            {
                key: "teleportWidthMs",
                label: "Teleport width",
                type: "number",
                default: 10,
                min: 1,
                max: 250,
                step: 1,
                unit: "ms",
                description:
                    "Duration of the compensating jump. Wider bursts stay inside osu!'s 10x limit.",
                visibleWhen: { key: "effect", equals: "stop-teleport" },
            },
            {
                key: "averageSv",
                label: "Target average SV",
                type: "number",
                default: 1,
                min: 0.1,
                max: 10,
                step: 0.05,
                unit: "x",
                description:
                    "Preserved visual scroll speed averaged across each interval.",
            },
            {
                key: "restoreSv",
                label: "Restore SV at end",
                type: "number",
                default: 1,
                min: -100,
                max: 100,
                step: 0.05,
                unit: "x",
            },
            {
                key: "clampOsuLimits",
                label: "Clamp to osu! limits (0.1x–10x)",
                type: "boolean",
                default: true,
                description:
                    "Uncheck for Quaver 0x stops and high-speed teleports above 10x.",
            },
        ],
    },
    run(ctx, params) {
        const res = generateSvStutter(ctx.chart, {
            triggerMode:
                (params.triggerMode as SvStutterTriggerMode) ??
                "selection-notes",
            durationBeats:
                typeof params.durationBeats === "number"
                    ? params.durationBeats
                    : 4,
            snapDivisor:
                typeof params.snapDivisor === "number"
                    ? params.snapDivisor
                    : ctx.snapDivisor,
            effect: (params.effect as SvStutterEffect) ?? "stutter",
            pulseSv: typeof params.pulseSv === "number" ? params.pulseSv : 2,
            dutyCycle:
                typeof params.dutyCycle === "number" ? params.dutyCycle : 25,
            stopSv: typeof params.stopSv === "number" ? params.stopSv : 0.1,
            teleportMode:
                (params.teleportMode as SvTeleportMode) ?? "before-next",
            teleportWidthMs:
                typeof params.teleportWidthMs === "number"
                    ? params.teleportWidthMs
                    : 10,
            averageSv:
                typeof params.averageSv === "number" ? params.averageSv : 1,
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
                `${res.clampedCount} green line(s) hit SV clamp bounds (average scroll distance may drift slightly).`,
            );
        }

        const label =
            params.effect === "stop-teleport" ? "stop-teleport" : "stutter";
        return {
            type: "chart",
            chart: res.chart,
            summary: `Generated ${res.intervalsCount} ${label} interval(s) (${res.generatedCount} green lines).`,
            ...(warnings.length > 0 ? { warnings } : {}),
        };
    },
};
