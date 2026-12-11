import type { HiroPlugin } from "../types";
import { DEFAULT_BLOCK_MS, MAX_BLOCK_MS, MIN_BLOCK_MS } from "./difficulty/overTime";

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
                label: "Block length",
                type: "number",
                default: DEFAULT_BLOCK_MS / 1000,
                min: MIN_BLOCK_MS / 1000,
                max: MAX_BLOCK_MS / 1000,
                step: 1,
                unit: "s",
            },
        ],
    },
    async run(ctx, params) {
        const { unit, blocks } = await ctx.difficulty.overTime({
            calculator: String(params.calculator),
            blockMs: Number(params.blockSec) * 1000,
        });
        return {
            type: "showcase",
            summary: `${blocks.length} blocks.`,
            frames: blocks.map((b) => ({
                startMs: b.startMs,
                endMs: b.endMs,
                text:
                    unit === "★"
                        ? `${b.value.toFixed(2)}★`
                        : `${b.value.toFixed(2)} ${unit}`,
            })),
        };
    },
};
