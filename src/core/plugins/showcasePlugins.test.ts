import { afterEach, describe, expect, it } from "vitest";
import type { Chart, Note } from "../model";
import {
    calculateEtternaBlocks,
    setMinaCalcBlocksBackend,
    type MinaCalcRow,
    type MinaCalcScores,
} from "./builtin/difficulty/etterna";
import { defaultCalculatorId } from "./builtin/difficulty";
import { strainToStarRating } from "./builtin/difficulty/osuMania";
import { mergeTimelineBins } from "./builtin/difficulty/overTime";
import { difficultyOverTimePlugin } from "./builtin/difficultyOverTime";
import {
    callPluginDifficultyApi,
    createPluginDifficultyApi,
} from "./difficultyApi";
import {
    BUILTIN_PLUGINS,
    mergePluginCatalog,
    splitShowcasePlugins,
} from "./registry";
import { runBuiltinPlugin, validatePluginResult } from "./runner";
import { sanitizeShowcaseFrames, showcaseFrameAt } from "./showcaseFrames";
import { approvePlugin, parsePluginTrustStore, rememberPluginMeta } from "./trust";
import type { HiroPlugin, PluginMeta } from "./types";

function makeChart(notes: Note[], format?: "qua" | "sm"): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "T",
            artist: "A",
            mapper: "M",
            diffName: "D",
            source: "",
            tags: [],
        },
        audioFile: "a.mp3",
        timingPoints: [{ time: 0, bpm: 180, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
        ...(format ? { original: { format } as Chart["original"] } : {}),
    };
}

// `seconds` of single notes every `stepMs`, from `fromMs`
function stream(fromMs: number, seconds: number, stepMs: number, firstId = 1) {
    return Array.from(
        { length: Math.floor((seconds * 1000) / stepMs) },
        (_, i): Note => ({
            id: firstId + i,
            type: "rice",
            lane: (i * 3) % 4,
            time: fromMs + i * stepMs,
        }),
    );
}

// 10 s easy, 10 s break, 10 s hard
const chartNotes = [
    ...stream(0, 10, 250),
    ...stream(20000, 10, 80, 1000),
];

const input = (chart: Chart) => ({
    chart,
    selectedIds: [],
    currentTime: 0,
    snapDivisor: 4,
    maxTime: 30000,
    playbackRate: 1,
});

afterEach(() => setMinaCalcBlocksBackend(null));

describe("showcase frames", () => {
    it("sorts, cuts overlaps and drops invalid frames", () => {
        const frames = sanitizeShowcaseFrames([
            { startMs: 2000, endMs: 3000, text: "b", color: "#ff0000" },
            { startMs: 0, endMs: 2500, text: "a", label: "x" },
            { startMs: 5, endMs: 5, text: "empty" },
            { startMs: Number.NaN, endMs: 5, text: "nan" },
            { startMs: 0, endMs: 5, text: 3 },
            null,
            { startMs: 4000, endMs: 5000, text: "c", color: "url(x)" },
        ]);
        expect(frames).toEqual([
            { startMs: 0, endMs: 2000, text: "a", label: "x" },
            { startMs: 2000, endMs: 3000, text: "b", color: "#ff0000" },
            { startMs: 4000, endMs: 5000, text: "c" },
        ]);
        expect(sanitizeShowcaseFrames("no")).toEqual([]);
    });

    it("finds the frame of the moment", () => {
        const frames = sanitizeShowcaseFrames([
            { startMs: 0, endMs: 1000, text: "a" },
            { startMs: 2000, endMs: 3000, text: "b" },
        ]);
        expect(showcaseFrameAt(frames, 500)?.text).toBe("a");
        expect(showcaseFrameAt(frames, 1000)).toBeNull();
        expect(showcaseFrameAt(frames, 2000)?.text).toBe("b");
        expect(showcaseFrameAt(frames, -1)).toBeNull();
        expect(showcaseFrameAt([], 0)).toBeNull();
    });
});

