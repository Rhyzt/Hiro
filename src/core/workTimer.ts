// Per-difficulty work time, keyed by the chart's entryKey (mapEntryKey).

export type WorkTimeStore = Record<string, number>; // entryKey -> total ms

// Activity older than this pauses the timer (playback keeps it running)
export const WORK_IDLE_LIMIT_MS = 5 * 60 * 1000;
// Larger tick gaps (sleep, frozen UI) are capped so they are never counted
export const MAX_WORK_TICK_MS = 2000;

export function parseWorkTimeStore(raw: string | null): WorkTimeStore {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (
            typeof parsed !== "object" ||
            parsed === null ||
            Array.isArray(parsed)
        ) {
            return {};
        }
        const out: WorkTimeStore = {};
        for (const [k, v] of Object.entries(
            parsed as Record<string, unknown>,
        )) {
            if (!k.trim() || typeof v !== "number" || !Number.isFinite(v)) {
                continue;
            }
            if (v > 0) out[k] = Math.round(v);
        }
        return out;
    } catch {
        return {};
    }
}

export function serializeWorkTimeStore(store: Readonly<WorkTimeStore>): string {
    return JSON.stringify(store);
}

export interface WorkActivityState {
    active: boolean; // editor view with a chart open, focused and visible
    playing: boolean;
    lastActivityMs: number;
}

// Milliseconds to credit for a tick that spans [prevMs, nowMs]
export function countableWorkMs(
    state: WorkActivityState,
    prevMs: number,
    nowMs: number,
): number {
    if (!state.active) return 0;
    const idle = nowMs - state.lastActivityMs >= WORK_IDLE_LIMIT_MS;
    if (idle && !state.playing) return 0;
    return Math.max(0, Math.min(MAX_WORK_TICK_MS, nowMs - prevMs));
}

export function addWorkTime(
    store: Readonly<WorkTimeStore>,
    key: string,
    ms: number,
): WorkTimeStore {
    if (!key || ms <= 0) return store as WorkTimeStore;
    return { ...store, [key]: Math.round((store[key] ?? 0) + ms) };
}

// Moves a chart's time to its new key (e.g. after .sm -> .ssc conversion)
export function renameWorkTimeKey(
    store: Readonly<WorkTimeStore>,
    fromKey: string,
    toKey: string,
): WorkTimeStore {
    if (fromKey === toKey || !(fromKey in store)) return store as WorkTimeStore;
    const next = { ...store };
    next[toKey] = (next[toKey] ?? 0) + next[fromKey];
    delete next[fromKey];
    return next;
}

// A chart made from another one starts with its time (.osu <-> .qua). What an
// older file of the same name left there is replaced.
export function copyWorkTimeKey(
    store: Readonly<WorkTimeStore>,
    fromKey: string,
    toKey: string,
): WorkTimeStore {
    if (fromKey === toKey) return store as WorkTimeStore;
    if (!(fromKey in store)) return resetWorkTimeKey(store, toKey);
    return { ...store, [toKey]: store[fromKey] };
}

export function resetWorkTimeKey(
    store: Readonly<WorkTimeStore>,
    key: string,
): WorkTimeStore {
    if (!(key in store)) return store as WorkTimeStore;
    const next = { ...store };
    delete next[key];
    return next;
}

// App-wide totals: time with Hiro focused and in use (any screen), and
// editing time counted like the per-difficulty timer (never reset)
export interface UsageTotals {
    appMs: number;
    editingMs: number;
}

export function emptyUsageTotals(): UsageTotals {
    return { appMs: 0, editingMs: 0 };
}

export function parseUsageTotals(raw: unknown): UsageTotals {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return emptyUsageTotals();
    }
    const rec = raw as Record<string, unknown>;
    const read = (v: unknown) =>
        typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
    return { appMs: read(rec.appMs), editingMs: read(rec.editingMs) };
}

export function addUsage(
    totals: Readonly<UsageTotals>,
    appMs: number,
    editingMs: number,
): UsageTotals {
    if (appMs <= 0 && editingMs <= 0) return totals as UsageTotals;
    return {
        appMs: Math.round(totals.appMs + Math.max(0, appMs)),
        editingMs: Math.round(totals.editingMs + Math.max(0, editingMs)),
    };
}

// "0m", "42m", "1h 05m", "120h 00m"
export function formatWorkDuration(ms: number): string {
    const totalMin = Math.floor(Math.max(0, ms) / 60000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}
