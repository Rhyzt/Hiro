const DEFAULT_MERGE_WINDOW_MS = 600;
// Each step keeps a full notes array alive; past this many steps the oldest
// ones are dropped so long sessions on dense charts do not grow without bound
export const MAX_UNDO_STEPS = 500;
// Estimated memory the undo steps may keep alive. Most edits share almost all
// note objects with the next step (cheap), but plugin runs and re-timing copy
// every note: on a dense chart a few hundred of those used to pin ~700 MB.
export const MAX_UNDO_BYTES = 192 * 1024 * 1024;

// Estimated bytes each past step keeps alive beyond the step after it
// (filled when the step is pushed, see CommitOptions.costOf)
const stepCost = new WeakMap<object, number>();

function costOfStep(step: unknown): number {
    return typeof step === "object" && step !== null
        ? (stepCost.get(step) ?? 0)
        : 0;
}

function pushPast<T>(past: readonly T[], present: T): T[] {
    const next = [...past, present];
    let start = Math.max(0, next.length - MAX_UNDO_STEPS);
    // Oldest steps go first once the estimated total exceeds the budget
    let total = 0;
    for (let i = next.length - 1; i >= start; i--) {
        total += costOfStep(next[i]);
        if (total > MAX_UNDO_BYTES && i < next.length - 1) {
            start = i + 1;
            break;
        }
    }
    return start > 0 ? next.slice(start) : next;
}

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
    // Name of the step in the History panel; a function is only called when
    // the name is shown (e.g. a diff of a dense chart)
    label?: StepLabel;
}

export type StepLabel = string | (() => string);

// A step named from what changed since the step before it (stepLabelAt):
// the name keeps no older version alive
const AUTO_LABEL = Symbol("auto step label");
type StoredLabel = StepLabel | typeof AUTO_LABEL;

// Name of the edit that produced each step (keyed by the step object, so it
// follows the step through Undo / Redo and goes away with it)
const stepLabels = new WeakMap<object, StoredLabel>();

function setStepLabel(step: unknown, label: StoredLabel | undefined): void {
    if (label === undefined || typeof step !== "object" || step === null) return;
    stepLabels.set(step, label);
}

function storedLabel(step: unknown): StoredLabel | undefined {
    return typeof step === "object" && step !== null
        ? stepLabels.get(step)
        : undefined;
}

function describeSafely<T>(
    describe: (older: T, newer: T) => string,
    older: T,
    newer: T,
): string {
    try {
        return describe(older, newer);
    } catch {
        return "Edit";
    }
}

// The step `to` replaces `from` (merged edit, selection change): same name
function carryStepLabel(from: unknown, to: unknown): void {
    if (typeof from !== "object" || from === null) return;
    const label = stepLabels.get(from);
    if (label !== undefined) setStepLabel(to, label);
}

// Name of the edit that produced `step` (undefined: the opened map, or a
// step named from its change, see stepLabelAt)
export function stepLabel(step: unknown): string | undefined {
    if (typeof step !== "object" || step === null) return undefined;
    const label = stepLabels.get(step);
    if (label === AUTO_LABEL) return undefined;
    if (typeof label !== "function") return label;
    let text: string;
    try {
        text = label();
    } catch {
        text = "Edit";
    }
    stepLabels.set(step, text);
    return text;
}

// Names of steps described from their change, per (older, newer) pair:
// weak on both, so a name never keeps a step alive
const describedLabels = new WeakMap<object, WeakMap<object, string>>();

// Name of step `i` of historySteps(): a step named from its change is
// described against the step before it (undefined: the opened map)
export function stepLabelAt<T>(
    steps: readonly T[],
    i: number,
    describe: (older: T, newer: T) => string,
): string | undefined {
    const step = steps[i];
    if (storedLabel(step) !== AUTO_LABEL) return stepLabel(step);
    const older = steps[i - 1];
    if (typeof older !== "object" || older === null) return undefined;
    const newer = step as object;
    let byNewer = describedLabels.get(older);
    if (byNewer === undefined) {
        byNewer = new WeakMap();
        describedLabels.set(older, byNewer);
    }
    let text = byNewer.get(newer);
    if (text === undefined) {
        text = describeSafely(describe, older, step);
        byNewer.set(newer, text);
    }
    return text;
}

interface CostedCommitOptions<T> extends CommitOptions {
    // Estimated bytes `older` keeps alive that `newer` does not share
    costOf?: (older: T, newer: T) => number;
    // Names steps without a label from what changed (stepLabelAt), instead
    // of keeping the versions alive in a closure
    describe?: (older: T, newer: T) => string;
}

export function createHistory<T>(initial: T): History<T> {
    return { past: [], present: initial, future: [] };
}

