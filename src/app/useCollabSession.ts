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
import { LoopbackSequencer } from "../core/collab/loopback";
import { ensureUniqueNoteIds } from "../core/collab/noteIds";
import type { CollabConnection, ServerMessage } from "../core/collab/protocol";
import { breakUndoMerge } from "../core/collab/undo";
import type { Chart } from "../core/model";
import {
    hostCollabSession,
    joinCollabSession,
} from "../platform/collabTransport";
import { pruneSelectedIds } from "./storage";

// One-way delay of the loopback test mode, so confirmations come back late
// like on a real connection (local edits must still feel instant)
export const LOOPBACK_TEST_LATENCY_MS = 100;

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
}

export interface CollabSession {
    active: boolean;
    role: CollabRole | null;
    canUndo: boolean;
    canRedo: boolean;
    // For event handlers and async code (does not wait for a render)
    isActive: () => boolean;
    isGuest: () => boolean;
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
    ) => Promise<string>;
    // Joins with an invite; returns the host's chart (now in the editor)
    join: (invite: string) => Promise<Chart>;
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
}

const INACTIVE: CollabStatus = {
    role: null,
    canUndo: false,
    canRedo: false,
};

// One session, from the moment it starts connecting. Messages for a session
// that is no longer current are dropped; messages that arrive before its
// client exists wait in `early`.
interface LiveSession {
    role: CollabRole;
    early: ServerMessage[];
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

    const liveRef = useRef<LiveSession | null>(null);
    const clientRef = useRef<CollabClient | null>(null);
    const connectionRef = useRef<CollabConnection | null>(null);
    const selectionRef = useRef<ReadonlySet<number>>(new Set());
    const [status, setStatus] = useState<CollabStatus>(INACTIVE);

    function syncStatus(client: CollabClient | null) {
        const role = liveRef.current?.role ?? null;
        const next: CollabStatus =
            client === null || role === null
                ? INACTIVE
                : {
                      role,
                      canUndo: canUndo(client),
                      canRedo: canRedo(client),
                  };
        setStatus((prev) =>
            prev.role === next.role &&
            prev.canUndo === next.canUndo &&
            prev.canRedo === next.canRedo
                ? prev
                : next,
        );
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
            case "sessionClosed": {
                const left = stop();
                if (left !== null)
                    endedRef.current({ ...left, reason: msg.reason });
                return;
            }
        }
    }

    // The listener of one session's connection
    function deliverTo(live: LiveSession) {
        return (msg: ServerMessage) => {
            if (liveRef.current !== live) return;
            if (clientRef.current === null) live.early.push(msg);
            else receive(msg);
        };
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
        const live: LiveSession = { role: "loopback", early: [] };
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
    ): Promise<string> {
        if (liveRef.current !== null) {
            throw new Error("A collab session is already active");
        }
        const live: LiveSession = { role: "host", early: [] };
        liveRef.current = live;
        try {
            const snapshot = ensureUniqueNoteIds(chart);
            const hosted = await hostCollabSession(snapshot, deliverTo(live));
            if (liveRef.current !== live) {
                hosted.connection.close();
                throw new CollabCancelledError();
            }
            begin(live, hosted.connection, selectedIds);
            // Solo edits made while the session was starting
            const latest = getLatest();
            if (latest !== chart) commit(() => latest, { skipUnchanged: true });
            return hosted.invite;
        } catch (e) {
            if (liveRef.current === live) liveRef.current = null;
            throw e;
        }
    }

    async function join(invite: string): Promise<Chart> {
        if (liveRef.current !== null) {
            throw new Error("A collab session is already active");
        }
        const live: LiveSession = { role: "guest", early: [] };
        liveRef.current = live;
        try {
            const connection = await joinCollabSession(invite, deliverTo(live));
            if (liveRef.current !== live) {
                connection.close();
                throw new CollabCancelledError();
            }
            begin(live, connection, new Set());
            return connection.welcome.snapshot;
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
        if (client === null) return;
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
        if (client === null) return;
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
