import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import { createCollabClient } from "./clientState";
import { LoopbackSequencer } from "./loopback";
import { VirtualClock } from "./testHarness";
import {
    cleanProfileColor,
    cleanProfileName,
    COLLAB_PROTOCOL_VERSION,
    decodeClientMessage,
    decodeServerMessage,
    decodeWelcomeMessage,
    encodeMessage,
    MAX_AVATAR_BYTES,
    MAX_PRESENCE_SELECTION,
    MAX_PROFILE_NAME_CHARS,
    sanitizeProfile,
    type ServerMessage,
} from "./protocol";

// Shaped exactly like the welcome sequencer.rs writes
function rustWelcome(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
        type: "welcome",
        welcome: {
            protocol: COLLAB_PROTOCOL_VERSION,
            clientId: 2,
            hostId: 1,
            baseSeq: 0,
            snapshot: demoChart,
            backlog: [
                {
                    seq: 1,
                    clientId: 1,
                    uid: "host-uid",
                    batchId: 1,
                    ops: [{ kind: "noteUpdate", id: 1, set: { lane: 3 } }],
                },
            ],
            peers: [
                { clientId: 1, uid: "host-uid", name: "Host" },
                {
                    clientId: 2,
                    uid: "guest-uid",
                    name: "Guest",
                    avatar: "data:image/jpeg;base64,AAAA",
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
            hostSaveState: null,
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
        // Its own uid comes from the peer list
        expect(client.state.uid).toBe("guest-uid");
        expect(welcome!.peers.map((p) => p.name)).toEqual(["Host", "Guest"]);
        expect(welcome!.peers[1].avatar).toBe("data:image/jpeg;base64,AAAA");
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
        expect(welcome.hostSaveState).toBeNull();
    });

    it("starts from a checkpoint and reads the host's save state", () => {
        // The snapshot is the chart after batch 4; batch 5 follows it
        const welcome = decodeWelcomeMessage(
            rustWelcome({
                baseSeq: 4,
                backlog: [
                    {
                        seq: 5,
                        clientId: 1,
                        uid: "host-uid",
                        batchId: 9,
                        ops: [{ kind: "noteUpdate", id: 1, set: { lane: 2 } }],
                    },
                ],
                hostSaveState: { dirty: true, savedAt: 1_700_000_000_000 },
            }),
        )!;
        expect(welcome.baseSeq).toBe(4);
        expect(welcome.hostSaveState).toEqual({
            dirty: true,
            savedAt: 1_700_000_000_000,
        });
        const client = createCollabClient(welcome);
        expect(client.state.confirmedSeq).toBe(5);
        expect(client.state.view.notes.find((n) => n.id === 1)?.lane).toBe(2);
        for (const bad of [
            { baseSeq: -1 },
            { baseSeq: undefined },
            { hostSaveState: { dirty: "yes", savedAt: null } },
            { hostSaveState: { dirty: false, savedAt: -5 } },
        ]) {
            expect(decodeWelcomeMessage(rustWelcome(bad)), JSON.stringify(bad)).toBeNull();
        }
    });

    it("rejects other protocol versions and malformed welcomes", () => {
        expect(
            decodeWelcomeMessage(
                rustWelcome({ protocol: COLLAB_PROTOCOL_VERSION - 1 }),
            ),
        ).toBeNull();
        expect(
            decodeWelcomeMessage(
                rustWelcome({ protocol: COLLAB_PROTOCOL_VERSION + 1 }),
            ),
        ).toBeNull();
        expect(decodeWelcomeMessage(rustWelcome({ assets: "x" }))).toBeNull();
        expect(decodeWelcomeMessage(rustWelcome({ peers: undefined }))).toBeNull();
        expect(
            decodeWelcomeMessage(rustWelcome({ peers: [{ clientId: 1 }] })),
        ).toBeNull();
        expect(
            decodeWelcomeMessage(
                rustWelcome({
                    backlog: [{ seq: 1, clientId: 1, batchId: 1, ops: [] }],
                }),
            ),
        ).toBeNull();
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
            decodeServerMessage(
                '{"type":"peerJoined","clientId":3,"uid":"abc","name":"Andre"}',
            ),
        ).toEqual({
            type: "peerJoined",
            clientId: 3,
            uid: "abc",
            name: "Andre",
            role: "editor",
        });
        // A bad avatar is dropped, the peer is kept; a viewer stays one
        expect(
            decodeServerMessage(
                '{"type":"peerJoined","clientId":3,"uid":"abc","name":"","avatar":"javascript:x","role":"viewer"}',
            ),
        ).toEqual({
            type: "peerJoined",
            clientId: 3,
            uid: "abc",
            name: "Mapper",
            role: "viewer",
        });
        expect(
            decodeServerMessage('{"type":"peerJoined","clientId":3}'),
        ).toBeNull();
        expect(decodeServerMessage('{"type":"peerLeft","clientId":3}')).toEqual(
            {
                type: "peerLeft",
                clientId: 3,
            },
        );
        expect(
            decodeServerMessage('{"type":"peerLeft","clientId":3,"replaced":true}'),
        ).toEqual({ type: "peerLeft", clientId: 3, replaced: true });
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
                uid: "u2",
                batchId: 9,
                ops: [{ kind: "noteRemove", id: 5 }],
            },
        });
        expect(decodeServerMessage(text)).toEqual({
            type: "batch",
            batch: {
                seq: 4,
                clientId: 2,
                uid: "u2",
                batchId: 9,
                ops: [{ kind: "noteRemove", id: 5 }],
            },
        });
    });

    it("reads the presence Rust relays", () => {
        expect(
            decodeServerMessage(
                '{"type":"presence","clientId":1,"cursor":{"time":1500.5,"x":2.25}}',
            ),
        ).toEqual({
            type: "presence",
            clientId: 1,
            cursor: { time: 1500.5, x: 2.25 },
        });
        expect(
            decodeServerMessage(
                '{"type":"presence","clientId":1,"cursor":null,"selection":[3,4]}',
            ),
        ).toEqual({
            type: "presence",
            clientId: 1,
            cursor: null,
            selection: [3, 4],
        });
        const tooMany = Array.from(
            { length: MAX_PRESENCE_SELECTION + 1 },
            (_, i) => i + 1,
        );
        for (const bad of [
            '{"type":"presence","clientId":1}',
            '{"type":"presence","clientId":1,"cursor":{"time":1,"x":64.5}}',
            '{"type":"presence","clientId":1,"cursor":{"time":1,"lane":2}}',
            '{"type":"presence","clientId":1,"selection":[0]}',
            '{"type":"presence","clientId":1,"afk":1}',
            JSON.stringify({ type: "presence", clientId: 1, selection: tooMany }),
        ]) {
            expect(decodeServerMessage(bad), bad).toBeNull();
        }
        expect(
            decodeClientMessage('{"type":"presence","cursor":{"time":5,"x":-1.5}}'),
        ).toEqual({ type: "presence", cursor: { time: 5, x: -1.5 } });
        expect(
            decodeServerMessage('{"type":"presence","clientId":1,"afk":true}'),
        ).toEqual({ type: "presence", clientId: 1, afk: true });
    });

    it("reads the host's save state", () => {
        // Shaped like the message sequencer.rs writes
        expect(
            decodeServerMessage(
                '{"type":"hostSaveState","dirty":false,"savedAt":1700000000000}',
            ),
        ).toEqual({ type: "hostSaveState", dirty: false, savedAt: 1700000000000 });
        expect(
            decodeServerMessage('{"type":"hostSaveState","dirty":true,"savedAt":null}'),
        ).toEqual({ type: "hostSaveState", dirty: true, savedAt: null });
        expect(
            decodeClientMessage('{"type":"hostSaveState","dirty":true}'),
        ).toEqual({ type: "hostSaveState", dirty: true, savedAt: null });
        for (const bad of [
            '{"type":"hostSaveState","savedAt":1}',
            '{"type":"hostSaveState","dirty":true,"savedAt":1.5}',
        ]) {
            expect(decodeServerMessage(bad), bad).toBeNull();
        }
    });

    it("reads profile updates", () => {
        expect(
            decodeClientMessage(
                '{"type":"updateProfile","name":" Ana ","color":"#AABBCC","avatar":"bad"}',
            ),
        ).toEqual({ type: "updateProfile", name: "Ana", color: "#aabbcc" });
        // Shaped like the peerUpdated sequencer.rs writes
        expect(
            decodeServerMessage(
                '{"type":"peerUpdated","clientId":2,"uid":"a","name":"Ana","color":"#00ff00","role":"editor"}',
            ),
        ).toEqual({
            type: "peerUpdated",
            clientId: 2,
            uid: "a",
            name: "Ana",
            color: "#00ff00",
            role: "editor",
        });
        expect(
            decodeServerMessage('{"type":"peerUpdated","clientId":2,"name":"Ana"}'),
        ).toBeNull();
    });
});

