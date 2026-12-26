import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { addNote, moveNote, moveNotesFrom, removeNote } from "../edit";
import type { Chart } from "../model";
import {
    applyLocalChange,
    applyLocalUndo,
    canUndo,
    createClientState,
    createCollabClient,
    localEdit,
    receive,
    rejectBatch,
    rejoinCollabClient,
    type CollabClient,
} from "./clientState";
import { sameData, type ChartOp } from "./chartOps";
import { CollabRoomFullError, LoopbackSequencer } from "./loopback";
import {
    MAX_COLLAB_PEERS,
    MAX_MESSAGE_BYTES,
    MAX_OPS_PER_BATCH,
    batchFits,
    jsonBytesUpperBound,
    type CollabWelcome,
} from "./protocol";
import { TestClient, VirtualClock } from "./testHarness";

function room(latencyMs = 50) {
    const clock = new VirtualClock();
    const sequencer = new LoopbackSequencer(demoChart, {
        latencyMs,
        schedule: clock.schedule,
    });
    return { clock, sequencer };
}

function note(chart: Chart, id: number) {
    return chart.notes.find((n) => n.id === id);
}

describe("client state", () => {
    it("reverts an edit to what is left when the one before is refused", () => {
        const { sequencer } = room();
        let client: CollabClient = new TestClient(sequencer).client;
        const title = client.state.view.metadata.title;
        const edit = (next: string, nowMs: number) => {
            const edited = applyLocalChange(
                client,
                (c) => ({ ...c, metadata: { ...c.metadata, title: next } }),
                new Set(),
                { skipUnchanged: true, nowMs },
            )!;
            client = edited.client;
            return edited.batch!.batchId;
        };
        const refused = edit("Refused", 0);
        edit("Kept", 5000);
        client = rejectBatch(client, refused);
        expect(client.state.view.metadata.title).toBe("Kept");
        client = applyLocalUndo(client, "undo", new Set())!.client;
        expect(client.state.view.metadata.title).toBe(title);
    });

    it("shows local edits at once and keeps them until confirmed", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        a.edit((c) => moveNote(c, 1, 2, 520));
        expect(note(a.view, 1)?.lane).toBe(2);
        expect(note(a.confirmed, 1)?.lane).toBe(0);
        expect(a.client.state.pending).toHaveLength(1);

        const viewBefore = a.view;
        clock.flush();
        expect(a.client.state.pending).toHaveLength(0);
        expect(note(a.confirmed, 1)?.lane).toBe(2);
        // Our own batch coming back does not replace the view object
        expect(a.view).toBe(viewBefore);
    });

    it("lets the batch sequenced last win on the same field", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        a.edit((c) => moveNote(c, 1, 1, 500));
        clock.advance(10);
        b.edit((c) => moveNote(c, 1, 2, 500));
        clock.flush();
        expect(note(a.view, 1)?.lane).toBe(2);
        expect(note(b.view, 1)?.lane).toBe(2);
    });

    it("lands a drag where its mapper dropped it, even after a remote move", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        // B starts dragging note 1 (lane 0, 500 ms) ...
        const origins = b.view.notes.filter((n) => n.id === 1);
        // ... while A moves it, and B sees that before dropping
        a.edit((c) => moveNote(c, 1, 2, 3000));
        clock.flush();
        expect(note(b.view, 1)).toMatchObject({ lane: 2, time: 3000 });
        // B drops it one lane right and 1000 ms later than where it grabbed it
        b.edit((c) => moveNotesFrom(c, origins, 1, 1000));
        clock.flush();
        for (const client of [a, b]) {
            expect(note(client.view, 1)).toMatchObject({ lane: 1, time: 1500 });
        }
    });

    it("keeps a remote move when a drag is dropped where it started", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        // B grabs note 1 (lane 0, 500 ms) ...
        const origins = b.view.notes.filter((n) => n.id === 1);
        // ... A moves it meanwhile ...
        a.edit((c) => moveNote(c, 1, 2, 3000));
        clock.flush();
        // ... and B lets go without moving it: A's move stays
        const result = b.edit((c) => moveNotesFrom(c, origins, 0, 0));
        expect(result).toBeNull();
        clock.flush();
        for (const client of [a, b]) {
            expect(note(client.view, 1)).toMatchObject({ lane: 2, time: 3000 });
        }
    });

    it("keeps changes to different fields of the same note", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        a.edit((c) => moveNote(c, 1, 3, 500));
        b.edit((c) => ({
            ...c,
            notes: c.notes.map((n) => (n.id === 1 ? { ...n, hitSound: 8 } : n)),
        }));
        clock.flush();
        for (const client of [a, b]) {
            expect(note(client.view, 1)?.lane).toBe(3);
            expect(note(client.view, 1)?.hitSound).toBe(8);
        }
    });

    it("drops an edit to a note deleted before it", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        a.edit((c) => removeNote(c, 1));
        clock.advance(10);
        b.edit((c) => moveNote(c, 1, 2, 500));
        clock.flush();
        expect(note(a.view, 1)).toBeUndefined();
        expect(note(b.view, 1)).toBeUndefined();
    });

    it("gives notes added at the same time different ids", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        a.edit((c) => addNote(c, 0, 3000, 3000));
        b.edit((c) => addNote(c, 1, 3000, 3000));
        clock.flush();
        expect(a.view.notes).toHaveLength(demoChart.notes.length + 2);
        const ids = a.view.notes.map((n) => n.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(sameData(a.view, b.view)).toBe(true);
    });

    it("selects the remapped ids of the notes a tool created", () => {
        const { sequencer } = room();
        // The host's first block starts right at max + 1 (the tool's id), so
        // use a second client whose blocks start elsewhere
        new TestClient(sequencer);
        const a = new TestClient(sequencer);
        const toolId = demoChart.notes.length + 1;
        a.edit((c) => addNote(c, 0, 3000, 3000), {
            nextSelection: new Set([toolId]),
        });
        const [selected] = [...a.selection];
        expect(selected).not.toBe(toolId);
        expect(note(a.view, selected)?.time).toBe(3000);
    });

    it("applies batches in sequence order even when they arrive out of order", () => {
        const welcome: CollabWelcome = {
            protocol: 1,
            clientId: 9,
            hostId: 1,
            snapshot: demoChart,
            backlog: [],
            idBlocks: [],
            mapFileName: "",
            audioOffsetMs: null,
            assets: [],
            peers: [],
            baseSeq: 0,
            hostSaveState: null,
            chat: [],
        };
        let state = createClientState(welcome);
        const lane = (l: number): ChartOp[] => [
            { kind: "noteUpdate", id: 1, set: { lane: l } },
        ];
        state = receive(state, {
            seq: 2,
            clientId: 1,
            uid: "u1",
            batchId: 2,
            ops: lane(3),
        }).state;
        expect(note(state.view, 1)?.lane).toBe(0);
        state = receive(state, {
            seq: 1,
            clientId: 2,
            uid: "u2",
            batchId: 1,
            ops: lane(1),
        }).state;
        expect(state.confirmedSeq).toBe(2);
        expect(note(state.view, 1)?.lane).toBe(3);
        // A duplicate is ignored
        const again = receive(state, {
            seq: 1,
            clientId: 2,
            uid: "u2",
            batchId: 1,
            ops: lane(1),
        });
        expect(again.state).toBe(state);
    });

    it("replays pending local edits over remote ones", () => {
        const welcome: CollabWelcome = {
            protocol: 1,
            clientId: 2,
            hostId: 1,
            snapshot: demoChart,
            backlog: [],
            idBlocks: [],
            mapFileName: "",
            audioOffsetMs: null,
            assets: [],
            peers: [],
            baseSeq: 0,
            hostSaveState: null,
            chat: [],
        };
        let state = createClientState(welcome);
        state = localEdit(state, [
            { kind: "noteUpdate", id: 1, set: { lane: 2 } },
        ]).state;
        state = receive(state, {
            seq: 1,
            clientId: 1,
            uid: "u1",
            batchId: 1,
            ops: [{ kind: "noteUpdate", id: 1, set: { lane: 3, hitSound: 2 } }],
        }).state;
        // Our pending lane wins locally until the server orders it
        expect(note(state.view, 1)?.lane).toBe(2);
        expect(note(state.view, 1)?.hitSound).toBe(2);
        expect(note(state.confirmed, 1)?.lane).toBe(3);
    });

    it("skips malformed remote ops instead of stalling", () => {
        // Ops that pass the sequencer's envelope check but lack their body
        const noBody = [
            { kind: "noteAdd" },
            { kind: "sectionPut" },
        ] as unknown as ChartOp[];
        const welcome: CollabWelcome = {
            protocol: 1,
            clientId: 9,
            hostId: 1,
            snapshot: demoChart,
            backlog: [
                { seq: 1, clientId: 2, uid: "u2", batchId: 1, ops: noBody },
                {
                    seq: 2,
                    clientId: 2,
                    uid: "u2",
                    batchId: 2,
                    ops: [{ kind: "noteUpdate", id: 1, set: { lane: 2 } }],
                },
            ],
            idBlocks: [],
            mapFileName: "",
            audioOffsetMs: null,
            assets: [],
            peers: [],
            baseSeq: 0,
            hostSaveState: null,
            chat: [],
        };
        // Joining over a backlog that holds them works
        let state = createClientState(welcome);
        expect(state.confirmedSeq).toBe(2);
        expect(note(state.view, 1)?.lane).toBe(2);

        // A live batch mixing them with a valid op still moves the sequence on
        const result = receive(state, {
            seq: 3,
            clientId: 2,
            uid: "u2",
            batchId: 3,
            ops: [...noBody, { kind: "noteUpdate", id: 1, set: { lane: 3 } }],
        });
        state = result.state;
        expect(state.confirmedSeq).toBe(3);
        expect(note(state.view, 1)?.lane).toBe(3);
        expect(result.undoChanges[0]).toMatchObject({
            kind: "remote",
            keys: ["note:1"],
        });

        // A rejoin over the same backlog does not throw either
        const old = createCollabClient({ ...welcome, backlog: [] });
        const rejoined = rejoinCollabClient(old, welcome);
        expect(rejoined).not.toBeNull();
        expect(rejoined?.client.state.confirmedSeq).toBe(2);
    });

    it("tells which batches fit in one message", () => {
        const remove = (id: number): ChartOp => ({ kind: "noteRemove", id });
        expect(batchFits([remove(1)])).toBe(true);
        const many = Array.from({ length: MAX_OPS_PER_BATCH + 1 }, (_, i) =>
            remove(i + 1),
        );
        expect(batchFits(many)).toBe(false);
        expect(batchFits(many.slice(1))).toBe(true);
        const big: ChartOp = {
            kind: "setMeta",
            key: "title",
            value: "x".repeat(MAX_MESSAGE_BYTES),
        };
        expect(batchFits([big])).toBe(false);
        // Just under the limit: the bound is passed, the exact count decides
        const near: ChartOp = {
            kind: "setMeta",
            key: "title",
            value: "x".repeat(MAX_MESSAGE_BYTES / 2),
        };
        expect(batchFits([near])).toBe(true);
    });

    it("bounds the JSON size of any value from above", () => {
        const samples: unknown[] = [
            [],
            { a: 1, b: [true, null, "x"], c: { d: -1.2345678901234567e-308 } },
            ["é漢😀\n\"\\", 0.1, -0, 1e21, Number.MAX_VALUE],
            [{ kind: "noteAdd", note: { id: 1, type: "rice", time: 0, lane: 0 } }],
            { skip: undefined, keep: "k" },
        ];
        for (const value of samples) {
            const exact = new TextEncoder().encode(JSON.stringify(value)).length;
            expect(jsonBytesUpperBound(value, Infinity)).toBeGreaterThanOrEqual(
                exact,
            );
        }
        // Stops early once past the budget
        expect(jsonBytesUpperBound(["x".repeat(100), "y"], 10)).toBeGreaterThan(10);
    });

    it("refuses an edit too large to send instead of keeping it pending", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        const viewBefore = a.view;
        const huge = "x".repeat(MAX_MESSAGE_BYTES);
        const result = a.edit((c) => ({
            ...c,
            metadata: { ...c.metadata, title: huge },
        }));
        expect(result?.tooLarge).toBe(true);
        expect(result?.batch).toBeNull();
        // Nothing applied, queued or recorded for Undo
        expect(a.view).toBe(viewBefore);
        expect(a.client.state.pending).toHaveLength(0);
        expect(canUndo(a.client)).toBe(false);
        clock.flush();
        expect(sameData(a.view, b.view)).toBe(true);

        // A normal edit right after still goes through
        a.edit((c) => moveNote(c, 1, 2, 520));
        clock.flush();
        expect(note(b.view, 1)?.lane).toBe(2);
    });

    it("lets a late joiner catch up from the backlog", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        a.edit((c) => moveNote(c, 1, 2, 520));
        a.edit((c) => addNote(c, 3, 4000, 4000));
        clock.flush();
        const late = new TestClient(sequencer);
        expect(sameData(late.view, a.view)).toBe(true);
    });

    it("rejects host-only changes from guests", () => {
        const { clock, sequencer } = room();
        const hostClient = new TestClient(sequencer);
        const guest = new TestClient(sequencer);
        guest.edit((c) => ({ ...c, keyCount: 7 }));
        clock.flush();
        expect(guest.view.keyCount).toBe(4);
        expect(hostClient.view.keyCount).toBe(4);
        hostClient.edit((c) => ({ ...c, keyCount: 7 }));
        clock.flush();
        expect(guest.view.keyCount).toBe(7);
    });

    it("holds at most MAX_COLLAB_PEERS clients", () => {
        const { sequencer } = room();
        for (let i = 0; i < MAX_COLLAB_PEERS; i++) new TestClient(sequencer);
        expect(() => new TestClient(sequencer)).toThrow(CollabRoomFullError);
    });
});

