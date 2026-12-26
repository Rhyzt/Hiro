import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { runChartChecks } from "./checks";
import { applyOps, diffChart, sameData } from "./collab/chartOps";
import {
    addNote,
    addRiceGrid,
    canMoveNotes,
    copyNotes,
    holdToRice,
    mirrorNotes,
    moveNotes,
    noteAtTime,
    pasteNotes,
    resizeNote,
    toggleNote,
} from "./edit";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseQua, writeQua } from "./formats/qua";
import {
    commitChart,
    createEditorHistory,
    undo,
} from "./history";
import { supportsRiceOnLn, type Chart, type Note } from "./model";
import {
    convertToFullLn,
    convertToRice,
    rotateNotes,
    selectedLanePair,
    shortenLns,
    shuffleNotes,
    swapLanes,
} from "./patterns";
import { createPlaytestState, stepPlaytestAuto } from "./playtest";
import type { ChartSection } from "./sections";

const LN: Note = { id: 1, type: "ln", lane: 0, time: 1000, release: 2000 };
const RICE: Note = { id: 2, type: "rice", lane: 0, time: 1500 };

function chartOf(...notes: Note[]): Chart {
    return { ...demoChart, breaks: [], notes };
}

function place(chart: Chart, times: number[], on = true, type?: "mine") {
    return addRiceGrid(chart, [0], times, chart.sections, type, undefined, on);
}

const locked: ChartSection[] = [
    { id: "s", name: "L", start: 1400, end: 1600, locked: true, color: "#fff" },
];

describe("placing rices on an LN body", () => {
    it("is refused unless it is allowed", () => {
        const chart = chartOf(LN);
        expect(place(chart, [1500], false)).toBe(chart);
        expect(addRiceGrid(chart, [0], [1500])).toBe(chart);
        expect(place(chart, [1500]).notes).toHaveLength(2);
    });

    it("skips the head, the tail and the rices already there", () => {
        const chart = chartOf(LN, RICE);
        expect(place(chart, [1000, 1001, 1500, 1999, 2000])).toBe(chart);
        expect(place(chart, [1250, 1250]).notes).toHaveLength(3);
    });

    it("allows no other overlap", () => {
        const chart = chartOf(LN);
        expect(place(chart, [1500], true, "mine")).toBe(chart);
        const ln = addNote(chart, 0, 1200, 1400, undefined, "ln", undefined, true);
        expect(ln).toBe(chart);
    });

    it("lets a new LN cross rices, but not start or end on one", () => {
        const chart = chartOf(RICE, { ...RICE, id: 3, time: 1750 });
        const draw = (start: number, end: number, on: boolean) =>
            addNote(chart, 0, start, end, undefined, "ln", undefined, on);
        expect(draw(1000, 2000, false)).toBe(chart);
        expect(draw(1000, 2000, true).notes.map((n) => n.type)).toEqual([
            "ln",
            "rice",
            "rice",
        ]);
        expect(draw(1500, 2000, true)).toBe(chart);
        expect(draw(1000, 1750, true)).toBe(chart);
    });

    it("respects locked sections", () => {
        const chart = { ...chartOf(LN), sections: locked };
        const next = place(chart, [1250, 1500, 1750]);
        expect(next.notes.map((n) => n.time)).toEqual([1000, 1250, 1750]);
    });

    it("is only for the formats that can store it", () => {
        expect(["osu", "qua", "sm", "ssc"].filter((f) =>
            supportsRiceOnLn(f as "osu"),
        )).toEqual(["osu", "qua"]);
    });
});

