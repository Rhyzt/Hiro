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
import {
    LoopbackSequencer,
    type LoopbackConnection,
} from "../core/collab/loopback";
import { ensureUniqueNoteIds } from "../core/collab/noteIds";
import type { ServerMessage } from "../core/collab/protocol";
import { breakUndoMerge } from "../core/collab/undo";
import type { Chart } from "../core/model";
import { pruneSelectedIds } from "./storage";

// One-way delay of the loopback test mode, so confirmations come back late
// like on a real connection (local edits must still feel instant)
export const LOOPBACK_TEST_LATENCY_MS = 100;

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

export interface UseCollabSessionOptions {
    // Shows a chart and selection in the editor. While a session is active
    // the solo history keeps no steps: Undo / Redo live in the session.
    publish: (chart: Chart, selectedIds: ReadonlySet<number>) => void;
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
}

export interface CollabSession {
    active: boolean;
    canUndo: boolean;
    canRedo: boolean;
    // For event handlers and async code (does not wait for a render)
    isActive: () => boolean;
    startLoopbackTest: (chart: Chart, selectedIds: ReadonlySet<number>) => void;
    // Leaves the session and returns what the editor shows, or null when no
    // session was active
    stop: () => { chart: Chart; selectedIds: ReadonlySet<number> } | null;
    commit: (change: (c: Chart) => Chart, options: CollabCommitOptions) => void;
    setSelection: (ids: ReadonlySet<number>) => void;
    undo: () => void;
    redo: () => void;
    breakMerge: () => void;
}

interface CollabStatus {
    active: boolean;
    canUndo: boolean;
    canRedo: boolean;
}

const INACTIVE: CollabStatus = {
    active: false,
    canUndo: false,
    canRedo: false,
};

function sameIds(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
    if (a === b) return true;
    if (a.size !== b.size) return false;
    for (const id of a) if (!b.has(id)) return false;
    return true;
}

// Collaborative editing of the open chart. Every edit runs here instead of
// the snapshot history: it becomes ops, applies to the view at once and goes
// to the sequencer. Phase 0 only has the loopback test mode (one client, an
// in-memory sequencer), which runs edits through the whole op pipeline.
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

    const clientRef = useRef<CollabClient | null>(null);
    const connectionRef = useRef<LoopbackConnection | null>(null);
    const selectionRef = useRef<ReadonlySet<number>>(new Set());
    const [status, setStatus] = useState<CollabStatus>(INACTIVE);

    function syncStatus(client: CollabClient | null) {
        const next: CollabStatus =
            client === null
                ? INACTIVE
                : {
                      active: true,
                      canUndo: canUndo(client),
                      canRedo: canRedo(client),
                  };
        setStatus((prev) =>
            prev.active === next.active &&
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

    // Registered once per connection: reads only refs
    function onMessage(msg: ServerMessage) {
        const client = clientRef.current;
        if (client === null) return;
        let next: CollabClient;
        if (msg.type === "batch") next = receiveBatch(client, msg.batch);
        else if (msg.type === "idBlock")
            next = receiveIdBlock(client, msg.block);
        else return;
        clientRef.current = next;
        if (next.state.view !== client.state.view) {
            show(next, selectionRef.current);
        }
        syncStatus(next);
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
        if (clientRef.current !== null) return;
        const sequencer = new LoopbackSequencer(ensureUniqueNoteIds(chart), {
            latencyMs: LOOPBACK_TEST_LATENCY_MS,
        });
        const connection = sequencer.connect(onMessage);
        const client = createCollabClient(connection.welcome);
        connectionRef.current = connection;
        clientRef.current = client;
        show(client, selectedIds);
        syncStatus(client);
    }

    function stop() {
        const client = clientRef.current;
        if (client === null) return null;
        connectionRef.current?.close();
        connectionRef.current = null;
        clientRef.current = null;
        syncStatus(null);
        return { chart: client.state.view, selectedIds: selectionRef.current };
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
        isActive: () => clientRef.current !== null,
        startLoopbackTest,
        stop,
        commit,
        setSelection,
        undo: () => runUndo("undo"),
        redo: () => runUndo("redo"),
        breakMerge,
    };
}
