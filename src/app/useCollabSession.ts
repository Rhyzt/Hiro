import { useEffect, useRef, useState } from "react";
import { applyOps, diffChart } from "../core/collab/chartOps";
import {
    applyLocalChange,
    applyLocalUndo,
    canRedo,
    canUndo,
    createCollabClient,
    receiveBatch,
    receiveIdBlock,
    type CollabClient,
    type LocalChangeResult,
} from "../core/collab/clientState";
import type {
    AssetEntry,
    AssetEvent,
    AssetOffer,
} from "../core/collab/assets";
import { LoopbackSequencer } from "../core/collab/loopback";
import { ensureUniqueNoteIds } from "../core/collab/noteIds";
import type {
    CollabConnection,
    CollabWelcome,
    ServerMessage,
} from "../core/collab/protocol";
import { breakUndoMerge } from "../core/collab/undo";
import type { Chart } from "../core/model";
import {
    hostCollabSession,
    joinCollabSession,
    leaveCollabSession,
    type HostCollabOptions,
} from "../platform/collabTransport";
import { pruneSelectedIds } from "./storage";

// One-way delay of the loopback test mode, so confirmations come back late
// like on a real connection (local edits must still feel instant)
export const LOOPBACK_TEST_LATENCY_MS = 100;

// A guest whose connection dropped rejoins with its invite after each of
// these waits (about 30 s in total), then gives up
export const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
const RECONNECT_TOAST_INTERVAL_MS = 2500;

// loopback: test mode with an in-memory sequencer; host: this Hiro runs the
// sequencer and owns the map file; guest: joined someone else's session
export type CollabRole = "loopback" | "host" | "guest";

// A session start that was abandoned (left, or the map changed) while it was
// still connecting
export class CollabCancelledError extends Error {
    constructor() {
        super("The collab session was cancelled");
        this.name = "CollabCancelledError";
    }
}

export interface CollabCommitOptions {
    mergeKey?: string;
    // Selection the edit asks for (undefined keeps the current one)
    selectedIds?: ReadonlySet<number>;
    // Do nothing when the chart did not change, selection included
    skipUnchanged: boolean;
    breakMerge?: boolean;
    // Chart a precomputed edit was built from (paste, plugin runs): only
    // what it changed is applied, so edits that arrived since are kept
    base?: Chart;
}

export interface CollabLeft {
    chart: Chart;
    selectedIds: ReadonlySet<number>;
    role: CollabRole;
}

export interface UseCollabSessionOptions {
    // Shows a chart and selection in the editor. While a session is active
    // the solo history keeps no steps: Undo / Redo live in the session.
    publish: (chart: Chart, selectedIds: ReadonlySet<number>) => void;
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
    // The session ended from the other side (host left, connection lost)
    onSessionEnded: (left: CollabLeft & { reason: string }) => void;
    // Map files (see core/collab/assets.ts)
    onAssetsChanged: (entries: AssetEntry[]) => void;
    onAssetEvent: (event: AssetEvent) => void;
    onAssetOffer: (offer: AssetOffer) => void;
    onOfferAnswered: (answer: {
        offerId: number;
        accepted: boolean;
        fileName?: string;
        reason?: string;
    }) => void;
    // A guest got back into the session after its connection dropped
    onReconnected: (welcome: CollabWelcome) => void;
}

export interface HostStartResult {
    invite: string;
    // Map files that could not be shared, with the reason
    skipped: string[];
}

export interface JoinResult {
    welcome: CollabWelcome;
    // This guest's folder for the map files
    sessionDir: string;
}

export interface CollabSession {
    active: boolean;
    role: CollabRole | null;
    canUndo: boolean;
    canRedo: boolean;
    // A guest is getting back into the session (edits are paused)
    reconnecting: boolean;
    // For event handlers and async code (does not wait for a render)
    isActive: () => boolean;
    isGuest: () => boolean;
    isHost: () => boolean;
    // A host / join is still connecting
    isStarting: () => boolean;
    startLoopbackTest: (chart: Chart, selectedIds: ReadonlySet<number>) => void;
    // Starts a network session from `chart` and returns its invite.
    // `getLatest` gives the chart once connected, so solo edits made while
    // connecting are sent to the session too.
    startHost: (
        chart: Chart,
        selectedIds: ReadonlySet<number>,
        getLatest: () => Chart,
        hostOptions: HostCollabOptions,
    ) => Promise<HostStartResult>;
    // Joins with an invite; the host's chart is now in the editor
    join: (invite: string) => Promise<JoinResult>;
    // Leaves the session (or cancels a start) and returns what the editor
    // shows, or null when no session was active
    stop: () => CollabLeft | null;
    commit: (change: (c: Chart) => Chart, options: CollabCommitOptions) => void;
    setSelection: (ids: ReadonlySet<number>) => void;
    undo: () => void;
    redo: () => void;
    breakMerge: () => void;
}

