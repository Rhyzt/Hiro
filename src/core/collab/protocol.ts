// Messages between collab clients and the sequencer.
//
// The sequencer (loopback.ts in memory, src-tauri/src/collab/sequencer.rs
// over the network) never looks inside the ops: it numbers each submitted
// batch, stamps who sent it and forwards it to every client, the sender
// included. Clients validate and apply the ops themselves, all with the same
// rules (chartOps.ts).
//
// The constants below are mirrored in sequencer.rs: keep both sides equal.

import type { Chart } from "../model";
import {
    decodeAssetEntries,
    type AssetEntry,
    type AssetOffer,
} from "./assets";
import type { ChartOp } from "./chartOps";
import type { IdBlock } from "./noteIds";

export const COLLAB_PROTOCOL_VERSION = 2;
export const MAX_COLLAB_PEERS = 10;
// Largest encoded message (the welcome snapshot of a dense chart is the
// biggest one; a plugin run over every note comes next)
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
export const MAX_OPS_PER_BATCH = 200_000;
// Ids per reserved block, and blocks each client gets when it joins (the
// second one is a reserve, so an edit never waits for a reply)
export const ID_BLOCK_SIZE = 1 << 20;
export const INITIAL_ID_BLOCKS = 2;

export type ClientId = number;

export interface SequencedBatch {
    seq: number;
    clientId: ClientId;
    // Numbered by the sender, so it recognizes its own batch coming back
    batchId: number;
    ops: ChartOp[];
}

// Everything a client needs to join: the chart as it was at sequence 0 plus
// every batch sequenced since then
export interface CollabWelcome {
    protocol: number;
    clientId: ClientId;
    hostId: ClientId;
    snapshot: Chart;
    backlog: SequencedBatch[];
    idBlocks: IdBlock[];
    // File name of the chart on the host's disk ("" when unknown)
    mapFileName: string;
    // The host's audio offset for this map, when guests should use it
    audioOffsetMs: number | null;
    // Map files the host shares (see assets.ts)
    assets: AssetEntry[];
}

export type ClientMessage =
    | { type: "submit"; batchId: number; ops: ChartOp[] }
    | { type: "requestIdBlock" };

export type ServerMessage =
    | { type: "batch"; batch: SequencedBatch }
    | { type: "idBlock"; block: IdBlock }
    | { type: "peerJoined"; clientId: ClientId }
    | { type: "peerLeft"; clientId: ClientId }
    // New or replaced map files (guests only)
    | { type: "assetsChanged"; entries: AssetEntry[] }
    // A guest offers a background or hitsound (host only)
    | ({ type: "assetOffer" } & AssetOffer)
    // The host's answer to this guest's offer
    | {
          type: "offerAnswered";
          offerId: number;
          accepted: boolean;
          // Name the file got in the map folder (when accepted)
          fileName?: string;
          reason?: string;
      }
    // The session is over for this client (host left, connection lost).
    // `retry`: the connection dropped, the guest may rejoin.
    | { type: "sessionClosed"; reason: string; retry?: boolean };

// A client's link to a sequencer, the same for the loopback and the network
export interface CollabConnection {
    welcome: CollabWelcome;
    send: (msg: ClientMessage) => void;
    close: () => void;
}

function isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isCount(v: unknown): v is number {
    return Number.isSafeInteger(v) && (v as number) >= 0;
}

function isIdBlock(v: unknown): v is IdBlock {
    return (
        isObject(v) &&
        isCount(v.start) &&
        (v.start as number) > 0 &&
        isCount(v.size)
    );
}

// UTF-8 length without allocating the encoded bytes
function utf8Length(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c < 0x80) bytes += 1;
        else if (c < 0x800) bytes += 2;
        else if (c >= 0xd800 && c <= 0xdbff) {
            bytes += 4;
            i++;
        } else bytes += 3;
    }
    return bytes;
}

export class CollabMessageTooLargeError extends Error {
    constructor(bytes: number) {
        super(
            `Collab message is too large (${(bytes / 1048576).toFixed(1)} MB)`,
        );
        this.name = "CollabMessageTooLargeError";
    }
}

export function encodeMessage(msg: ClientMessage | ServerMessage): string {
    const text = JSON.stringify(msg);
    const bytes = utf8Length(text);
    if (bytes > MAX_MESSAGE_BYTES) throw new CollabMessageTooLargeError(bytes);
    return text;
}

