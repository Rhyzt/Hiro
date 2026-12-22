// Network collab sessions through the Rust side (src-tauri/src/collab).
// Messages from the session arrive in order on a Channel; messages to it are
// sent one invoke at a time, so they reach the sequencer in the order the
// editor made them. Map files are shared and downloaded by Rust too; the
// frontend only says which ones and gets progress events.

import { Channel, invoke } from "@tauri-apps/api/core";
import type { Chart } from "../core/model";
import { idFloorFor, type IdBlock } from "../core/collab/noteIds";
import {
    decodeAssetEvent,
    type AssetEvent,
    type AssetKind,
    type AssetSpec,
} from "../core/collab/assets";
import {
    COLLAB_PROTOCOL_VERSION,
    decodeServerMessage,
    decodeWelcomeMessage,
    encodeMessage,
    sanitizeProfile,
    type ClientMessage,
    type CollabConnection,
    type CollabProfile,
    type MemberRole,
    type ServerMessage,
} from "../core/collab/protocol";

interface HostStartedPayload {
    invite: string;
    clientId: number;
    hostId: number;
    uid: string;
    profile: CollabProfile;
    idBlocks: IdBlock[];
    skipped: string[];
}

export interface HostCollabOptions {
    // Folder of the chart: only files inside it are shared
    mapDir: string;
    mapFileName: string;
    // Offset guests apply to this map (null: they keep their own)
    audioOffsetMs: number | null;
    assets: AssetSpec[];
    // What guests see of the host
    profile: CollabProfile;
    // Who may join (setCollabAdmission changes it later)
    admission: CollabAdmission;
}

export interface CollabIdentity {
    // This Hiro's uid (the same in every session)
    uid: string;
    // False: another Hiro on this computer holds the identity, so this one
    // uses a temporary uid until restarted
    persistent: boolean;
}

export function getCollabIdentity(): Promise<CollabIdentity> {
    return invoke<CollabIdentity>("collab_identity");
}

// A new collab uid for this Hiro (refused during a session)
export function resetCollabIdentity(): Promise<CollabIdentity> {
    return invoke<CollabIdentity>("collab_reset_identity");
}

export interface HostedCollabSession {
    // Paste it on the other computer to join
    invite: string;
    connection: CollabConnection;
    // Files that could not be shared, with the reason
    skipped: string[];
}

export interface JoinedCollabSession {
    connection: CollabConnection;
    // Where this guest's copies of the map files go
    sessionDir: string;
}

interface Sender {
    (msg: ClientMessage): void;
    // Runs `task` once every message sent before it reached Rust
    after: (task: () => Promise<unknown>) => void;
}

function createSender(): Sender {
    let queue: Promise<unknown> = Promise.resolve();
    const after = (task: () => Promise<unknown>) => {
        queue = queue
            .then(task)
            .catch((e) => console.warn("[collab] send failed", e));
    };
    const send = (msg: ClientMessage) => {
        const message = encodeMessage(msg);
        after(() => invoke("collab_send", { message }));
    };
    return Object.assign(send, { after });
}

// Names one host or join attempt and its session, so leaving it late never
// ends the session started after it
export function newSessionToken(): string {
    return crypto.randomUUID();
}

// Leaves the session of `token`, or gives up that join. Resolves once the
// Rust side closed it (safe to join again).
export function leaveCollabSession(token: string): Promise<void> {
    return invoke<void>("collab_leave", { token }).catch(() => {});
}

function createCloser(token: string): () => void {
    let closed = false;
    return () => {
        if (closed) return;
        closed = true;
        void leaveCollabSession(token);
    };
}

function listen(onMessage: (msg: ServerMessage) => void): Channel<string> {
    const channel = new Channel<string>();
    channel.onmessage = (text) => {
        const msg = decodeServerMessage(text);
        if (msg !== null) onMessage(msg);
        else console.warn("[collab] dropped an unreadable message");
    };
    return channel;
}

