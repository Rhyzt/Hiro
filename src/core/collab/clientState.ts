// What one collab client knows about the shared chart.
//
// `confirmed` is the chart after every batch the sequencer has delivered so
// far, in sequence order: it is identical on every client. `pending` holds
// this client's batches that were sent but have not come back yet, and
// `view` (what the editor shows) is `confirmed` with `pending` applied on
// top. Local edits apply to the view at once; when another client's batch
// arrives it goes into `confirmed` and the pending batches are replayed over
// it (rebase). Ops are last-writer-wins per entity, so no transform is needed.

import type { Chart } from "../model";
import {
    applyOps,
    applyOpsWithReport,
    diffChart,
    opEntityKey,
    validateOp,
    type ApplyContext,
    type ChartOp,
} from "./chartOps";
import {
    addIdBlock,
    availableIds,
    createIdAllocator,
    remapNewNoteIds,
    remapNewSectionIds,
    type IdAllocator,
    type IdBlock,
} from "./noteIds";
import {
    ID_BLOCK_SIZE,
    batchFits,
    type ClientId,
    type CollabWelcome,
    type SequencedBatch,
} from "./protocol";
import {
    breakUndoMerge,
    createOpUndo,
    dropBatch,
    markRemote,
    pushEntry,
    rebaseBatches,
    remapBatchIds,
    recordEdit,
    settleBatch,
    takeEntry,
    type OpUndoStack,
} from "./undo";
import { describeOps } from "../historyLabels";

export interface PendingBatch {
    batchId: number;
    ops: readonly ChartOp[];
}

export interface ClientState {
    clientId: ClientId;
    hostId: ClientId;
    // This client's uid (section locks and assignments are checked with it)
    uid: string;
    confirmed: Chart;
    confirmedSeq: number;
    pending: readonly PendingBatch[];
    view: Chart;
    nextBatchId: number;
    // Batches that arrived ahead of a missing sequence number
    early: ReadonlyMap<number, SequencedBatch>;
}

function contextFor(
    state: ClientState,
    clientId: ClientId,
    uid: string,
): ApplyContext {
    return { fromHost: clientId === state.hostId, uid };
}

function ownContext(state: ClientState): ApplyContext {
    return contextFor(state, state.clientId, state.uid);
}

// Adds the entity keys of another client's ops to `out`. Ops that fail
// validation are skipped, as applyOps skips them: a malformed op (e.g. a
// noteAdd without its note) must not throw and stall every client.
function pushRemoteKeys(
    out: string[],
    ops: readonly ChartOp[],
    ctx: ApplyContext,
): void {
    for (const op of ops) {
        if (validateOp(op, ctx)) out.push(opEntityKey(op));
    }
}

// This client's uid as the welcome lists it
export function welcomeUid(welcome: CollabWelcome): string {
    return welcome.peers.find((p) => p.clientId === welcome.clientId)?.uid ?? "";
}

export function createClientState(welcome: CollabWelcome): ClientState {
    const base: ClientState = {
        clientId: welcome.clientId,
        hostId: welcome.hostId,
        uid: welcomeUid(welcome),
        confirmed: welcome.snapshot,
        // The snapshot is the chart after this sequence number
        confirmedSeq: welcome.baseSeq,
        pending: [],
        view: welcome.snapshot,
        nextBatchId: 1,
        early: new Map(),
    };
    let state = base;
    for (const batch of welcome.backlog) state = receive(state, batch).state;
    return state;
}

