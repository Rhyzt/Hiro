import { afterEach, describe, expect, it, vi } from "vitest";
import showcaseSample from "../../src-tauri/src/samples/showcase-difficulty.js?raw";
import type { Chart } from "../core/model";
import type { PluginMeta } from "../core/plugins/types";
import { createPluginHelpers } from "../core/plugins/helpers";
import { parseSmCharts, writeSsc } from "../core/formats/sm";
import {
    buildPluginWorkerSource,
    executeUserPlugin,
    inspectUserPlugin,
} from "./pluginWorker";

interface FakeWorkerScope {
    fetch?: unknown;
    XMLHttpRequest?: unknown;
    WebSocket?: unknown;
    importScripts?: unknown;
    onmessage?: (event: { data: unknown }) => Promise<void>;
    postMessage: (msg: unknown) => void;
}

// Runs the generated worker script against a fake worker global
function startWorker(code: string): {
    scope: FakeWorkerScope;
    messages: unknown[];
} {
    const messages: unknown[] = [];
    const scope: FakeWorkerScope = {
        fetch: () => Promise.resolve(),
        XMLHttpRequest: function XMLHttpRequest() {},
        WebSocket: function WebSocket() {},
        importScripts: () => {},
        postMessage: (msg) => messages.push(msg),
    };
    new Function("self", buildPluginWorkerSource(code))(scope);
    return { scope, messages };
}

