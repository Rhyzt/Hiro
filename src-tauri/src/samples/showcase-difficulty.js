// Sample Hiro Showcase plugin: the difficulty of each part of the map.
// Add it in Showcase mode: Customize, then right-click and pick it.
//
// A showcase plugin runs once and returns a timeline. Hiro draws the frame
// of the moment in sync with the song, and runs the plugin again when the
// map, the playback rate or a setting changes.

module.exports = {
    id: "user.sample-showcase-difficulty",
    name: "Sample: Difficulty by Part",
    version: "1.0.0",
    author: "User",
    description:
        "Example Showcase element: difficulty of each part, colored by how hard it is for this map.",
    category: "analysis",
    kind: "showcase",
    params: [
        {
            key: "calculator",
            label: "Calculator",
            type: "select",
            default: "auto",
            options: [
                { value: "auto", label: "Auto (the map's game)" },
                { value: "osu-mania", label: "osu!mania" },
                { value: "quaver", label: "Quaver" },
                { value: "etterna", label: "Etterna (4K/6K/7K)" },
            ],
        },
        {
            key: "blockSec",
            label: "Block length",
            type: "number",
            default: 4,
            min: 1,
            max: 30,
            step: 1,
            unit: "s",
        },
        {
            key: "showMap",
            label: "Show the whole map's rating",
            type: "boolean",
            default: true,
        },
    ],
    async run(ctx, params) {
        const calculator = params.calculator;
        // Hiro's own calculators, always on the open map
        const { blocks, unit } = await ctx.difficulty.overTime({
            calculator,
            blockMs: params.blockSec * 1000,
        });
        const format = (value) =>
            unit === "★" ? value.toFixed(2) + "★" : value.toFixed(2) + " " + unit;

        let label;
        if (params.showMap) {
            const map = await ctx.difficulty.rating({ calculator });
            label = "Map " + format(map.rating);
        }

        // Easy parts in green, hard ones in red, compared to the hardest
        let hardest = 0;
        for (const b of blocks) hardest = Math.max(hardest, b.value);
        const colorOf = (value) => {
            const share = hardest > 0 ? value / hardest : 0;
            if (share >= 0.9) return "#ff7a7a";
            if (share >= 0.75) return "#ffb35a";
            if (share >= 0.55) return "#ffe066";
            return "#7be88c";
        };

        return {
            type: "showcase",
            summary: blocks.length + " parts.",
            frames: blocks.map((b) => ({
                startMs: b.startMs,
                endMs: b.endMs,
                text: format(b.value),
                label,
                color: colorOf(b.value),
            })),
        };
    },
};
