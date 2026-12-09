import { useEffect, useRef, type RefObject } from "react";

// Stack of the modals that are currently open. While it is not empty the
// editor keyboard shortcuts stay silent, and only the top layer reacts to Esc.
const layers: symbol[] = [];

export function pushModalLayer(): symbol {
    const id = Symbol("modal-layer");
    layers.push(id);
    return id;
}

export function removeModalLayer(id: symbol): void {
    const idx = layers.indexOf(id);
    if (idx >= 0) layers.splice(idx, 1);
}

export function isTopModalLayer(id: symbol): boolean {
    return layers[layers.length - 1] === id;
}

export function isModalLayerOpen(): boolean {
    return layers.length > 0;
}

export function modalLayerCount(): number {
    return layers.length;
}

// Index focused next when Tab / Shift+Tab cycles through `count` elements.
// Wraps around at both ends; -1 (nothing focused yet) starts at the edge.
export function cycleFocusIndex(
    current: number,
    count: number,
    backwards: boolean,
): number {
    if (count <= 0) return -1;
    if (current < 0 || current >= count) return backwards ? count - 1 : 0;
    return backwards ? (current - 1 + count) % count : (current + 1) % count;
}

const FOCUSABLE_SELECTOR = [
    "button:not([disabled])",
    "a[href]",
    "input:not([disabled]):not([type='hidden'])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableWithin(root: HTMLElement): HTMLElement[] {
    return Array.from(
        root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter((el) => el.getClientRects().length > 0);
}

interface ModalLayerOptions {
    open?: boolean;
    // Esc is handled in the capture phase, so it never reaches the editor
    onEscape?: () => void;
    // Tab / Shift+Tab cycle inside this element while it is the top layer
    trapFocusRef?: RefObject<HTMLElement | null>;
}

export function useModalLayer({
    open = true,
    onEscape,
    trapFocusRef,
}: ModalLayerOptions = {}): void {
    const onEscapeRef = useRef(onEscape);
    onEscapeRef.current = onEscape;

    useEffect(() => {
        if (!open) return;
        const id = pushModalLayer();

        function onKeyDown(e: KeyboardEvent) {
            if (!isTopModalLayer(id)) return;
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onEscapeRef.current?.();
                return;
            }
            const root = trapFocusRef?.current;
            if (
                e.key !== "Tab" ||
                !root ||
                e.ctrlKey ||
                e.altKey ||
                e.metaKey
            ) {
                return;
            }
            e.preventDefault();
            const items = focusableWithin(root);
            if (items.length === 0) {
                root.focus({ preventScroll: true });
                return;
            }
            const current = items.indexOf(
                document.activeElement as HTMLElement,
            );
            items[cycleFocusIndex(current, items.length, e.shiftKey)].focus();
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("keydown", onKeyDown, true);
            removeModalLayer(id);
        };
    }, [open]);
}
