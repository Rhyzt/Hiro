// Roles, chat and pings: what the loopback sequencer does (the same as
// sequencer.rs) and how clients read it.

import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { moveNote } from "../edit";
import type { Chart } from "../model";
import { sameData } from "./chartOps";
import { LoopbackSequencer } from "./loopback";
import { PING_DURATION_MS, PingStore, pingProgress } from "./pings";
import {
    CHAT_RATE,
    cleanChatText,
    decodeClientMessage,
    decodeServerMessage,
    MAX_CHAT_CHARS,
    MAX_CHAT_HISTORY,
    PING_RATE,
    type ServerMessage,
} from "./protocol";
import { takeRateSlot } from "./rateLimit";
import { TestClient, VirtualClock } from "./testHarness";

function note(chart: Chart, id: number) {
    return chart.notes.find((n) => n.id === id);
}

function room() {
    const clock = new VirtualClock();
    let now = 1_000_000;
    const sequencer = new LoopbackSequencer(demoChart, {
        latencyMs: 20,
        schedule: clock.schedule,
        now: () => now,
    });
    const hostInbox: ServerMessage[] = [];
    const host = new TestClient(sequencer, { uid: "host", name: "Host" });
    const bo = new TestClient(sequencer, { uid: "bo", name: "Bo" });
    // A raw listener, to see what everyone receives
    const watcher = sequencer.connect((m) => hostInbox.push(m), {
        uid: "watch",
        name: "Watch",
    });
    return {
        clock,
        sequencer,
        host,
        bo,
        watcher,
        inbox: hostInbox,
        advanceClock: (ms: number) => {
            now += ms;
        },
    };
}

describe("viewers", () => {
    it("see everything but their edits are refused and dropped", () => {
        const { clock, host, bo, inbox } = room();
        host.connection.send({ type: "setRole", clientId: 2, role: "viewer" });
        clock.flush();
        expect(inbox).toContainEqual(
            expect.objectContaining({ type: "peerUpdated", clientId: 2, role: "viewer" }),
        );
        // Bo edits anyway (a race with the role change): it shows at once,
        // then goes away when the sequencer refuses it
        bo.edit((c) => moveNote(c, 1, 3, 500));
        expect(note(bo.view, 1)?.lane).toBe(3);
        host.edit((c) => moveNote(c, 2, 3, 750));
        clock.flush();
        expect(bo.client.state.pending).toHaveLength(0);
        for (const client of [host, bo]) {
            expect(note(client.confirmed, 1)?.lane).toBe(note(demoChart, 1)?.lane);
            expect(note(client.confirmed, 2)?.lane).toBe(3);
        }
        expect(sameData(bo.view, host.confirmed)).toBe(true);
        // The refused edit leaves no Undo step behind
        expect(bo.client.undo.undo).toHaveLength(0);
    });

    it("keep their Undo history when an Undo of theirs is refused", () => {
        const { clock, host, bo } = room();
        // Bo moves a note while still an editor
        bo.edit((c) => moveNote(c, 1, 3, 500));
        clock.flush();
        expect(bo.client.undo.undo).toHaveLength(1);
        // Becomes a viewer, and presses Undo before learning it
        host.connection.send({ type: "setRole", clientId: 2, role: "viewer" });
        bo.undo();
        expect(note(bo.view, 1)?.lane).toBe(note(demoChart, 1)?.lane);
        clock.flush();
        // Refused: the move stays, and so does the step that undoes it
        expect(note(bo.view, 1)?.lane).toBe(3);
        expect(bo.client.undo.undo).toHaveLength(1);
        expect(bo.client.undo.redo).toHaveLength(0);
    });

    it("are set by the host only", () => {
        const { clock, bo, inbox } = room();
        bo.connection.send({ type: "setRole", clientId: 1, role: "viewer" });
        bo.connection.send({ type: "setRole", clientId: 2, role: "viewer" });
        clock.flush();
        expect(inbox.some((m) => m.type === "peerUpdated")).toBe(false);
    });
});