describe("showcase plugin kind", () => {
    const meta = (kind: PluginMeta["kind"]): PluginMeta => ({
        id: "user.x",
        name: "X",
        version: "1.0.0",
        author: "U",
        description: "",
        category: "custom",
        kind,
        source: "user",
        params: [],
    });

    it("only lets showcase plugins return a timeline, and nothing else", () => {
        const chart = makeChart([]);
        const timeline = { type: "showcase", frames: [] };
        const analysis = { type: "analysis", summary: "", blocks: [] };
        expect(validatePluginResult(meta("showcase"), chart, timeline).type).toBe(
            "showcase",
        );
        expect(validatePluginResult(meta("analysis"), chart, timeline).type).toBe(
            "error",
        );
        expect(validatePluginResult(meta("showcase"), chart, analysis).type).toBe(
            "error",
        );
        expect(
            validatePluginResult(meta("showcase"), chart, {
                type: "chart",
                chart,
            }).type,
        ).toBe("error");
    });

    it("is listed for Showcase, not for the editor, unless disabled", () => {
        const id = difficultyOverTimePlugin.meta.id;
        const on = splitShowcasePlugins(
            mergePluginCatalog(BUILTIN_PLUGINS, [], []),
        );
        expect(on.showcase.map((e) => e.meta.id)).toContain(id);
        expect(on.editor.some((e) => e.meta.kind === "showcase")).toBe(false);
        const off = splitShowcasePlugins(
            mergePluginCatalog(BUILTIN_PLUGINS, [], [id]),
        );
        expect(off.showcase.map((e) => e.meta.id)).not.toContain(id);
    });

    it("keeps its cached metadata in the trust store", () => {
        const version = { codeHash: "a".repeat(64), modifiedMs: 1 };
        const store = rememberPluginMeta(
            approvePlugin({}, "x.js", version),
            "x.js",
            version,
            meta("showcase"),
        );
        const back = parsePluginTrustStore(JSON.stringify(store));
        expect(back["x.js"].meta?.kind).toBe("showcase");
    });
});