function parse(text: string): unknown {
    if (utf8Length(text) > MAX_MESSAGE_BYTES) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function isOpList(v: unknown): v is ChartOp[] {
    // Each op is validated when it is applied (chartOps.validateOp)
    return (
        Array.isArray(v) &&
        v.length <= MAX_OPS_PER_BATCH &&
        v.every((op) => isObject(op) && typeof op.kind === "string")
    );
}

export function decodeClientMessage(text: string): ClientMessage | null {
    const msg = parse(text);
    if (!isObject(msg)) return null;
    if (msg.type === "submit") {
        if (!isCount(msg.batchId) || !isOpList(msg.ops)) return null;
        return { type: "submit", batchId: msg.batchId, ops: msg.ops };
    }
    if (msg.type === "requestIdBlock") return { type: "requestIdBlock" };
    return null;
}

function decodeBatch(b: unknown): SequencedBatch | null {
    if (
        !isObject(b) ||
        !isCount(b.seq) ||
        (b.seq as number) < 1 ||
        !isCount(b.clientId) ||
        !isCount(b.batchId) ||
        !isOpList(b.ops)
    ) {
        return null;
    }
    return {
        seq: b.seq as number,
        clientId: b.clientId as number,
        batchId: b.batchId as number,
        ops: b.ops,
    };
}

export function decodeServerMessage(text: string): ServerMessage | null {
    const msg = parse(text);
    if (!isObject(msg)) return null;
    switch (msg.type) {
        case "batch": {
            const batch = decodeBatch(msg.batch);
            return batch === null ? null : { type: "batch", batch };
        }
        case "idBlock":
            return isIdBlock(msg.block)
                ? { type: "idBlock", block: msg.block }
                : null;
        case "peerJoined":
        case "peerLeft":
            return isCount(msg.clientId)
                ? { type: msg.type, clientId: msg.clientId }
                : null;
        case "sessionClosed":
            if (typeof msg.reason !== "string") return null;
            return msg.retry === true
                ? { type: "sessionClosed", reason: msg.reason, retry: true }
                : { type: "sessionClosed", reason: msg.reason };
        case "assetsChanged": {
            const entries = decodeAssetEntries(msg.entries);
            return entries === null ? null : { type: "assetsChanged", entries };
        }
        case "assetOffer": {
            const kind = msg.assetKind;
            if (
                !isCount(msg.clientId) ||
                !isCount(msg.offerId) ||
                (kind !== "background" && kind !== "sample") ||
                typeof msg.fileName !== "string" ||
                msg.fileName === "" ||
                !isCount(msg.size) ||
                (msg.preview !== undefined &&
                    (typeof msg.preview !== "string" ||
                        !msg.preview.startsWith("data:image/jpeg;base64,")))
            ) {
                return null;
            }
            return {
                type: "assetOffer",
                clientId: msg.clientId,
                offerId: msg.offerId,
                kind,
                fileName: msg.fileName,
                size: msg.size,
                ...(typeof msg.preview === "string"
                    ? { preview: msg.preview }
                    : {}),
            };
        }
        case "offerAnswered":
            if (!isCount(msg.offerId) || typeof msg.accepted !== "boolean") {
                return null;
            }
            return {
                type: "offerAnswered",
                offerId: msg.offerId,
                accepted: msg.accepted,
                ...(typeof msg.fileName === "string"
                    ? { fileName: msg.fileName }
                    : {}),
                ...(typeof msg.reason === "string"
                    ? { reason: msg.reason }
                    : {}),
            };
        default:
            return null;
    }
}

// The welcome carries the snapshot and every batch so far, so it may be far
// larger than other messages (MAX_WELCOME_BYTES in src-tauri wire.rs)
export const MAX_WELCOME_BYTES = 256 * 1024 * 1024;

// `{ type: "welcome", welcome }`, the first message of a network session
export function decodeWelcomeMessage(text: string): CollabWelcome | null {
    if (utf8Length(text) > MAX_WELCOME_BYTES) return null;
    let msg: unknown;
    try {
        msg = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isObject(msg) || msg.type !== "welcome" || !isObject(msg.welcome)) {
        return null;
    }
    const w = msg.welcome;
    const snapshot = w.snapshot;
    if (
        w.protocol !== COLLAB_PROTOCOL_VERSION ||
        !isCount(w.clientId) ||
        !isCount(w.hostId) ||
        !isObject(snapshot) ||
        !Array.isArray(snapshot.notes) ||
        !Number.isInteger(snapshot.keyCount) ||
        !isObject(snapshot.metadata) ||
        !Array.isArray(w.backlog) ||
        !Array.isArray(w.idBlocks) ||
        !w.idBlocks.every(isIdBlock)
    ) {
        return null;
    }
    const backlog: SequencedBatch[] = [];
    for (const item of w.backlog) {
        const batch = decodeBatch(item);
        if (batch === null) return null;
        backlog.push(batch);
    }
    const assets = decodeAssetEntries(w.assets ?? []);
    if (assets === null) return null;
    const offset = w.audioOffsetMs;
    return {
        protocol: w.protocol,
        clientId: w.clientId as number,
        hostId: w.hostId as number,
        snapshot: snapshot as unknown as Chart,
        backlog,
        idBlocks: w.idBlocks as IdBlock[],
        mapFileName: typeof w.mapFileName === "string" ? w.mapFileName : "",
        audioOffsetMs:
            typeof offset === "number" && Number.isFinite(offset)
                ? offset
                : null,
        assets,
    };
}
