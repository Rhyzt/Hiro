// Timing points, SVs, breaks, bookmarks and the lists of a StepMania timing
// are synced item by item (listAdd / listRemove / setSmField), so two
// mappers editing the same list at once both keep their changes.

import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import type { Chart, SmTimingData, SVPoint } from "../model";
import {
    applyOps,
    diffChart,
    diffChartWithInverse,
    entityParentKey,
    isParentEntityKey,
    opEntityKey,
    sameData,
    validateOp,
    type ChartOp,
} from "./chartOps";
import { LoopbackSequencer } from "./loopback";
import { TestClient, VirtualClock } from "./testHarness";

const guest = { fromHost: false };

function roundTrip<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function withSvs(chart: Chart, svPoints: SVPoint[]): Chart {
    return { ...chart, svPoints };
}

const BASE_SVS: SVPoint[] = [
    { time: 1000, multiplier: 1 },
    { time: 2000, multiplier: 1.5 },
    { time: 3000, multiplier: 0.75 },
];

function smTiming(extra: Partial<SmTimingData> = {}): SmTimingData {
    return {
        offsetSec: -0.05,
        bpms: [{ beat: 0, value: 120 }],
        stops: [{ beat: 4, value: 0.5 }],
        delays: [],
        warps: [],
        scrolls: [],
        speeds: [],
        fakes: [],
        tickcounts: [],
        combos: [],
        timeSignatures: [],
        ...extra,
    };
}

