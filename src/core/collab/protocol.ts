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

// v7: Unicode / subtitle / transliterated metadata fields
// v8: stricter op validation (BPM not 0, meter > 0, line sounds, breaks,
// whole smTiming)
// v9: list items and StepMania timing values as their own ops (listAdd,
// listRemove, setSmField); the app version in `hello` and a code in
// `rejected`
// v10: an item added where the batch failed to remove one takes the place of
// the item there (ItemListDraft in chartOps.ts)
// v11: the song preview (previewTimeMs, previewLengthMs) as chart fields;
// chat messages of several lines; `afk` in presence
export const COLLAB_PROTOCOL_VERSION = 11;
// Invites start with this (wire.rs INVITE_PREFIX)
export const COLLAB_INVITE_PREFIX = "HIRO2-";
export const MAX_COLLAB_PEERS = 10;
// Profiles (wire.rs): a name and a small JPEG avatar
export const MAX_PROFILE_NAME_CHARS = 24;
export const MAX_AVATAR_BYTES = 24 * 1024;
export const AVATAR_SIDE_PX = 64;
// Note ids sent with a selection (a larger selection sends none)
export const MAX_PRESENCE_SELECTION = 2000;
const MAX_UID_LENGTH = 128;
// Cursor x, in lane widths from the left edge of the lanes
export const MAX_CURSOR_X = 64;
// Chat (sequencer.rs): longest message, messages kept for the welcome, and
// how many messages / pings one client may send per window
export const MAX_CHAT_CHARS = 500;
export const MAX_CHAT_LINES = 10;
export const MAX_CHAT_HISTORY = 200;
export const CHAT_RATE = { max: 5, windowMs: 5000 } as const;
export const PING_RATE = { max: 3, windowMs: 5000 } as const;
const MAX_CURSOR_TIME_MS = 24 * 60 * 60 * 1000;
// Largest encoded message (the welcome snapshot of a dense chart is the
// biggest one; a plugin run over every note comes next)
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
export const MAX_OPS_PER_BATCH = 200_000;
// Ids per reserved block, and blocks each client gets when it joins (the
// second one is a reserve, so an edit never waits for a reply)
export const ID_BLOCK_SIZE = 1 << 20;
export const INITIAL_ID_BLOCKS = 2;

export type ClientId = number;

// What other mappers see of someone
export interface CollabProfile {
    name: string;
    // A small JPEG data URL
    avatar?: string;
    // "#rrggbb" (lowercase); absent: a color picked from their uid
    color?: string;
}

// What someone may do in the session: viewers see everything live but the
// sequencer refuses their edits and uploads
export type MemberRole = "editor" | "viewer";

// Someone in the session. `uid` is their Hiro identity (the network proves
// it): the same person keeps it across sessions and reconnects, while
// `clientId` is new on every join.
export interface CollabPeer extends CollabProfile {
    clientId: ClientId;
    uid: string;
    role: MemberRole;
}

// A chat message, stamped by the sequencer (`at`: ms since the epoch on
// the host's clock). Name and color are the sender's when they wrote it.
export interface ChatEntry {
    id: number;
    clientId: ClientId;
    uid: string;
    name: string;
    color?: string;
    text: string;
    at: number;
}

// A mark at a time of the map (x: lane widths, absent: the whole width)
export interface CollabPing {
    clientId: ClientId;
    time: number;
    x?: number;
    at: number;
}

// Someone waiting for the host to let them in (host only)
export interface JoinRequest {
    requestId: number;
    uid: string;
    name: string;
    avatar?: string;
    color?: string;
}

// Where a mapper's mouse is on the playfield. `x` is measured in lane
// widths from the left edge of the lanes (0: left edge, keyCount: right
// edge), so every client shows it at the same spot of its own playfield
// whatever its lane width.
export interface CollabCursor {
    time: number;
    x: number;
}

export interface SequencedBatch {
    seq: number;
    clientId: ClientId;
    // The sender's uid: section locks and assignments are checked with it
    uid: string;
    // Numbered by the sender, so it recognizes its own batch coming back
    batchId: number;
    ops: ChartOp[];
}

// Whether the host's map has unsaved changes, and when the host last saved
// it (ms since the epoch; null: not during this session)
export interface HostSaveState {
    dirty: boolean;
    savedAt: number | null;
}