// Applies a local edit to the view and queues it. Returns no batch when the
// ops changed nothing (all of them were no-ops, invalid or refused).
// `refused`: ops skipped because they touch sections this client may not
// edit (locked, or assigned to others). `tooLarge`: the ops do not fit in
// one batch (batchFits); nothing was applied, since the sequencer would
// never confirm them and this view would differ from everyone else's.
export function localEdit(
    state: ClientState,
    ops: readonly ChartOp[],
): {
    state: ClientState;
    batch: PendingBatch | null;
    refused: number;
    tooLarge?: boolean;
} {
    if (ops.length === 0) return { state, batch: null, refused: 0 };
    if (!batchFits(ops)) {
        return { state, batch: null, refused: 0, tooLarge: true };
    }
    const { chart: view, refused } = applyOpsWithReport(
        state.view,
        ops,
        ownContext(state),
    );
    if (view === state.view) return { state, batch: null, refused };
    const batch: PendingBatch = { batchId: state.nextBatchId, ops };
    return {
        state: {
            ...state,
            view,
            pending: [...state.pending, batch],
            nextBatchId: state.nextBatchId + 1,
        },
        batch,
        refused,
    };
}

// `inverses` gets the ops that revert each pending batch where it is now
function replay(
    state: ClientState,
    confirmed: Chart,
    inverses?: Map<number, readonly ChartOp[]>,
): Chart {
    const ctx = ownContext(state);
    let view = confirmed;
    for (const batch of state.pending) {
        const before = view;
        view = applyOps(view, batch.ops, ctx);
        inverses?.set(batch.batchId, diffChart(view, before));
    }
    return view;
}

// What the batches applied by one receive call do to the Undo steps, in
// order
export type UndoChange =
    // Another client's batch wrote `keys` before our `pending` batches
    | { kind: "remote"; keys: string[]; pending: ReadonlySet<number> }
    // Our batches now revert with these ops
    | { kind: "rebased"; inverses: ReadonlyMap<number, readonly ChartOp[]> }
    // Our batch was sequenced
    | { kind: "sequenced"; batchId: number };

function applyUndoChanges(
    stack: OpUndoStack,
    changes: readonly UndoChange[],
): OpUndoStack {
    let out = stack;
    for (const change of changes) {
        switch (change.kind) {
            case "remote":
                out = markRemote(out, change.keys, change.pending);
                break;
            case "rebased":
                out = rebaseBatches(out, change.inverses);
                break;
            case "sequenced":
                out = settleBatch(out, change.batchId);
                break;
        }
    }
    return out;
}

export interface ReceiveResult {
    state: ClientState;
    undoChanges: UndoChange[];
}

// Takes one batch from the sequencer (any order; duplicates are ignored) and
// applies every batch that is now next in sequence.
export function receive(
    state: ClientState,
    batch: SequencedBatch,
): ReceiveResult {
    if (batch.seq <= state.confirmedSeq || state.early.has(batch.seq)) {
        return { state, undoChanges: [] };
    }
    const early = new Map(state.early);
    early.set(batch.seq, batch);

    let confirmed = state.confirmed;
    let confirmedSeq = state.confirmedSeq;
    let pending = state.pending;
    let mustReplay = false;
    const undoChanges: UndoChange[] = [];

    for (;;) {
        const next = early.get(confirmedSeq + 1);
        if (next === undefined) break;
        early.delete(next.seq);
        confirmedSeq = next.seq;
        const before = confirmed;
        confirmed = applyOps(
            confirmed,
            next.ops,
            contextFor(state, next.clientId, next.uid),
        );

        if (next.clientId === state.clientId) {
            const index = pending.findIndex((p) => p.batchId === next.batchId);
            if (index > 0 || (index === 0 && mustReplay)) {
                // The view was not replayed over what came before it yet
                undoChanges.push({
                    kind: "rebased",
                    inverses: new Map([
                        [next.batchId, diffChart(confirmed, before)],
                    ]),
                });
            }
            if (index >= 0) {
                undoChanges.push({ kind: "sequenced", batchId: next.batchId });
            }
            if (index === 0) {
                // Our oldest batch came back: the view already has it
                pending = pending.slice(1);
                continue;
            }
            if (index > 0) pending = pending.filter((_, i) => i !== index);
            mustReplay = true;
            continue;
        }
        const keys: string[] = [];
        pushRemoteKeys(
            keys,
            next.ops,
            contextFor(state, next.clientId, next.uid),
        );
        undoChanges.push({
            kind: "remote",
            keys,
            pending: new Set(pending.map((p) => p.batchId)),
        });
        if (confirmed !== before) mustReplay = true;
    }

    const updated: ClientState = {
        ...state,
        confirmed,
        confirmedSeq,
        pending,
        early,
    };
    // Without remote changes the view is unchanged: keep the same object so
    // the editor does not redraw (and a saved chart stays saved)
    if (!mustReplay) return { state: updated, undoChanges };
    const inverses = new Map<number, readonly ChartOp[]>();
    const view = replay(updated, confirmed, inverses);
    undoChanges.push({ kind: "rebased", inverses });
    return { state: { ...updated, view }, undoChanges };
}

