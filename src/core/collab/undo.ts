// Local Undo / Redo while mapping together.
//
// The solo history stores whole chart snapshots, so undoing would also throw
// away what the other mappers did. Here every local edit stores the ops that
// revert it. Undo sends those ops as a new edit, minus the ones that write
// an entity (note, section, list, field) another mapper changed after this
// edit: their newer change wins. Remote edits never enter this stack.

import { MAX_UNDO_STEPS } from "../history";
import {
    entityParentKey,
    isParentEntityKey,
    opEntityKey,
    type ChartOp,
} from "./chartOps";

const DEFAULT_MERGE_WINDOW_MS = 600;

export interface UndoEntry {
    // Applied in order to revert the edit
    ops: readonly ChartOp[];
    // Entities the ops write
    keys: ReadonlySet<string>;
    // Entities another mapper changed since: their ops are left out
    skipped: ReadonlySet<string>;
    // Selection to restore with this entry
    selection: ReadonlySet<number>;
    // Name of the edit (History panel)
    label?: string;
    // Batches that sent the edit this entry reverts: if the sequencer
    // refuses them (dropBatch), the edit never happened
    batchIds?: readonly number[];
    // An entry pushed by an Undo / Redo: the entry that Undo / Redo took, to
    // put back where it was if its batch is refused
    restore?: { side: UndoSide; entry: UndoEntry };
}

export interface OpUndoStack {
    undo: readonly UndoEntry[];
    redo: readonly UndoEntry[];
    lastMergeKey?: string;
    lastCommitAt?: number;
}

