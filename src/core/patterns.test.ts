import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { isRangeOccupied } from "./edit";
import { noteEnd, type Chart, type Note } from "./model";
import {
    convertToFullLn,
    convertToRice,
    rotateNotes,
    shortenLns,
    shuffleNotes,
    swapLanes,
} from "./patterns";
import type { ChartSection } from "./sections";

function makeChart(notes: Chart["notes"], bpm = 120, keyCount = 4): Chart {
    return {
        ...demoChart,
        keyCount,
        timingPoints: [{ time: 0, bpm, meter: 4 }],
        notes,
    };
}

function seededRng(seed: number): () => number {
    let s = seed;
    return () => {
        s = (s * 1103515245 + 12345) % 2147483648;
        return s / 2147483648;
    };
}

describe("pattern transformations", () => {
    it("rotates selected notes cyclically and rejects collisions with unselected notes", () => {
        const chart = makeChart([
            { id: 1, type: "rice", lane: 0, time: 500 },
            { id: 2, type: "rice", lane: 3, time: 750 },
        ]);
        const right = rotateNotes(chart, new Set([1, 2]), 1);
        expect(right.notes.map((n) => n.lane)).toEqual([1, 0]);

        const left = rotateNotes(chart, new Set([1, 2]), -1);
        expect(left.notes.map((n) => n.lane)).toEqual([3, 2]);

        // Collision: rotating only note 1 (+1 -> lane 1) collides with unselected note 3
        const crowded = makeChart([
            { id: 1, type: "rice", lane: 0, time: 500 },
            { id: 3, type: "rice", lane: 1, time: 500 },
        ]);
        expect(rotateNotes(crowded, new Set([1]), 1)).toBe(crowded);
    });

    it("swaps two specific lanes on selected notes", () => {
        const chart = makeChart([
            { id: 1, type: "rice", lane: 0, time: 500 },
            { id: 2, type: "rice", lane: 1, time: 750 },
            { id: 3, type: "rice", lane: 2, time: 1000 },
        ]);
        const swapped = swapLanes(chart, new Set([1, 2, 3]), 0, 2);
        expect(swapped.notes.map((n) => n.lane)).toEqual([2, 1, 0]);
        expect(swapLanes(chart, new Set([1, 2, 3]), 1, 1)).toBe(chart);
    });

    it("does not swap a note onto a selected one that is locked", () => {
        const locked: ChartSection[] = [
            {
                id: "s",
                name: "L",
                start: 400,
                end: 600,
                locked: true,
                color: "#fff",
            },
        ];
        // The LN ends in the locked section, the rice is before it
        const chart = makeChart([
            { id: 1, type: "ln", lane: 0, time: 100, release: 500 },
            { id: 2, type: "rice", lane: 2, time: 300 },
        ]);
        const both = new Set([1, 2]);
        expect(swapLanes(chart, both, 0, 2, locked)).toBe(chart);
        expect(swapLanes(chart, both, 0, 2).notes.map((n) => n.lane)).toEqual([
            2, 0,
        ]);
    });

    it("never overlaps notes when shuffling part of a dense chart", () => {
        for (let seed = 1; seed <= 3000; seed++) {
            const rng = seededRng(seed);
            const notes: Note[] = [];
            const freeFrom = [0, 0, 0, 0];
            for (let row = 0; row < 8; row++) {
                for (let lane = 0; lane < 4; lane++) {
                    const time = row * 125;
                    if (freeFrom[lane] > time || rng() < 0.35) continue;
                    const rows = Math.floor(rng() * 5);
                    const id = notes.length + 1;
                    notes.push(
                        rows === 0
                            ? { id, type: "rice", lane, time }
                            : {
                                  id,
                                  type: "ln",
                                  lane,
                                  time,
                                  release: time + rows * 125,
                              },
                    );
                    freeFrom[lane] = time + rows * 125 + 1;
                }
            }
            const chart = makeChart(notes);
            const ids = new Set(
                notes.filter(() => rng() < 0.6).map((n) => n.id),
            );
            const next = shuffleNotes(chart, ids, { rng });
            const clash = next.notes.find((n) =>
                isRangeOccupied(next.notes, n.lane, n.time, noteEnd(n), n.id),
            );
            expect(clash, `seed ${seed}`).toBeUndefined();
        }
    });

    it("shuffles while preserving chords and avoiding minijacks shorter than 1/4 snap", () => {
        // 120 BPM -> 1/4 snap = 125 ms. Stream at 1/8 (62.5 ms apart):
        // no two consecutive notes should ever land on the same lane.
        const stream = makeChart(
            Array.from({ length: 12 }, (_, i) => ({
                id: i + 1,
                type: "rice" as const,
                lane: i % 4,
                time: i * 62.5,
            })),
        );
        const ids = new Set(stream.notes.map((n) => n.id));
        let seed = 0.13;
        const rng = () => {
            seed = (seed * 9301 + 49297) % 233280;
            return seed / 233280;
        };

        const shuffled = shuffleNotes(stream, ids, {
            avoidMinijacks: true,
            minJackDivisor: 4,
            rng,
        });

        for (let i = 0; i < shuffled.notes.length; i++) {
            for (let j = i + 1; j < shuffled.notes.length; j++) {
                if (shuffled.notes[i].lane !== shuffled.notes[j].lane) continue;
                expect(
                    shuffled.notes[j].time - shuffled.notes[i].time,
                ).toBeGreaterThanOrEqual(124);
            }
        }
    });

    it("converts selected notes to Full LN with configurable gap (including > 1/4 for low BPM)", () => {
        // 60 BPM -> 1/1 = 1000 ms, 1/8 = 125 ms, 1/16 = 62.5 ms
        const chart = makeChart(
            [
                {
                    id: 1,
                    type: "rice",
                    lane: 0,
                    time: 0,
                    hitSound: 2,
                    sound: "a.wav",
                },
                { id: 2, type: "rice", lane: 0, time: 500 },
                { id: 3, type: "rice", lane: 0, time: 1000 },
            ],
            60,
        );

        const fln = convertToFullLn(chart, new Set([1, 2, 3]), 16);
        expect(fln.notes[0]).toMatchObject({
            type: "ln",
            time: 0,
            release: 437.5,
            hitSound: 2,
            sound: "a.wav",
        });
        expect(fln.notes[1]).toMatchObject({
            type: "ln",
            time: 500,
            release: 937.5,
        });
        // Last note in the lane has no successor, stays rice
        expect(fln.notes[2].type).toBe("rice");
    });

    it("converts LNs to rice (NLN) and shortens LNs by one snap step", () => {
        // 120 BPM -> 1/4 = 125 ms
        const chart = makeChart([
            {
                id: 1,
                type: "ln",
                lane: 0,
                time: 0,
                release: 375,
                sound: "snare.wav",
            },
            { id: 2, type: "ln", lane: 1, time: 500, release: 625 },
        ]);

        const shortened = shortenLns(chart, new Set([1, 2]), 4);
        expect(shortened.notes[0]).toMatchObject({
            type: "ln",
            time: 0,
            release: 250,
            sound: "snare.wav",
        });
        // 625 - 125 = 500 -> collapses to rice
        expect(shortened.notes[1]).toMatchObject({ type: "rice", time: 500 });

        const nln = convertToRice(chart, new Set([1, 2]));
        expect(nln.notes.every((n) => n.type === "rice")).toBe(true);
        expect(nln.notes[0].sound).toBe("snare.wav");
    });
});