describe("collab undo", () => {
    it("undoes and redoes a local edit", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        a.edit((c) => moveNote(c, 1, 2, 520));
        a.undo();
        expect(note(a.view, 1)).toMatchObject({ lane: 0, time: 500 });
        a.redo();
        expect(note(a.view, 1)).toMatchObject({ lane: 2, time: 520 });
        clock.flush();
        expect(note(a.confirmed, 1)).toMatchObject({ lane: 2, time: 520 });
    });

    it("does not undo other mappers' edits", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        a.edit((c) => moveNote(c, 1, 2, 500));
        clock.flush();
        b.edit((c) => moveNote(c, 3, 0, 1100));
        clock.flush();
        a.undo();
        clock.flush();
        expect(note(a.view, 1)?.lane).toBe(0);
        expect(note(a.view, 3)).toMatchObject({ lane: 0, time: 1100 });
        expect(sameData(a.view, b.view)).toBe(true);
    });

    it("leaves a note alone when someone changed it after our edit", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        a.edit((c) => moveNote(c, 1, 2, 500));
        clock.flush();
        b.edit((c) => moveNote(c, 1, 3, 500));
        clock.flush();
        a.undo();
        clock.flush();
        expect(note(a.view, 1)?.lane).toBe(3);
        expect(note(b.view, 1)?.lane).toBe(3);
    });

    it("restores a deleted note with its id", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        const original = note(demoChart, 2);
        a.edit((c) => removeNote(c, 2));
        clock.flush();
        a.undo();
        clock.flush();
        expect(note(b.view, 2)).toEqual(original);
    });

    // `first` is sequenced before `second`, who had not seen it yet
    function crossing(
        first: (c: Chart) => Chart,
        second: (c: Chart) => Chart,
    ) {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        a.edit(first);
        clock.advance(10);
        b.edit(second);
        clock.flush();
        return { clock, a, b };
    }

    it("goes back to a remote edit that went in just before ours", () => {
        const { clock, a, b } = crossing(
            (c) => moveNote(c, 1, 3, 500),
            (c) => moveNote(c, 1, 2, 500),
        );
        expect(note(a.view, 1)?.lane).toBe(2);
        b.undo();
        clock.flush();
        for (const c of [a, b]) expect(note(c.view, 1)?.lane).toBe(3);
        b.redo();
        clock.flush();
        for (const c of [a, b]) expect(note(c.view, 1)?.lane).toBe(2);
    });

    it("keeps no step for an edit that ended up changing nothing", () => {
        const { b } = crossing(
            (c) => removeNote(c, 1),
            (c) => moveNote(c, 1, 2, 500),
        );
        expect(note(b.view, 1)).toBeUndefined();
        expect(canUndo(b.client)).toBe(false);
    });

    it("tells the batches of a merged step apart", () => {
        const { clock, sequencer } = room();
        const a = new TestClient(sequencer);
        const b = new TestClient(sequencer);
        const drag = { mergeKey: "drag", nowMs: 0 };
        b.edit((c) => moveNote(c, 1, 1, 500), drag);
        clock.flush();
        // A's move lands between the two halves of B's drag
        a.edit((c) => moveNote(c, 1, 3, 500));
        clock.advance(10);
        b.edit((c) => moveNote(c, 1, 2, 500), drag);
        clock.flush();
        expect(b.client.undo.undo).toHaveLength(1);
        b.undo();
        clock.flush();
        for (const c of [a, b]) expect(note(c.view, 1)?.lane).toBe(3);
    });
});