// Starts a session from `snapshot`. The host's own welcome is built here:
// it keeps the snapshot object itself (nothing was sequenced yet).
export async function hostCollabSession(
    snapshot: Chart,
    options: HostCollabOptions,
    onMessage: (msg: ServerMessage) => void,
): Promise<HostedCollabSession> {
    const token = newSessionToken();
    const started = await invoke<HostStartedPayload>("collab_host", {
        token,
        snapshot: JSON.stringify(snapshot),
        idFloor: idFloorFor(snapshot),
        options,
        onMessage: listen(onMessage),
    });
    const send = createSender();
    return {
        invite: started.invite,
        skipped: started.skipped,
        connection: {
            welcome: {
                protocol: COLLAB_PROTOCOL_VERSION,
                clientId: started.clientId,
                hostId: started.hostId,
                baseSeq: 0,
                snapshot,
                backlog: [],
                idBlocks: started.idBlocks,
                mapFileName: options.mapFileName,
                audioOffsetMs: options.audioOffsetMs,
                // The host reads its own files from disk
                assets: [],
                peers: [
                    {
                        clientId: started.clientId,
                        uid: started.uid,
                        ...sanitizeProfile(started.profile),
                        role: "editor",
                    },
                ],
                hostSaveState: null,
                chat: [],
            },
            send,
            close: createCloser(token),
            // Queued behind the messages sent so far, like any message
            checkpoint: (seq, chart) => {
                const text = JSON.stringify(chart);
                send.after(() =>
                    invoke("collab_checkpoint", { seq, snapshot: text }),
                );
            },
        },
    };
}

// Joins the session of `invite`. Resolves with the host's welcome; later
// messages go to `onMessage`, download progress to `onAsset`. A rejoin
// passes its session folder to keep the files it already has.
// `onPending`: the host has to let this mapper in first (leaveCollabSession
// with `token` gives up).
export function joinCollabSession(
    token: string,
    invite: string,
    profile: CollabProfile,
    onMessage: (msg: ServerMessage) => void,
    onAsset: (event: AssetEvent) => void,
    reuseSessionDir?: string,
    onPending?: () => void,
): Promise<JoinedCollabSession> {
    return new Promise((resolve, reject) => {
        let connection: CollabConnection | null = null;
        let sessionDir: string | null = null;
        let failed = false;
        const close = createCloser(token);
        const finish = () => {
            if (!failed && connection !== null && sessionDir !== null) {
                resolve({ connection, sessionDir });
            }
        };
        const channel = new Channel<string>();
        channel.onmessage = (text) => {
            if (failed) return;
            if (connection !== null) {
                const msg = decodeServerMessage(text);
                if (msg !== null) onMessage(msg);
                else console.warn("[collab] dropped an unreadable message");
                return;
            }
            if (text === JOIN_PENDING) {
                onPending?.();
                return;
            }
            const welcome = decodeWelcomeMessage(text);
            if (welcome === null) {
                failed = true;
                close();
                reject(
                    new Error("The host sent a welcome this Hiro cannot read"),
                );
                return;
            }
            connection = { welcome, send: createSender(), close };
            finish();
        };
        const assets = new Channel<string>();
        assets.onmessage = (text) => {
            const event = decodeAssetEvent(text);
            if (event !== null) onAsset(event);
        };
        invoke<{ sessionDir: string }>("collab_join", {
            token,
            invite: invite.trim(),
            profile,
            reuseSessionDir: reuseSessionDir ?? null,
            onMessage: channel,
            onAsset: assets,
        })
            .then((joined) => {
                sessionDir = joined.sessionDir;
                finish();
            })
            .catch((e: unknown) => {
                if (failed) return;
                failed = true;
                close();
                reject(joinErrorOf(e));
            });
    });
}

// The host refused because someone with this mapper's collab ID is still
// in the session: usually this Hiro's own connection from before a crash,
// until the host notices it is gone (wire.rs CODE_SAME_ID_IN_SESSION)
export const JOIN_CODE_SAME_ID_IN_SESSION = "sameIdInSession";

