import { useEffect, useRef } from "react";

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

interface ModalLayerOptions {
    open?: boolean;
    // Esc is handled in the capture phase, so it never reaches the editor
    onEscape?: () => void;
}

export function useModalLayer({
    open = true,
    onEscape,
}: ModalLayerOptions = {}): void {
    const onEscapeRef = useRef(onEscape);
    onEscapeRef.current = onEscape;

    useEffect(() => {
        if (!open) return;
        const id = pushModalLayer();

        function onKeyDown(e: KeyboardEvent) {
            if (e.key !== "Escape" || !isTopModalLayer(id)) return;
            e.preventDefault();
            e.stopPropagation();
            onEscapeRef.current?.();
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("keydown", onKeyDown, true);
            removeModalLayer(id);
        };
    }, [open]);
}
