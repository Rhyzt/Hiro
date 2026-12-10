import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { createCollabClient } from "./clientState";
import {
    decodeServerMessage,
    decodeWelcomeMessage,
    encodeMessage,
} from "./protocol";

// Shaped exactly like the welcome sequencer.rs writes
function rustWelcome(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
        type: "welcome",
        welcome: {
            protocol: 1,
            clientId: 2,
            hostId: 1,
            snapshot: demoChart,
            backlog: [
                {
                    seq: 1,
                    clientId: 1,
                    batchId: 1,
                    ops: [{ kind: "noteUpdate", id: 1, set: { lane: 3 } }],
                },
            ],
            idBlocks: [{ start: 2_097_161, size: 1_048_576 }],
            ...overrides,
        },
    });
}

describe("decodeWelcomeMessage", () => {
    it("reads the welcome the Rust sequencer sends", () => {
        const welcome = decodeWelcomeMessage(rustWelcome());
        expect(welcome).not.toBeNull();
        expect(welcome!.clientId).toBe(2);
        expect(welcome!.backlog).toHaveLength(1);
        // A client built from it already has the backlog applied
        const client = createCollabClient(welcome!);
        expect(client.state.confirmedSeq).toBe(1);
        expect(client.state.view.notes.find((n) => n.id === 1)?.lane).toBe(3);
    });

    it("rejects other protocol versions and malformed welcomes", () => {
        expect(decodeWelcomeMessage(rustWelcome({ protocol: 2 }))).toBeNull();
        expect(
            decodeWelcomeMessage(rustWelcome({ snapshot: { notes: [] } })),
        ).toBeNull();
        expect(
            decodeWelcomeMessage(
                rustWelcome({ backlog: [{ seq: 0, ops: [] }] }),
            ),
        ).toBeNull();
        expect(
            decodeWelcomeMessage(rustWelcome({ idBlocks: [{ start: 0 }] })),
        ).toBeNull();
        expect(
            decodeWelcomeMessage('{"type":"rejected","reason":"x"}'),
        ).toBeNull();
        expect(decodeWelcomeMessage("nope")).toBeNull();
    });
});

describe("decodeServerMessage", () => {
    it("reads peer and session messages", () => {
        expect(
            decodeServerMessage('{"type":"peerJoined","clientId":3}'),
        ).toEqual({
            type: "peerJoined",
            clientId: 3,
        });
        expect(decodeServerMessage('{"type":"peerLeft","clientId":3}')).toEqual(
            {
                type: "peerLeft",
                clientId: 3,
            },
        );
        expect(
            decodeServerMessage(
                '{"type":"sessionClosed","reason":"The host ended the session"}',
            ),
        ).toEqual({
            type: "sessionClosed",
            reason: "The host ended the session",
        });
        expect(decodeServerMessage('{"type":"sessionClosed"}')).toBeNull();
    });

    it("round-trips a batch through encodeMessage", () => {
        const text = encodeMessage({
            type: "batch",
            batch: {
                seq: 4,
                clientId: 2,
                batchId: 9,
                ops: [{ kind: "noteRemove", id: 5 }],
            },
        });
        expect(decodeServerMessage(text)).toEqual({
            type: "batch",
            batch: {
                seq: 4,
                clientId: 2,
                batchId: 9,
                ops: [{ kind: "noteRemove", id: 5 }],
            },
        });
    });
});