interface CollabStatus {
    role: CollabRole | null;
    canUndo: boolean;
    canRedo: boolean;
    reconnecting: boolean;
}

const INACTIVE: CollabStatus = {
    role: null,
    canUndo: false,
    canRedo: false,
    reconnecting: false,
};

// One session, from the moment it starts connecting. Messages for a session
// that is no longer current are dropped; messages that arrive before its
// client exists (or while a guest rejoins) wait in `early`.
interface LiveSession {
    role: CollabRole;
    early: ServerMessage[];
    // Bumped on every rejoin: messages from an older connection (its last
    // "connection lost" included) are dropped
    generation: number;
    // Guests: what a rejoin needs
    invite?: string;
    sessionDir?: string;
    reconnecting?: boolean;
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function sameIds(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
    if (a === b) return true;
    if (a.size !== b.size) return false;
    for (const id of a) if (!b.has(id)) return false;
    return true;
}

// Collaborative editing of the open chart. Every edit runs here instead of
// the snapshot history: it becomes ops, applies to the view at once and goes
// to the sequencer (in memory for the loopback test mode, in Rust for a
// network session).
//
// The session state lives in refs and every step runs outside React state
// updaters: StrictMode calls updaters twice, and sending ops or recording
// Undo must happen once.
export function useCollabSession(
    options: UseCollabSessionOptions,
): CollabSession {
    const publishRef = useRef(options.publish);
    publishRef.current = options.publish;
    const toastRef = useRef(options.showStageToast);
    toastRef.current = options.showStageToast;
    const endedRef = useRef(options.onSessionEnded);
    endedRef.current = options.onSessionEnded;
    const optionsRef = useRef(options);
    optionsRef.current = options;

    const liveRef = useRef<LiveSession | null>(null);
    const clientRef = useRef<CollabClient | null>(null);
    const connectionRef = useRef<CollabConnection | null>(null);
    const selectionRef = useRef<ReadonlySet<number>>(new Set());
    const pausedToastAtRef = useRef(0);
    const [status, setStatus] = useState<CollabStatus>(INACTIVE);

    function syncStatus(client: CollabClient | null) {
        const live = liveRef.current;
        const role = live?.role ?? null;
        const next: CollabStatus =
            client === null || role === null
                ? INACTIVE
                : {
                      role,
                      canUndo: canUndo(client),
                      canRedo: canRedo(client),
                      reconnecting: live?.reconnecting === true,
                  };
        setStatus((prev) =>
            prev.role === next.role &&
            prev.canUndo === next.canUndo &&
            prev.canRedo === next.canRedo &&
            prev.reconnecting === next.reconnecting
                ? prev
                : next,
        );
    }

    // Edits made while a guest rejoins would be lost: refuse them
    function pausedForReconnect(): boolean {
        if (liveRef.current?.reconnecting !== true) return false;
        const now = performance.now();
        if (now - pausedToastAtRef.current > RECONNECT_TOAST_INTERVAL_MS) {
            pausedToastAtRef.current = now;
            toastRef.current(
                "Reconnecting to the session — edits are paused",
                "warn",
            );
        }
        return true;
    }

    function show(client: CollabClient, selection: ReadonlySet<number>) {
        const view = client.state.view;
        const pruned = pruneSelectedIds(view, selection);
        selectionRef.current = pruned;
        publishRef.current(view, pruned);
    }

    function receive(msg: ServerMessage) {
        const client = clientRef.current;
        if (client === null) return;
        switch (msg.type) {
            case "batch":
            case "idBlock": {
                const next =
                    msg.type === "batch"
                        ? receiveBatch(client, msg.batch)
                        : receiveIdBlock(client, msg.block);
                clientRef.current = next;
                if (next.state.view !== client.state.view) {
                    show(next, selectionRef.current);
                }
                syncStatus(next);
                return;
            }
            case "peerJoined":
                toastRef.current(
                    `Mapper #${msg.clientId} joined the session`,
                    "ok",
                );
                return;
            case "peerLeft":
                toastRef.current(
                    `Mapper #${msg.clientId} left the session`,
                    "ok",
                );
                return;
            case "assetsChanged":
                optionsRef.current.onAssetsChanged(msg.entries);
                return;
            case "assetOffer": {
                const { type: _type, ...offer } = msg;
                optionsRef.current.onAssetOffer(offer);
                return;
            }
            case "offerAnswered": {
                const { type: _type, ...answer } = msg;
                optionsRef.current.onOfferAnswered(answer);
                return;
            }
            case "sessionClosed": {
                const live = liveRef.current;
                if (
                    msg.retry === true &&
                    live !== null &&
                    live.role === "guest" &&
                    live.invite !== undefined
                ) {
                    void reconnect(live, msg.reason);
                    return;
                }
                const left = stop();
                if (left !== null)
                    endedRef.current({ ...left, reason: msg.reason });
                return;
            }
        }
    }

    // The listener of one session's connection
    function deliverTo(live: LiveSession) {
        const generation = live.generation;
        return (msg: ServerMessage) => {
            if (liveRef.current !== live || live.generation !== generation) {
                return;
            }
            if (clientRef.current === null || live.reconnecting === true) {
                live.early.push(msg);
            } else receive(msg);
        };
    }

    // Files finished by an older connection are still in the session
    // folder, so their events stay valid across a rejoin
    function deliverAssetTo(live: LiveSession) {
        return (event: AssetEvent) => {
            if (liveRef.current === live) optionsRef.current.onAssetEvent(event);
        };
    }

    // Rejoins with the same invite and session folder. The view keeps the
    // last chart meanwhile; on success it is replaced by the host's chart
    // (Undo starts over, edits the host had not confirmed are lost).
    async function reconnect(live: LiveSession, reason: string) {
        if (live.reconnecting === true || live.invite === undefined) return;
        live.reconnecting = true;
        live.generation++;
        live.early = [];
        connectionRef.current = null;
        syncStatus(clientRef.current);
        toastRef.current(`${reason} — reconnecting…`, "warn");
        await leaveCollabSession();
        for (const delay of RECONNECT_DELAYS_MS) {
            await wait(delay);
            if (liveRef.current !== live) return;
            try {
                const joined = await joinCollabSession(
                    live.invite,
                    deliverTo(live),
                    deliverAssetTo(live),
                    live.sessionDir,
                );
                if (liveRef.current !== live) {
                    joined.connection.close();
                    return;
                }
                live.sessionDir = joined.sessionDir;
                live.reconnecting = false;
                begin(live, joined.connection, selectionRef.current);
                optionsRef.current.onReconnected(joined.connection.welcome);
                toastRef.current(
                    "Reconnected — Undo was reset; edits the host had not received were lost",
                    "ok",
                );
                return;
            } catch (e) {
                if (liveRef.current !== live) return;
                console.warn("[collab] rejoin failed", e);
                await leaveCollabSession();
            }
        }
        if (liveRef.current !== live) return;
        live.reconnecting = false;
        const left = stop();
        if (left !== null) {
            endedRef.current({
                ...left,
                reason: "Could not reconnect to the host",
            });
        }
    }

    function begin(
        live: LiveSession,
        connection: CollabConnection,
        selectedIds: ReadonlySet<number>,
    ) {
        const client = createCollabClient(connection.welcome);
        connectionRef.current = connection;
        clientRef.current = client;
        show(client, selectedIds);
        syncStatus(client);
        const early = live.early.splice(0);
        for (const msg of early) {
            if (liveRef.current !== live) break;
            receive(msg);
        }
    }

    function handle(result: LocalChangeResult | null) {
        if (result === null) return;
        const previous = clientRef.current;
        const connection = connectionRef.current;
        clientRef.current = result.client;
        if (connection !== null) {
            if (result.batch !== null) {
                connection.send({
                    type: "submit",
                    batchId: result.batch.batchId,
                    ops: [...result.batch.ops],
                });
            }
            if (result.requestIdBlock) {
                connection.send({ type: "requestIdBlock" });
            }
        }
        if (result.outOfIds) {
            toastRef.current(
                "Edit not applied — waiting for note ids from the session",
                "warn",
            );
        }
        if (
            result.client.state.view !== previous?.state.view ||
            !sameIds(result.selection, selectionRef.current)
        ) {
            show(result.client, result.selection);
        }
        syncStatus(result.client);
    }

    function startLoopbackTest(chart: Chart, selectedIds: ReadonlySet<number>) {
        if (liveRef.current !== null) return;
        const live: LiveSession = { role: "loopback", early: [], generation: 0 };
        liveRef.current = live;
        const sequencer = new LoopbackSequencer(ensureUniqueNoteIds(chart), {
            latencyMs: LOOPBACK_TEST_LATENCY_MS,
        });
        begin(live, sequencer.connect(deliverTo(live)), selectedIds);
    }

    async function startHost(
        chart: Chart,
        selectedIds: ReadonlySet<number>,
        getLatest: () => Chart,
        hostOptions: HostCollabOptions,
    ): Promise<HostStartResult> {
        if (liveRef.current !== null) {
            throw new Error("A collab session is already active");
        }
        const live: LiveSession = { role: "host", early: [], generation: 0 };
        liveRef.current = live;
        try {
            const snapshot = ensureUniqueNoteIds(chart);
            const hosted = await hostCollabSession(
                snapshot,
                hostOptions,
                deliverTo(live),
            );
            if (liveRef.current !== live) {
                hosted.connection.close();
                throw new CollabCancelledError();
            }
            begin(live, hosted.connection, selectedIds);
            // Solo edits made while the session was starting
            const latest = getLatest();
            if (latest !== chart) commit(() => latest, { skipUnchanged: true });
            return { invite: hosted.invite, skipped: hosted.skipped };
        } catch (e) {
            if (liveRef.current === live) liveRef.current = null;
            throw e;
        }
    }

    async function join(invite: string): Promise<JoinResult> {
        if (liveRef.current !== null) {
            throw new Error("A collab session is already active");
        }
        const live: LiveSession = { role: "guest", early: [], generation: 0, invite };
        liveRef.current = live;
        try {
            const joined = await joinCollabSession(
                invite,
                deliverTo(live),
                deliverAssetTo(live),
            );
            if (liveRef.current !== live) {
                joined.connection.close();
                throw new CollabCancelledError();
            }
            live.sessionDir = joined.sessionDir;
            begin(live, joined.connection, new Set());
            return {
                welcome: joined.connection.welcome,
                sessionDir: joined.sessionDir,
            };
        } catch (e) {
            if (liveRef.current === live) liveRef.current = null;
            throw e;
        }
    }

    function stop(): CollabLeft | null {
        const live = liveRef.current;
        const client = clientRef.current;
        liveRef.current = null;
        connectionRef.current?.close();
        connectionRef.current = null;
        clientRef.current = null;
        syncStatus(null);
        if (live === null || client === null) return null;
        return {
            chart: client.state.view,
            selectedIds: selectionRef.current,
            role: live.role,
        };
    }

    function commit(change: (c: Chart) => Chart, opts: CollabCommitOptions) {
        const client = clientRef.current;
        if (client === null || pausedForReconnect()) return;
        const base = opts.base;
        const rebased =
            base === undefined
                ? change
                : (view: Chart) => {
                      const next = change(base);
                      if (next === base) return view;
                      if (view === base) return next;
                      return applyOps(view, diffChart(base, next));
                  };
        handle(
            applyLocalChange(client, rebased, selectionRef.current, {
                skipUnchanged: opts.skipUnchanged,
                ...(opts.mergeKey !== undefined
                    ? { mergeKey: opts.mergeKey }
                    : {}),
                ...(opts.selectedIds !== undefined
                    ? { nextSelection: opts.selectedIds }
                    : {}),
                ...(opts.breakMerge ? { breakMerge: true } : {}),
            }),
        );
    }

    function setSelection(ids: ReadonlySet<number>) {
        const client = clientRef.current;
        if (client === null || sameIds(ids, selectionRef.current)) return;
        show(client, ids);
    }

    function runUndo(side: "undo" | "redo") {
        const client = clientRef.current;
        if (client === null || pausedForReconnect()) return;
        handle(applyLocalUndo(client, side, selectionRef.current));
    }

    function breakMerge() {
        const client = clientRef.current;
        if (client === null) return;
        clientRef.current = { ...client, undo: breakUndoMerge(client.undo) };
    }

    useEffect(
        () => () => {
            connectionRef.current?.close();
            connectionRef.current = null;
        },
        [],
    );

    return {
        ...status,
        active: status.role !== null,
        isActive: () => clientRef.current !== null,
        isGuest: () =>
            clientRef.current !== null && liveRef.current?.role === "guest",
        isHost: () =>
            clientRef.current !== null && liveRef.current?.role === "host",
        isStarting: () =>
            liveRef.current !== null && clientRef.current === null,
        startLoopbackTest,
        startHost,
        join,
        stop,
        commit,
        setSelection,
        undo: () => runUndo("undo"),
        redo: () => runUndo("redo"),
        breakMerge,
    };
}
