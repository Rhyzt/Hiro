import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

// Mounts components in jsdom for the interface tests (files that start with
// "@vitest-environment jsdom")

(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

export interface Rendered {
    container: HTMLElement;
    rerender: (node: ReactNode) => Promise<void>;
    unmount: () => Promise<void>;
}

export async function render(node: ReactNode): Promise<Rendered> {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(node));
    return {
        container,
        rerender: (next) => act(async () => root.render(next)),
        unmount: async () => {
            await act(async () => root.unmount());
            container.remove();
        },
    };
}

// Presses a key on the focused element. Returns the event, once handled.
export async function pressKey(
    init: KeyboardEventInit,
    target: EventTarget = document.activeElement ?? document.body,
): Promise<KeyboardEvent> {
    const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
    });
    await act(async () => {
        target.dispatchEvent(event);
    });
    return event;
}