// Everything a client needs to join: the chart as it was at sequence
// `baseSeq` (0, or the host's latest checkpoint) plus every batch
// sequenced since then
export interface CollabWelcome {
    protocol: number;
    clientId: ClientId;
    hostId: ClientId;
    baseSeq: number;
    snapshot: Chart;
    backlog: SequencedBatch[];
    idBlocks: IdBlock[];
    // File name of the chart on the host's disk ("" when unknown)
    mapFileName: string;
    // The host's audio offset for this map, when guests should use it
    audioOffsetMs: number | null;
    // Map files the host shares (see assets.ts)
    assets: AssetEntry[];
    // Everyone in the session, this client included
    peers: CollabPeer[];
    // The host's save state (null until the host reports it)
    hostSaveState: HostSaveState | null;
    // The latest chat messages, oldest first (kept in the host's memory
    // only while the session lasts)
    chat: ChatEntry[];
}

// Cursor and selection updates: not sequenced, only relayed to the others.
// An absent field is unchanged; a null cursor left the playfield.
export interface PresenceUpdate {
    cursor?: CollabCursor | null;
    selection?: number[];
    // The mapper has not touched Hiro for a while (or is back)
    afk?: boolean;
}

export type ClientMessage =
    | { type: "submit"; batchId: number; ops: ChartOp[] }
    | { type: "requestIdBlock" }
    | ({ type: "presence" } & PresenceUpdate)
    // This mapper changed its name, picture or color
    | ({ type: "updateProfile" } & CollabProfile)
    // The host saved, or has unsaved changes again (host only)
    | ({ type: "hostSaveState" } & HostSaveState)
    // The host makes a guest an editor or a viewer (host only)
    | { type: "setRole"; clientId: ClientId; role: MemberRole }
    | { type: "chat"; text: string }
    | { type: "ping"; time: number; x?: number };

export type ServerMessage =
    | { type: "batch"; batch: SequencedBatch }
    | { type: "idBlock"; block: IdBlock }
    | ({ type: "peerJoined" } & CollabPeer)
    // Someone changed its profile (sent to everyone, the sender included)
    | ({ type: "peerUpdated" } & CollabPeer)
    // The host's save state changed
    | ({ type: "hostSaveState" } & HostSaveState)
    // This client's batch was not sequenced (it is a viewer): drop it
    | { type: "batchRejected"; batchId: number }
    | { type: "chat"; entry: ChatEntry }
    | ({ type: "ping" } & CollabPing)
    // Host only: someone asks to join, or stopped waiting
    | ({ type: "joinRequest" } & JoinRequest)
    | { type: "joinRequestClosed"; requestId: number }
    // `replaced`: the same mapper reconnected (a new peerJoined follows)
    | { type: "peerLeft"; clientId: ClientId; replaced?: boolean }
    | ({ type: "presence"; clientId: ClientId } & PresenceUpdate)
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
    // Host only: its confirmed chart after batch `seq` replaces the
    // sequencer's snapshot, and the batches up to it leave the backlog
    checkpoint?: (seq: number, snapshot: Chart) => void;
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

// Room kept in a sequenced batch message for everything but its ops (seq,
// client id, uid, batch id and the JSON around them)
const BATCH_ENVELOPE_BYTES = 1024;

// Bytes of a number in JSON at most ("-1.2345678901234567e-308")
const MAX_JSON_NUMBER_BYTES = 24;

// An upper bound of utf8Length(JSON.stringify(v)), without building the
// string: every UTF-16 unit of a string as at most 6 bytes (\uXXXX), every
// number as at most 24. Stops counting once past `budget`.
export function jsonBytesUpperBound(v: unknown, budget: number): number {
    let total = 0;
    const walk = (value: unknown): void => {
        if (total > budget) return;
        if (typeof value === "string") {
            total += 2 + 6 * value.length;
        } else if (typeof value === "number") {
            total += MAX_JSON_NUMBER_BYTES;
        } else if (typeof value === "boolean" || value === null) {
            total += 5;
        } else if (Array.isArray(value)) {
            total += 2;
            for (const item of value) {
                total += 1;
                walk(item);
                if (total > budget) return;
            }
        } else if (typeof value === "object") {
            total += 2;
            for (const [key, item] of Object.entries(value)) {
                total += 2 + 6 * key.length + 2;
                walk(item);
                if (total > budget) return;
            }
        } else {
            // undefined / functions: "null" in an array, left out elsewhere
            total += 4;
        }
    };
    walk(v);
    return total;
}