// --- One client as the editor uses it: state + local Undo + id blocks ---

export interface CollabClient {
    state: ClientState;
    undo: OpUndoStack;
    ids: IdAllocator;
    // A new id block was requested and has not arrived yet
    idBlockRequested: boolean;
}

export function createCollabClient(welcome: CollabWelcome): CollabClient {
    return {
        state: createClientState(welcome),
        undo: createOpUndo(),
        ids: createIdAllocator(welcome.idBlocks),
        idBlockRequested: false,
    };
}

// The host checkpoints its confirmed chart (CollabConnection.checkpoint)
// after this many batches, or once CHECKPOINT_IDLE_BATCHES piled up and no
// batch came for CHECKPOINT_IDLE_MS
export const CHECKPOINT_EVERY_BATCHES = 500;
export const CHECKPOINT_IDLE_BATCHES = 100;
export const CHECKPOINT_IDLE_MS = 5000;

// When the next checkpoint is due, from the batches confirmed since the
// last one: now, once the session goes idle, or not yet
export function checkpointDue(
    confirmedSeq: number,
    checkpointSeq: number,
): "now" | "whenIdle" | null {
    const since = confirmedSeq - checkpointSeq;
    if (since >= CHECKPOINT_EVERY_BATCHES) return "now";
    if (since >= CHECKPOINT_IDLE_BATCHES) return "whenIdle";
    return null;
}

export interface RejoinResult {
    client: CollabClient;
    // Edits the host never received, to send again
    resend: PendingBatch[];
}

// A guest got back into the same session on a new connection (a new client
// id). It keeps its Undo history, and the edits it had sent but not seen
// confirmed are sorted out: those the host sequenced before the connection
// dropped come back in the backlog under the old client id, the others are
// applied again and sent again. Note ids in them stay valid: blocks are
// never handed out twice in a session.
//
// Returns null when that cannot be told apart: the welcome starts from a
// checkpoint newer than what this client had confirmed (the batches in
// between are gone), it comes from another session, or for another uid.
export function rejoinCollabClient(
    old: CollabClient,
    welcome: CollabWelcome,
): RejoinResult | null {
    const prev = old.state;
    if (welcomeUid(welcome) !== prev.uid || welcome.baseSeq > prev.confirmedSeq) {
        return null;
    }
    let lastSeq = welcome.baseSeq;
    for (const b of welcome.backlog) lastSeq = Math.max(lastSeq, b.seq);
    // Sequence numbers never go back within a session
    if (lastSeq < prev.confirmedSeq) return null;

    // What the old connection missed, taken as if it had come through it:
    // tells which of our batches were sequenced and where, for Undo
    const missed = welcome.backlog.filter((b) => b.seq > prev.confirmedSeq);
    const caughtUp: ReceiveResult =
        missed.length === 0
            ? { state: prev, undoChanges: [] }
            : receive(
                  {
                      ...prev,
                      early: new Map(missed.slice(1).map((b) => [b.seq, b])),
                  },
                  missed[0],
              );
    let undo = applyUndoChanges(old.undo, caughtUp.undoChanges);

    let state = createClientState(welcome);
    const resend: PendingBatch[] = [];
    // Resent batches get new ids: Undo entries follow them (dropBatch)
    const renamed = new Map<number, number>();
    for (const pending of caughtUp.state.pending) {
        const edited = localEdit(state, pending.ops);
        state = edited.state;
        if (edited.batch !== null) {
            resend.push(edited.batch);
            renamed.set(pending.batchId, edited.batch.batchId);
        } else {
            // It changes nothing anymore and is not sent again
            undo = settleBatch(undo, pending.batchId);
        }
    }
    return {
        client: {
            state,
            undo: remapBatchIds(breakUndoMerge(undo), renamed),
            ids: createIdAllocator(welcome.idBlocks),
            idBlockRequested: false,
        },
        resend,
    };
}

