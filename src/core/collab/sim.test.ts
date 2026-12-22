// Simulated sessions: several clients make random edits (fixed seeds) while
// messages travel with random latency, so batches interleave and arrive out
// of order. Once everything is delivered every client must hold exactly the
// same chart.

import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import {
    addNote,
    addRices,
    mirrorNotes,
    moveNotes,
    removeNotes,
} from "../edit";
import type { Chart, Note } from "../model";
import { addSection, removeSection } from "../sections";
import { compareNotesCanonical, sameData } from "./chartOps";
import { LoopbackSequencer } from "./loopback";
import { seededRandom, TestClient, VirtualClock } from "./testHarness";

function startChart(): Chart {
    const notes: Note[] = [];
    for (let i = 0; i < 300; i++) {
        notes.push({
            id: i + 1,
            type: i % 7 === 0 ? "ln" : "rice",
            lane: i % 4,
            time: 500 + i * 125,
            ...(i % 7 === 0 ? { release: 500 + i * 125 + 100 } : {}),
        } as Note);
    }
    return { ...demoChart, notes };
}

type Action = (c: TestClient, rnd: () => number) => void;

function pick<T>(items: readonly T[], rnd: () => number): T | undefined {
    return items.length === 0
        ? undefined
        : items[Math.floor(rnd() * items.length)];
}

function someIds(chart: Chart, rnd: () => number, max: number): Set<number> {
    const ids = new Set<number>();
    const count = 1 + Math.floor(rnd() * max);
    for (let i = 0; i < count; i++) {
        const n = pick(chart.notes, rnd);
        if (n) ids.add(n.id);
    }
    return ids;
}

const ACTIONS: readonly Action[] = [
    (c, rnd) =>
        c.edit((ch) =>
            addNote(
                ch,
                Math.floor(rnd() * 4),
                Math.round(rnd() * 40_000),
                Math.round(rnd() * 40_000),
            ),
        ),
    (c, rnd) =>
        c.edit((ch) =>
            addRices(
                ch,
                Math.floor(rnd() * 4),
                [1, 2, 3].map(() => Math.round(rnd() * 40_000)),
            ),
        ),
    (c, rnd) => c.edit((ch) => removeNotes(ch, someIds(ch, rnd, 3))),
    (c, rnd) =>
        c.edit(
            (ch) =>
                moveNotes(
                    ch,
                    someIds(ch, rnd, 4),
                    Math.floor(rnd() * 3) - 1,
                    Math.round((rnd() - 0.5) * 500),
                ),
            // Drags fold into one undo step
            { mergeKey: "drag", nowMs: Math.floor(rnd() * 3) * 100 },
        ),
    (c, rnd) => c.edit((ch) => mirrorNotes(ch, someIds(ch, rnd, 5))),
    (c, rnd) =>
        c.edit((ch) => {
            const target = pick(ch.notes, rnd);
            if (!target) return ch;
            const hitSound = Math.floor(rnd() * 16);
            return {
                ...ch,
                notes: ch.notes.map((n) =>
                    n.id === target.id ? { ...n, hitSound } : n,
                ),
            };
        }),
    (c, rnd) =>
        c.edit((ch) => ({
            ...ch,
            svPoints: [
                { time: Math.round(rnd() * 1000), multiplier: 0.5 + rnd() },
            ],
        })),
    // SVs and bookmarks item by item (listAdd / listRemove)
    (c, rnd) =>
        c.edit((ch) => ({
            ...ch,
            svPoints: [
                ...ch.svPoints,
                {
                    time: Math.round(rnd() * 40_000),
                    multiplier: Math.round((0.5 + rnd()) * 100) / 100,
                },
            ].sort((a, b) => a.time - b.time),
        })),
    (c, rnd) =>
        c.edit((ch) => {
            const target = pick(ch.svPoints, rnd);
            if (!target) return ch;
            return {
                ...ch,
                svPoints: ch.svPoints.filter((p) => p !== target),
            };
        }),
    // The same few SVs changed by everyone, often at once
    (c, rnd) =>
        c.edit((ch) => {
            const target = pick(ch.svPoints.slice(0, 3), rnd);
            if (!target) return ch;
            const multiplier = Math.round((0.5 + rnd()) * 100) / 100;
            return {
                ...ch,
                svPoints: ch.svPoints.map((p) =>
                    p === target ? { ...p, multiplier } : p,
                ),
            };
        }),
    (c, rnd) =>
        c.edit((ch) => ({
            ...ch,
            bookmarks: [
                ...(ch.bookmarks ?? []),
                Math.round(rnd() * 40_000),
            ].sort((a, b) => a - b),
        })),
    (c, rnd) =>
        c.edit((ch) => {
            const target = pick(ch.timingPoints, rnd);
            if (!target) return ch;
            const bpm = 100 + Math.floor(rnd() * 100);
            return {
                ...ch,
                timingPoints: ch.timingPoints.map((tp) =>
                    tp === target ? { ...tp, bpm } : tp,
                ),
            };
        }),
    (c, rnd) =>
        c.edit((ch) => ({
            ...ch,
            metadata: {
                ...ch.metadata,
                title: `Title ${Math.floor(rnd() * 100)}`,
            },
        })),
    (c, rnd) =>
        c.edit((ch) => {
            const start = Math.round(rnd() * 30_000);
            return {
                ...ch,
                sections: addSection(ch.sections ?? [], {
                    start,
                    end: start + 2000,
                }),
            };
        }),
    (c, rnd) =>
        c.edit((ch) => {
            const target = pick(ch.sections ?? [], rnd);
            if (!target) return ch;
            const sections = removeSection(ch.sections ?? [], target.id);
            if (sections.length > 0) return { ...ch, sections };
            const { sections: _removed, ...rest } = ch;
            return rest;
        }),
    (c) => c.undo(),
    (c) => c.redo(),
];

