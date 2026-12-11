import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { moveNote } from "../edit";
import type { Chart } from "../model";
import { addSection, updateSection, type ChartSection } from "../sections";
import { applyOpsWithReport, diffChart, type ChartOp } from "./chartOps";
import { LoopbackSequencer } from "./loopback";
import {
    canEditSection,
    lockForeignSections,
    sectionBlocks,
    withForeignSectionsLocked,
} from "./sectionAccess";
import { TestClient, VirtualClock } from "./testHarness";

const ANA = { uid: "ana", isHost: false };
const BO = { uid: "bo", isHost: false };
const HOST = { uid: "host", isHost: true };

// Notes 1-3 (500, 750, 1000 ms) fall in [400, 1100]
function verse(extra: Partial<ChartSection> = {}): ChartSection {
    return {
        id: "verse",
        name: "Verse",
        start: 400,
        end: 1100,
        locked: false,
        color: "#fff",
        assignees: [{ uid: "ana", name: "Ana" }],
        ...extra,
    };
}

function withSections(sections: ChartSection[]): Chart {
    return { ...demoChart, sections };
}

function note(chart: Chart, id: number) {
    return chart.notes.find((n) => n.id === id);
}

describe("section rules", () => {
    it("lets only the assignees into a restricted section", () => {
        expect(sectionBlocks(verse(), ANA)).toBe(false);
        expect(sectionBlocks(verse(), BO)).toBe(true);
        // The host too must be on the list
        expect(sectionBlocks(verse(), HOST)).toBe(true);
        const withHost = verse({
            assignees: [
                { uid: "ana", name: "Ana" },
                { uid: "host", name: "Host" },
            ],
        });
        expect(sectionBlocks(withHost, HOST)).toBe(false);
        // A lock stops everyone, the host too
        expect(sectionBlocks(verse({ locked: true }), HOST)).toBe(true);
        // Without assignees a section works like in solo
        expect(sectionBlocks(verse({ assignees: undefined }), BO)).toBe(false);
        expect(sectionBlocks(verse({ assignees: [] }), HOST)).toBe(false);
        // Only the host changes assigned sections
        expect(canEditSection(verse(), verse({ name: "x" }), ANA)).toBe(false);
        expect(canEditSection(undefined, verse(), BO)).toBe(false);
        expect(canEditSection(verse(), undefined, HOST)).toBe(true);
        expect(canEditSection(undefined, verse({ assignees: [] }), BO)).toBe(true);
    });

    it("shows other mappers' sections as locked to the tools", () => {
        const sections = [verse()];
        expect(lockForeignSections(sections, ANA)).toBe(sections);
        expect(lockForeignSections(sections, BO)[0].locked).toBe(true);

        const chart = withSections(sections);
        // Bo's move into Ana's section is refused as a whole, like a lock
        const move = withForeignSectionsLocked(
            (c) => moveNote(c, 4, 3, 900, c.sections),
            BO,
        );
        expect(move(chart)).toBe(chart);
        // Outside of it the edit goes through and the real section is kept
        const outside = withForeignSectionsLocked(
            (c) => moveNote(c, 8, 2, 2600, c.sections),
            BO,
        )(chart);
        expect(note(outside, 8)?.lane).toBe(2);
        expect(outside.sections?.[0]).toBe(sections[0]);
        // A host edit of the section keeps its own lock value
        const renamed = withForeignSectionsLocked(
            (c) => ({
                ...c,
                sections: updateSection(c.sections ?? [], "verse", {
                    name: "Chorus",
                }),
            }),
            BO,
        )(chart);
        expect(renamed.sections?.[0]).toMatchObject({
            name: "Chorus",
            locked: false,
        });
    });
});

