// Long and bumpy sessions: checkpoints of the sequencer log, guests that
// rejoin after their connection dropped, edits that are not Undo steps and
// the host's save state.

import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { moveNote } from "../edit";
import type { Chart } from "../model";
import { sameData } from "./chartOps";
import {
    CHECKPOINT_EVERY_BATCHES,
    CHECKPOINT_IDLE_BATCHES,
    checkpointDue,
} from "./clientState";
import { LoopbackSequencer } from "./loopback";
import type { ServerMessage } from "./protocol";
import { TestClient, VirtualClock } from "./testHarness";

const HOST = { uid: "host", name: "Host" };
const BO = { uid: "bo", name: "Bo" };

function note(chart: Chart, id: number) {
    return chart.notes.find((n) => n.id === id);
}

function room(latencyMs = 30) {
    const clock = new VirtualClock();
    const sequencer = new LoopbackSequencer(demoChart, {
        latencyMs,
        schedule: clock.schedule,
    });
    const host = new TestClient(sequencer, HOST);
    const bo = new TestClient(sequencer, BO);
    return { clock, sequencer, host, bo };
}

function retitle(title: string) {
    return (c: Chart): Chart => ({
        ...c,
        metadata: { ...c.metadata, title },
    });
}

describe("checkpoints", () => {
    it("are due after many batches, or on idle after some", () => {
        expect(checkpointDue(10, 0)).toBeNull();
        expect(checkpointDue(CHECKPOINT_IDLE_BATCHES, 0)).toBe("whenIdle");
        expect(checkpointDue(CHECKPOINT_EVERY_BATCHES + 7, 7)).toBe("now");
        expect(checkpointDue(5, 5)).toBeNull();
    });

    it("let a mapper join from the checkpoint and end up like the others", () => {
        const { clock, sequencer, host, bo } = room();
        for (let i = 0; i < 20; i++) {
            (i % 2 === 0 ? host : bo).edit(retitle(`Title ${i}`));
            host.edit((c) => moveNote(c, 1 + (i % 5), i % 4, 500 + i * 10));
            clock.advance(15);
        }
        clock.flush();
        const seq = host.client.state.confirmedSeq;
        host.connection.checkpoint!(seq, host.client.state.confirmed);
        expect(sequencer.backlogLength).toBe(0);
        // More edits after the checkpoint
        bo.edit(retitle("After"));
        clock.flush();
        const ana = new TestClient(sequencer, { uid: "ana", name: "Ana" });
        expect(ana.connection.welcome.baseSeq).toBe(seq);
        expect(ana.connection.welcome.backlog).toHaveLength(1);
        clock.flush();
        for (const client of [bo, ana]) {
            expect(sameData(client.confirmed, host.confirmed)).toBe(true);
            expect(client.client.state.confirmedSeq).toBe(seq + 1);
        }
        expect(ana.view.metadata.title).toBe("After");
    });

    it("are refused out of range", () => {
        const { clock, sequencer, host } = room();
        host.edit(retitle("A"));
        clock.flush();
        expect(sequencer.checkpoint(5, host.confirmed)).toBe(false);
        expect(sequencer.checkpoint(1, host.confirmed)).toBe(true);
        expect(sequencer.checkpoint(1, host.confirmed)).toBe(false);
    });
});

