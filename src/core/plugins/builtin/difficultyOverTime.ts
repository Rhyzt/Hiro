import type { HiroPlugin, ShowcaseFrame } from "../types";
import {
    DEFAULT_BLOCK_MS,
    DEFAULT_STEP_MS,
    MAX_BLOCK_MS,
    MIN_BLOCK_MS,
    MIN_STEP_MS,
} from "./difficulty/overTime";

// Neighbouring frames that show the same text become one (sliding windows
// often repeat a value, and the showcase keeps a limited number of frames)
export function mergeEqualFrames(
    frames: readonly ShowcaseFrame[],
): ShowcaseFrame[] {
    const out: ShowcaseFrame[] = [];
    for (const frame of frames) {
        const prev = out[out.length - 1];
        if (prev && prev.text === frame.text && prev.endMs >= frame.startMs) {
            prev.endMs = Math.max(prev.endMs, frame.endMs);
        } else {
            out.push({ ...frame });
        }
    }
    return out;
}

// Showcase element: difficulty of the part of the map playing now, in the
// map's own unit (osu!mania SR, Quaver QSR, Etterna MSD)
export const difficultyOverTimePlugin: HiroPlugin = {
    meta: {
        id: "builtin.difficulty-over-time",
        name: "Difficulty over time",
        version: "1.0.0",
        author: "Hiro",
        description:
            "Showcase element with the difficulty of the part playing now: osu!mania strain as SR, Quaver QSR or Etterna MSD, block by block.",
        category: "analysis",
        kind: "showcase",
        source: "builtin",
        params: [
            {
                key: "calculator",
                label: "Calculator",
                type: "select",
                default: "auto",
                options: [
                    { value: "auto", label: "Auto (the map's game)" },
                    { value: "osu-mania", label: "osu!mania (strain as SR)" },
                    { value: "quaver", label: "Quaver (QSR)" },
                    { value: "etterna", label: "Etterna (MSD) · 4K/6K/7K" },
                ],
                description:
                    "osu!mania: the SR of a map that held this strain all along. Etterna: each block rated on its own, so it is close to the game's values but not equal.",
            },
            {
                key: "blockSec",
                label: "Window length",
                type: "number",
                default: DEFAULT_BLOCK_MS / 1000,
                min: MIN_BLOCK_MS / 1000,
                max: MAX_BLOCK_MS / 1000,
                step: 1,
                unit: "s",
                description:
                    "Length of the part of the map each value rates, starting at the update point.",
            },
            {
                key: "stepMode",
                label: "Update",
                type: "select",
                default: "block",
                options: [
                    { value: "block", label: "Every window (blocks)" },
                    { value: "snap", label: "Every beat snap" },
                    { value: "ms", label: "Every N ms" },
                ],
                description:
                    "How often the value changes. Snap / ms: a window starts at every step. osu!mania works in 400 ms sections and Quaver in 1 s bins, so very short steps repeat values.",
            },
            {
                key: "stepSnap",
                label: "Snap",
                type: "snap",
                default: 4,
                visibleWhen: { key: "stepMode", equals: "snap" },
            },
            {
                key: "stepMs",
                label: "Interval",
                type: "number",
                default: DEFAULT_STEP_MS,
                min: MIN_STEP_MS,
                max: MAX_BLOCK_MS,
                step: 50,
                unit: "ms",
                visibleWhen: { key: "stepMode", equals: "ms" },
            },
        ],
    },
    async run(ctx, params) {
        const mode = String(params.stepMode ?? "block");
        const { unit, blocks } = await ctx.difficulty.overTime({
            calculator: String(params.calculator),
            blockMs: Number(params.blockSec) * 1000,
            ...(mode === "snap" ? { stepSnap: Number(params.stepSnap) } : {}),
            ...(mode === "ms" ? { stepMs: Number(params.stepMs) } : {}),
        });
        const frames = blocks.map((b) => ({
            startMs: b.startMs,
            endMs: b.endMs,
            text:
                unit === "★"
                    ? `${b.value.toFixed(2)}★`
                    : `${b.value.toFixed(2)} ${unit}`,
        }));
        return {
            type: "showcase",
            summary: `${blocks.length} ${mode === "block" ? "blocks" : "windows"}.`,
            frames: mode === "block" ? frames : mergeEqualFrames(frames),
        };
    },
};