// A join that failed. `code`: the host's refusal code, when it sent one.
export class CollabJoinError extends Error {
    readonly code: string | undefined;

    constructor(message: string, code?: string) {
        super(message);
        this.name = "CollabJoinError";
        this.code = code;
    }
}

// collab_join fails with { message, code? } (net.rs JoinFailure)
function joinErrorOf(e: unknown): Error {
    if (e instanceof Error) return e;
    if (typeof e === "object" && e !== null) {
        const { message, code } = e as { message?: unknown; code?: unknown };
        if (typeof message === "string") {
            return new CollabJoinError(
                message,
                typeof code === "string" ? code : undefined,
            );
        }
    }
    return new CollabJoinError(String(e));
}

// Sent by the Rust guest before the welcome when the host is asked
const JOIN_PENDING = '{"type":"joinPending"}';

// --- Host: who may join ---

export type JoinPolicy = "open" | "ask" | "whitelistOnly";

export interface CollabAdmission {
    policy: JoinPolicy;
    // Uids that join without asking (the only ones with "whitelistOnly")
    whitelist: string[];
    // No new mappers at all (those already let in still rejoin)
    locked: boolean;
    defaultRole: MemberRole;
}

export function setCollabAdmission(admission: CollabAdmission): Promise<void> {
    return invoke<void>("collab_set_admission", { admission });
}

// `always`: also put them on the whitelist (for this session's checks; the
// frontend keeps the setting)
export function answerCollabJoin(
    requestId: number,
    accept: boolean,
    always: boolean,
): Promise<void> {
    return invoke<void>("collab_answer_join", { requestId, accept, always });
}

export function kickCollabMember(clientId: number, block: boolean): Promise<void> {
    return invoke<void>("collab_kick", { clientId, block });
}

export function unblockCollabMember(uid: string): Promise<void> {
    return invoke<void>("collab_unblock", { uid });
}

// A new invite; the old one only lets back in mappers already let in
export function newCollabInvite(): Promise<string> {
    return invoke<string>("collab_new_invite");
}

// --- Map files ---

export function shareCollabAssets(assets: AssetSpec[]): Promise<string[]> {
    return invoke<string[]>("collab_share_assets", { assets });
}

export function downloadCollabAssets(ids: number[]): Promise<void> {
    if (ids.length === 0) return Promise.resolve();
    return invoke<void>("collab_download_assets", { ids });
}

export interface OfferSent {
    offerId: number;
    fileName: string;
    size: number;
    hash: string;
}

export function offerCollabAsset(
    path: string,
    kind: Extract<AssetKind, "background" | "sample">,
    preview: string | null,
): Promise<OfferSent> {
    return invoke<OfferSent>("collab_offer_asset", { path, kind, preview });
}

// Host: downloads an accepted upload; returns its local path
export function fetchCollabOffer(
    clientId: number,
    offerId: number,
): Promise<string> {
    return invoke<string>("collab_fetch_offer", { clientId, offerId });
}

export function answerCollabOffer(
    clientId: number,
    offerId: number,
    answer:
        | { accepted: true; fileName: string }
        | { accepted: false; reason: string },
): Promise<void> {
    return invoke<void>("collab_answer_offer", {
        clientId,
        offerId,
        accepted: answer.accepted,
        fileName: answer.accepted ? answer.fileName : null,
        reason: answer.accepted ? null : answer.reason,
    });
}

export interface SavedSessionCopy {
    folderName: string;
    folderPath: string;
    mapPath: string;
}

export function saveCollabSessionCopy(args: {
    sessionDir: string;
    targetRoot: string;
    folderName: string;
    mapFileName: string;
    chartText: string;
}): Promise<SavedSessionCopy> {
    return invoke<SavedSessionCopy>("collab_save_session_copy", args);
}