describe("applyOps with a sender", () => {
    const chart = withSections([verse()]);
    const moveOne: ChartOp[] = [
        { kind: "noteUpdate", id: 1, set: { lane: 3 } },
    ];

    it("skips note ops in sections the sender may not edit", () => {
        const fromBo = applyOpsWithReport(chart, moveOne, {
            fromHost: false,
            uid: "bo",
        });
        expect(fromBo.chart).toBe(chart);
        expect(fromBo.refused).toBe(1);
        // The host is not on the list either
        const fromHost = applyOpsWithReport(chart, moveOne, {
            fromHost: true,
            uid: "host",
        });
        expect(fromHost.chart).toBe(chart);
        expect(fromHost.refused).toBe(1);
        for (const ctx of [
            { fromHost: false, uid: "ana" },
            // Without a uid nothing is checked (solo tools, Undo helpers)
            { fromHost: false },
        ]) {
            const out = applyOpsWithReport(chart, moveOne, ctx);
            expect(note(out.chart, 1)?.lane).toBe(3);
            expect(out.refused).toBe(0);
        }
        // Moving a note into the section is refused too
        const into = applyOpsWithReport(
            chart,
            [{ kind: "noteUpdate", id: 4, set: { time: 900 } }],
            { fromHost: false, uid: "bo" },
        );
        expect(note(into.chart, 4)?.time).toBe(1250);
        // Adding and removing inside it as well
        const add = applyOpsWithReport(
            chart,
            [
                {
                    kind: "noteAdd",
                    note: { id: 99, type: "rice", lane: 3, time: 800 },
                },
                { kind: "noteRemove", id: 2 },
            ],
            { fromHost: false, uid: "bo" },
        );
        expect(add.refused).toBe(2);
        expect(add.chart).toBe(chart);
    });

    it("lets only the host change assigned sections", () => {
        const rename: ChartOp[] = [
            { kind: "sectionPut", section: verse({ name: "Mine" }) },
        ];
        expect(
            applyOpsWithReport(chart, rename, { fromHost: false, uid: "ana" })
                .refused,
        ).toBe(1);
        const removed = applyOpsWithReport(
            chart,
            [{ kind: "sectionRemove", id: "verse" }],
            { fromHost: true, uid: "host" },
        );
        expect(removed.chart.sections).toBeUndefined();
        // A guest still adds its own sections
        const own = addSection([], { start: 3000, end: 4000 });
        const added = applyOpsWithReport(
            chart,
            [{ kind: "sectionPut", section: own[0] }],
            { fromHost: false, uid: "bo" },
        );
        expect(added.chart.sections).toHaveLength(2);
    });

    it("checks the sections as they are at that point of the batch", () => {
        // Unlock first, then move: allowed in the same batch
        const locked = withSections([verse({ locked: true, assignees: undefined })]);
        const ops = diffChart(
            locked,
            moveNote(
                {
                    ...locked,
                    sections: [verse({ assignees: undefined })],
                },
                1,
                3,
                500,
            ),
        );
        const out = applyOpsWithReport(locked, ops, { fromHost: false, uid: "bo" });
        expect(out.refused).toBe(0);
        expect(note(out.chart, 1)?.lane).toBe(3);
    });
});

describe("assigned sections in a session", () => {
    function room(sections: ChartSection[] = [verse()]) {
        const clock = new VirtualClock();
        const sequencer = new LoopbackSequencer(withSections(sections), {
            latencyMs: 30,
            schedule: clock.schedule,
        });
        const host = new TestClient(sequencer, { uid: "host", name: "Host" });
        const ana = new TestClient(sequencer, { uid: "ana", name: "Ana" });
        const bo = new TestClient(sequencer, { uid: "bo", name: "Bo" });
        return { clock, host, ana, bo };
    }

    it("refuses other mappers' edits on every client", () => {
        const { clock, host, ana, bo } = room();
        const refused = bo.edit((c) => moveNote(c, 1, 3, 500));
        expect(refused?.refused).toBe(1);
        expect(refused?.batch).toBeNull();
        ana.edit((c) => moveNote(c, 2, 3, 750));
        clock.flush();
        for (const client of [host, ana, bo]) {
            expect(note(client.view, 1)?.lane).toBe(0);
            expect(note(client.view, 2)?.lane).toBe(3);
        }
    });

    it("refuses a modified client's ops on every client", () => {
        const { clock, host, ana, bo } = room();
        // Sent straight to the sequencer, skipping Bo's own checks
        bo.connection.send({
            type: "submit",
            batchId: 99,
            ops: [{ kind: "noteUpdate", id: 1, set: { lane: 3 } }],
        });
        clock.flush();
        for (const client of [host, ana, bo]) {
            expect(note(client.confirmed, 1)?.lane).toBe(0);
        }
    });

    it("drops a pending edit once the host assigns the section away", () => {
        const { clock, host, ana, bo } = room([verse({ assignees: undefined })]);
        // The host gives the section to Ana while Bo, who has not heard of
        // it yet, moves a note inside it
        host.edit((c) => ({
            ...c,
            sections: updateSection(c.sections ?? [], "verse", {
                assignees: [{ uid: "ana", name: "Ana" }],
            }),
        }));
        bo.edit((c) => moveNote(c, 3, 3, 1000));
        expect(note(bo.view, 3)?.lane).toBe(3);
        clock.flush();
        for (const client of [host, ana, bo]) {
            expect(note(client.view, 3)?.lane).toBe(2);
        }
    });
});
