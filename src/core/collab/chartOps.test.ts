import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { addNote, moveNote, removeNote } from "../edit";
import { parseOsu } from "../formats/osu";
import { parseSmCharts } from "../formats/sm";
import type { Chart, Note } from "../model";
import {
    applyOps,
    compareNotesCanonical,
    diffChart,
    diffChartWithInverse,
    invertOps,
    opEntityKey,
    sameData,
    validateOp,
    type ChartOp,
} from "./chartOps";

const host = { fromHost: true };
const guest = { fromHost: false };

function roundTrip<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

// Same content, whatever the order of notes with equal time
function expectSameChart(a: Chart, b: Chart) {
    const sort = (c: Chart) => ({
        ...c,
        notes: [...c.notes].sort(compareNotesCanonical),
    });
    expect(sameData(sort(a), sort(b))).toBe(true);
}

describe("sameData", () => {
    it("treats undefined keys as missing", () => {
        expect(sameData({ a: 1, b: undefined }, { a: 1 })).toBe(true);
        expect(sameData({ a: 1 }, { a: 1, b: 2 })).toBe(false);
        expect(sameData([1, { x: [2] }], [1, { x: [2] }])).toBe(true);
        expect(sameData([1, 2], [2, 1])).toBe(false);
    });
});

describe("diffChart / applyOps", () => {
    it("returns no ops for the same chart", () => {
        expect(diffChart(demoChart, demoChart)).toEqual([]);
        expect(applyOps(demoChart, [])).toBe(demoChart);
    });

    it("turns note add, move and remove into per-note ops", () => {
        const added = addNote(demoChart, 2, 3000, 3000);
        const ops = diffChart(demoChart, added);
        expect(ops).toHaveLength(1);
        expect(ops[0].kind).toBe("noteAdd");

        const moved = moveNote(added, 1, 3, 600);
        const moveOps = diffChart(added, moved);
        expect(moveOps).toEqual([
            { kind: "noteUpdate", id: 1, set: { time: 600, lane: 3 } },
        ]);

        const removed = removeNote(moved, 2);
        expect(diffChart(moved, removed)).toEqual([
            { kind: "noteRemove", id: 2 },
        ]);
    });

    it("rebuilds the edited chart from the ops", () => {
        let next = addNote(demoChart, 2, 3000, 3600);
        next = moveNote(next, 3, 0, 1100);
        next = removeNote(next, 4);
        next = {
            ...next,
            metadata: { ...next.metadata, title: "Changed", tags: ["a", "b"] },
            svPoints: [{ time: 100, multiplier: 1.5 }],
            bookmarks: [500, 1500],
            sections: [
                {
                    id: "sec-1",
                    name: "Intro",
                    start: 0,
                    end: 1000,
                    locked: false,
                    color: "#fff",
                },
            ],
            backgroundFile: "other.jpg",
        };
        const ops = roundTrip(diffChart(demoChart, next));
        const applied = applyOps(demoChart, ops, host);
        expectSameChart(applied, next);
    });

    it("keeps untouched note objects and sorts notes canonically", () => {
        const next = addNote(demoChart, 0, 1500, 1500);
        const applied = applyOps(demoChart, diffChart(demoChart, next));
        const kept = demoChart.notes.filter((n) => applied.notes.includes(n));
        expect(kept).toHaveLength(demoChart.notes.length);
        const sorted = [...applied.notes].sort(compareNotesCanonical);
        expect(applied.notes).toEqual(sorted);
    });

    it("diffs only the note fields that changed, including removed ones", () => {
        const ln = demoChart.notes.find((n) => n.type === "ln")!;
        const { release: _release, ...rest } = ln as Note & { release: number };
        const asRice: Note = { ...rest, type: "rice" };
        const next = {
            ...demoChart,
            notes: demoChart.notes.map((n) => (n.id === ln.id ? asRice : n)),
        };
        const { ops, inverse } = diffChartWithInverse(demoChart, next);
        expect(ops).toEqual([
            {
                kind: "noteUpdate",
                id: ln.id,
                set: { type: "rice" },
                unset: ["release"],
            },
        ]);
        expect(
            applyOps(applyOps(demoChart, ops), inverse).notes,
        ).toContainEqual(ln);
    });

    it("inverts ops back to the original chart", () => {
        const next = moveNote(addNote(demoChart, 1, 4000, 4000), 1, 2, 520);
        const ops = diffChart(demoChart, next);
        const after = applyOps(demoChart, ops);
        const back = applyOps(after, invertOps(demoChart, ops));
        expectSameChart(back, demoChart);
    });

    it("removes optional chart keys and sections when cleared", () => {
        const withExtras: Chart = {
            ...demoChart,
            bookmarks: [1],
            sections: [
                {
                    id: "sec-1",
                    name: "A",
                    start: 0,
                    end: 10,
                    locked: true,
                    color: "#000",
                },
            ],
        };
        const cleared: Chart = { ...demoChart };
        delete cleared.backgroundFile;
        const applied = applyOps(withExtras, diffChart(withExtras, cleared));
        expect("bookmarks" in applied).toBe(false);
        expect("sections" in applied).toBe(false);
        expect("backgroundFile" in applied).toBe(false);
    });
});