describe("chat", () => {
    it("is stamped, reaches everyone and is kept for later joins", () => {
        const { clock, sequencer, bo, inbox } = room();
        bo.connection.send({ type: "chat", text: "hi 01:02:345 (1,2) -" });
        clock.flush();
        const chat = inbox.find((m) => m.type === "chat");
        expect(chat).toEqual({
            type: "chat",
            entry: {
                id: 1,
                clientId: 2,
                uid: "bo",
                name: "Bo",
                text: "hi 01:02:345 (1,2) -",
                at: 1_000_000,
            },
        });
        const late = sequencer.connect(() => {}, { uid: "ana", name: "Ana" });
        expect(late.welcome.chat.map((e) => e.text)).toEqual([
            "hi 01:02:345 (1,2) -",
        ]);
    });

    it("is rate limited per mapper and keeps only the latest messages", () => {
        const { clock, sequencer, bo, inbox, advanceClock } = room();
        for (let i = 0; i < CHAT_RATE.max + 2; i++) {
            bo.connection.send({ type: "chat", text: `m${i}` });
        }
        clock.flush();
        expect(inbox.filter((m) => m.type === "chat")).toHaveLength(CHAT_RATE.max);
        for (let i = 0; i < MAX_CHAT_HISTORY; i++) {
            advanceClock(CHAT_RATE.windowMs);
            bo.connection.send({ type: "chat", text: `x${i}` });
            clock.flush();
        }
        const late = sequencer.connect(() => {}, { uid: "ana", name: "Ana" });
        expect(late.welcome.chat).toHaveLength(MAX_CHAT_HISTORY);
        expect(late.welcome.chat[MAX_CHAT_HISTORY - 1]?.text).toBe(
            `x${MAX_CHAT_HISTORY - 1}`,
        );
    });

    it("is trimmed text of limited lines and length", () => {
        expect(cleanChatText("  a\tb\r\nc\n\nd \n")).toBe("a b\nc\n\nd");
        expect(cleanChatText("1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12")).toBe(
            "1\n2\n3\n4\n5\n6\n7\n8\n9\n10 11 12",
        );
        expect(cleanChatText("\n \t")).toBe("");
        expect(Array.from(cleanChatText("😀".repeat(600)))).toHaveLength(
            MAX_CHAT_CHARS,
        );
        expect(decodeClientMessage('{"type":"chat","text":"   "}')).toBeNull();
    });
});

describe("pings", () => {
    it("reach everyone, the sender too, at a limited rate", () => {
        const { clock, host, inbox } = room();
        for (let i = 0; i < PING_RATE.max + 1; i++) {
            host.connection.send({ type: "ping", time: 1000 + i, x: 1.5 });
        }
        clock.flush();
        const pings = inbox.filter((m) => m.type === "ping");
        expect(pings).toHaveLength(PING_RATE.max);
        expect(pings[0]).toEqual({
            type: "ping",
            clientId: 1,
            time: 1000,
            x: 1.5,
            at: 1_000_000,
        });
    });

    it("show for a while, one per mapper", () => {
        const store = new PingStore();
        let changes = 0;
        store.subscribe(() => changes++);
        const sender = { color: "#f00", label: "Ana" };
        store.add({ clientId: 2, time: 100, at: 0 }, sender, 0);
        store.add({ clientId: 2, time: 200, at: 0 }, sender, 10);
        store.add({ clientId: 3, time: 300, x: 1, at: 0 }, sender, 20);
        expect(store.active(30).map((p) => p.time)).toEqual([200, 300]);
        expect(pingProgress(store.active(30)[0], 10 + PING_DURATION_MS / 2)).toBe(0.5);
        expect(store.active(20 + PING_DURATION_MS)).toEqual([]);
        expect(changes).toBe(3);
    });
});

describe("rate limits", () => {
    it("allow `max` per sliding window", () => {
        const times: number[] = [];
        const rate = { max: 2, windowMs: 100 };
        expect(takeRateSlot(times, 0, rate)).toBe(true);
        expect(takeRateSlot(times, 10, rate)).toBe(true);
        expect(takeRateSlot(times, 20, rate)).toBe(false);
        expect(takeRateSlot(times, 100, rate)).toBe(true);
    });
});

describe("decoding", () => {
    it("reads what sequencer.rs sends", () => {
        expect(decodeServerMessage('{"type":"batchRejected","batchId":7}')).toEqual({
            type: "batchRejected",
            batchId: 7,
        });
        expect(
            decodeServerMessage(
                '{"type":"chat","entry":{"id":1,"clientId":2,"uid":"a","name":"a name","text":"hi","at":1000}}',
            ),
        ).toEqual({
            type: "chat",
            entry: { id: 1, clientId: 2, uid: "a", name: "a name", text: "hi", at: 1000 },
        });
        expect(
            decodeServerMessage(
                '{"type":"ping","clientId":1,"time":1234.5,"x":1.5,"at":50}',
            ),
        ).toEqual({ type: "ping", clientId: 1, time: 1234.5, x: 1.5, at: 50 });
        expect(
            decodeServerMessage(
                '{"type":"joinRequest","requestId":3,"uid":"u","name":"Ana","color":"#AABBCC"}',
            ),
        ).toEqual({
            type: "joinRequest",
            requestId: 3,
            uid: "u",
            name: "Ana",
            color: "#aabbcc",
        });
        expect(decodeServerMessage('{"type":"joinRequestClosed","requestId":3}')).toEqual(
            { type: "joinRequestClosed", requestId: 3 },
        );
        for (const bad of [
            '{"type":"batchRejected"}',
            '{"type":"chat","entry":{"id":1,"clientId":2,"uid":"a","text":"  ","at":1}}',
            '{"type":"ping","clientId":1,"time":1,"x":70,"at":1}',
            '{"type":"joinRequest","uid":"u","name":"Ana"}',
        ]) {
            expect(decodeServerMessage(bad), bad).toBeNull();
        }
        expect(
            decodeClientMessage('{"type":"setRole","clientId":2,"role":"admin"}'),
        ).toBeNull();
        expect(decodeClientMessage('{"type":"ping","time":5}')).toEqual({
            type: "ping",
            time: 5,
        });
    });
});