export interface RecordOptions {
    mergeKey?: string;
    nowMs?: number;
    mergeWindowMs?: number;
    label?: string;
    // Batch that sent the edit
    batchId?: number;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

export function createOpUndo(): OpUndoStack {
    return { undo: [], redo: [] };
}

interface EntryLinks {
    batchId?: number;
    restore?: { side: UndoSide; entry: UndoEntry };
}

function entryFor(
    ops: readonly ChartOp[],
    selection: ReadonlySet<number>,
    label?: string,
    links?: EntryLinks,
): UndoEntry {
    return {
        ops,
        keys: new Set(ops.map(opEntityKey)),
        skipped: EMPTY_KEYS,
        selection,
        ...(label !== undefined ? { label } : {}),
        ...(links?.batchId !== undefined ? { batchIds: [links.batchId] } : {}),
        ...(links?.restore !== undefined ? { restore: links.restore } : {}),
    };
}

function capped(entries: UndoEntry[]): UndoEntry[] {
    return entries.length > MAX_UNDO_STEPS
        ? entries.slice(entries.length - MAX_UNDO_STEPS)
        : entries;
}

// Records a local edit. `inverse` reverts it and `selection` is the
// selection before it. Clears Redo. Within the merge window, edits with the
// same mergeKey (drags, sliders) fold into one step that reverts all of them.
export function recordEdit(
    stack: OpUndoStack,
    inverse: readonly ChartOp[],
    selection: ReadonlySet<number>,
    options?: RecordOptions,
): OpUndoStack {
    if (inverse.length === 0) return stack;
    const mergeKey = options?.mergeKey;
    const nowMs = options?.nowMs ?? Date.now();
    const windowMs = options?.mergeWindowMs ?? DEFAULT_MERGE_WINDOW_MS;
    const top = stack.undo[stack.undo.length - 1];
    const canMerge =
        top !== undefined &&
        mergeKey !== undefined &&
        stack.lastMergeKey === mergeKey &&
        stack.lastCommitAt !== undefined &&
        nowMs >= stack.lastCommitAt &&
        nowMs - stack.lastCommitAt <= windowMs;
    const mergeState =
        mergeKey !== undefined
            ? { lastMergeKey: mergeKey, lastCommitAt: nowMs }
            : {};

    if (canMerge) {
        // The newest edit is reverted first, then the older ones
        const ops = [...inverse, ...top.ops];
        const batchIds = [
            ...(top.batchIds ?? []),
            ...(options?.batchId !== undefined ? [options.batchId] : []),
        ];
        const merged: UndoEntry = {
            ops,
            keys: new Set([...top.keys, ...inverse.map(opEntityKey)]),
            skipped: top.skipped,
            selection: top.selection,
            ...(top.label !== undefined ? { label: top.label } : {}),
            ...(batchIds.length > 0 ? { batchIds } : {}),
        };
        return {
            undo: [...stack.undo.slice(0, -1), merged],
            redo: [],
            ...mergeState,
        };
    }
    return {
        undo: capped([
            ...stack.undo,
            entryFor(inverse, selection, options?.label, {
                ...(options?.batchId !== undefined
                    ? { batchId: options.batchId }
                    : {}),
            }),
        ]),
        redo: [],
        ...mergeState,
    };
}

// Closes the merge window (Save, plugin runs) so the next edit is a new step
export function breakUndoMerge(stack: OpUndoStack): OpUndoStack {
    if (stack.lastMergeKey === undefined && stack.lastCommitAt === undefined) {
        return stack;
    }
    return { undo: stack.undo, redo: stack.redo };
}

// The remote keys, plus what relates them to entities written whole (see
// entityParentKey): a list item written remotely also counts as a write to
// its whole list, and a list written whole remotely hits every item of it
interface RemoteKeys {
    keys: ReadonlySet<string>;
    // Whole entities that hold a remote key
    parents: ReadonlySet<string>;
    // Remote keys that are whole entities holding others
    wholes: ReadonlySet<string>;
}

function remoteKeysOf(keys: ReadonlySet<string>): RemoteKeys {
    const parents = new Set<string>();
    const wholes = new Set<string>();
    for (const key of keys) {
        const parent = entityParentKey(key);
        if (parent !== null) parents.add(parent);
        if (isParentEntityKey(key)) wholes.add(key);
    }
    return { keys, parents, wholes };
}

function markEntries(
    entries: readonly UndoEntry[],
    remote: RemoteKeys,
): readonly UndoEntry[] {
    const { keys, parents, wholes } = remote;
    let out: UndoEntry[] | null = null;
    entries.forEach((entry, i) => {
        let hits: Set<string> | null = null;
        const hit = (key: string) => {
            if (!entry.skipped.has(key)) {
                (hits ??= new Set(entry.skipped)).add(key);
            }
        };
        const [small, large] =
            entry.keys.size <= keys.size
                ? [entry.keys, keys]
                : [keys, entry.keys];
        for (const key of small) {
            if (large.has(key)) hit(key);
        }
        for (const parent of parents) {
            if (entry.keys.has(parent)) hit(parent);
        }
        if (wholes.size > 0) {
            for (const key of entry.keys) {
                const parent = entityParentKey(key);
                if (parent !== null && wholes.has(parent)) hit(key);
            }
        }
        if (hits !== null) {
            out ??= [...entries];
            out[i] = { ...entry, skipped: hits };
        }
    });
    return out ?? entries;
}

// Another mapper's edit (already applied) wrote these entities
export function markRemote(
    stack: OpUndoStack,
    keys: Iterable<string>,
): OpUndoStack {
    const set = keys instanceof Set ? (keys as Set<string>) : new Set(keys);
    if (set.size === 0) return stack;
    const remote = remoteKeysOf(set);
    const undo = markEntries(stack.undo, remote);
    const redo = markEntries(stack.redo, remote);
    if (undo === stack.undo && redo === stack.redo) return stack;
    return { ...stack, undo, redo };
}

export type UndoSide = "undo" | "redo";

export interface TakenEntry {
    stack: OpUndoStack;
    entry: UndoEntry;
    // The entry's ops without the skipped entities
    ops: ChartOp[];
}

// Pops the newest entry of `side`. Also closes the merge window.
export function takeEntry(
    stack: OpUndoStack,
    side: UndoSide,
): TakenEntry | null {
    const list = stack[side];
    const entry = list[list.length - 1];
    if (entry === undefined) return null;
    const rest = list.slice(0, -1);
    const ops =
        entry.skipped.size === 0
            ? [...entry.ops]
            : entry.ops.filter((op) => !entry.skipped.has(opEntityKey(op)));
    return {
        stack:
            side === "undo"
                ? { undo: rest, redo: stack.redo }
                : { undo: stack.undo, redo: rest },
        entry,
        ops,
    };
}

// Pushes what reverts an Undo (onto Redo) or a Redo (onto Undo), keeping the
// other side as it is
export function pushEntry(
    stack: OpUndoStack,
    side: UndoSide,
    ops: readonly ChartOp[],
    selection: ReadonlySet<number>,
    label?: string,
    links?: EntryLinks,
): OpUndoStack {
    if (ops.length === 0) return stack;
    const entry = entryFor(ops, selection, label, links);
    return side === "undo"
        ? { undo: capped([...stack.undo, entry]), redo: stack.redo }
        : { undo: stack.undo, redo: capped([...stack.redo, entry]) };
}

// The sequencer refused batch `batchId` (this client became a viewer while
// it was on its way): the edit it sent never happened. Its own entry goes;
// if it came from an Undo / Redo, the entry that one took goes back. A
// merged entry stays (reverting the refused part does nothing).
export function dropBatch(stack: OpUndoStack, batchId: number): OpUndoStack {
    const restored: { side: UndoSide; entry: UndoEntry }[] = [];
    const prune = (entries: readonly UndoEntry[]): readonly UndoEntry[] => {
        let changed = false;
        const out: UndoEntry[] = [];
        for (const entry of entries) {
            const ids = entry.batchIds;
            if (ids === undefined || !ids.includes(batchId)) {
                out.push(entry);
                continue;
            }
            changed = true;
            if (ids.length === 1) {
                if (entry.restore !== undefined) restored.push(entry.restore);
                continue;
            }
            out.push({ ...entry, batchIds: ids.filter((id) => id !== batchId) });
        }
        return changed ? out : entries;
    };
    let undo = prune(stack.undo);
    let redo = prune(stack.redo);
    if (undo === stack.undo && redo === stack.redo) return stack;
    for (const { side, entry } of restored) {
        if (side === "undo") undo = capped([...undo, entry]);
        else redo = capped([...redo, entry]);
    }
    return { ...stack, undo, redo };
}

// Batch ids of the entries after a rejoin: resent batches got new ids
// (`renamed`), the others are confirmed and can no longer be refused
export function remapBatchIds(
    stack: OpUndoStack,
    renamed: ReadonlyMap<number, number>,
): OpUndoStack {
    const remapEntry = (entry: UndoEntry): UndoEntry => {
        if (entry.batchIds === undefined && entry.restore === undefined) {
            return entry;
        }
        const { batchIds: oldIds, restore, ...rest } = entry;
        const ids = (oldIds ?? []).flatMap((id) => {
            const next = renamed.get(id);
            return next === undefined ? [] : [next];
        });
        return {
            ...rest,
            ...(ids.length > 0 ? { batchIds: ids } : {}),
            ...(restore !== undefined
                ? { restore: { ...restore, entry: remapEntry(restore.entry) } }
                : {}),
        };
    };
    const remap = (entries: readonly UndoEntry[]): readonly UndoEntry[] => {
        let changed = false;
        const out = entries.map((entry) => {
            const next = remapEntry(entry);
            if (next !== entry) changed = true;
            return next;
        });
        return changed ? out : entries;
    };
    const undo = remap(stack.undo);
    const redo = remap(stack.redo);
    return undo === stack.undo && redo === stack.redo
        ? stack
        : { ...stack, undo, redo };
}
