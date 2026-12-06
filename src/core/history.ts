export const DEFAULT_MERGE_WINDOW_MS = 600;

export interface History<T> {
    past: T[];
    present: T;
    future: T[];
    lastMergeKey?: string;
    lastCommitAt?: number;
}

export interface CommitOptions {
    mergeKey?: string;
    nowMs?: number;
    mergeWindowMs?: number;
}

export function createHistory<T>(initial: T): History<T> {
    return { past: [], present: initial, future: [] };
}

// Records a new version without a fixed step cap. If `mergeKey` matches the
// previous commit within `mergeWindowMs`, updates `present` in place so
// continuous edits (sliders, rapid nudges) undo in a single step.
export function commit<T>(
    h: History<T>,
    next: T,
    options?: CommitOptions,
): History<T> {
    if (next === h.present) return h;

    const mergeKey = options?.mergeKey;
    const nowMs = options?.nowMs ?? Date.now();
    const mergeWindowMs = options?.mergeWindowMs ?? DEFAULT_MERGE_WINDOW_MS;

    const canMerge =
        mergeKey !== undefined &&
        h.past.length > 0 &&
        h.lastMergeKey === mergeKey &&
        h.lastCommitAt !== undefined &&
        nowMs >= h.lastCommitAt &&
        nowMs - h.lastCommitAt <= mergeWindowMs;

    if (canMerge) {
        return {
            past: h.past,
            present: next,
            future: [],
            lastMergeKey: mergeKey,
            lastCommitAt: nowMs,
        };
    }

    return {
        past: [...h.past, h.present],
        present: next,
        future: [],
        ...(mergeKey !== undefined
            ? { lastMergeKey: mergeKey, lastCommitAt: nowMs }
            : {}),
    };
}

// Closes the active merge window so the next edit starts a fresh undo step
// (used on Save so the saved state stays reachable via Undo).
export function breakMerge<T>(h: History<T>): History<T> {
    if (h.lastMergeKey === undefined && h.lastCommitAt === undefined) return h;
    return { past: h.past, present: h.present, future: h.future };
}

export function undo<T>(h: History<T>): History<T> {
    if (h.past.length === 0) return h;
    const previous = h.past[h.past.length - 1];
    return {
        past: h.past.slice(0, -1),
        present: previous,
        future: [h.present, ...h.future],
    };
}

export function redo<T>(h: History<T>): History<T> {
    if (h.future.length === 0) return h;
    const [next, ...rest] = h.future;
    return {
        past: [...h.past, h.present],
        present: next,
        future: rest,
    };
}

export interface EditorSnapshot<C> {
    chart: C;
    selectedIds: ReadonlySet<number>;
}

export interface CommitChartOptions extends CommitOptions {
    selectedIds?: ReadonlySet<number>;
}

const EMPTY_ID_SET: ReadonlySet<number> = new Set();

function cloneIdSet(ids: ReadonlySet<number>): ReadonlySet<number> {
    return ids.size === 0 ? EMPTY_ID_SET : new Set(ids);
}

export function sameIdSet(
    a: ReadonlySet<number>,
    b: ReadonlySet<number>,
): boolean {
    if (a === b) return true;
    if (a.size !== b.size) return false;
    for (const id of a) {
        if (!b.has(id)) return false;
    }
    return true;
}

export function createEditorHistory<C>(
    initialChart: C,
    initialSelectedIds: ReadonlySet<number> = EMPTY_ID_SET,
): History<EditorSnapshot<C>> {
    return createHistory({
        chart: initialChart,
        selectedIds: cloneIdSet(initialSelectedIds),
    });
}

// Records a chart edit together with its resulting selection in a single step.
export function commitChart<C>(
    h: History<EditorSnapshot<C>>,
    nextChart: C,
    options?: CommitChartOptions,
): History<EditorSnapshot<C>> {
    const nextIds =
        options?.selectedIds !== undefined
            ? cloneIdSet(options.selectedIds)
            : h.present.selectedIds;

    if (
        nextChart === h.present.chart &&
        sameIdSet(nextIds, h.present.selectedIds)
    ) {
        return h;
    }

    return commit(h, { chart: nextChart, selectedIds: nextIds }, options);
}

// Records a selection-only change without replacing `chart` (so `dirty` stays false).
// If `future` holds pending chart edits from a prior Undo, updates `present.selectedIds`
// in place so the user's chart Redo stack is never wiped out by clicking or pressing Ctrl+D.
export function commitSelection<C>(
    h: History<EditorSnapshot<C>>,
    nextSelectedIds: ReadonlySet<number>,
): History<EditorSnapshot<C>> {
    if (sameIdSet(h.present.selectedIds, nextSelectedIds)) return h;

    const nextSnapshot: EditorSnapshot<C> = {
        chart: h.present.chart,
        selectedIds: cloneIdSet(nextSelectedIds),
    };

    const hasChartRedo = h.future.some((s) => s.chart !== h.present.chart);
    if (hasChartRedo) {
        return {
            past: h.past,
            present: nextSnapshot,
            future: h.future,
        };
    }

    return {
        past: [...h.past, h.present],
        present: nextSnapshot,
        future: [],
    };
}