// Records a new version (keeping at most MAX_UNDO_STEPS). If `mergeKey` matches the
// previous commit within `mergeWindowMs`, updates `present` in place so
// continuous edits (sliders, rapid nudges) undo in a single step.
export function commit<T>(
    h: History<T>,
    next: T,
    options?: CostedCommitOptions<T>,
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
        // A merged step keeps the name of its first edit. One named from its
        // change is described now, so the version in between is not kept.
        const describe = options?.describe;
        const before = h.past[h.past.length - 1];
        if (storedLabel(h.present) === AUTO_LABEL && describe) {
            setStepLabel(next, describeSafely(describe, before, h.present));
        } else {
            carryStepLabel(h.present, next);
        }
        return {
            past: h.past,
            present: next,
            future: [],
            lastMergeKey: mergeKey,
            lastCommitAt: nowMs,
        };
    }

    if (
        options?.costOf &&
        typeof h.present === "object" &&
        h.present !== null
    ) {
        stepCost.set(h.present, options.costOf(h.present, next));
    }
    setStepLabel(
        next,
        options?.label ?? (options?.describe ? AUTO_LABEL : undefined),
    );

    const past = pushPast(h.past, h.present);
    const describe = options?.describe;
    if (describe && past.length < h.past.length + 1) {
        // The oldest step lost the step before it: name it while it is known
        const all = [...h.past, h.present];
        const first = past[0];
        const dropped = all[all.length - past.length - 1];
        if (storedLabel(first) === AUTO_LABEL && dropped !== undefined) {
            setStepLabel(first, describeSafely(describe, dropped, first));
        }
    }

    return {
        past,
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

// Every step in order: past, present (at index past.length), future
export function historySteps<T>(h: History<T>): T[] {
    return [...h.past, h.present, ...h.future];
}

// Undoes or redoes until step `index` of historySteps() is the present
export function jumpHistory<T>(h: History<T>, index: number): History<T> {
    const total = h.past.length + 1 + h.future.length;
    if (!Number.isInteger(index) || index < 0 || index >= total) return h;
    const cur = h.past.length;
    if (index === cur) return h;
    if (index < cur) {
        return {
            past: h.past.slice(0, index),
            present: h.past[index],
            future: [...h.past.slice(index + 1), h.present, ...h.future],
        };
    }
    const f = index - cur - 1;
    return {
        past: [...h.past, h.present, ...h.future.slice(0, f)],
        present: h.future[f],
        future: h.future.slice(f + 1),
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

function sameIdSet(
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
// `describeChart`: names a step without a label from what changed, when the
// History panel shows it (stepLabelAt)
export function commitChart<C>(
    h: History<EditorSnapshot<C>>,
    nextChart: C,
    options?: CommitChartOptions & {
        describeChart?: (older: C, newer: C) => string;
    },
): History<EditorSnapshot<C>> {
    // An unchanged selection reuses the present Set, so undo steps of a large
    // selection share one copy instead of each keeping its own
    const nextIds =
        options?.selectedIds !== undefined &&
        !sameIdSet(options.selectedIds, h.present.selectedIds)
            ? cloneIdSet(options.selectedIds)
            : h.present.selectedIds;

    if (
        nextChart === h.present.chart &&
        sameIdSet(nextIds, h.present.selectedIds)
    ) {
        return h;
    }

    const describeChart = options?.describeChart;
    return commit(h, { chart: nextChart, selectedIds: nextIds }, {
        ...options,
        costOf: estimateSnapshotBytes,
        ...(describeChart
            ? {
                  describe: (
                      older: EditorSnapshot<C>,
                      newer: EditorSnapshot<C>,
                  ) => describeChart(older.chart, newer.chart),
              }
            : {}),
    });
}

// Every step rebuilt with `fn` (e.g. new file text in every version), each
// keeping its name and its memory cost
export function mapHistorySteps<T>(
    h: History<T>,
    fn: (step: T) => T,
): History<T> {
    const map = (step: T): T => {
        const next = fn(step);
        if (
            next !== step &&
            typeof step === "object" &&
            step !== null &&
            typeof next === "object" &&
            next !== null
        ) {
            const label = stepLabels.get(step);
            if (label !== undefined) stepLabels.set(next, label);
            const cost = stepCost.get(step);
            if (cost !== undefined) stepCost.set(next, cost);
        }
        return next;
    };
    return {
        ...h,
        past: h.past.map(map),
        present: map(h.present),
        future: h.future.map(map),
    };
}

// Rough heap cost of a stored object (a note: ~5 fields + hidden class)
const OBJECT_BYTES = 96;
const SLOT_BYTES = 8;

// Arrays of a chart-like value that carry most of its memory
function heavyArrays(chart: unknown): readonly unknown[][] {
    if (typeof chart !== "object" || chart === null) return [];
    const c = chart as Record<string, unknown>;
    const out: unknown[][] = [];
    for (const key of ["notes", "timingPoints", "svPoints"]) {
        const v = c[key];
        if (Array.isArray(v)) out.push(v);
    }
    return out;
}

// Bytes `older` keeps alive that `newer` does not share: array storage of
// every array that changed, plus each element object that is not reused
export function estimateSnapshotBytes<C>(
    older: EditorSnapshot<C>,
    newer: EditorSnapshot<C>,
): number {
    if (older.chart === newer.chart) return 0;
    const olderArrays = heavyArrays(older.chart);
    const newerArrays = heavyArrays(newer.chart);
    let bytes = 0;
    for (let k = 0; k < olderArrays.length; k++) {
        const a = olderArrays[k];
        const b = newerArrays[k];
        if (a === b) continue;
        bytes += a.length * SLOT_BYTES;
        const kept = new Set<unknown>(b ?? []);
        for (const item of a) {
            if (!kept.has(item)) bytes += OBJECT_BYTES;
        }
    }
    return bytes;
}

// Records a selection-only change without replacing `chart` (so `dirty` stays false).
// Selection never takes an undo step of its own: `present.selectedIds` is updated
// in place, so the past and the Redo stack are untouched. The next chart edit
// stores this selection with the snapshot it pushes, so undoing that edit
// still brings back the selection it was made with. Also closes the merge
// window, so nudge -> click -> nudge stays two separate steps.
export function commitSelection<C>(
    h: History<EditorSnapshot<C>>,
    nextSelectedIds: ReadonlySet<number>,
): History<EditorSnapshot<C>> {
    if (sameIdSet(h.present.selectedIds, nextSelectedIds)) return h;

    const present = {
        chart: h.present.chart,
        selectedIds: cloneIdSet(nextSelectedIds),
    };
    carryStepLabel(h.present, present);
    return {
        past: h.past,
        present,
        future: h.future,
    };
}
