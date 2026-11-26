export interface History<T> {
    past: T[];
    present: T;
    future: T[];
}

const MAX_HISTORY = 200;

export function createHistory<T>(initial: T): History<T> {
    return { past: [], present: initial, future: [] };
}

// Records a new version. If nothing changed (same object), history is untouched.
export function commit<T>(h: History<T>, next: T): History<T> {
    if (next === h.present) return h;
    const past = [...h.past, h.present].slice(-MAX_HISTORY);
    return { past, present: next, future: [] };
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
