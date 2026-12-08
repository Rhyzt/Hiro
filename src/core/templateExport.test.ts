import { describe, expect, it } from "vitest";
import type { Chart } from "./model";
import {
    BUILTIN_EXPORT_TEMPLATES,
    buildTemplateExportPlan,
    renderChartTemplate,
} from "./templateExport";

const SAMPLE_CHART: Chart = {
    keyCount: 4,
    metadata: {
        title: 'Neon "Pulse"',
        artist: "Hiro",
        mapper: "Tester",
        diffName: "Expert",
        source: "Lab",
        tags: ["vsrg", "test"],
    },
    difficulty: { hp: 8, od: 7.5 },
    audioFile: "song.ogg",
    backgroundFile: "bg.png",
    timingPoints: [
        { time: 0, bpm: 150, meter: 4 },
        { time: 4000, bpm: 180, meter: 3 },
    ],
    svPoints: [{ time: 2000, multiplier: 1.5 }],
    breaks: [{ start: 6000, end: 8000 }],
    bookmarks: [1000, 4000],
    notes: [
        { id: 1, type: "rice", lane: 0, time: 1000 },
        { id: 2, type: "ln", lane: 2, time: 1500, release: 2500 },
        { id: 3, type: "mine", lane: 3, time: 3000 },
        { id: 4, type: "rice", lane: 1, time: 3500, fake: true },
    ],
};

describe("templateExport", () => {
    it("renders the built-in JSON preset as valid JSON with escaped quotes and note fields", () => {
        const jsonPreset = BUILTIN_EXPORT_TEMPLATES.find(
            (t) => t.id === "json",
        )!;
        const res = renderChartTemplate(SAMPLE_CHART, jsonPreset.template);
        expect(res.errors).toEqual([]);

        const parsed = JSON.parse(res.output) as {
            title: string;
            keyCount: number;
            timingPoints: { time: number; bpm: number; meter: number }[];
            svPoints: { time: number; multiplier: number }[];
            notes: {
                lane: number;
                time: number;
                type: string;
                release?: number;
                fake?: boolean;
            }[];
        };

        expect(parsed.title).toBe('Neon "Pulse"');
        expect(parsed.keyCount).toBe(4);
        expect(parsed.timingPoints).toHaveLength(2);
        expect(parsed.svPoints).toEqual([{ time: 2000, multiplier: 1.5 }]);
        expect(parsed.notes).toEqual([
            { lane: 0, time: 1000, type: "rice" },
            { lane: 2, time: 1500, type: "ln", release: 2500 },
            { lane: 3, time: 3000, type: "mine" },
            { lane: 1, time: 3500, type: "rice", fake: true },
        ]);
    });

    it("renders CSV, conditionals, inverted blocks, and export offset shifts accurately", () => {
        const csvPreset = BUILTIN_EXPORT_TEMPLATES.find((t) => t.id === "csv")!;
        const res = renderChartTemplate(SAMPLE_CHART, csvPreset.template, 25);
        expect(res.errors).toEqual([]);

        const lines = res.output.trim().split("\n");
        expect(lines).toEqual([
            "time_ms,lane,type,release_ms,duration_ms,fake",
            "1025,0,rice,1025,0,0",
            "1525,2,ln,2525,1000,0",
            "3025,3,mine,3025,0,0",
            "3525,1,rice,3525,0,1",
        ]);
    });

    it("detects unclosed and mismatched template block tags", () => {
        const bad = "{{#notes}}{{time}}{{/timingPoints}}";
        const res = renderChartTemplate(SAMPLE_CHART, bad);
        expect(res.errors).toContain(
            "Mismatched closing tag {{/timingPoints}} (expected {{/notes}}).",
        );

        const unclosed = "{{#notes}}{{time}}";
        const res2 = renderChartTemplate(SAMPLE_CHART, unclosed);
        expect(res2.errors).toContain("Unclosed block tag {{#notes}}.");
    });

    it("stops rendering runaway nested list blocks instead of freezing", () => {
        const many: Chart = {
            ...SAMPLE_CHART,
            notes: Array.from({ length: 300 }, (_, i) => ({
                id: i + 1,
                type: "rice" as const,
                lane: i % 4,
                time: i * 10,
            })),
        };
        // 300³ = 27M inner iterations, even with an empty innermost body
        const runaway = "{{#notes}}{{#notes}}{{#notes}}{{/notes}}{{/notes}}{{/notes}}";
        const res = renderChartTemplate(many, runaway);
        expect(res.output).toBe("");
        expect(res.errors.some((e) => e.includes("too large"))).toBe(true);

        // A normal per-note template is unaffected
        const ok = renderChartTemplate(many, "{{#notes}}{{time}};{{/notes}}");
        expect(ok.errors).toEqual([]);
        expect(ok.output.split(";")).toHaveLength(301);
    });

    it("builds a packaged .zip template export plan with selected media assets", () => {
        const plan = buildTemplateExportPlan(SAMPLE_CHART, {
            template: "{{title}}:{{noteCount}}",
            extension: ".myfmt",
            packZip: true,
            wrapInFolder: true,
            includeAudio: true,
            includeBackground: true,
            includeHitsounds: false,
        });

        expect(plan.isPackage).toBe(true);
        expect(plan.extension).toBe("zip");
        expect(plan.wrapperFolder).toBe("Hiro - Neon _Pulse_");
        expect(plan.chartFile.fileName).toBe(
            "Hiro - Neon _Pulse_ [Expert].myfmt",
        );
        expect(plan.chartFile.content).toBe('Neon "Pulse":4');
        expect(plan.assetFiles).toEqual(["song.ogg", "bg.png"]);
    });
});
