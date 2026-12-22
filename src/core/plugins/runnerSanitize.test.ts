import { describe, expect, it } from "vitest";
import type { Chart, Note } from "../model";
import type { PluginMeta } from "./types";
import { sanitizePluginChart, validatePluginResult } from "./runner";

const baseChart: Chart = {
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
    timingPoints: [
        { time: 0, bpm: 120, meter: 4 },
        { time: 1000, bpm: 120, meter: 4, hidden: true },
    ],
    svPoints: [],
    breaks: [],
    notes: [
        {
            id: 1,
            type: "rice",
            lane: 0,
            time: 500.25,
            warped: true,
            smBeat: 1.0123,
            quaEditorLayer: 2,
            hitSound: 2,
        },
        {
            id: 2,
            type: "ln",
            lane: 1,
            time: 600,
            release: 900.5,
            warped: true,
            smBeat: 1.2,
            smEndBeat: 1.8,
        },
    ],
};

const opts = { allowKeyCountChange: false, respectLockedSections: true };

function copyNotes(notes: readonly Note[]): unknown[] {
    // What a plugin typically returns: plain objects with the common fields
    return notes.map((n) => ({
        id: n.id,
        type: n.type,
        lane: n.lane,
        time: n.time,
        ...("release" in n ? { release: n.release } : {}),
    }));
}

describe("sanitizePluginChart keeps format fields", () => {
    it("keeps StepMania beats, Quaver layers and exact times of untouched notes", () => {
        const { chart } = sanitizePluginChart(
            { ...baseChart, notes: copyNotes(baseChart.notes) },
            baseChart,
            opts,
        );
        const [a, b] = chart.notes;
        expect(a).toMatchObject({
            id: 1,
            time: 500.25,
            warped: true,
            smBeat: 1.0123,
            quaEditorLayer: 2,
            hitSound: 2,
        });
        expect(b).toMatchObject({
            id: 2,
            type: "ln",
            release: 900.5,
            smBeat: 1.2,
            smEndBeat: 1.8,
        });
    });

    it("keeps hidden timing lines", () => {
        const { chart } = sanitizePluginChart(
            { ...baseChart, timingPoints: baseChart.timingPoints.map((t) => ({ ...t })) },
            baseChart,
            opts,
        );
        expect(chart.timingPoints[1].hidden).toBe(true);
        expect(chart.timingPoints[0].hidden).toBeUndefined();
    });

    it("rounds moved notes and drops the tail beat of a hold turned into a tap", () => {
        const { chart } = sanitizePluginChart(
            {
                ...baseChart,
                notes: [
                    { id: 1, type: "rice", lane: 0, time: 700.4 },
                    { id: 2, type: "ln", lane: 1, time: 600, release: 600 },
                ],
            },
            baseChart,
            opts,
        );
        const a = chart.notes.find((n) => n.id === 1)!;
        const b = chart.notes.find((n) => n.id === 2)!;
        expect(a.time).toBe(700);
        expect(b.type).toBe("rice");
        expect(b.smEndBeat).toBeUndefined();
        expect(b.smBeat).toBe(1.2);
    });

    it("keeps StepMania holds that take beats but no time", () => {
        const hold: Note = {
            id: 2,
            type: "ln",
            lane: 1,
            time: 600,
            release: 600,
            warped: true,
            smBeat: 1.2,
            smEndBeat: 1.8,
        };
        const chart = { ...baseChart, notes: [hold] };
        const run = (note: unknown) =>
            sanitizePluginChart({ ...chart, notes: [note] }, chart, opts).chart
                .notes[0];
        expect(run(copyNotes([hold])[0])).toEqual(hold);
        // An end before the start is still a tap
        expect(run({ ...hold, release: 500 }).type).toBe("rice");
    });

    it("lets a plugin clear fields explicitly and validates hit sounds", () => {
        const { chart } = sanitizePluginChart(
            {
                ...baseChart,
                notes: [
                    { id: 1, type: "rice", lane: 0, time: 500.25, hitSound: 99 },
                    {
                        id: 3,
                        type: "rice",
                        lane: 2,
                        time: 800,
                        hitSound: 4,
                        sound: "0:0:0:0:\r\n[Events]",
                    },
                ],
            },
            baseChart,
            opts,
        );
        const a = chart.notes.find((n) => n.id === 1)!;
        const c = chart.notes.find((n) => n.id === 3)!;
        expect(a.hitSound).toBeUndefined();
        expect(c.hitSound).toBe(4);
        expect(c.sound).toBe("0:0:0:0:[Events]");
    });

    it("strips control characters from metadata", () => {
        const { chart } = sanitizePluginChart(
            {
                ...baseChart,
                metadata: {
                    ...baseChart.metadata,
                    title: "Song\r\nAudioFilename: evil.mp3",
                    tags: ["a\nb"],
                },
            },
            baseChart,
            opts,
        );
        expect(chart.metadata.title).toBe("SongAudioFilename: evil.mp3");
        expect(chart.metadata.tags).toEqual(["ab"]);
    });
});

describe("validatePluginResult", () => {
    const meta = (kind: PluginMeta["kind"]): PluginMeta => ({
        id: "t",
        name: "T",
        version: "1",
        author: "x",
        description: "",
        category: "custom",
        kind,
        source: "user",
        params: [],
    });

    it("refuses chart results from analysis plugins", () => {
        const res = validatePluginResult(meta("analysis"), baseChart, {
            type: "chart",
            chart: baseChart,
        });
        expect(res.type).toBe("error");
        const ok = validatePluginResult(meta("transform"), baseChart, {
            type: "chart",
            chart: baseChart,
        });
        expect(ok.type).toBe("chart");
    });

    it("caps oversized analysis output", () => {
        const res = validatePluginResult(meta("analysis"), baseChart, {
            type: "analysis",
            blocks: [
                {
                    type: "window-bars",
                    seriesLabels: Array.from({ length: 10_000 }, (_, i) => `c${i}`),
                    frames: Array.from({ length: 20_000 }, (_, i) => ({
                        startMs: i,
                        endMs: i + 1,
                        values: [1],
                    })),
                },
            ],
        });
        expect(res.type).toBe("analysis");
        if (res.type !== "analysis") return;
        const block = res.blocks[0];
        expect(block.type).toBe("window-bars");
        if (block.type !== "window-bars") return;
        expect(block.seriesLabels.length).toBeLessThanOrEqual(64);
        expect(block.frames.length).toBeLessThanOrEqual(10_000);
    });
});
