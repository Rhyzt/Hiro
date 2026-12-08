// Keeps a props object stable across renders so memoized children can skip
// renders even when the parent passes fresh inline callbacks every time.
// Every function value is replaced by a wrapper (one per key, created once)
// that forwards to the function of the latest call; the previous result is
// returned unchanged when no other value changed (Object.is).
export type PropsStabilizer<T extends object> = (props: T) => T;

export function createPropsStabilizer<
    T extends object,
>(): PropsStabilizer<T> {
    let latest: Record<string, unknown> = {};
    let last: Record<string, unknown> | null = null;
    const wrappers = new Map<string, (...args: unknown[]) => unknown>();

    const wrapperFor = (key: string) => {
        let wrapper = wrappers.get(key);
        if (!wrapper) {
            wrapper = (...args: unknown[]) => {
                const fn = latest[key];
                return typeof fn === "function" ? fn(...args) : undefined;
            };
            wrappers.set(key, wrapper);
        }
        return wrapper;
    };

    return (props) => {
        latest = props as Record<string, unknown>;
        const keys = Object.keys(latest);
        const next: Record<string, unknown> = {};
        let same = last !== null && Object.keys(last).length === keys.length;
        for (const key of keys) {
            const value = latest[key];
            const stable = typeof value === "function" ? wrapperFor(key) : value;
            next[key] = stable;
            if (same && (!(key in last!) || !Object.is(last![key], stable))) {
                same = false;
            }
        }
        if (same) return last as T;
        last = next;
        return next as T;
    };
}