describe("rejoining after the connection dropped", () => {
    it("keeps Undo and sends again only the edits the host missed", () => {
        const { clock, sequencer, host, bo } = room();
        // Bo's first move reaches the sequencer, but its confirmation does
        // not reach Bo before the connection drops
        bo.edit((c) => moveNote(c, 1, 3, 500));
        clock.advance(40);
        // The second one never leaves Bo
        bo.edit((c) => moveNote(c, 2, 3, 750));
        // Meanwhile the host edits something else
        host.edit(retitle("Host title"));
        const kept = bo.rejoin(sequencer, BO);
        expect(kept).not.toBeNull();
        expect(kept!.resend).toHaveLength(1);
        // Bo still sees both moves at once
        expect(note(bo.view, 1)?.lane).toBe(3);
        expect(note(bo.view, 2)?.lane).toBe(3);
        clock.flush();
        for (const client of [host, bo]) {
            expect(note(client.confirmed, 1)?.lane).toBe(3);
            expect(note(client.confirmed, 2)?.lane).toBe(3);
            expect(client.confirmed.metadata.title).toBe("Host title");
        }
        expect(sameData(bo.view, host.confirmed)).toBe(true);
        // Undo history survived the rejoin
        bo.undo();
        clock.flush();
        expect(note(host.confirmed, 2)?.lane).toBe(note(demoChart, 2)?.lane);
        bo.undo();
        clock.flush();
        expect(note(host.confirmed, 1)?.lane).toBe(note(demoChart, 1)?.lane);
    });

    it("undoes a resent edit back to what the host did meanwhile", () => {
        const { clock, sequencer, host, bo } = room();
        // Sequenced before the drop, but Bo never saw it confirmed
        bo.edit((c) => moveNote(c, 1, 3, 500));
        clock.advance(40);
        host.edit((c) => moveNote(c, 1, 1, 500));
        host.edit((c) => moveNote(c, 2, 0, 750));
        clock.advance(40);
        // Never left Bo; the host moved the same note first
        bo.edit((c) => moveNote(c, 2, 3, 750));
        const kept = bo.rejoin(sequencer, BO);
        expect(kept!.resend).toHaveLength(1);
        clock.flush();
        expect(note(host.view, 2)?.lane).toBe(3);
        bo.undo();
        clock.flush();
        expect(note(host.view, 2)?.lane).toBe(0);
        // The host changed note 1 after Bo's move: that one stays
        bo.undo();
        clock.flush();
        expect(note(host.view, 1)?.lane).toBe(1);
        expect(sameData(bo.view, host.view)).toBe(true);
    });

    it("starts over when a checkpoint passed what the guest had confirmed", () => {
        const { clock, sequencer, host, bo } = room();
        bo.edit(retitle("Lost"));
        // Bo drops before its edit leaves; the host goes on and checkpoints
        bo.connection.close();
        host.edit(retitle("Host"));
        clock.flush();
        host.connection.checkpoint!(
            host.client.state.confirmedSeq,
            host.client.state.confirmed,
        );
        expect(bo.rejoin(sequencer, BO)).toBeNull();
        clock.flush();
        expect(bo.view.metadata.title).toBe("Host");
        expect(bo.client.undo.undo).toHaveLength(0);
    });
});

describe("edits that are not Undo steps", () => {
    it("stay when older steps are undone", () => {
        const { clock, host } = room();
        host.edit(retitle("By hand"));
        // The map file itself changed (e.g. a difficulty added on disk)
        host.edit(retitle("From disk"), { skipUndo: true });
        expect(host.client.undo.undo).toHaveLength(1);
        host.undo();
        clock.flush();
        expect(host.confirmed.metadata.title).toBe("From disk");
    });
});

describe("the host's save state", () => {
    it("reaches the guests and later welcomes, from the host only", () => {
        const clock = new VirtualClock();
        const sequencer = new LoopbackSequencer(demoChart, {
            latencyMs: 10,
            schedule: clock.schedule,
        });
        const guestInbox: ServerMessage[] = [];
        const host = sequencer.connect(() => {}, HOST);
        const guest = sequencer.connect((m) => guestInbox.push(m), BO);
        expect(guest.welcome.hostSaveState).toBeNull();
        // A guest cannot pretend to be the host
        guest.send({ type: "hostSaveState", dirty: false, savedAt: 1 });
        clock.flush();
        expect(guestInbox.some((m) => m.type === "hostSaveState")).toBe(false);
        host.send({ type: "hostSaveState", dirty: true, savedAt: 1234 });
        clock.flush();
        expect(guestInbox).toContainEqual({
            type: "hostSaveState",
            dirty: true,
            savedAt: 1234,
        });
        const late = sequencer.connect(() => {}, { uid: "ana", name: "Ana" });
        expect(late.welcome.hostSaveState).toEqual({ dirty: true, savedAt: 1234 });
        // Only the host's connection takes checkpoints
        expect(host.checkpoint).toBeDefined();
        expect(guest.checkpoint).toBeUndefined();
    });
});
