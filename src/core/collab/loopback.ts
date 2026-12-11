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
    sanitizeProfile,
    type ClientId,
    type CollabConnection,
    type CollabPeer,
    type CollabProfile,
    type CollabWelcome,
    type HostSaveState,
    type SequencedBatch,
    type ServerMessage,
} from "./protocol";

// Who connects: without one, a client gets "loopback-<clientId>"
export interface LoopbackMember extends CollabProfile {
    uid: string;
}

export type Schedule = (run: () => void, delayMs: number) => void;

export interface LoopbackOptions {
    // One-way delay of each message (a function gives each message its own)
    latencyMs?: number | (() => number);
    schedule?: Schedule;
}

export type LoopbackConnection = CollabConnection;

interface Peer {
    info: CollabPeer;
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
    // The chart after sequence `baseSeq` (the start, then the latest
    // checkpoint), and its JSON for clients that join later
    private initial: Chart;
    private initialJson: string | null = null;
    private baseSeq = 0;
    private hostSave: HostSaveState | null = null;
    private readonly schedule: Schedule;
    private readonly latency: () => number;
    private readonly peers = new Map<ClientId, Peer>();
    // Uids of everyone who ever joined (batches keep the sender's uid)
    private readonly uids = new Map<ClientId, string>();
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

    get backlogLength(): number {
        return this.log.length;
    }

    // Same contract as Sequencer::checkpoint in sequencer.rs
    checkpoint(seq: number, snapshot: Chart): boolean {
        if (seq <= this.baseSeq || seq > this.seq) return false;
        this.initialJson = JSON.stringify(snapshot);
        this.initial = JSON.parse(this.initialJson) as Chart;
        this.baseSeq = seq;
        const keep = this.log.filter((b) => b.seq > seq);
        this.log.length = 0;
        this.log.push(...keep);
        return true;
    }

    private takeBlock(): IdBlock {
        const block = { start: this.nextBlockStart, size: ID_BLOCK_SIZE };
        this.nextBlockStart += ID_BLOCK_SIZE;
        return block;
    }

    // The first client to connect is the host. It gets the snapshot object
    // itself (it is its own chart); later clients get a decoded copy.
    connect(
        onMessage: (msg: ServerMessage) => void,
        member?: LoopbackMember,
    ): LoopbackConnection {
        if (this.peers.size >= MAX_COLLAB_PEERS)
            throw new CollabRoomFullError();
        const clientId = this.nextClientId++;
        this.hostId ??= clientId;
        const isHost = clientId === this.hostId;
        let open = true;

        const info: CollabPeer = {
            clientId,
            uid: member?.uid ?? `loopback-${clientId}`,
            ...sanitizeProfile({
                name: member?.name ?? `Mapper ${clientId}`,
                avatar: member?.avatar,
                color: member?.color,
            }),
        };
        const peer: Peer = {
            info,
            deliver: (msg) => {
                if (!open) return;
                const decoded = decodeServerMessage(encodeMessage(msg));
                if (decoded !== null) onMessage(decoded);
            },
            upstream: [],
        };
        this.broadcast({ type: "peerJoined", ...info });
        this.peers.set(clientId, peer);
        this.uids.set(clientId, info.uid);

        const idBlocks: IdBlock[] = [];
        for (let i = 0; i < INITIAL_ID_BLOCKS; i++)
            idBlocks.push(this.takeBlock());
        const snapshot =
            isHost && this.baseSeq === 0
                ? this.initial
                : (JSON.parse(
                      (this.initialJson ??= JSON.stringify(this.initial)),
                  ) as Chart);
        const welcome: CollabWelcome = {
            protocol: COLLAB_PROTOCOL_VERSION,
            clientId,
            hostId: this.hostId,
            baseSeq: this.baseSeq,
            snapshot,
            backlog: this.log.map((b) => ({ ...b })),
            idBlocks,
            // Every loopback client shares one disk: no files to send
            mapFileName: "",
            audioOffsetMs: null,
            assets: [],
            peers: [...this.peers.values()].map((p) => ({ ...p.info })),
            hostSaveState: this.hostSave === null ? null : { ...this.hostSave },
        };

        return {
            welcome,
            ...(isHost
                ? {
                      checkpoint: (seq: number, chart: Chart) => {
                          if (open) this.checkpoint(seq, chart);
                      },
                  }
                : {}),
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

    private broadcast(msg: ServerMessage, skip?: ClientId): void {
        for (const clientId of this.peers.keys()) {
            if (clientId !== skip) this.sendTo(clientId, msg);
        }
    }

    private receive(clientId: ClientId, text: string): void {
        const msg = decodeClientMessage(text);
        // Malformed messages are dropped, like the Rust side will do
        if (msg === null) return;
        if (msg.type === "requestIdBlock") {
            this.sendTo(clientId, { type: "idBlock", block: this.takeBlock() });
            return;
        }
        if (msg.type === "presence") {
            const { type: _type, ...update } = msg;
            this.broadcast({ type: "presence", clientId, ...update }, clientId);
            return;
        }
        if (msg.type === "hostSaveState") {
            if (clientId !== this.hostId) return;
            const { type: _type, ...state } = msg;
            this.hostSave = state;
            this.broadcast({ type: "hostSaveState", ...state });
            return;
        }
        if (msg.type === "updateProfile") {
            const peer = this.peers.get(clientId);
            if (!peer) return;
            const { type: _type, ...profile } = msg;
            peer.info = {
                clientId,
                uid: peer.info.uid,
                ...sanitizeProfile(profile),
            };
            this.broadcast({ type: "peerUpdated", ...peer.info });
            return;
        }
        const batch: SequencedBatch = {
            seq: ++this.seq,
            clientId,
            uid: this.uids.get(clientId) ?? "",
            batchId: msg.batchId,
            ops: msg.ops,
        };
        this.log.push(batch);
        this.broadcast({ type: "batch", batch });
    }
}