describe("list item ops", () => {
    it("sends an added SV as one listAdd, not the whole list", () => {
        const base = withSvs(demoChart, BASE_SVS);
        const next = withSvs(base, [
            ...BASE_SVS.slice(0, 2),
            { time: 2500, multiplier: 2 },
            BASE_SVS[2],
        ]);
        const { ops, inverse } = diffChartWithInverse(base, next);
        expect(ops).toEqual([
            {
                kind: "listAdd",
                key: "svPoints",
                item: { time: 2500, multiplier: 2 },
            },
        ]);
        expect(inverse).toEqual([
            {
                kind: "listRemove",
                key: "svPoints",
                item: { time: 2500, multiplier: 2 },
            },
        ]);
        const applied = applyOps(base, roundTrip(ops));
        expect(applied.svPoints).toEqual(next.svPoints);
        expect(applyOps(applied, inverse).svPoints).toEqual(BASE_SVS);
    });

    it("sends a changed SV as a remove and an add", () => {
        const base = withSvs(demoChart, BASE_SVS);
        const next = withSvs(base, [
            BASE_SVS[0],
            { time: 2000, multiplier: 3 },
            BASE_SVS[2],
        ]);
        const ops = diffChart(base, next);
        expect(ops.map((op) => op.kind)).toEqual(["listRemove", "listAdd"]);
        expect(applyOps(base, ops).svPoints).toEqual(next.svPoints);
    });

    it("keeps both SVs added at once from the same chart", () => {
        const base = withSvs(demoChart, BASE_SVS);
        const a = diffChart(
            base,
            withSvs(base, [{ time: 500, multiplier: 2 }, ...BASE_SVS]),
        );
        const b = diffChart(
            base,
            withSvs(base, [...BASE_SVS, { time: 8000, multiplier: 0.5 }]),
        );
        const both = applyOps(applyOps(base, a), b);
        expect(both.svPoints.map((p) => p.time)).toEqual([
            500, 1000, 2000, 3000, 8000,
        ]);
        // The other order gives the same list
        expect(applyOps(applyOps(base, b), a).svPoints).toEqual(
            both.svPoints,
        );
    });

    it("removes one of two equal items", () => {
        const twice = withSvs(demoChart, [BASE_SVS[0], BASE_SVS[0]]);
        const op: ChartOp = {
            kind: "listRemove",
            key: "svPoints",
            item: { time: 1000, multiplier: 1 },
        };
        expect(applyOps(twice, [op]).svPoints).toEqual([BASE_SVS[0]]);
        // Removing what is not there does nothing
        expect(applyOps(demoChart, [op])).toBe(demoChart);
    });

    it("sends the whole list when the items alone cannot rebuild it", () => {
        // A new SV before another at the same time: item ops would put it
        // after (the order of equal-time SVs matters in osu!)
        const base = withSvs(demoChart, [{ time: 1000, multiplier: 1 }]);
        const next = withSvs(demoChart, [
            { time: 1000, multiplier: 2 },
            { time: 1000, multiplier: 1 },
        ]);
        expect(diffChart(base, next)).toEqual([
            { kind: "setList", key: "svPoints", value: next.svPoints },
        ]);
        // An absent list against an empty one
        const noMarks: Chart = { ...demoChart };
        delete noMarks.bookmarks;
        expect(diffChart(noMarks, { ...noMarks, bookmarks: [] })).toEqual([
            { kind: "setList", key: "bookmarks", value: [] },
        ]);
        expect(
            diffChart({ ...noMarks, bookmarks: [5] }, noMarks),
        ).toEqual([{ kind: "setList", key: "bookmarks", value: undefined }]);
        // Bookmarks added to a chart without any go item by item
        expect(diffChart(noMarks, { ...noMarks, bookmarks: [5] })).toEqual([
            { kind: "listAdd", key: "bookmarks", item: 5 },
        ]);
    });

    it("sends a rewrite of most of a long list whole", () => {
        const many: SVPoint[] = [];
        for (let i = 0; i < 3000; i++) many.push({ time: i * 10, multiplier: 1 });
        const base = withSvs(demoChart, many);
        const scaled = withSvs(
            base,
            many.map((p) => ({ ...p, multiplier: 1.2 })),
        );
        const ops = diffChart(base, scaled);
        expect(ops).toHaveLength(1);
        expect(ops[0].kind).toBe("setList");
        // A few changes in a long list still go item by item
        const one = withSvs(base, [...many, { time: 99_999, multiplier: 2 }]);
        expect(diffChart(base, one).map((op) => op.kind)).toEqual(["listAdd"]);
    });

    it("applies whole lists and items in the order of the batch", () => {
        const base = withSvs(demoChart, BASE_SVS);
        const ops: ChartOp[] = [
            { kind: "listAdd", key: "svPoints", item: { time: 5, multiplier: 2 } },
            { kind: "setList", key: "svPoints", value: [BASE_SVS[1]] },
            { kind: "listAdd", key: "svPoints", item: { time: 9000, multiplier: 2 } },
        ];
        expect(applyOps(base, ops).svPoints).toEqual([
            BASE_SVS[1],
            { time: 9000, multiplier: 2 },
        ]);
    });

    it("validates every item", () => {
        const bad: unknown[] = [
            { kind: "listAdd", key: "svPoints", item: { time: 0 } },
            {
                kind: "listAdd",
                key: "timingPoints",
                item: { time: 0, bpm: 0, meter: 4 },
            },
            { kind: "listAdd", key: "breaks", item: { start: 5, end: 1 } },
            { kind: "listAdd", key: "notes", item: {} },
            { kind: "listAdd", key: "smTiming.toString", item: {} },
            {
                kind: "listAdd",
                key: "smTiming.speeds",
                item: { beat: 0, ratio: 1, duration: 0, unit: "rows" },
            },
            { kind: "listRemove", key: "bookmarks", item: "x" },
            { kind: "setSmField", key: "offsetSec" },
            { kind: "setSmField", key: "bpms", value: [] },
        ];
        for (const op of bad) expect(validateOp(op, guest)).toBe(false);
        expect(
            validateOp(
                { kind: "listAdd", key: "smTiming.stops", item: { beat: 1, value: 2 } },
                guest,
            ),
        ).toBe(true);
    });
});

describe("StepMania timing ops", () => {
    const base: Chart = { ...demoChart, smTiming: smTiming() };

    it("sends a changed stop and offset as their own ops", () => {
        const next: Chart = {
            ...base,
            smTiming: smTiming({
                offsetSec: 0.01,
                stops: [{ beat: 4, value: 0.5 }, { beat: 8, value: 1 }],
            }),
        };
        const { ops, inverse } = diffChartWithInverse(base, next);
        expect(ops).toEqual([
            {
                kind: "listAdd",
                key: "smTiming.stops",
                item: { beat: 8, value: 1 },
            },
            { kind: "setSmField", key: "offsetSec", value: 0.01 },
        ]);
        const applied = applyOps(base, roundTrip(ops), guest);
        expect(sameData(applied.smTiming, next.smTiming)).toBe(true);
        expect(sameData(applyOps(applied, inverse).smTiming, base.smTiming)).toBe(
            true,
        );
    });

    it("keeps a stop and a scroll added at once", () => {
        const stop = diffChart(base, {
            ...base,
            smTiming: smTiming({
                stops: [{ beat: 4, value: 0.5 }, { beat: 6, value: 0.25 }],
            }),
        });
        const scroll = diffChart(base, {
            ...base,
            smTiming: smTiming({ scrolls: [{ beat: 2, value: -1 }] }),
        });
        const both = applyOps(applyOps(base, stop), scroll).smTiming!;
        expect(both.stops).toHaveLength(2);
        expect(both.scrolls).toEqual([{ beat: 2, value: -1 }]);
    });

    it("sends the timing whole when it appears or goes away", () => {
        const bare: Chart = { ...demoChart };
        expect(diffChart(bare, base)).toEqual([
            { kind: "setField", key: "smTiming", value: base.smTiming },
        ]);
        // Item ops on a chart without a timing do nothing
        const op: ChartOp = {
            kind: "listAdd",
            key: "smTiming.bpms",
            item: { beat: 0, value: 1 },
        };
        expect(applyOps(bare, [op])).toBe(bare);
    });
});

