// In-memory sequencer with the same contract the Rust one will have: it
// numbers every submitted batch, stamps the sender, forwards it to every
// client (the sender too) and hands out id blocks. It never reads the ops.
//
// Used by the tests (with a virtual clock and random latency) and by the
// editor's loopback test mode (one client, a fixed simulated latency).
// Messages are JSON-encoded on the way, like on a real connection.

import type { Chart } from "../model";
import { idFloorFor, type IdBlock } from "./noteIds";
import {
    COLLAB_PROTOCOL_VERSION,
    decodeClientMessage,
    decodeServerMessage,
    encodeMessage,
    ID_BLOCK_SIZE,
    INITIAL_ID_BLOCKS,
    MAX_COLLAB_PEERS,
    type ClientId,
    type CollabConnection,
    type CollabWelcome,
    type SequencedBatch,
    type ServerMessage,
} from "./protocol";

export type Schedule = (run: () => void, delayMs: number) => void;

export interface LoopbackOptions {
    // One-way delay of each message (a function gives each message its own)
    latencyMs?: number | (() => number);
    schedule?: Schedule;
}

export type LoopbackConnection = CollabConnection;

interface Peer {
    deliver: (msg: ServerMessage) => void;
    // Messages from this client not yet received, oldest first: a
    // connection keeps them in order whatever each one's latency
    upstream: string[];
}

export class CollabRoomFullError extends Error {
    constructor() {
        super(`A collab session holds at most ${MAX_COLLAB_PEERS} people`);
        this.name = "CollabRoomFullError";
    }
}

const defaultSchedule: Schedule = (run, delayMs) => {
    setTimeout(run, delayMs);
};

export class LoopbackSequencer {
    private readonly initial: Chart;
    private initialJson: string | null = null;
    private readonly schedule: Schedule;
    private readonly latency: () => number;
    private readonly peers = new Map<ClientId, Peer>();
    private readonly log: SequencedBatch[] = [];
    private seq = 0;
    private nextClientId = 1;
    private nextBlockStart: number;
    private hostId: ClientId | null = null;

    constructor(initial: Chart, options: LoopbackOptions = {}) {
        this.initial = initial;
        this.schedule = options.schedule ?? defaultSchedule;
        const latency = options.latencyMs ?? 0;
        this.latency = typeof latency === "function" ? latency : () => latency;
        this.nextBlockStart = idFloorFor(initial);
    }

    get peerCount(): number {
        return this.peers.size;
    }

    get lastSeq(): number {
        return this.seq;
    }

    private takeBlock(): IdBlock {
        const block = { start: this.nextBlockStart, size: ID_BLOCK_SIZE };
        this.nextBlockStart += ID_BLOCK_SIZE;
        return block;
    }

    // The first client to connect is the host. It gets the snapshot object
    // itself (it is its own chart); later clients get a decoded copy.
    connect(onMessage: (msg: ServerMessage) => void): LoopbackConnection {
        if (this.peers.size >= MAX_COLLAB_PEERS)
            throw new CollabRoomFullError();
        const clientId = this.nextClientId++;
        this.hostId ??= clientId;
        const isHost = clientId === this.hostId;
        let open = true;

        const peer: Peer = {
            deliver: (msg) => {
                if (!open) return;
                const decoded = decodeServerMessage(encodeMessage(msg));
                if (decoded !== null) onMessage(decoded);
            },
            upstream: [],
        };
        this.peers.set(clientId, peer);

        const idBlocks: IdBlock[] = [];
        for (let i = 0; i < INITIAL_ID_BLOCKS; i++)
            idBlocks.push(this.takeBlock());
        const snapshot = isHost
            ? this.initial
            : (JSON.parse(
                  (this.initialJson ??= JSON.stringify(this.initial)),
              ) as Chart);
        const welcome: CollabWelcome = {
            protocol: COLLAB_PROTOCOL_VERSION,
            clientId,
            hostId: this.hostId,
            snapshot,
            backlog: this.log.map((b) => ({ ...b })),
            idBlocks,
            // Every loopback client shares one disk: no files to send
            mapFileName: "",
            audioOffsetMs: null,
            assets: [],
        };

        return {
            welcome,
            send: (msg) => {
                if (!open) return;
                peer.upstream.push(encodeMessage(msg));
                this.schedule(() => {
                    const text = peer.upstream.shift();
                    if (open && text !== undefined)
                        this.receive(clientId, text);
                }, this.latency());
            },
            close: () => {
                if (!open) return;
                open = false;
                this.peers.delete(clientId);
                this.broadcast({ type: "peerLeft", clientId });
            },
        };
    }

    private sendTo(clientId: ClientId, msg: ServerMessage): void {
        const peer = this.peers.get(clientId);
        if (!peer) return;
        this.schedule(() => peer.deliver(msg), this.latency());
    }

    private broadcast(msg: ServerMessage): void {
        for (const clientId of this.peers.keys()) this.sendTo(clientId, msg);
    }

    private receive(clientId: ClientId, text: string): void {
        const msg = decodeClientMessage(text);
        // Malformed messages are dropped, like the Rust side will do
        if (msg === null) return;
        if (msg.type === "requestIdBlock") {
            this.sendTo(clientId, { type: "idBlock", block: this.takeBlock() });
            return;
        }
        const batch: SequencedBatch = {
            seq: ++this.seq,
            clientId,
            batchId: msg.batchId,
            ops: msg.ops,
        };
        this.log.push(batch);
        this.broadcast({ type: "batch", batch });
    }
}
