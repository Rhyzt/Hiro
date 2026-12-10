// Network collab sessions through the Rust side (src-tauri/src/collab).
// Messages from the session arrive in order on a Channel; messages to it are
// sent one invoke at a time, so they reach the sequencer in the order the
// editor made them.

import { Channel, invoke } from "@tauri-apps/api/core";
import type { Chart } from "../core/model";
import { idFloorFor, type IdBlock } from "../core/collab/noteIds";
import {
    COLLAB_PROTOCOL_VERSION,
    decodeServerMessage,
    decodeWelcomeMessage,
    encodeMessage,
    type ClientMessage,
    type CollabConnection,
    type ServerMessage,
} from "../core/collab/protocol";

interface HostStartedPayload {
    invite: string;
    clientId: number;
    hostId: number;
    idBlocks: IdBlock[];
}

export interface HostedCollabSession {
    // Paste it on the other computer to join
    invite: string;
    connection: CollabConnection;
}

function createSender(): (msg: ClientMessage) => void {
    let queue: Promise<unknown> = Promise.resolve();
    return (msg) => {
        const message = encodeMessage(msg);
        queue = queue
            .then(() => invoke("collab_send", { message }))
            .catch((e) => console.warn("[collab] send failed", e));
    };
}

function createCloser(): () => void {
    let closed = false;
    return () => {
        if (closed) return;
        closed = true;
        void invoke("collab_leave").catch(() => {});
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
    onMessage: (msg: ServerMessage) => void,
): Promise<HostedCollabSession> {
    const started = await invoke<HostStartedPayload>("collab_host", {
        snapshot: JSON.stringify(snapshot),
        idFloor: idFloorFor(snapshot),
        onMessage: listen(onMessage),
    });
    return {
        invite: started.invite,
        connection: {
            welcome: {
                protocol: COLLAB_PROTOCOL_VERSION,
                clientId: started.clientId,
                hostId: started.hostId,
                snapshot,
                backlog: [],
                idBlocks: started.idBlocks,
            },
            send: createSender(),
            close: createCloser(),
        },
    };
}

// Joins the session of `invite`. Resolves with the host's welcome; later
// messages go to `onMessage`.
export function joinCollabSession(
    invite: string,
    onMessage: (msg: ServerMessage) => void,
): Promise<CollabConnection> {
    return new Promise((resolve, reject) => {
        let connection: CollabConnection | null = null;
        let failed = false;
        const close = createCloser();
        const channel = new Channel<string>();
        channel.onmessage = (text) => {
            if (failed) return;
            if (connection !== null) {
                const msg = decodeServerMessage(text);
                if (msg !== null) onMessage(msg);
                else console.warn("[collab] dropped an unreadable message");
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
            resolve(connection);
        };
        invoke("collab_join", {
            invite: invite.trim(),
            onMessage: channel,
        }).catch((e: unknown) => {
            if (connection !== null || failed) return;
            failed = true;
            reject(e instanceof Error ? e : new Error(String(e)));
        });
    });
}
