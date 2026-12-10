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
            protocol: 2,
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
            mapFileName: "map.osu",
            audioOffsetMs: -15,
            assets: [
                {
                    id: 1,
                    path: "audio.mp3",
                    size: 1000,
                    hash: "a".repeat(64),
                    kind: "audio",
                },
            ],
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

    it("reads the session info and shared files", () => {
        const welcome = decodeWelcomeMessage(rustWelcome())!;
        expect(welcome.mapFileName).toBe("map.osu");
        expect(welcome.audioOffsetMs).toBe(-15);
        expect(welcome.assets).toEqual([
            {
                id: 1,
                path: "audio.mp3",
                size: 1000,
                hash: "a".repeat(64),
                kind: "audio",
            },
        ]);
        // No offset to share, and files the Rust guest would refuse dropped
        const other = decodeWelcomeMessage(
            rustWelcome({
                audioOffsetMs: null,
                assets: [
                    {
                        id: 2,
                        path: "../escape.mp3",
                        size: 1,
                        hash: "b".repeat(64),
                        kind: "audio",
                    },
                ],
            }),
        )!;
        expect(other.audioOffsetMs).toBeNull();
        expect(other.assets).toEqual([]);
    });

    it("rejects other protocol versions and malformed welcomes", () => {
        expect(decodeWelcomeMessage(rustWelcome({ protocol: 1 }))).toBeNull();
        expect(decodeWelcomeMessage(rustWelcome({ protocol: 3 }))).toBeNull();
        expect(decodeWelcomeMessage(rustWelcome({ assets: "x" }))).toBeNull();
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
        expect(
            decodeServerMessage(
                '{"type":"sessionClosed","reason":"lost","retry":true}',
            ),
        ).toEqual({ type: "sessionClosed", reason: "lost", retry: true });
    });

    it("reads the map file messages Rust writes", () => {
        const hash = "c".repeat(64);
        expect(
            decodeServerMessage(
                `{"type":"assetsChanged","entries":[{"id":3,"path":"bg.png","size":5,"hash":"${hash}","kind":"background"}]}`,
            ),
        ).toEqual({
            type: "assetsChanged",
            entries: [{ id: 3, path: "bg.png", size: 5, hash, kind: "background" }],
        });
        expect(
            decodeServerMessage(
                '{"type":"assetOffer","clientId":3,"offerId":1,"assetKind":"sample","fileName":"clap.wav","size":9}',
            ),
        ).toEqual({
            type: "assetOffer",
            clientId: 3,
            offerId: 1,
            kind: "sample",
            fileName: "clap.wav",
            size: 9,
        });
        expect(
            decodeServerMessage(
                '{"type":"assetOffer","clientId":3,"offerId":1,"assetKind":"audio","fileName":"a.mp3","size":9}',
            ),
        ).toBeNull();
        expect(
            decodeServerMessage(
                '{"type":"assetOffer","clientId":3,"offerId":1,"assetKind":"background","fileName":"a.png","size":9,"preview":"javascript:x"}',
            ),
        ).toBeNull();
        expect(
            decodeServerMessage(
                '{"type":"offerAnswered","offerId":1,"accepted":true,"fileName":"clap (2).wav"}',
            ),
        ).toEqual({
            type: "offerAnswered",
            offerId: 1,
            accepted: true,
            fileName: "clap (2).wav",
        });
        expect(
            decodeServerMessage('{"type":"offerAnswered","offerId":1}'),
        ).toBeNull();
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