function expectConverged(clients: readonly TestClient[]) {
    const [first] = clients;
    for (const c of clients) {
        expect(c.client.state.pending).toHaveLength(0);
        expect(c.client.state.early.size).toBe(0);
        expect(sameData(c.confirmed, first.confirmed)).toBe(true);
        expect(sameData(c.view, c.confirmed)).toBe(true);
    }
    const notes = first.confirmed.notes;
    const ids = notes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(notes).toEqual([...notes].sort(compareNotesCanonical));
    const sectionIds = (first.confirmed.sections ?? []).map((s) => s.id);
    expect(new Set(sectionIds).size).toBe(sectionIds.length);
}

function runSession(seed: number, clientCount: number, steps: number) {
    const rnd = seededRandom(seed);
    const clock = new VirtualClock();
    const sequencer = new LoopbackSequencer(startChart(), {
        latencyMs: () => 5 + Math.floor(rnd() * 200),
        schedule: clock.schedule,
    });
    const clients: TestClient[] = [];
    for (let i = 0; i < clientCount; i++)
        clients.push(new TestClient(sequencer));

    for (let step = 0; step < steps; step++) {
        if (rnd() < 0.6) {
            const client = pick(clients, rnd)!;
            pick(ACTIONS, rnd)!(client, rnd);
        } else {
            clock.advance(Math.floor(rnd() * 120));
        }
        // Someone joins in the middle of the session
        if (step === Math.floor(steps / 2))
            clients.push(new TestClient(sequencer));
    }
    clock.flush();
    return { clients, sequencer };
}

describe("collab simulation", () => {
    for (const seed of [1, 2, 3, 42, 1337]) {
        it(`converges with random edits (seed ${seed})`, () => {
            const { clients, sequencer } = runSession(seed, 4, 400);
            expectConverged(clients);
            // The session really edited (not a run of no-ops)
            expect(sequencer.lastSeq).toBeGreaterThan(100);
            expect(
                sameData(clients[0].confirmed.notes, startChart().notes),
            ).toBe(false);
        });
    }

    it("never doubles SVs that everyone changes at once", () => {
        for (const seed of [1, 2, 3, 4, 5]) {
            const rnd = seededRandom(seed);
            const clock = new VirtualClock();
            const svPoints = [0, 1, 2].map((i) => ({
                time: i * 1000,
                multiplier: 1,
            }));
            const sequencer = new LoopbackSequencer(
                { ...startChart(), svPoints },
                {
                    latencyMs: () => 5 + Math.floor(rnd() * 200),
                    schedule: clock.schedule,
                },
            );
            const clients = [0, 1, 2].map(() => new TestClient(sequencer));
            for (let step = 0; step < 200; step++) {
                const index = Math.floor(rnd() * 3);
                const multiplier = Math.round(rnd() * 1000) / 100;
                pick(clients, rnd)!.edit((ch) => ({
                    ...ch,
                    svPoints: ch.svPoints.map((p, i) =>
                        i === index ? { ...p, multiplier } : p,
                    ),
                }));
                clock.advance(Math.floor(rnd() * 60));
            }
            clock.flush();
            expectConverged(clients);
            expect(clients[0].confirmed.svPoints.map((p) => p.time)).toEqual([
                0, 1000, 2000,
            ]);
        }
    });

    it("converges with a full room of 10 people", () => {
        const { clients, sequencer } = runSession(7, 9, 600);
        expect(clients).toHaveLength(10);
        expectConverged(clients);
        expect(sequencer.lastSeq).toBeGreaterThan(150);
    });
});