describe("entity keys of list items", () => {
    it("keys items by content and knows what holds them", () => {
        const item = { multiplier: 2, time: 10 };
        const key = opEntityKey({ kind: "listAdd", key: "svPoints", item });
        expect(key).toBe(
            opEntityKey({
                kind: "listRemove",
                key: "svPoints",
                item: { time: 10, multiplier: 2, sound: undefined },
            }),
        );
        expect(entityParentKey(key)).toBe("list:svPoints");
        expect(isParentEntityKey("list:svPoints")).toBe(true);
        expect(isParentEntityKey(key)).toBe(false);
        const stop = opEntityKey({
            kind: "listAdd",
            key: "smTiming.stops",
            item: { beat: 1, value: 1 },
        });
        expect(entityParentKey(stop)).toBe("field:smTiming");
        expect(
            entityParentKey(
                opEntityKey({ kind: "setSmField", key: "offsetSec", value: 0 }),
            ),
        ).toBe("field:smTiming");
        expect(entityParentKey("note:4")).toBeNull();
    });
});

describe("two mappers editing SVs at once", () => {
    function session(chart: Chart) {
        const clock = new VirtualClock();
        const sequencer = new LoopbackSequencer(chart, {
            latencyMs: () => 1000,
            schedule: clock.schedule,
        });
        const host = new TestClient(sequencer);
        const guestClient = new TestClient(sequencer);
        clock.flush();
        return { clock, host, guest: guestClient };
    }

    const addSv = (sv: SVPoint) => (c: Chart) => ({
        ...c,
        svPoints: [...c.svPoints, sv].sort((x, y) => x.time - y.time),
    });

    it("keeps both SVs when neither saw the other's yet", () => {
        const { clock, host, guest: g } = session(withSvs(demoChart, BASE_SVS));
        // The guest's edit is still on its way when the host makes its own
        g.edit(addSv({ time: 500, multiplier: 2 }));
        host.edit(addSv({ time: 8000, multiplier: 0.5 }));
        clock.flush();
        for (const c of [host, g]) {
            expect(c.view.svPoints.map((p) => p.time)).toEqual([
                500, 1000, 2000, 3000, 8000,
            ]);
        }
        expect(sameData(host.confirmed, g.confirmed)).toBe(true);
    });

    // Changes the SV at `time` from `from` to `to`
    const setSv = (time: number, from: number, to: number) => (c: Chart) =>
        withSvs(
            c,
            c.svPoints.map((p) =>
                p.time === time && p.multiplier === from
                    ? { ...p, multiplier: to }
                    : p,
            ),
        );
    const at = (c: Chart, time: number) =>
        c.svPoints.filter((p) => p.time === time).map((p) => p.multiplier);

    it("keeps one SV, the last change, when both change the same one", () => {
        const { clock, host, guest: g } = session(withSvs(demoChart, BASE_SVS));
        host.edit(setSv(2000, 1.5, 2));
        g.edit(setSv(2000, 1.5, 3));
        clock.flush();
        for (const c of [host, g]) {
            expect(at(c.view, 2000)).toEqual([3]);
            expect(c.view.svPoints).toHaveLength(3);
        }
        // Undo gives back what the host had set, not the first value
        g.undo();
        clock.flush();
        for (const c of [host, g]) expect(at(c.view, 2000)).toEqual([2]);
    });

    it("keeps SVs stacked on purpose", () => {
        const stacked: SVPoint[] = [
            { time: 1000, multiplier: 1 },
            { time: 1000, multiplier: 0.5 },
        ];
        const { clock, host, guest: g } = session(withSvs(demoChart, stacked));
        // Both change the second one: the first stays
        host.edit(setSv(1000, 0.5, 2));
        g.edit(setSv(1000, 0.5, 3));
        // And a new SV on an occupied time is added, not swapped in
        g.edit((c) =>
            withSvs(c, [...c.svPoints, { time: 1000, multiplier: 9 }]),
        );
        clock.flush();
        for (const c of [host, g]) expect(at(c.view, 1000)).toEqual([1, 3, 9]);
    });

    it("does the same for the lists of a StepMania timing", () => {
        const chart: Chart = { ...demoChart, smTiming: smTiming() };
        const { clock, host, guest: g } = session(chart);
        const setStop = (value: number) => (c: Chart) => ({
            ...c,
            smTiming: { ...c.smTiming!, stops: [{ beat: 4, value }] },
        });
        host.edit(setStop(1));
        g.edit(setStop(2));
        clock.flush();
        for (const c of [host, g]) {
            expect(c.view.smTiming?.stops).toEqual([{ beat: 4, value: 2 }]);
        }
    });

    it("leaves an SV another mapper changed after ours alone on Undo", () => {
        const { clock, host, guest: g } = session(withSvs(demoChart, BASE_SVS));
        // Two steps of the guest, then the host changes the same SV
        g.edit(setSv(2000, 1.5, 2));
        clock.flush();
        g.edit(setSv(2000, 2, 3));
        clock.flush();
        host.edit(setSv(2000, 3, 4));
        clock.flush();
        for (let i = 0; i < 2; i++) {
            g.undo();
            clock.flush();
            for (const c of [host, g]) expect(at(c.view, 2000)).toEqual([4]);
        }
        // Deleted by the host: Undo does not bring it back
        g.edit(setSv(1000, 1, 5));
        clock.flush();
        host.edit((c) =>
            withSvs(c, c.svPoints.filter((p) => p.time !== 1000)),
        );
        clock.flush();
        g.undo();
        clock.flush();
        for (const c of [host, g]) expect(at(c.view, 1000)).toEqual([]);
    });

    it("still undoes the other SVs of a step", () => {
        const { clock, host, guest: g } = session(withSvs(demoChart, BASE_SVS));
        g.edit((c) =>
            withSvs(c, c.svPoints.map((p) => ({ ...p, multiplier: 9 }))),
        );
        clock.flush();
        host.edit(setSv(2000, 9, 4));
        clock.flush();
        g.undo();
        clock.flush();
        for (const c of [host, g]) {
            expect(c.view.svPoints.map((p) => p.multiplier)).toEqual([
                1, 4, 0.75,
            ]);
        }
        // And Redo leaves the host's alone too
        g.redo();
        clock.flush();
        expect(host.view.svPoints.map((p) => p.multiplier)).toEqual([9, 4, 9]);
    });

    it("undoes only this mapper's SV", () => {
        const { clock, host, guest: g } = session(withSvs(demoChart, BASE_SVS));
        g.edit(addSv({ time: 500, multiplier: 2 }));
        host.edit(addSv({ time: 8000, multiplier: 0.5 }));
        clock.flush();
        g.undo();
        clock.flush();
        for (const c of [host, g]) {
            expect(c.view.svPoints.map((p) => p.time)).toEqual([
                1000, 2000, 3000, 8000,
            ]);
        }
    });

    it("leaves a list another mapper rewrote whole alone on Undo", () => {
        const { clock, host, guest: g } = session(withSvs(demoChart, BASE_SVS));
        // The guest deletes the SV at 2000
        g.edit((c) => withSvs(c, [BASE_SVS[0], BASE_SVS[2]]));
        clock.flush();
        // Then the host rewrites the list whole: an SV put before another
        // at the same time only goes as setList
        const rewritten: SVPoint[] = [
            { time: 1000, multiplier: 2 },
            { time: 1000, multiplier: 1 },
        ];
        const rewrite = host.edit((c) => withSvs(c, rewritten));
        expect(rewrite?.batch?.ops.map((op) => op.kind)).toEqual(["setList"]);
        clock.flush();
        // The guest's Undo does not put its SV back into the newer list
        const undone = g.undo();
        clock.flush();
        expect(undone?.batch ?? null).toBeNull();
        expect(g.view.svPoints).toEqual(rewritten);
        expect(sameData(host.confirmed, g.confirmed)).toBe(true);
    });
});