describe("editing an LN with a rice on it", () => {
    const chart = chartOf(LN, RICE);

    it("moves either note alone only when it is allowed", () => {
        expect(canMoveNotes(chart, new Set([1]), 0, 250)).toBe(false);
        expect(
            canMoveNotes(chart, new Set([1]), 0, 250, undefined, undefined, true),
        ).toBe(true);
        const rice = moveNotes(chart, new Set([2]), 0, 125, undefined, undefined, true);
        expect(rice.notes.find((n) => n.id === 2)?.time).toBe(1625);
        // Onto the head
        expect(
            moveNotes(chart, new Set([2]), 0, -500, undefined, undefined, true),
        ).toBe(chart);
    });

    it("never lets two LNs overlap", () => {
        const two = chartOf(LN, { ...LN, id: 3, lane: 1 });
        expect(moveNotes(two, new Set([3]), -1, 0, undefined, undefined, true)).toBe(two);
    });

    it("resizes the LN around the rice", () => {
        const resize = (release: number, on: boolean) =>
            resizeNote(chart, 1, release, undefined, "ln", undefined, on);
        expect(resize(1750, false)).toBe(chart);
        expect(resize(1750, true).notes[0]).toMatchObject({ release: 1750 });
        // The tail would land on the rice
        expect(resize(1500, true)).toBe(chart);
    });

    it("pastes both notes", () => {
        const clip = copyNotes(chart.notes, new Set([1, 2]));
        expect(pasteNotes(chart, clip, 5000).pastedIds).toHaveLength(1);
        expect(
            pasteNotes(chart, clip, 5000, undefined, { riceOnLn: true }).pastedIds,
        ).toHaveLength(2);
    });

    it("mirrors and swaps a rice onto an LN", () => {
        const apart = chartOf(LN, { ...RICE, lane: 3 });
        const ids = new Set([2]);
        expect(mirrorNotes(apart, ids)).toBe(apart);
        expect(mirrorNotes(apart, ids, undefined, true).notes[1].lane).toBe(0);
        expect(swapLanes(apart, ids, 0, 3)).toBe(apart);
        expect(swapLanes(apart, ids, 0, 3, undefined, true).notes[1].lane).toBe(0);
    });

    it("rotates a rice onto an LN", () => {
        const apart = chartOf(LN, { ...RICE, lane: 3 });
        const ids = new Set([2]);
        expect(rotateNotes(apart, ids, 1)).toBe(apart);
        expect(rotateNotes(apart, ids, 1, undefined, true).notes[1].lane).toBe(0);
    });

    it("shuffles onto an LN only when no lane is free", () => {
        const ids = new Set([9]);
        const rice: Note = { id: 9, type: "rice", lane: 0, time: 1500 };
        const wall = (id: number, lane: number): Note => ({ ...LN, id, lane });
        const shuffle = (chart: Chart, on: boolean) =>
            shuffleNotes(chart, ids, { rng: () => 0.99, riceOnLn: on }).notes.find(
                (n) => n.id === 9,
            )?.lane;
        const full = chartOf(wall(1, 0), wall(2, 1), wall(3, 2), wall(4, 3), rice);
        expect(shuffle(full, false)).toBe(0);
        expect(shuffle(full, true)).toBe(3);
        const oneFree = chartOf(wall(1, 0), wall(3, 2), wall(4, 3), rice);
        expect(shuffle(oneFree, true)).toBe(1);
    });

    it("never shuffles two rices of the selection onto each other", () => {
        const notes: Note[] = [0, 1, 2, 3].map((lane) => ({ ...LN, id: lane + 1, lane }));
        for (let lane = 0; lane < 4; lane++) {
            notes.push({ ...RICE, id: 5 + lane, lane });
        }
        const all = new Set(notes.map((n) => n.id));
        for (let i = 0; i < 20; i++) {
            const next = shuffleNotes(chartOf(...notes), all, { riceOnLn: true });
            for (const time of [1000, 1500]) {
                const lanes = next.notes.filter((n) => n.time === time);
                expect(new Set(lanes.map((n) => n.lane)).size).toBe(4);
            }
        }
    });

    it("leaves the rices on a body alone in Full LN", () => {
        const long: Note = { ...LN, release: 3000 };
        const next: Note = { ...RICE, id: 3, time: 4000 };
        const notes = chartOf(long, RICE, next);
        const full = (ids: number[], from = notes) =>
            convertToFullLn(from, new Set(ids), 4).notes.map((n) => [
                n.id,
                n.type,
                "release" in n ? n.release : null,
            ]);
        const gap = 4000 - 60000 / demoChart.timingPoints[0].bpm / 4;
        // The LN reaches for the note after it, not for its own rice
        for (const ids of [[1], [1, 2], [1, 2, 3]]) {
            expect(full(ids)).toEqual([
                [1, "ln", gap],
                [2, "rice", null],
                [3, "rice", null],
            ]);
        }
        expect(convertToFullLn(notes, new Set([2]), 4)).toBe(notes);
        // The tail would land on a rice of the body
        const tight = chartOf(
            { ...LN, release: 3990 },
            { ...RICE, time: gap },
            next,
        );
        expect(convertToFullLn(tight, new Set([1]), 4)).toBe(tight);
    });

    it("does not shorten an LN onto one of its rices", () => {
        const step = 60000 / demoChart.timingPoints[0].bpm / 4;
        const on = chartOf(LN, { ...RICE, time: 2000 - step });
        expect(shortenLns(on, new Set([1]), 4)).toBe(on);
        const before = chartOf(LN, RICE);
        expect(shortenLns(before, new Set([1]), 4).notes).toEqual([
            { ...LN, release: 2000 - step },
            RICE,
        ]);
    });

    it("takes the rice before the LN with a lane key", () => {
        expect(noteAtTime(chart, 0, 1500)?.id).toBe(2);
        expect(noteAtTime(chart, 0, 1250)?.id).toBe(1);
        expect(toggleNote(chart, 0, 1500).notes.map((n) => n.id)).toEqual([1]);
    });

    it("places a rice on the LN with a lane key when it is allowed", () => {
        const ln = chartOf(LN);
        const press = (c: Chart, time: number, on: boolean, type?: "mine") =>
            toggleNote(c, 0, time, undefined, type, on).notes.map((n) => [
                n.type,
                n.time,
            ]);
        expect(press(ln, 1500, false)).toEqual([]);
        expect(press(ln, 1500, true)).toEqual([
            ["ln", 1000],
            ["rice", 1500],
        ]);
        // Again on that rice: it goes, the LN stays
        expect(press(chart, 1500, true)).toEqual([["ln", 1000]]);
        // The head and the tail are the LN, and a mine cannot go on it
        expect(press(ln, 1000, true)).toEqual([]);
        expect(press(ln, 2000, true)).toEqual([]);
        expect(press(ln, 1500, true, "mine")).toEqual([]);
        // Live recording looks for the note first
        expect(noteAtTime(ln, 0, 1500, "rice")).toBeUndefined();
        expect(noteAtTime(ln, 0, 1000, "rice")?.id).toBe(1);
    });

    it("reaches the other mappers of a collab session", () => {
        const before = chartOf(LN);
        const ops = diffChart(before, chart);
        expect(sameData(applyOps(before, ops).notes, chart.notes)).toBe(true);
    });

    it("is hit in full by the playtest's Auto", () => {
        const state = createPlaytestState(chart, 0);
        const pulses = new Map<number, number>();
        for (let t = 900; t <= 2300; t += 10) stepPlaytestAuto(state, t, pulses);
        expect(state.counts.MISS).toBe(0);
        expect(state.counts.MAX).toBe(3);
    });

    it("survives saving and reopening .osu and .qua", () => {
        const shape = (c: Chart) =>
            c.notes.map((n) => [n.type, n.lane, n.time, "release" in n ? n.release : null]);
        expect(shape(parseOsu(writeOsu(chart)))).toEqual(shape(chart));
        const qua: Chart = { ...chart, original: { format: "qua" } };
        expect(shape(parseQua(writeQua(qua)))).toEqual(shape(chart));
    });
});