export interface LocalChangeOptions {
    mergeKey?: string;
    // Selection the tool asked for (ids as the tool created them)
    nextSelection?: ReadonlySet<number>;
    // Do nothing at all when the chart did not change (selection included)
    skipUnchanged: boolean;
    breakMerge?: boolean;
    nowMs?: number;
    // Not an Undo step (the map file itself changed, e.g. a difficulty was
    // added to the .sm on disk): older steps stop reverting what it wrote,
    // like after another mapper's edit
    skipUndo?: boolean;
    // Name of the Undo step (described from the edit's ops when absent)
    label?: string;
}

export interface LocalChangeResult {
    client: CollabClient;
    // Batch to send to the sequencer (null: nothing to send)
    batch: PendingBatch | null;
    // Selection after the change, not pruned yet
    selection: ReadonlySet<number>;
    // Ask the sequencer for another id block
    requestIdBlock: boolean;
    // The edit was refused: not enough reserved ids for its new notes
    outOfIds?: boolean;
    // The edit was refused: too large to send as one batch
    tooLarge?: boolean;
    // Parts of the edit skipped: they touch sections this client may not
    // edit (locked, or assigned to other mappers)
    refused?: number;
}

function mapSelection(
    ids: ReadonlySet<number>,
    idMap: ReadonlyMap<number, number>,
): ReadonlySet<number> {
    if (idMap.size === 0) return ids;
    const out = new Set<number>();
    for (const id of ids) out.add(idMap.get(id) ?? id);
    return out;
}

function needsIdBlock(client: CollabClient): {
    client: CollabClient;
    request: boolean;
} {
    if (client.idBlockRequested || availableIds(client.ids) >= ID_BLOCK_SIZE) {
        return { client, request: false };
    }
    return { client: { ...client, idBlockRequested: true }, request: true };
}

// Runs a local edit: `change` gets the current view. New notes and sections
// get session-unique ids, the edit becomes ops, the view updates at once and
// the ops that revert it go to the Undo stack.
export function applyLocalChange(
    client: CollabClient,
    change: (chart: Chart) => Chart,
    selection: ReadonlySet<number>,
    options: LocalChangeOptions,
): LocalChangeResult | null {
    const prev = client.state.view;
    const selectionOnly = (): LocalChangeResult | null =>
        options.skipUnchanged || options.nextSelection === undefined
            ? null
            : {
                  client,
                  batch: null,
                  selection: options.nextSelection,
                  requestIdBlock: false,
              };

    const raw = change(prev);
    if (raw === prev) return selectionOnly();

    const notes = remapNewNoteIds(prev, raw, client.ids);
    const sections =
        notes && remapNewSectionIds(prev, notes.chart, notes.allocator);
    if (notes === null || sections === null) {
        const asked = needsIdBlock(client);
        return {
            client: asked.client,
            batch: null,
            selection,
            requestIdBlock: asked.request,
            outOfIds: true,
        };
    }

    const ops = diffChart(prev, sections.chart);
    const edited = localEdit(client.state, ops);
    if (edited.tooLarge) {
        return {
            client,
            batch: null,
            selection,
            requestIdBlock: false,
            tooLarge: true,
        };
    }
    if (edited.batch === null) {
        if (edited.refused === 0) return selectionOnly();
        return {
            client,
            batch: null,
            selection,
            requestIdBlock: false,
            refused: edited.refused,
        };
    }

    // Reverts what was actually applied (invalid ops were skipped)
    const inverse = diffChart(edited.state.view, prev);
    let undo = options.skipUndo
        ? markRemote(client.undo, inverse.map(opEntityKey))
        : recordEdit(client.undo, inverse, selection, {
              ...(options.mergeKey !== undefined
                  ? { mergeKey: options.mergeKey }
                  : {}),
              ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
              label: options.label ?? describeOps(ops),
              batchId: edited.batch.batchId,
          });
    if (options.breakMerge) undo = breakUndoMerge(undo);

    const asked = needsIdBlock({
        ...client,
        state: edited.state,
        undo,
        ids: sections.allocator,
    });
    return {
        client: asked.client,
        batch: edited.batch,
        selection:
            options.nextSelection !== undefined
                ? mapSelection(options.nextSelection, notes.idMap)
                : selection,
        requestIdBlock: asked.request,
        ...(edited.refused > 0 ? { refused: edited.refused } : {}),
    };
}