describe("plugin worker script", () => {
    it("embeds the plugin instead of evaluating it at runtime", () => {
        const src = buildPluginWorkerSource("module.exports = {};");
        expect(src).not.toContain("new Function");
        expect(src).not.toMatch(/\beval\(/);
    });

    it("removes network and script loading before plugin code runs", async () => {
        const { scope, messages } = startWorker(`
            module.exports = {
                id: "user.probe",
                name: typeof self.fetch + "/" + typeof self.XMLHttpRequest + "/" + typeof self.importScripts,
                run() { return { type: "analysis", summary: "", blocks: [] }; },
            };
        `);
        expect(scope.fetch).toBeUndefined();
        expect(scope.WebSocket).toBeUndefined();
        await scope.onmessage?.({ data: { op: "inspect" } });
        expect(messages).toHaveLength(1);
        const msg = messages[0] as { ok: boolean; meta: { name: string } };
        expect(msg.ok).toBe(true);
        expect(msg.meta.name).toBe("undefined/undefined/undefined");
    });

    it("keeps plugin code in sloppy mode and accepts export default", async () => {
        const { scope, messages } = startWorker(`
            export default {
                id: "user.mode",
                name: (function () { return this === undefined ? "strict" : "sloppy"; })(),
                run() {},
            };
        `);
        await scope.onmessage?.({ data: { op: "inspect" } });
        const msg = messages[0] as {
            ok: boolean;
            meta: { id: string; name: string };
        };
        expect(msg.ok).toBe(true);
        expect(msg.meta.id).toBe("user.mode");
        expect(msg.meta.name).toBe("sloppy");
    });

    it("runs a plugin with Hiro's helpers", async () => {
        const { scope, messages } = startWorker(`
            module.exports = {
                id: "user.run",
                name: "Run",
                run(ctx, params) {
                    return { type: "analysis", summary: String(ctx.helpers.noteEnd({ type: "ln", time: 1, release: 9 }) + params.n), blocks: [] };
                },
            };
        `);
        await scope.onmessage?.({
            data: {
                op: "run",
                ctx: { chart: { notes: [] } },
                params: { n: 1 },
            },
        });
        // Results travel as JSON text so the editor can measure them first
        const msg = messages[0] as { ok: boolean; resultJson: string };
        expect(msg.ok).toBe(true);
        expect(JSON.parse(msg.resultJson).summary).toBe("10");
    });

    it("moves both ends of LNs and rolls", async () => {
        const { scope, messages } = startWorker(`
            module.exports = {
                id: "user.move",
                name: "Move",
                run({ chart, helpers }) {
                    return helpers.moveNotes(chart, [1, 2, 3], 1, 250).notes;
                },
            };
        `);
        const notes = [
            { id: 1, type: "rice", lane: 0, time: 0 },
            { id: 2, type: "ln", lane: 1, time: 100, release: 300 },
            { id: 3, type: "roll", lane: 2, time: 200, release: 600 },
        ];
        await scope.onmessage?.({
            data: { op: "run", ctx: { chart: { keyCount: 4, notes } }, params: {} },
        });
        const msg = messages[0] as { ok: boolean; resultJson: string };
        expect(msg.ok).toBe(true);
        expect(JSON.parse(msg.resultJson)).toEqual([
            { id: 1, type: "rice", lane: 1, time: 250 },
            { id: 2, type: "ln", lane: 2, time: 350, release: 550 },
            { id: 3, type: "roll", lane: 3, time: 450, release: 850 },
        ]);
    });

    it("resizes notes like Hiro's own plugins do", async () => {
        const { scope, messages } = startWorker(`
            module.exports = {
                id: "user.resize",
                name: "Resize",
                run({ chart, helpers }, params) {
                    return params.edits.map(([id, release]) => helpers.resizeNote(chart, id, release).notes);
                },
            };
        `);
        const chart = {
            keyCount: 4,
            notes: [
                { id: 1, type: "rice", lane: 0, time: 0, hitSound: 2 },
                { id: 2, type: "ln", lane: 1, time: 100, release: 300 },
                { id: 3, type: "roll", lane: 2, time: 200, release: 600 },
                { id: 4, type: "mine", lane: 3, time: 0 },
                { id: 5, type: "lift", lane: 3, time: 500 },
                { id: 6, type: "rice", lane: 1, time: 900 },
            ],
        } as unknown as Chart;
        const edits = [
            [1, 400],
            [1, 0],
            [2, 500],
            [2, 100],
            [2, 950],
            [3, 800],
            [3, 200],
            [4, 400],
            [5, 700],
        ];
        await scope.onmessage?.({
            data: { op: "run", ctx: { chart }, params: { edits } },
        });
        const msg = messages[0] as { ok: boolean; resultJson: string };
        expect(msg.ok).toBe(true);
        const own = createPluginHelpers();
        expect(JSON.parse(msg.resultJson)).toEqual(
            edits.map(([id, release]) => own.resizeNote(chart, id, release).notes),
        );
        const roll = own.resizeNote(chart, 3, 800).notes[2];
        expect(roll).toMatchObject({ type: "roll", release: 800 });
    });

    it("does not let plugin code post its own messages", async () => {
        const { scope, messages } = startWorker(`
            module.exports = {
                id: "user.spam",
                name: typeof self.postMessage,
                run() { return { type: "analysis", summary: "", blocks: [] }; },
            };
        `);
        await scope.onmessage?.({ data: { op: "inspect" } });
        expect(messages).toHaveLength(1);
        const msg = messages[0] as { meta: { name: string } };
        expect(msg.meta.name).toBe("undefined");
    });
});

// Stands in for the browser's Worker: runs the real worker script on a fake
// global, with messages crossing in both directions
function installFakeWorker() {
    const sources = new Map<string, Blob>();
    let nextUrl = 0;
    class FakeWorker {
        onmessage: ((e: { data: unknown }) => void) | null = null;
        onerror: ((e: { message: string }) => void) | null = null;
        private readonly scope: Promise<FakeWorkerScope>;
        private stopped = false;

        constructor(url: string) {
            const blob = sources.get(url) as Blob;
            this.scope = blob.text().then((source) => {
                const scope: FakeWorkerScope = {
                    postMessage: (msg) => {
                        const data: unknown = structuredClone(msg);
                        queueMicrotask(() => {
                            if (!this.stopped) this.onmessage?.({ data });
                        });
                    },
                };
                new Function("self", source)(scope);
                return scope;
            });
        }

        postMessage(msg: unknown) {
            const data: unknown = structuredClone(msg);
            void this.scope.then((scope) => scope.onmessage?.({ data }));
        }

        terminate() {
            this.stopped = true;
        }
    }
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("Worker", FakeWorker);
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
        const url = `blob:fake-${nextUrl++}`;
        sources.set(url, blob as Blob);
        return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
}

describe("StepMania beats in user plugins", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const chart = parseSmCharts(`#TITLE:Plugin Beats;
#MUSIC:song.ogg;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:1;
#OFFSET:0.1;
#BPMS:0=170,9=200;
#STOPS:1.333=0.5,6=0.25;
#DELAYS:2.667=0.3;
#WARPS:4=4;
#NOTES:
1000
0100
0010
0001
,
1000
0100
0010
0001
,
1000
0000
0000
0000
;
`)[0].chart;
    const run = async (code: string) => {
        const meta: PluginMeta = await inspectUserPlugin("x.js", code);
        return executeUserPlugin(
            code,
            meta,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 30000,
                playbackRate: 1,
            },
            {},
        );
    };

    it("converts beats like Hiro does", async () => {
        installFakeWorker();
        const result = await run(`module.exports = {
            kind: "analysis",
            run({ chart, helpers }) {
                const ms = [], beats = [];
                for (let row = -24; row < 600; row++) ms.push(helpers.beatToMs(chart, row / 48));
                for (let t = -500; t < 6000; t += 37) beats.push(helpers.msToBeat(chart, t));
                const notes = chart.notes.map((n) => helpers.noteBeats(chart, n).head);
                return { type: "analysis", summary: JSON.stringify({ ms, beats, notes }).slice(0, 3900), blocks: [
                    { type: "table", columns: ["a"], rows: [{ cells: [JSON.stringify(ms.slice(0, 200))] }, { cells: [JSON.stringify(ms.slice(200, 400))] }, { cells: [JSON.stringify(beats)] }, { cells: [JSON.stringify(notes)] }] },
                ] };
            },
        };`);
        expect(result.type).toBe("analysis");
        if (result.type !== "analysis") return;
        const block = result.blocks[0];
        if (block.type !== "table") throw new Error("no table");
        const [msA, msB, beats, notes] = block.rows.map(
            (r) => JSON.parse(r.cells[0]) as number[],
        );
        const own = createPluginHelpers();
        [...msA, ...msB].forEach((ms, i) => {
            expect(ms).toBeCloseTo(own.beatToMs(chart, (i - 24) / 48)!, 6);
        });
        beats.forEach((beat, i) => {
            expect(beat).toBeCloseTo(own.msToBeat(chart, -500 + i * 37)!, 6);
        });
        expect(notes).toEqual(
            chart.notes.map((n) => own.noteBeats(chart, n)!.head),
        );
    });

    it("snaps on the same lines as Hiro", async () => {
        installFakeWorker();
        const result = await run(`module.exports = {
            kind: "analysis",
            run({ chart, helpers }) {
                const grid = helpers.gridPoints(chart);
                const rows = [1, 4, 6, 1.5].map((d) => {
                    const snaps = [], ahead = [], back = [];
                    for (let t = -900; t < 7000; t += 61) {
                        snaps.push(helpers.snapTime(grid, t, d));
                        ahead.push(helpers.stepSnap(grid, t, d, 1));
                        back.push(helpers.stepSnap(grid, t, d, -1));
                    }
                    const lines = helpers.beatGrid(grid, -900, 7000, d);
                    return [snaps, ahead, back, lines];
                });
                const edited = { ...chart, timingPoints: [{ time: 0, bpm: 90, meter: 4 }] };
                return { type: "analysis", summary: JSON.stringify([
                    helpers.gridPoints(edited) === edited.timingPoints,
                    helpers.snapTime(chart.timingPoints, 700, 4),
                ]), blocks: rows.map((lists) => (
                    { type: "table", columns: ["a"], rows: lists.map((l) => ({ cells: [JSON.stringify(l)] })) }
                )) };
            },
        };`);
        expect(result.type).toBe("analysis");
        if (result.type !== "analysis") return;
        const own = createPluginHelpers();
        const grid = own.gridPoints(chart);
        expect(grid[0].beat).toBe(0);
        expect(JSON.parse(result.summary)).toEqual([
            true,
            own.snapTime(chart.timingPoints, 700, 4),
        ]);
        [1, 4, 6, 1.5].forEach((d, k) => {
            const block = result.blocks[k];
            if (block.type !== "table") throw new Error("no table");
            const [snaps, ahead, back, lines] = block.rows.map(
                (r) => JSON.parse(r.cells[0]) as number[],
            );
            snaps.forEach((_, i) => {
                const t = -900 + i * 61;
                expect(snaps[i]).toBeCloseTo(own.snapTime(grid, t, d), 6);
                expect(ahead[i]).toBeCloseTo(own.stepSnap(grid, t, d, 1), 6);
                expect(back[i]).toBeCloseTo(own.stepSnap(grid, t, d, -1), 6);
            });
            expect(lines).toEqual(own.beatGrid(grid, -900, 7000, d));
            expect(lines.length).toBeGreaterThan(8);
        });
    });

    it("places notes on the rows of a warp, and keeps them there", async () => {
        installFakeWorker();
        const result = await run(`module.exports = {
            kind: "transform",
            run({ chart, helpers }) {
                let c = helpers.addNoteAtBeat(chart, 0, 4.5);
                c = helpers.addNoteAtBeat(c, 3, 4.25, 4.75);
                // Taken: there is a note on that row
                c = helpers.addNoteAtBeat(c, 0, 4);
                return { type: "chart", chart: c, summary: "ok" };
            },
        };`);
        expect(result.type).toBe("chart");
        if (result.type !== "chart") return;
        expect(result.chart.notes).toHaveLength(chart.notes.length + 2);
        const saved = parseSmCharts(writeSsc(result.chart))[0].chart.notes;
        const beatsIn = (lane: number) =>
            saved
                .filter((n) => n.lane === lane)
                .map((n) => n.smBeat)
                .sort((a, b) => a! - b!);
        expect(beatsIn(0)).toEqual([0, 4, 4.5, 8]);
        expect(saved.find((n) => n.type === "ln")).toMatchObject({
            lane: 3,
            smBeat: 4.25,
            smEndBeat: 4.75,
        });
    });
});