describe("profile updates through the loopback sequencer", () => {
    it("reach everyone, the sender too, and later welcomes", () => {
        const clock = new VirtualClock();
        const sequencer = new LoopbackSequencer(demoChart, {
            latencyMs: 10,
            schedule: clock.schedule,
        });
        const hostInbox: ServerMessage[] = [];
        const anaInbox: ServerMessage[] = [];
        sequencer.connect((m) => hostInbox.push(m), { uid: "host", name: "Host" });
        const ana = sequencer.connect((m) => anaInbox.push(m), {
            uid: "ana",
            name: "Ana",
        });
        clock.flush();
        ana.send({ type: "updateProfile", name: "Ana B", color: "#00FF00" });
        clock.flush();
        const expected = {
            type: "peerUpdated",
            clientId: 2,
            uid: "ana",
            name: "Ana B",
            color: "#00ff00",
            role: "editor",
        };
        expect(hostInbox).toContainEqual(expected);
        expect(anaInbox).toContainEqual(expected);
        const bo = sequencer.connect(() => {}, { uid: "bo", name: "Bo" });
        expect(bo.welcome.peers.find((p) => p.uid === "ana")).toMatchObject({
            name: "Ana B",
            color: "#00ff00",
        });
    });
});

describe("profiles", () => {
    it("clean names and avatars like wire.rs", () => {
        expect(cleanProfileName("  An\u0007dre \n  x ")).toBe("An dre x");
        expect(cleanProfileName("a".repeat(40))).toHaveLength(
            MAX_PROFILE_NAME_CHARS,
        );
        // Surrogate pairs are kept whole
        expect(Array.from(cleanProfileName("😀".repeat(30)))).toHaveLength(
            MAX_PROFILE_NAME_CHARS,
        );
        expect(sanitizeProfile({ name: "  " })).toEqual({ name: "Mapper" });
        expect(
            sanitizeProfile({
                name: "A",
                avatar: `data:image/jpeg;base64,${"A".repeat(MAX_AVATAR_BYTES)}`,
            }),
        ).toEqual({ name: "A" });
        expect(
            sanitizeProfile({ name: "A", avatar: "data:image/jpeg;base64,AB+/=" }),
        ).toEqual({ name: "A", avatar: "data:image/jpeg;base64,AB+/=" });
    });

    it("keep only #rrggbb colors, in lowercase", () => {
        expect(cleanProfileColor("#AbCdEf")).toBe("#abcdef");
        for (const bad of ["#abc", "#abcdeg", "abcdef0", "#abcdef0", 5, null]) {
            expect(cleanProfileColor(bad)).toBeNull();
        }
        expect(sanitizeProfile({ name: "A", color: "#FF0000" })).toEqual({
            name: "A",
            color: "#ff0000",
        });
        expect(sanitizeProfile({ name: "A", color: "red" })).toEqual({
            name: "A",
        });
    });
});