// Undo (side "undo") or Redo (side "redo") of the newest local step
export function applyLocalUndo(
    client: CollabClient,
    side: "undo" | "redo",
    selection: ReadonlySet<number>,
): LocalChangeResult | null {
    const taken = takeEntry(client.undo, side);
    if (taken === null) return null;
    const prev = client.state.view;
    // `refused`: the step touches a section locked (or assigned away) since
    const { chart: target, refused } = applyOpsWithReport(
        prev,
        taken.ops,
        ownContext(client.state),
    );
    const edited = localEdit(client.state, diffChart(prev, target));
    // Too large to send: the step stays where it was
    if (edited.tooLarge) {
        return {
            client,
            batch: null,
            selection,
            requestIdBlock: false,
            tooLarge: true,
        };
    }
    // Reverting this step goes to the other side (nothing if it was a no-op)
    const inverse =
        edited.batch === null ? [] : diffChart(edited.state.view, prev);
    const undo = pushEntry(
        taken.stack,
        side === "undo" ? "redo" : "undo",
        inverse,
        selection,
        taken.entry.label,
        edited.batch === null
            ? undefined
            : {
                  batchId: edited.batch.batchId,
                  // Back where it was if the sequencer refuses the batch
                  restore: { side, entry: taken.entry },
              },
    );
    return {
        client: { ...client, state: edited.state, undo },
        batch: edited.batch,
        selection: taken.entry.selection,
        requestIdBlock: false,
        ...(refused > 0 ? { refused } : {}),
    };
}

export function receiveBatch(
    client: CollabClient,
    batch: SequencedBatch,
): CollabClient {
    const { state, undoChanges } = receive(client.state, batch);
    if (state === client.state) return client;
    return {
        ...client,
        state,
        undo: applyUndoChanges(client.undo, undoChanges),
    };
}

// The sequencer refused one of this client's batches (it is a viewer now):
// the batch leaves the pending ones and the view is rebuilt without it.
// The Undo step it recorded goes too (dropBatch), and the later ones revert
// to what is there without it.
export function rejectBatch(client: CollabClient, batchId: number): CollabClient {
    const state = client.state;
    if (!state.pending.some((p) => p.batchId === batchId)) return client;
    const pending = state.pending.filter((p) => p.batchId !== batchId);
    const updated: ClientState = { ...state, pending };
    const inverses = new Map<number, readonly ChartOp[]>();
    const view = replay(updated, state.confirmed, inverses);
    return {
        ...client,
        state: { ...updated, view },
        undo: rebaseBatches(dropBatch(client.undo, batchId), inverses),
    };
}

export function receiveIdBlock(
    client: CollabClient,
    block: IdBlock,
): CollabClient {
    return {
        ...client,
        ids: addIdBlock(client.ids, block),
        idBlockRequested: false,
    };
}

export function canUndo(client: CollabClient): boolean {
    return client.undo.undo.length > 0;
}

export function canRedo(client: CollabClient): boolean {
    return client.undo.redo.length > 0;
}
