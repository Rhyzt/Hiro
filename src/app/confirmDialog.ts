// Hiro's own yes / no questions and messages that must be read, callable from
// hooks and plain functions. ConfirmHost (ui/ConfirmModal.tsx) shows them one
// at a time, over every screen and modal. Short notices go to toasts.ts.

export interface ConfirmOptions {
    title: string;
    // What the action does ("Delete", "Overwrite"), not "OK"
    okLabel: string;
    cancelLabel?: string;
    // Destructive: red button, and the focus starts on Cancel
    danger?: boolean;
}

// "dismiss": closed with Esc, without picking a button
export type ConfirmAnswer = "ok" | "cancel" | "dismiss";

export interface AlertOptions {
    title: string;
    okLabel?: string;
}

export interface ConfirmRequest {
    id: number;
    // "alert": only has the OK button
    kind: "confirm" | "alert";
    text: string;
    options: ConfirmOptions;
}

interface PendingConfirm extends ConfirmRequest {
    resolve: (answer: ConfirmAnswer) => void;
}

let nextId = 1;
let queue: readonly PendingConfirm[] = [];
const listeners = new Set<() => void>();

function setQueue(next: readonly PendingConfirm[]): void {
    queue = next;
    for (const listener of listeners) listener();
}

function ask(
    kind: ConfirmRequest["kind"],
    text: string,
    options: ConfirmOptions,
): Promise<ConfirmAnswer> {
    return new Promise((resolve) => {
        setQueue([...queue, { id: nextId++, kind, text, options, resolve }]);
    });
}

// For the questions where Esc is not the same as the cancel button
export function confirmDialogAnswer(
    text: string,
    options: ConfirmOptions,
): Promise<ConfirmAnswer> {
    return ask("confirm", text, options);
}

// A message to read before going on: resolves when the user closes it
export async function alertDialog(
    text: string,
    { title, okLabel = "OK" }: AlertOptions,
): Promise<void> {
    await ask("alert", text, { title, okLabel });
}

// True only when the action was confirmed (Esc counts as cancel)
export async function confirmDialog(
    text: string,
    options: ConfirmOptions,
): Promise<boolean> {
    return (await confirmDialogAnswer(text, options)) === "ok";
}

export function answerConfirm(id: number, answer: ConfirmAnswer): void {
    const pending = queue.find((q) => q.id === id);
    if (!pending) return;
    setQueue(queue.filter((q) => q.id !== id));
    pending.resolve(answer);
}

// Nobody can answer anymore (the host went away)
export function dismissAllConfirms(): void {
    const pending = queue;
    if (pending.length === 0) return;
    setQueue([]);
    for (const q of pending) q.resolve("dismiss");
}

export function currentConfirm(): ConfirmRequest | null {
    return queue[0] ?? null;
}

// Native dialogs blocked the window; while this is true, closing Hiro and
// dropping files must be ignored
export function isConfirmOpen(): boolean {
    return queue.length > 0;
}

export function subscribeConfirm(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
