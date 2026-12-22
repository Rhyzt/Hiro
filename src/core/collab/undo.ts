// Local Undo / Redo while mapping together.
//
// The solo history stores whole chart snapshots, so undoing would also throw
// away what the other mappers did. Here every local edit stores the ops that
// revert it. Undo sends those ops as a new edit, minus the ones that write
// an entity (note, section, list, field) another mapper changed after this
// edit: their newer change wins. Remote edits never enter this stack.
//
// "After" is the order of the sequencer. A remote edit that got there before
// one of ours still on its way is older than it, even if we saw it later: the
// ops that revert ours are then worked out again on top of it (rebaseBatches).

import { MAX_UNDO_STEPS } from "../history";
import {
    entityParentKey,
    isParentEntityKey,
    itemOrder,
    opEntityKey,
    type ChartOp,
} from "./chartOps";

const DEFAULT_MERGE_WINDOW_MS = 600;

// What reverts one batch of a step
export interface UndoPart {
    // The batch that sent the edit: if the sequencer refuses it (dropBatch),
    // the edit never happened
    batchId?: number;
    // Applied in order to revert it
    ops: readonly ChartOp[];
    // Entities the ops write
    keys: ReadonlySet<string>;
    // Entities another mapper changed since: their ops are left out
    skipped: ReadonlySet<string>;
}

