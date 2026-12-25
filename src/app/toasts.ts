// Hiro's own short notices, callable from hooks and plain functions.
// ToastHost (ui/ToastHost.tsx) shows them over every screen and modal. What
// the user must read before going on is an alertDialog (confirmDialog.ts).

import { alertDialog } from "./confirmDialog";
import type { StageToastAction } from "./storage";

export type ToastKind = "ok" | "warn" | "error";

export interface Toast {
    id: number;
    kind: ToastKind;
    title?: string;
    text: string;
    action?: StageToastAction;
    // How many times it was raised while still pending
    count: number;
}

export interface ToastSnapshot {
    visible: readonly Toast[];
    // Notices that wait for a free place
    waiting: number;
}

// Warnings and errors shown at once; the others wait for their turn
export const MAX_STACKED_TOASTS = 4;
// An error longer than this is shown as a dialog
export const MAX_TOAST_ERROR_CHARS = 200;

const OK_MS = 3600;
const WARN_MAX_MS = 8000;
const WARN_MS_PER_CHAR = 60;
const ACTION_MS = 8000;
const ERROR_MS = 10000;

interface ToastTimer {
    remainingMs: number;
    startedAt: number;
    handle: ReturnType<typeof setTimeout> | null;
}

const EMPTY: ToastSnapshot = { visible: [], waiting: 0 };

let nextId = 1;
let toasts: readonly Toast[] = [];
let snapshot = EMPTY;
let quiet = false;
const timers = new Map<number, ToastTimer>();
const pauseReasons = new Set<string>();
const listeners = new Set<() => void>();

export function toastDuration(
    kind: ToastKind,
    text: string,
    hasAction: boolean,
): number {
    if (kind === "error") return ERROR_MS;
    const base =
        kind === "ok"
            ? OK_MS
            : Math.min(
                  WARN_MAX_MS,
                  Math.max(OK_MS, text.length * WARN_MS_PER_CHAR),
              );
    // A toast with a button stays longer so there is time to click it
    return hasAction ? Math.max(base, ACTION_MS) : base;
}

function isPaused(toast: Toast): boolean {
    return toast.kind === "error" && pauseReasons.size > 0;
}

// A notice only spends its time while it is on screen
function syncTimer(toast: Toast): void {
    let timer = timers.get(toast.id);
    if (!timer) {
        timer = {
            remainingMs: toastDuration(
                toast.kind,
                toast.text,
                toast.action !== undefined,
            ),
            startedAt: 0,
            handle: null,
        };
        timers.set(toast.id, timer);
    }
    if (isPaused(toast)) {
        if (timer.handle === null) return;
        clearTimeout(timer.handle);
        timer.handle = null;
        timer.remainingMs -= Date.now() - timer.startedAt;
    } else if (timer.handle === null) {
        timer.startedAt = Date.now();
        timer.handle = setTimeout(
            () => dismissToast(toast.id),
            Math.max(0, timer.remainingMs),
        );
    }
}

function dropTimer(id: number): void {
    const timer = timers.get(id);
    if (timer && timer.handle !== null) clearTimeout(timer.handle);
    timers.delete(id);
}

function setToasts(next: readonly Toast[]): void {
    toasts = next;
    let stacked = 0;
    const visible = next.filter(
        (t) => t.kind === "ok" || ++stacked <= MAX_STACKED_TOASTS,
    );
    snapshot =
        next.length === 0
            ? EMPTY
            : { visible, waiting: next.length - visible.length };
    for (const id of [...timers.keys()]) {
        if (!next.some((t) => t.id === id)) dropTimer(id);
    }
    for (const toast of visible) syncTimer(toast);
    for (const listener of listeners) listener();
}

function pushToast(notice: Omit<Toast, "id" | "count">): void {
    if (notice.kind === "ok") {
        if (quiet) return;
        // A confirmation only replaces the previous confirmation
        setToasts([
            ...toasts.filter((t) => t.kind !== "ok"),
            { ...notice, id: nextId++, count: 1 },
        ]);
        return;
    }
    const same = toasts.find(
        (t) =>
            t.kind === notice.kind &&
            t.title === notice.title &&
            t.text === notice.text,
    );
    if (!same) {
        setToasts([...toasts, { ...notice, id: nextId++, count: 1 }]);
        return;
    }
    // Raised again: its time starts over
    dropTimer(same.id);
    setToasts(
        toasts.map((t) =>
            t === same ? { ...notice, id: t.id, count: t.count + 1 } : t,
        ),
    );
}

export function showToast(
    text: string,
    kind: ToastKind = "ok",
    action?: StageToastAction,
): void {
    pushToast({ text, kind, action });
}

// Shows a caught error. Resolves at once for a short one; a long one or one
// with several lines is a dialog, and resolves when the user closes it.
export async function notifyError(e: unknown, title: string): Promise<void> {
    // The fs plugin rejects with a plain string, not an Error
    const text = (e instanceof Error ? e.message : String(e)).trim();
    if (text.length > MAX_TOAST_ERROR_CHARS || text.includes("\n")) {
        await alertDialog(text, { title });
        return;
    }
    pushToast({ text, kind: "error", title });
}

export function dismissToast(id: number): void {
    if (!toasts.some((t) => t.id === id)) return;
    setToasts(toasts.filter((t) => t.id !== id));
}

// The map they talk about is gone; errors stay until they are read
export function clearRoutineToasts(): void {
    if (toasts.every((t) => t.kind === "error")) return;
    setToasts(toasts.filter((t) => t.kind === "error"));
}

// While on, confirmations are not shown (Showcase is recorded)
export function setToastsQuiet(on: boolean): void {
    quiet = on;
    if (on && toasts.some((t) => t.kind === "ok")) {
        setToasts(toasts.filter((t) => t.kind !== "ok"));
    }
}

// Errors do not run out of time while any reason to wait is on
export function setToastsPaused(reason: string, on: boolean): void {
    if (pauseReasons.has(reason) === on) return;
    if (on) pauseReasons.add(reason);
    else pauseReasons.delete(reason);
    for (const toast of snapshot.visible) syncTimer(toast);
}

export function currentToasts(): ToastSnapshot {
    return snapshot;
}

export function subscribeToasts(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