describe("validation", () => {
    it("skips invalid ops instead of throwing", () => {
        const bad: unknown[] = [
            {
                kind: "noteAdd",
                note: { id: 99, type: "rice", lane: 9, time: 0 },
            },
            {
                kind: "noteAdd",
                note: { id: 98, type: "rice", lane: 0, time: Number.NaN },
            },
            {
                kind: "noteAdd",
                note: { id: 97, type: "ln", lane: 0, time: 10 },
            },
            {
                kind: "noteAdd",
                note: { id: 96, type: "rice", lane: 0, time: 0, evil: 1 },
            },
            {
                kind: "noteAdd",
                note: { id: 1, type: "rice", lane: 0, time: 0 },
            },
            { kind: "noteUpdate", id: 1, unset: ["time"] },
            { kind: "noteUpdate", id: 1, set: { lane: 4 } },
            {
                kind: "setField",
                key: "backgroundFile",
                value: "../../secret.png",
            },
            { kind: "setField", key: "videoFile", value: "C:\\x.mp4" },
            { kind: "setList", key: "timingPoints" },
            { kind: "setMeta", key: "title", value: 5 },
            { kind: "unknown" },
            null,
        ];
        const applied = applyOps(demoChart, bad as ChartOp[]);
        expect(applied).toBe(demoChart);
    });

    it("accepts host-only fields only from the host", () => {
        const op: ChartOp = { kind: "setHostField", key: "keyCount", value: 7 };
        expect(validateOp(op, guest)).toBe(false);
        expect(applyOps(demoChart, [op], guest)).toBe(demoChart);
        expect(applyOps(demoChart, [op], host).keyCount).toBe(7);
    });

    it("ignores updates to notes that no longer exist", () => {
        const op: ChartOp = { kind: "noteUpdate", id: 12345, set: { lane: 1 } };
        expect(applyOps(demoChart, [op])).toBe(demoChart);
    });

    it("keeps timing values to the rules of the parsers", () => {
        const sound = { sampleSet: 1, sampleIndex: 0, volume: 100, effects: 1 };
        const red = (extra: Record<string, unknown>) => ({
            kind: "setList",
            key: "timingPoints",
            value: [{ time: 0, bpm: 120, meter: 4, sound, ...extra }],
        });
        // Negative BPMs are kept on purpose (gimmicks), hidden lines too
        expect(validateOp(red({ bpm: -120 }), guest)).toBe(true);
        expect(validateOp(red({ hidden: true }), guest)).toBe(true);
        for (const bad of [
            { bpm: 0 },
            { meter: 0 },
            { meter: -4 },
            { sound: { ...sound, volume: Number.NaN } },
            { sound: "loud" },
            { hidden: "yes" },
        ]) {
            expect(validateOp(red(bad), guest)).toBe(false);
        }
        expect(
            validateOp(
                {
                    kind: "setList",
                    key: "svPoints",
                    value: [{ time: 0, multiplier: -2, sound: { volume: 1 } }],
                },
                guest,
            ),
        ).toBe(false);
        expect(
            validateOp(
                {
                    kind: "setList",
                    key: "breaks",
                    value: [{ start: 2000, end: 1000 }],
                },
                guest,
            ),
        ).toBe(false);
    });

    it("checks every list of a StepMania timing", () => {
        const timing = {
            offsetSec: -0.05,
            bpms: [{ beat: 0, value: 120 }, { beat: 8, value: -60 }],
            stops: [{ beat: 4, value: 0.5 }],
            delays: [],
            warps: [],
            scrolls: [{ beat: 2, value: -1 }],
            speeds: [{ beat: 0, ratio: 1, duration: 0, unit: "beats" }],
            fakes: [],
            tickcounts: [{ beat: 0, value: 4 }],
            combos: [{ beat: 0, hit: 1, miss: 1 }],
            timeSignatures: [{ beat: 0, numerator: 4, denominator: 4 }],
            splitTiming: true,
        };
        const put = (value: unknown) => ({
            kind: "setField",
            key: "smTiming",
            value,
        });
        expect(validateOp(put(timing), guest)).toBe(true);
        const { stops: _stops, ...noStops } = timing;
        for (const bad of [
            noStops,
            { ...timing, bpms: [{ beat: 0 }] },
            { ...timing, warps: "none" },
            { ...timing, speeds: [{ ...timing.speeds[0], unit: "rows" }] },
            { ...timing, combos: [{ beat: 0, hit: 1 }] },
            { ...timing, splitTiming: 1 },
        ]) {
            expect(validateOp(put(bad), guest)).toBe(false);
        }
    });

    it("accepts the timing of parsed maps", () => {
        const ssc = parseSmCharts(`#VERSION:0.83;
#TITLE:Gimmicks;
#MUSIC:a.ogg;
#OFFSET:-0.050;
#BPMS:0.000=120.000,8.000=-60.000,9.000=150.000;
#STOPS:4.000=0.500;
#DELAYS:5.000=0.250;
#WARPS:6.000=1.000;
#SCROLLS:0.000=1.000,2.000=-1.000;
#SPEEDS:0.000=1.000=0.000=0;
#FAKES:3.000=1.000;
#TICKCOUNTS:0.000=4;
#COMBOS:0.000=1;
#TIMESIGNATURES:0.000=4=4;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:9;
#NOTES:
1000
0100
0010
0001
;
`)[0].chart;
        const osu = parseOsu(
            [
                "osu file format v14",
                "[General]",
                "AudioFilename: a.mp3",
                "Mode: 3",
                "[Difficulty]",
                "CircleSize:4",
                "[TimingPoints]",
                "0,500,4,2,1,60,1,1",
                "1000,-500,7,1,0,100,1,0",
                "2000,-50,4,1,0,100,0,0",
                "[HitObjects]",
                "64,192,1000,1,0,0:0:0:0:",
            ].join("\r\n"),
        );
        // A negative BPM on a red line (flag 1)
        expect(osu.timingPoints.some((tp) => tp.bpm < 0)).toBe(true);
        for (const chart of [ssc, osu]) {
            const bare: Chart = {
                ...chart,
                timingPoints: [],
                svPoints: [],
                smTiming: undefined,
            };
            const ops = diffChart(bare, chart);
            expect(ops.length).toBeGreaterThan(0);
            for (const op of ops) {
                expect(validateOp(roundTrip(op), guest)).toBe(true);
            }
        }
    });

    it("rejects inherited keys as metadata or note fields", () => {
        const bad = [
            { kind: "setMeta", key: "toString", value: "x" },
            { kind: "setMeta", key: "hasOwnProperty", value: "x" },
            { kind: "noteUpdate", id: 1, unset: ["constructor"] },
            { kind: "noteUpdate", id: 1, set: { constructor: 1 } },
            {
                kind: "noteAdd",
                note: { id: 999, type: "rice", time: 0, lane: 0, toString: "x" },
            },
        ];
        for (const op of bad) expect(validateOp(op, guest)).toBe(false);
        expect(applyOps(demoChart, bad as ChartOp[], guest)).toBe(demoChart);
    });
});