describe("Chart Checker", () => {
    const idsOf = (...notes: Note[]) =>
        runChartChecks(chartOf(...notes))
            .map((i) => i.id)
            .filter((id) => /^(overlap|ln-gap)/.test(id));

    it("reports every rice on the same LN", () => {
        expect(idsOf(LN, RICE, { ...RICE, id: 3, time: 1750 })).toEqual([
            "overlap-1-2",
            "overlap-1-3",
        ]);
    });

    it("still sees the tight gap after the LN's release", () => {
        expect(idsOf(LN, RICE, { ...RICE, id: 3, time: 2010 })).toEqual([
            "overlap-1-2",
            "ln-gap-1-3",
        ]);
    });
});

describe("holdToRice", () => {
    it("keeps the head, the lane and the sounds, in one Undo step", () => {
        const quaKeySounds = [
            { sample: 1, volume: 100 },
            { sample: 2, volume: 50 },
        ];
        const chart = chartOf({
            ...LN,
            hitSound: 8,
            sound: "1:2:0:80:kick.wav",
            quaKeySounds,
            quaEditorLayer: 2,
        });
        const next = holdToRice(chart, 1);
        expect(next.notes).toEqual([
            {
                id: 1,
                type: "rice",
                lane: 0,
                time: 1000,
                hitSound: 8,
                sound: "1:2:0:80:kick.wav",
                quaKeySounds,
                quaEditorLayer: 2,
            },
        ]);
        const history = commitChart(createEditorHistory(chart), next);
        expect(undo(history).present.chart).toBe(chart);
    });

    it("keeps the Quaver sounds in every other conversion too", () => {
        const qua = {
            quaKeySounds: [
                { sample: 1, volume: 100 },
                { sample: 2, volume: 50 },
            ],
            quaEditorLayer: 2,
        };
        const ids = new Set([1]);
        const ln = chartOf({ ...LN, ...qua });
        const rice = chartOf({ ...RICE, id: 1, ...qua }, { ...RICE, time: 3000 });
        for (const next of [
            convertToRice(ln, ids),
            shortenLns(ln, ids, 0.25),
            resizeNote(ln, 1, 1000),
            resizeNote(rice, 1, 2500),
            convertToFullLn(rice, ids, 4),
        ]) {
            expect(next).not.toBe(ln);
            expect(next).not.toBe(rice);
            expect(next.notes[0]).toMatchObject(qua);
        }
    });

    it("converts rolls and leaves the rices on the body", () => {
        const chart = chartOf({ ...LN, type: "roll" }, RICE);
        expect(holdToRice(chart, 1).notes.map((n) => n.type)).toEqual([
            "rice",
            "rice",
        ]);
    });

    it("ignores rices, unknown ids and locked notes", () => {
        const chart = chartOf(LN, RICE);
        expect(holdToRice(chart, 2)).toBe(chart);
        expect(holdToRice(chart, 99)).toBe(chart);
        expect(holdToRice(chart, 1, locked)).toBe(chart);
    });
});

describe("selectedLanePair", () => {
    it("needs exactly two lanes", () => {
        const notes: Note[] = [3, 1, 3, 2].map((lane, i) => ({
            id: i + 1,
            type: "rice",
            lane,
            time: 500 * (i + 1),
        }));
        expect(selectedLanePair(notes, new Set([1, 2, 3]))).toEqual([1, 3]);
        expect(selectedLanePair(notes, new Set([1, 3]))).toBeNull();
        expect(selectedLanePair(notes, new Set([1, 2, 4]))).toBeNull();
        expect(selectedLanePair(notes, new Set())).toBeNull();
    });
});