describe("ctx.difficulty in user plugins", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const chart = {
        keyCount: 4,
        metadata: {},
        timingPoints: [{ time: 0, bpm: 180, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: Array.from({ length: 200 }, (_, i) => ({
            id: i + 1,
            type: "rice",
            lane: (i * 3) % 4,
            // The second half is twice as dense
            time: i < 100 ? i * 200 : 20000 + (i - 100) * 100,
        })),
    } as unknown as Chart;
    const input = {
        chart,
        selectedIds: [],
        currentTime: 0,
        snapDivisor: 4,
        maxTime: 30000,
        playbackRate: 1,
    };
    const run = async (code: string, params: Record<string, unknown> = {}) => {
        const meta: PluginMeta = await inspectUserPlugin("x.js", code);
        return { meta, result: await executeUserPlugin(code, meta, input, params) };
    };

    it("runs the Showcase sample against Hiro's calculators", async () => {
        installFakeWorker();
        const { meta, result } = await run(showcaseSample, { blockSec: 10 });
        expect(meta.kind).toBe("showcase");
        expect(meta.params.map((p) => p.key)).toEqual([
            "calculator",
            "blockSec",
            "showMap",
        ]);
        expect(result.type).toBe("showcase");
        if (result.type !== "showcase") return;
        expect(result.frames.map((f) => f.startMs)).toEqual([0, 10000, 20000]);
        for (const f of result.frames) {
            expect(f.text).toMatch(/^\d+\.\d\d★$/);
            expect(f.label).toMatch(/^Map \d+\.\d\d★$/);
        }
        // The densest part is the hardest one, in red
        expect(result.frames[2].color).toBe("#ff7a7a");
        expect(result.frames[0].color).not.toBe("#ff7a7a");
    });

    it("gives the plugin the reason when a map cannot be rated", async () => {
        installFakeWorker();
        const { result } = await run(`module.exports = {
            kind: "analysis",
            async run(ctx) {
                try { await ctx.difficulty.rating({ calculator: "nope" }); }
                catch (e) { return { type: "analysis", summary: e.message, blocks: [] }; }
            },
        };`);
        expect(result).toMatchObject({
            type: "analysis",
            summary: 'Unknown difficulty calculator "nope".',
        });
    });

    it("limits how many calls a run makes", async () => {
        installFakeWorker();
        const { result } = await run(`module.exports = {
            kind: "analysis",
            async run(ctx) {
                for (let i = 0; i < 40; i++) await ctx.difficulty.rating();
                return { type: "analysis", summary: "no limit", blocks: [] };
            },
        };`);
        expect(result).toMatchObject({ type: "error" });
        if (result.type !== "error") return;
        expect(result.message).toContain("up to 32 calls");
    });
});