describe("opEntityKey", () => {
    it("gives every op the key of what it writes", () => {
        expect(opEntityKey({ kind: "noteRemove", id: 4 })).toBe("note:4");
        expect(
            opEntityKey({ kind: "setList", key: "svPoints", value: [] }),
        ).toBe("list:svPoints");
        expect(opEntityKey({ kind: "setMeta", key: "title", value: "x" })).toBe(
            "meta:title",
        );
    });
});

describe("performance", () => {
    it("diffs and applies a small edit on a dense chart quickly", () => {
        const notes: Note[] = [];
        for (let i = 0; i < 20_000; i++) {
            notes.push({ id: i + 1, type: "rice", lane: i % 4, time: i * 10 });
        }
        const dense: Chart = { ...demoChart, notes };
        const next = moveNote(dense, 10_000, 2, 99_995);
        // The fastest run: the others may have waited for the CPU, which the
        // rest of the suite keeps busy
        let fastest = Infinity;
        for (let k = 0; k < 10; k++) {
            const start = performance.now();
            const ops = diffChart(dense, next);
            applyOps(dense, ops);
            fastest = Math.min(fastest, performance.now() - start);
        }
        // Generous bound for slow CI machines; locally it is a few ms
        expect(fastest).toBeLessThan(50);
    });
});
