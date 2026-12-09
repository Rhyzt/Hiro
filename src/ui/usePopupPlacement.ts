import { useLayoutEffect, useState, type RefObject } from "react";
import { placePopup, type PopupPoint } from "../core/popupPosition";

// Measures a fixed-position popup and returns where to draw it so it stays
// inside the viewport. Re-measures when the anchor changes, when the popup
// resizes (e.g. a menu switching to an input) and when the window resizes.
// Runs before paint, so the popup never flashes at the wrong position.
export function usePopupPlacement(
    ref: RefObject<HTMLElement | null>,
    anchor: PopupPoint | null,
    flip = true,
): PopupPoint | null {
    const [placed, setPlaced] = useState<{
        anchorX: number;
        anchorY: number;
        pos: PopupPoint;
    } | null>(null);
    const ax = anchor?.x;
    const ay = anchor?.y;

    useLayoutEffect(() => {
        const el = ref.current;
        if (ax === undefined || ay === undefined || !el) return;
        const update = () => {
            const rect = el.getBoundingClientRect();
            const pos = placePopup({
                x: ax,
                y: ay,
                width: rect.width,
                height: rect.height,
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                flip,
            });
            setPlaced((prev) =>
                prev &&
                prev.anchorX === ax &&
                prev.anchorY === ay &&
                prev.pos.x === pos.x &&
                prev.pos.y === pos.y
                    ? prev
                    : { anchorX: ax, anchorY: ay, pos },
            );
        };
        update();
        const observer =
            typeof ResizeObserver !== "undefined"
                ? new ResizeObserver(update)
                : null;
        observer?.observe(el);
        window.addEventListener("resize", update);
        return () => {
            observer?.disconnect();
            window.removeEventListener("resize", update);
        };
    }, [ref, ax, ay, flip]);

    if (!anchor) return null;
    // A placement measured for a previous anchor is never reused
    return placed && placed.anchorX === anchor.x && placed.anchorY === anchor.y
        ? placed.pos
        : anchor;
}