export interface UndoEntry {
    // Several when edits merged into one step, the newest first (the order
    // to revert them in)
    parts: readonly UndoPart[];
    // The parts together: their ops, skipped entities, and batches (oldest
    // first)
    ops: readonly ChartOp[];
    skipped: ReadonlySet<string>;
    batchIds?: readonly number[];
    // Selection to restore with this entry
    selection: ReadonlySet<number>;
    // Name of the edit (History panel)
    label?: string;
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

function partFor(ops: readonly ChartOp[], batchId?: number): UndoPart {
    return {
        ops,
        keys: new Set(ops.map(opEntityKey)),
        skipped: EMPTY_KEYS,
        ...(batchId !== undefined ? { batchId } : {}),
    };
}

function entryOf(
    parts: readonly UndoPart[],
    rest: Pick<UndoEntry, "selection" | "label" | "restore">,
): UndoEntry {
    const { selection, label, restore } = rest;
    const batchIds = parts
        .flatMap((p) => (p.batchId !== undefined ? [p.batchId] : []))
        .reverse();
    return {
        parts,
        ops: parts.length === 1 ? parts[0].ops : parts.flatMap((p) => p.ops),
        skipped:
            parts.length === 1
                ? parts[0].skipped
                : new Set(parts.flatMap((p) => [...p.skipped])),
        ...(batchIds.length > 0 ? { batchIds } : {}),
        selection,
        ...(label !== undefined ? { label } : {}),
        ...(restore !== undefined ? { restore } : {}),
    };
}

function entryFor(
    ops: readonly ChartOp[],
    selection: ReadonlySet<number>,
    label?: string,
    links?: EntryLinks,
): UndoEntry {
    return entryOf([partFor(ops, links?.batchId)], {
        selection,
        label,
        restore: links?.restore,
    });
}

// Rewrites the parts of every entry, the newest first (null: the part goes;
// an entry without parts goes too). The same array when nothing changed.
function mapParts(
    entries: readonly UndoEntry[],
    change: (part: UndoPart) => UndoPart | null,
): readonly UndoEntry[] {
    let changed = false;
    const out: UndoEntry[] = [];
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        let touched = false;
        const parts: UndoPart[] = [];
        for (const part of entry.parts) {
            const next = change(part);
            if (next !== part) touched = true;
            if (next !== null) parts.push(next);
        }
        if (touched) changed = true;
        if (!touched) out.push(entry);
        else if (parts.length > 0) out.push(entryOf(parts, entry));
    }
    return changed ? out.reverse() : entries;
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
        const merged = entryOf(
            [partFor(inverse, options?.batchId), ...top.parts],
            { selection: top.selection, label: top.label },
        );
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

function markPart(part: UndoPart, remote: RemoteKeys): UndoPart {
    const { keys, parents, wholes } = remote;
    let hits: Set<string> | null = null;
    const hit = (key: string) => {
        if (!part.skipped.has(key)) {
            (hits ??= new Set(part.skipped)).add(key);
        }
    };
    const [small, large] =
        part.keys.size <= keys.size ? [part.keys, keys] : [keys, part.keys];
    for (const key of small) {
        if (large.has(key)) hit(key);
    }
    for (const parent of parents) {
        if (part.keys.has(parent)) hit(parent);
    }
    if (wholes.size > 0) {
        for (const key of part.keys) {
            const parent = entityParentKey(key);
            if (parent !== null && wholes.has(parent)) hit(key);
        }
    }
    return hits !== null ? { ...part, skipped: hits } : part;
}

// Changing a list item reverts as "remove the new one, add the old one". When
// the removal is skipped (another mapper changed or deleted that item), the
// addition that goes with it has to be too, or both items would stay. The
// n-th removal at a place goes with the n-th addition there.
function additionsWithoutRemoval(part: UndoPart): string[] {
    const removals = new Map<string, boolean[]>();
    const placeOf = (op: ChartOp) =>
        op.kind === "listAdd" || op.kind === "listRemove"
            ? `${op.key}@${itemOrder(op.key, op.item)}`
            : "";
    for (const op of part.ops) {
        if (op.kind !== "listRemove") continue;
        const place = placeOf(op);
        const skipped = part.skipped.has(opEntityKey(op));
        const list = removals.get(place);
        if (list) list.push(skipped);
        else removals.set(place, [skipped]);
    }
    if (removals.size === 0) return [];
    const out: string[] = [];
    const seen = new Map<string, number>();
    for (const op of part.ops) {
        if (op.kind !== "listAdd") continue;
        const place = placeOf(op);
        const n = seen.get(place) ?? 0;
        seen.set(place, n + 1);
        if (removals.get(place)?.[n]) out.push(opEntityKey(op));
    }
    return out;
}

// Another mapper's edit (already applied) wrote these entities. `pending`:
// our batches the sequencer orders after it; they win over it, so what
// reverts them stays (and is worked out again, see rebaseBatches).
export function markRemote(
    stack: OpUndoStack,
    keys: Iterable<string>,
    pending?: ReadonlySet<number>,
): OpUndoStack {
    const set = keys instanceof Set ? (keys as Set<string>) : new Set(keys);
    if (set.size === 0) return stack;
    const remote = remoteKeysOf(set);
    const markSide = (entries: readonly UndoEntry[]) => {
        // Grows on the way to the older steps: the item a skipped addition
        // would have put back is gone for them as well
        const keys = new Set(set);
        return mapParts(entries, (part) => {
            if (part.batchId !== undefined && pending?.has(part.batchId)) {
                return part;
            }
            const marked = markPart(part, { ...remote, keys });
            if (marked === part) return part;
            const additions = additionsWithoutRemoval(marked);
            if (additions.length === 0) return marked;
            for (const key of additions) keys.add(key);
            return {
                ...marked,
                skipped: new Set([...marked.skipped, ...additions]),
            };
        });
    };
    const undo = markSide(stack.undo);
    const redo = markSide(stack.redo);
    if (undo === stack.undo && redo === stack.redo) return stack;
    return { ...stack, undo, redo };
}

// Remote edits went in before these pending batches: `inverses` has the ops
// that revert each one now
export function rebaseBatches(
    stack: OpUndoStack,
    inverses: ReadonlyMap<number, readonly ChartOp[]>,
): OpUndoStack {
    if (inverses.size === 0) return stack;
    const rebase = (part: UndoPart): UndoPart => {
        const ops =
            part.batchId !== undefined ? inverses.get(part.batchId) : undefined;
        return ops === undefined
            ? part
            : { ...partFor(ops, part.batchId), skipped: part.skipped };
    };
    return {
        ...stack,
        undo: mapParts(stack.undo, rebase),
        redo: mapParts(stack.redo, rebase),
    };
}

// Batch `batchId` was sequenced: what reverts it is final. If it ended up
// changing nothing (others had already made or undone the edit), there is
// nothing to revert and its part of the step goes.
export function settleBatch(stack: OpUndoStack, batchId: number): OpUndoStack {
    const settle = (part: UndoPart) =>
        part.batchId === batchId && part.ops.length === 0 ? null : part;
    const undo = mapParts(stack.undo, settle);
    const redo = mapParts(stack.redo, settle);
    if (undo === stack.undo && redo === stack.redo) return stack;
    // A new edit must not merge into the step before the one that went
    return undo.length < stack.undo.length
        ? { undo, redo }
        : { ...stack, undo, redo };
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
    const ops = entry.parts.flatMap(({ ops: partOps, skipped }) =>
        skipped.size === 0
            ? partOps
            : partOps.filter((op) => !skipped.has(opEntityKey(op))),
    );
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
// merged entry stays without the refused part.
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
            out.push(
                entryOf(
                    entry.parts.filter((p) => p.batchId !== batchId),
                    entry,
                ),
            );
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
        const { selection, label, restore } = entry;
        const parts = entry.parts.map(({ batchId: old, ...part }): UndoPart => {
            const next = old !== undefined ? renamed.get(old) : undefined;
            return next !== undefined ? { ...part, batchId: next } : part;
        });
        return entryOf(parts, {
            selection,
            label,
            ...(restore !== undefined
                ? { restore: { ...restore, entry: remapEntry(restore.entry) } }
                : {}),
        });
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
