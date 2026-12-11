import {
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { useModalLayer } from "../app/modalLayer";

const MARGIN_PX = 8;

interface ShowcasePopoverProps {
    // Wanted top-left corner (px, showcase coordinates); kept on screen
    x: number;
    y: number;
    ariaLabel: string;
    className?: string;
    onClose: () => void;
    children: ReactNode;
}

// Small floating box of Customize mode (right-click menu, sticker library,
// plugin settings). Esc closes it before the showcase; so does a click
// outside of it.
export function ShowcasePopover({
    x,
    y,
    ariaLabel,
    className = "",
    onClose,
    children,
}: ShowcasePopoverProps) {
    useModalLayer({ onEscape: onClose });
    const ref = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ x, y });
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useLayoutEffect(() => {
        const el = ref.current;
        const pane = el?.parentElement;
        if (!el || !pane) return;
        const place = () => {
            const maxX = pane.clientWidth - el.offsetWidth - MARGIN_PX;
            const maxY = pane.clientHeight - el.offsetHeight - MARGIN_PX;
            setPos({
                x: Math.max(MARGIN_PX, Math.min(x, maxX)),
                y: Math.max(MARGIN_PX, Math.min(y, maxY)),
            });
        };
        place();
        // Its content can grow later (the sticker library loads from disk)
        const ro = new ResizeObserver(place);
        ro.observe(el);
        ro.observe(pane);
        return () => ro.disconnect();
    }, [x, y]);

    useEffect(() => {
        function onPointerDown(e: PointerEvent) {
            if (ref.current?.contains(e.target as Node)) return;
            onCloseRef.current();
        }
        window.addEventListener("pointerdown", onPointerDown, true);
        return () =>
            window.removeEventListener("pointerdown", onPointerDown, true);
    }, []);

    return (
        <div
            ref={ref}
            className={`showcase-popover ${className}`}
            role="dialog"
            aria-label={ariaLabel}
            style={{ left: pos.x, top: pos.y }}
            onContextMenu={(e) => e.stopPropagation()}
        >
            {children}
        </div>
    );
}
