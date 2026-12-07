// Map-open timing trace (Phase A measurement). Enabled in dev builds, or in
// release builds with localStorage "hiro.traceOpen" = "1". Prints one
// console table per opened map once post-open background work settles.

interface TraceRow {
    step: string;
    ms: number; // duration of the step
    atMs: number; // start offset from the beginning of the open
    kind: "blocking" | "after open";
}

interface OpenTrace {
    label: string;
    t0: number;
    last: number;
    rows: TraceRow[];
    opened: boolean;
}

// How long post-open work (waveform, checks, hitsounds) is still attributed
const SETTLE_MS = 5000;

let active: OpenTrace | null = null;
let finishTimer: number | null = null;

function enabled(): boolean {
    if (import.meta.env.DEV) return true;
    try {
        return localStorage.getItem("hiro.traceOpen") === "1";
    } catch {
        return false;
    }
}

export function beginOpenTrace(label: string): void {
    if (!enabled()) return;
    if (finishTimer !== null) {
        window.clearTimeout(finishTimer);
        finishTimer = null;
        printTrace();
    }
    const now = performance.now();
    active = { label, t0: now, last: now, rows: [], opened: false };
}

// Records the time since the previous blocking step
export function markOpenStep(step: string): void {
    if (!active) return;
    const now = performance.now();
    active.rows.push({
        step,
        ms: now - active.last,
        atMs: active.last - active.t0,
        kind: active.opened ? "after open" : "blocking",
    });
    active.last = now;
}

// Times synchronous work that may run during or right after an open
export function traceOpenWork<T>(step: string, fn: () => T): T {
    if (!active) return fn();
    const start = performance.now();
    try {
        return fn();
    } finally {
        recordWork(step, start);
    }
}

export async function traceOpenWorkAsync<T>(
    step: string,
    fn: () => Promise<T>,
): Promise<T> {
    if (!active) return fn();
    const start = performance.now();
    try {
        return await fn();
    } finally {
        recordWork(step, start);
    }
}

// For work whose label is only known when it ends (e.g. payload sizes);
// `start` comes from performance.now()
export function recordOpenWork(step: string, start: number): void {
    recordWork(step, start);
}

function recordWork(step: string, start: number): void {
    const trace = active;
    if (!trace) return;
    trace.rows.push({
        step,
        ms: performance.now() - start,
        atMs: start - trace.t0,
        kind: trace.opened ? "after open" : "blocking",
    });
}

// Marks the first painted editor frame and schedules the report
export function finishOpenTrace(): void {
    const trace = active;
    if (!trace) return;
    requestAnimationFrame(() =>
        requestAnimationFrame(() => {
            if (active !== trace) return;
            markOpenStep("first editor frame");
            trace.opened = true;
            finishTimer = window.setTimeout(() => {
                finishTimer = null;
                printTrace();
            }, SETTLE_MS);
        }),
    );
}

export function abortOpenTrace(): void {
    active = null;
    if (finishTimer !== null) window.clearTimeout(finishTimer);
    finishTimer = null;
}

function printTrace(): void {
    const trace = active;
    active = null;
    if (!trace) return;
    const total = trace.rows
        .filter((r) => r.kind === "blocking")
        .reduce((max, r) => Math.max(max, r.atMs + r.ms), 0);
    console.groupCollapsed(
        `[hiro] open trace: ${trace.label} — ${total.toFixed(0)} ms to first frame`,
    );
    console.table(
        trace.rows.map((r) => ({
            step: r.step,
            kind: r.kind,
            ms: Math.round(r.ms * 10) / 10,
            "start @ms": Math.round(r.atMs),
        })),
    );
    console.groupEnd();
}