describe("difficulty over time", () => {
    it("averages the calculator's bins into blocks", () => {
        expect(
            mergeTimelineBins(
                [
                    { startMs: 0, endMs: 1000, value: 2 },
                    { startMs: 1000, endMs: 2000, value: 4 },
                    { startMs: 8000, endMs: 9000, value: 10 },
                ],
                4000,
            ),
        ).toEqual([
            { startMs: 0, endMs: 4000, value: 3 },
            { startMs: 8000, endMs: 12000, value: 10 },
        ]);
    });

    it("reads a strain as the SR of a map that holds it", () => {
        let difficulty = 0;
        for (let i = 0; i < 400; i++) difficulty += 25 * Math.pow(0.9, i);
        expect(strainToStarRating(25)).toBeCloseTo(difficulty * 0.018, 6);
    });

    it("rates hard parts above easy ones and leaves breaks out", async () => {
        for (const format of [undefined, "qua"] as const) {
            const chart = makeChart(chartNotes, format);
            const api = createPluginDifficultyApi(chart, 1);
            const { blocks, unit, calculator } = await api.overTime();
            expect(calculator).toBe(format === "qua" ? "quaver" : "osu-mania");
            expect(unit).toBe(format === "qua" ? "QSR" : "★");
            const at = (ms: number) =>
                blocks.find((b) => ms >= b.startMs && ms < b.endMs)?.value;
            expect(at(5000)).toBeGreaterThan(0);
            expect(at(25000)!).toBeGreaterThan(at(5000)! * 1.5);
            expect(at(14000)).toBeUndefined();
        }
    });

    it("keeps blocks on chart time at other rates", async () => {
        const api = createPluginDifficultyApi(makeChart(chartNotes), 1);
        const normal = await api.overTime({ rate: 1 });
        const fast = await api.overTime({ rate: 1.5 });
        const last = (r: typeof normal) => r.blocks[r.blocks.length - 1];
        expect(last(fast).startMs).toBe(last(normal).startMs);
        expect(last(fast).value).toBeGreaterThan(last(normal).value);
    });

    it("sends each Etterna block on its own clock", async () => {
        let sent: MinaCalcRow[][] = [];
        setMinaCalcBlocksBackend(async (blocks, _keys, rate) => {
            sent = blocks;
            return blocks.map((rows, i) =>
                i === 1
                    ? null
                    : ({ rate, overall: rows.length } as MinaCalcScores),
            );
        });
        const chart = makeChart(
            [0, 1000, 4000, 4500, 12000, 12500, 13000].map(
                (time, i): Note => ({ id: i + 1, type: "rice", lane: 0, time }),
            ),
            "sm",
        );
        expect(defaultCalculatorId(chart)).toBe("etterna");
        // Keymodes MinaCalc cannot rate fall back to the osu!mania calculator
        expect(defaultCalculatorId({ ...chart, keyCount: 5 })).toBe("osu-mania");
        expect(defaultCalculatorId({ ...chart, keyCount: 7 })).toBe("etterna");
        expect(await calculateEtternaBlocks(chart, 1, 4000)).toEqual([
            { startMs: 0, endMs: 4000, value: 2 },
            { startMs: 12000, endMs: 16000, value: 3 },
        ]);
        expect(sent.map((rows) => rows.map((r) => r.time))).toEqual([
            [0, 1],
            [0, 0.5],
            [0, 0.5, 1],
        ]);
    });

    it("runs as a plugin and explains why it cannot rate a map", async () => {
        const ok = await runBuiltinPlugin(
            difficultyOverTimePlugin,
            input(makeChart(chartNotes)),
            { blockSec: 10 },
        );
        expect(ok.type).toBe("showcase");
        if (ok.type !== "showcase") return;
        expect(ok.frames.map((f) => f.startMs)).toEqual([0, 20000]);
        expect(ok.frames[0].text).toMatch(/^\d+\.\d\d★$/);

        const failed = await runBuiltinPlugin(
            difficultyOverTimePlugin,
            input(makeChart(chartNotes)),
            { calculator: "etterna" },
        );
        expect(failed).toMatchObject({ type: "error" });
        if (failed.type !== "error") return;
        expect(failed.message).toContain("desktop backend");
    });

    it("returns nothing for an empty map", async () => {
        const res = await runBuiltinPlugin(
            difficultyOverTimePlugin,
            input(makeChart([])),
            {},
        );
        expect(res).toMatchObject({ type: "showcase", frames: [] });
    });
});

describe("ctx.difficulty", () => {
    it("is there for built-in plugins", async () => {
        const plugin: HiroPlugin = {
            meta: { ...difficultyOverTimePlugin.meta, kind: "analysis" },
            async run(ctx) {
                const r = await ctx.difficulty.rating();
                return {
                    type: "analysis",
                    summary: `${r.calculator} ${r.rating > 0}`,
                    blocks: [],
                };
            },
        };
        const res = await runBuiltinPlugin(
            plugin,
            input(makeChart(chartNotes)),
            {},
        );
        expect(res).toMatchObject({ summary: "osu-mania true" });
    });

    it("checks what a user plugin sends", async () => {
        const api = createPluginDifficultyApi(makeChart(chartNotes), 1);
        await expect(
            callPluginDifficultyApi(api, "constructor", null),
        ).rejects.toThrow("Unknown plugin API call");
        await expect(
            callPluginDifficultyApi(api, "difficulty.rating", {
                calculator: "nope",
            }),
        ).rejects.toThrow("Unknown difficulty calculator");
        await expect(
            callPluginDifficultyApi(api, "difficulty.overTime", {
                calculator: "sunny",
            }),
        ).rejects.toThrow("cannot rate parts");
        // Odd numbers are brought back in range instead of hanging
        const res = (await callPluginDifficultyApi(api, "difficulty.overTime", {
            blockMs: 0.001,
            rate: Number.POSITIVE_INFINITY,
        })) as { blockMs: number; rate: number };
        expect(res).toMatchObject({ blockMs: 1000, rate: 1 });
    });
});