// Whether these ops fit in one batch. The sequencer never sequences a batch
// with more than MAX_OPS_PER_BATCH ops or whose message is above
// MAX_MESSAGE_BYTES, so a bigger edit must not be applied locally. Usual
// edits are far below the limit: the bound answers without serializing.
export function batchFits(ops: readonly unknown[]): boolean {
    if (ops.length > MAX_OPS_PER_BATCH) return false;
    const limit = MAX_MESSAGE_BYTES - BATCH_ENVELOPE_BYTES;
    if (jsonBytesUpperBound(ops, limit) <= limit) return true;
    return utf8Length(JSON.stringify(ops)) <= limit;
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

const AVATAR_PREFIX = "data:image/jpeg;base64,";
const DEFAULT_PROFILE_NAME = "Mapper";

export function isValidAvatar(v: unknown): v is string {
    return (
        typeof v === "string" &&
        v.length <= MAX_AVATAR_BYTES &&
        v.startsWith(AVATAR_PREFIX) &&
        /^[A-Za-z0-9+/=]*$/.test(v.slice(AVATAR_PREFIX.length))
    );
}

// One line of at most MAX_PROFILE_NAME_CHARS characters (surrogate pairs
// kept whole); "" when nothing is left
export function cleanProfileName(raw: string): string {
    const flat = Array.from(raw, (c) => {
        const code = c.codePointAt(0) ?? 0;
        return code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : c;
    })
        .join("")
        .split(/\s+/)
        .filter((w) => w !== "")
        .join(" ");
    return Array.from(flat).slice(0, MAX_PROFILE_NAME_CHARS).join("").trim();
}

// "#rrggbb" in lowercase, or null when `raw` is not such a color
export function cleanProfileColor(raw: unknown): string | null {
    return typeof raw === "string" && /^#[0-9a-fA-F]{6}$/.test(raw)
        ? raw.toLowerCase()
        : null;
}

// Same rules as clean_profile in wire.rs
export function sanitizeProfile(raw: {
    name?: unknown;
    avatar?: unknown;
    color?: unknown;
}): CollabProfile {
    const name =
        typeof raw.name === "string" ? cleanProfileName(raw.name) : "";
    const color = cleanProfileColor(raw.color);
    return {
        name: name || DEFAULT_PROFILE_NAME,
        ...(isValidAvatar(raw.avatar) ? { avatar: raw.avatar } : {}),
        ...(color !== null ? { color } : {}),
    };
}

function isUid(v: unknown): v is string {
    return typeof v === "string" && v.length > 0 && v.length <= MAX_UID_LENGTH;
}

function decodePeer(v: unknown): CollabPeer | null {
    if (!isObject(v) || !isCount(v.clientId) || !isUid(v.uid)) return null;
    return {
        clientId: v.clientId,
        uid: v.uid,
        ...sanitizeProfile(v),
        role: v.role === "viewer" ? "viewer" : "editor",
    };
}

// At most MAX_CHAT_LINES lines (the rest go on the last one) and
// MAX_CHAT_CHARS characters (surrogate pairs kept whole), like
// clean_chat_text in sequencer.rs; "" when nothing is left
export function cleanChatText(raw: string): string {
    const flat = Array.from(raw.replace(/\r\n?/g, "\n"), (c) => {
        const code = c.codePointAt(0) ?? 0;
        if (c === "\n") return c;
        return code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : c;
    })
        .join("")
        .trim();
    const lines = flat.split("\n");
    const text = [
        ...lines.slice(0, MAX_CHAT_LINES - 1),
        ...(lines.length >= MAX_CHAT_LINES
            ? [lines.slice(MAX_CHAT_LINES - 1).join(" ")]
            : []),
    ].join("\n");
    return Array.from(text).slice(0, MAX_CHAT_CHARS).join("").trimEnd();
}

function decodeChatEntry(v: unknown): ChatEntry | null {
    if (
        !isObject(v) ||
        !isCount(v.id) ||
        !isCount(v.clientId) ||
        !isUid(v.uid) ||
        typeof v.text !== "string" ||
        !isCount(v.at)
    ) {
        return null;
    }
    const text = cleanChatText(v.text);
    if (text === "") return null;
    const profile = sanitizeProfile(v);
    return {
        id: v.id,
        clientId: v.clientId,
        uid: v.uid,
        name: profile.name,
        ...(profile.color !== undefined ? { color: profile.color } : {}),
        text,
        at: v.at,
    };
}

function isPingX(v: unknown): v is number | undefined {
    return (
        v === undefined ||
        (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_CURSOR_X)
    );
}

function isPingTime(v: unknown): v is number {
    return (
        typeof v === "number" &&
        Number.isFinite(v) &&
        Math.abs(v) <= MAX_CURSOR_TIME_MS
    );
}

function decodeCursor(v: unknown): CollabCursor | null | undefined {
    if (v === null) return null;
    if (
        !isObject(v) ||
        typeof v.time !== "number" ||
        !Number.isFinite(v.time) ||
        Math.abs(v.time) > MAX_CURSOR_TIME_MS ||
        typeof v.x !== "number" ||
        !Number.isFinite(v.x) ||
        Math.abs(v.x) > MAX_CURSOR_X
    ) {
        return undefined;
    }
    return { time: v.time, x: v.x };
}

function decodeSelection(v: unknown): number[] | undefined {
    if (
        !Array.isArray(v) ||
        v.length > MAX_PRESENCE_SELECTION ||
        !v.every((id) => Number.isSafeInteger(id) && (id as number) > 0)
    ) {
        return undefined;
    }
    return v as number[];
}

// The fields of a presence message; null when one is malformed or all
// are missing
function decodePresence(msg: Record<string, unknown>): PresenceUpdate | null {
    const out: PresenceUpdate = {};
    if (msg.cursor !== undefined) {
        const cursor = decodeCursor(msg.cursor);
        if (cursor === undefined) return null;
        out.cursor = cursor;
    }
    if (msg.selection !== undefined) {
        const selection = decodeSelection(msg.selection);
        if (selection === undefined) return null;
        out.selection = selection;
    }
    if (msg.afk !== undefined) {
        if (typeof msg.afk !== "boolean") return null;
        out.afk = msg.afk;
    }
    return Object.keys(out).length === 0 ? null : out;
}

// `{ dirty, savedAt }` of a message or welcome; null when malformed
function decodeHostSave(v: Record<string, unknown>): HostSaveState | null {
    if (typeof v.dirty !== "boolean") return null;
    const savedAt = v.savedAt ?? null;
    if (savedAt !== null && !isCount(savedAt)) return null;
    return { dirty: v.dirty, savedAt };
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
    if (msg.type === "presence") {
        const presence = decodePresence(msg);
        return presence === null ? null : { type: "presence", ...presence };
    }
    if (msg.type === "updateProfile") {
        return { type: "updateProfile", ...sanitizeProfile(msg) };
    }
    if (msg.type === "hostSaveState") {
        const state = decodeHostSave(msg);
        return state === null ? null : { type: "hostSaveState", ...state };
    }
    if (msg.type === "setRole") {
        if (!isCount(msg.clientId) || (msg.role !== "editor" && msg.role !== "viewer")) {
            return null;
        }
        return { type: "setRole", clientId: msg.clientId, role: msg.role };
    }
    if (msg.type === "chat") {
        const text = typeof msg.text === "string" ? cleanChatText(msg.text) : "";
        return text === "" ? null : { type: "chat", text };
    }
    if (msg.type === "ping") {
        if (!isPingTime(msg.time) || !isPingX(msg.x)) return null;
        return {
            type: "ping",
            time: msg.time,
            ...(msg.x !== undefined ? { x: msg.x } : {}),
        };
    }
    return null;
}

function decodeBatch(b: unknown): SequencedBatch | null {
    if (
        !isObject(b) ||
        !isCount(b.seq) ||
        (b.seq as number) < 1 ||
        !isCount(b.clientId) ||
        typeof b.uid !== "string" ||
        b.uid.length > MAX_UID_LENGTH ||
        !isCount(b.batchId) ||
        !isOpList(b.ops)
    ) {
        return null;
    }
    return {
        seq: b.seq as number,
        clientId: b.clientId as number,
        uid: b.uid,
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
        case "peerJoined": {
            const peer = decodePeer(msg);
            return peer === null ? null : { type: "peerJoined", ...peer };
        }
        case "peerUpdated": {
            const peer = decodePeer(msg);
            return peer === null ? null : { type: "peerUpdated", ...peer };
        }
        case "hostSaveState": {
            const state = decodeHostSave(msg);
            return state === null ? null : { type: "hostSaveState", ...state };
        }
        case "batchRejected":
            return isCount(msg.batchId)
                ? { type: "batchRejected", batchId: msg.batchId }
                : null;
        case "chat": {
            const entry = decodeChatEntry(msg.entry);
            return entry === null ? null : { type: "chat", entry };
        }
        case "ping":
            if (
                !isCount(msg.clientId) ||
                !isPingTime(msg.time) ||
                !isPingX(msg.x) ||
                !isCount(msg.at)
            ) {
                return null;
            }
            return {
                type: "ping",
                clientId: msg.clientId,
                time: msg.time,
                ...(msg.x !== undefined ? { x: msg.x } : {}),
                at: msg.at,
            };
        case "joinRequest": {
            if (!isCount(msg.requestId) || !isUid(msg.uid)) return null;
            const profile = sanitizeProfile(msg);
            return {
                type: "joinRequest",
                requestId: msg.requestId,
                uid: msg.uid,
                ...profile,
            };
        }
        case "joinRequestClosed":
            return isCount(msg.requestId)
                ? { type: "joinRequestClosed", requestId: msg.requestId }
                : null;
        case "peerLeft":
            if (!isCount(msg.clientId)) return null;
            return msg.replaced === true
                ? { type: "peerLeft", clientId: msg.clientId, replaced: true }
                : { type: "peerLeft", clientId: msg.clientId };
        case "presence": {
            if (!isCount(msg.clientId)) return null;
            const presence = decodePresence(msg);
            return presence === null
                ? null
                : { type: "presence", clientId: msg.clientId, ...presence };
        }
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
        !isCount(w.baseSeq) ||
        !isObject(snapshot) ||
        !Array.isArray(snapshot.notes) ||
        !Number.isInteger(snapshot.keyCount) ||
        !isObject(snapshot.metadata) ||
        !Array.isArray(w.backlog) ||
        !Array.isArray(w.idBlocks) ||
        !w.idBlocks.every(isIdBlock) ||
        !Array.isArray(w.peers)
    ) {
        return null;
    }
    const backlog: SequencedBatch[] = [];
    for (const item of w.backlog) {
        const batch = decodeBatch(item);
        if (batch === null) return null;
        backlog.push(batch);
    }
    const peers: CollabPeer[] = [];
    for (const item of w.peers) {
        const peer = decodePeer(item);
        if (peer === null) return null;
        peers.push(peer);
    }
    const assets = decodeAssetEntries(w.assets ?? []);
    if (assets === null) return null;
    let hostSaveState: HostSaveState | null = null;
    if (w.hostSaveState !== undefined && w.hostSaveState !== null) {
        if (!isObject(w.hostSaveState)) return null;
        hostSaveState = decodeHostSave(w.hostSaveState);
        if (hostSaveState === null) return null;
    }
    // A malformed message is left out (the rest of the chat still shows)
    const chat: ChatEntry[] = [];
    if (Array.isArray(w.chat)) {
        for (const item of w.chat.slice(-MAX_CHAT_HISTORY)) {
            const entry = decodeChatEntry(item);
            if (entry !== null) chat.push(entry);
        }
    }
    const offset = w.audioOffsetMs;
    return {
        protocol: w.protocol,
        clientId: w.clientId as number,
        hostId: w.hostId as number,
        baseSeq: w.baseSeq as number,
        snapshot: snapshot as unknown as Chart,
        backlog,
        idBlocks: w.idBlocks as IdBlock[],
        mapFileName: typeof w.mapFileName === "string" ? w.mapFileName : "",
        audioOffsetMs:
            typeof offset === "number" && Number.isFinite(offset)
                ? offset
                : null,
        assets,
        peers,
        hostSaveState,
        chat,
    };
}
