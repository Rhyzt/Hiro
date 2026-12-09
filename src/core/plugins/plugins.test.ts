import { describe, expect, it } from "vitest";
import type { Chart } from "../model";
import {
    filterPluginCatalog,
    mergePluginCatalog,
    sanitizeDisabledPluginIds,
} from "./registry";
import {
    areParamsAtDefaults,
    defaultParamValues,
    runBuiltinPlugin,
    sanitizeParamValues,
    isParamVisible,
} from "./runner";
import type { HiroPlugin, LoadedUserPlugin } from "./types";

function makeTestChart(): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Test Song",
            artist: "Tester",
            mapper: "Hiro",
            diffName: "4K Normal",
            source: "",
            tags: [],
        },
        difficulty: { hp: 7, od: 8 },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        sections: [
            {
                id: "sec-1",
                name: "Chorus",
                start: 1000,
                end: 2000,
                locked: true,
                color: "#f0a85a",
            },
        ],
        notes: [
            { id: 1, type: "rice", lane: 0, time: 500 },
            { id: 2, type: "rice", lane: 1, time: 1500 }, // inside locked section
            { id: 3, type: "ln", lane: 2, time: 2500, release: 3000 },
        ],
    };
}

describe("plugins runner & registry", () => {
    it("resolves and sanitizes parameter defaults and bounds", () => {
        const defs = [
            {
                key: "window",
                label: "Window",
                type: "number" as const,
                default: 4,
                min: 1,
                max: 16,
            },
            {
                key: "lane",
                label: "Lane",
                type: "lane" as const,
                default: 7,
            },
            {
                key: "mode",
                label: "Mode",
                type: "select" as const,
                default: "a",
                options: [
                    { value: "a", label: "A" },
                    { value: "b", label: "B" },
                ],
            },
        ];

        expect(defaultParamValues(defs, 4)).toEqual({
            window: 4,
            lane: 4,
            mode: "a",
        });

        expect(
            sanitizeParamValues(
                defs,
                { window: 99, lane: -3, mode: "invalid" },
                4,
            ),
        ).toEqual({
            window: 16,
            lane: 1,
            mode: "a",
        });
    });

    it("detects whether parameter values match their defaults", () => {
        const defs = [
            {
                key: "window",
                label: "Window",
                type: "number" as const,
                default: 4,
            },
            {
                key: "lane",
                label: "Lane",
                type: "lane" as const,
                default: 7,
            },
        ];

        expect(areParamsAtDefaults(defs, { window: 4, lane: 4 }, 4)).toBe(true);
        expect(areParamsAtDefaults(defs, { window: 5, lane: 4 }, 4)).toBe(
            false,
        );
        expect(areParamsAtDefaults(defs, { window: 4, lane: 2 }, 4)).toBe(
            false,
        );
        // Lane default follows the key count of the open chart
        expect(areParamsAtDefaults(defs, { window: 4, lane: 4 }, 7)).toBe(
            false,
        );
    });

    it("protects locked sections even when a transform plugin tries to wipe or edit them", async () => {
        const chart = makeTestChart();
        const destructivePlugin: HiroPlugin = {
            meta: {
                id: "test.shift",
                name: "Shift",
                version: "1.0.0",
                author: "Test",
                description:
                    "Attempts to delete locked note and place inside locked range",
                category: "patterns",
                kind: "transform",
                source: "builtin",
                params: [],
            },
            run(ctx) {
                return {
                    type: "chart",
                    summary: "Shifted",
                    chart: {
                        ...ctx.chart,
                        keyCount: 7, // should be ignored for transform plugins
                        notes: [
                            { id: 1, type: "rice", lane: 3, time: 500 },
                            { id: 99, type: "rice", lane: 0, time: 1200 }, // inside locked section
                            {
                                id: 3,
                                type: "ln",
                                lane: 2,
                                time: 2500,
                                release: 3000,
                            },
                        ],
                    },
                };
            },
        };

        const res = await runBuiltinPlugin(
            destructivePlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 5000,
                playbackRate: 1,
            },
            {},
        );

        expect(res.type).toBe("chart");
        if (res.type !== "chart") return;
        expect(res.chart.keyCount).toBe(4);
        // Locked note (id: 2 @ 1500ms, lane 1) was preserved; note 99 @ 1200ms was blocked
        expect(res.chart.notes.map((n) => [n.time, n.lane])).toEqual([
            [500, 3],
            [1500, 1],
            [2500, 2],
        ]);
        expect(res.warnings?.length).toBeGreaterThanOrEqual(2);
    });

    it("supports new-difficulty plugins with target keyCount without touching source chart", async () => {
        const chart = makeTestChart();
        const converter: HiroPlugin = {
            meta: {
                id: "test.convert",
                name: "Convert 4K to 7K",
                version: "1.0.0",
                author: "Test",
                description: "Creates a new 7K diff",
                category: "conversion",
                kind: "new-difficulty",
                source: "builtin",
                params: [],
            },
            run(ctx) {
                return {
                    type: "new-difficulty",
                    suggestedDiffName: "7K Converted",
                    summary: "Created 7K diff",
                    chart: {
                        ...ctx.chart,
                        keyCount: 7,
                        notes: ctx.chart.notes.map((n, i) => ({
                            ...n,
                            lane: (i * 2) % 7,
                        })),
                    },
                };
            },
        };

        const res = await runBuiltinPlugin(
            converter,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 5000,
                playbackRate: 1,
            },
            {},
        );

        expect(res.type).toBe("new-difficulty");
        if (res.type !== "new-difficulty") return;
        expect(res.chart.keyCount).toBe(7);
        expect(res.chart.metadata.diffName).toBe("7K Converted");
        expect(res.chart.sections).toBeUndefined();
        expect(chart.keyCount).toBe(4);
    });

    it("merges, disables, and filters builtin and user plugins", () => {
        const builtin: HiroPlugin = {
            meta: {
                id: "builtin.sv",
                name: "SV Normalizer",
                version: "1.0.0",
                author: "Hiro",
                description: "Cancel BPM changes",
                category: "timing",
                kind: "transform",
                source: "builtin",
                params: [],
            },
            run: (ctx) => ({
                type: "chart",
                chart: ctx.chart,
                summary: "ok",
            }),
        };

        const user: LoadedUserPlugin = {
            fileName: "my-tool.js",
            path: "/plugins/my-tool.js",
            code: "",
            modifiedMs: 1,
            codeHash: "0".repeat(64),
            meta: {
                id: "user.density",
                name: "My Analyzer",
                version: "0.1.0",
                author: "Community",
                description: "Counts notes",
                category: "analysis",
                kind: "analysis",
                source: "user",
                fileName: "my-tool.js",
                params: [],
            },
        };

        const disabled = sanitizeDisabledPluginIds([
            "builtin.sv",
            "builtin.sv",
            "",
            42,
        ]);
        expect(disabled).toEqual(["builtin.sv"]);

        const catalog = mergePluginCatalog([builtin], [user], disabled);
        expect(catalog).toHaveLength(2);
        expect(catalog[0].enabled).toBe(false);
        expect(catalog[1].enabled).toBe(true);

        expect(
            filterPluginCatalog(catalog, {
                onlyEnabled: true,
                query: "analyzer",
            }),
        ).toHaveLength(1);
        expect(filterPluginCatalog(catalog, { filter: "user" })).toHaveLength(
            1,
        );
    });

    it("evaluates visibleWhen conditions on parameters", () => {
        const param = {
            key: "customBpm",
            label: "Custom BPM",
            type: "number" as const,
            default: 180,
            visibleWhen: { key: "mode", equals: "custom" },
        };
        expect(isParamVisible(param, { mode: "dominant" })).toBe(false);
        expect(isParamVisible(param, { mode: "custom" })).toBe(true);
    });

    it("lets transform plugins edit difficulty, bookmarks, unlocked sections, and use rich helpers", async () => {
        const chart = makeTestChart();
        const richEditor: HiroPlugin = {
            meta: {
                id: "test.rich-edit",
                name: "Rich Editor",
                version: "1.0.0",
                author: "Test",
                description:
                    "Uses beatGrid, setSvRange, bookmarks, difficulty, and sections",
                category: "custom",
                kind: "transform",
                source: "builtin",
                params: [],
            },
            run(ctx) {
                const grid = ctx.helpers.beatGrid(
                    ctx.chart.timingPoints,
                    0,
                    1000,
                    2,
                );
                let next = ctx.helpers.setSvRange(
                    ctx.chart,
                    grid.map((t, i) => ({
                        time: t,
                        multiplier: i % 2 === 0 ? 1.5 : 0.75,
                    })),
                );
                next = ctx.helpers.addBookmark(next, 2500);
                next = ctx.helpers.addNote(next, 0, 3500, 3750);
                next = {
                    ...next,
                    difficulty: { hp: 9.5, od: 12 }, // od clamps to 10
                    sections: [
                        ...(next.sections ?? []),
                        {
                            id: "sec-new",
                            name: "Outro",
                            start: 3000,
                            end: 4000,
                            locked: false,
                            color: "#5a7bd8",
                        },
                    ],
                };
                return {
                    type: "chart",
                    chart: next,
                    summary: "Edited map",
                    seekTo: 2500,
                };
            },
        };

        const res = await runBuiltinPlugin(
            richEditor,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 5000,
                playbackRate: 1,
            },
            {},
        );

        expect(res.type).toBe("chart");
        if (res.type !== "chart") return;
        expect(res.seekTo).toBe(2500);
        expect(res.chart.difficulty).toEqual({ hp: 9.5, od: 10 });
        expect(res.chart.bookmarks).toEqual([2500]);
        // 0, 250, 500, 750, 1000 => 5 grid SVs
        expect(res.chart.svPoints).toHaveLength(5);
        // Existing locked section preserved + new section added
        expect(res.chart.sections?.map((s) => s.name)).toEqual([
            "Chorus",
            "Outro",
        ]);
        // New LN added at 3500..3750
        expect(
            res.chart.notes.some(
                (n) => n.type === "ln" && n.time === 3500 && n.release === 3750,
            ),
        ).toBe(true);
    });
});
