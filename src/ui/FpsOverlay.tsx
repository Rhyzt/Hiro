import { useEffect, useRef, useState } from "react";
import {
    FpsTracker,
    stackedBarsInset,
    type FpsSnapshot,
} from "../core/fps";
import type { FpsPosition } from "../core/uiLayout";

// Where the counter is drawn:
// - "home": top right of the window
// - "library": bottom right of the window
// - "editor": inside the editor stage (top right by default), movable in
//   layout customize mode; it must be placed inside the stage container
export type FpsPlacement = "home" | "library" | "editor";

interface FpsOverlayProps {
    enabled: boolean;
    placement: FpsPlacement;
    // Editor only: stored spot (fractions of the free stage area)
    position?: FpsPosition | null;
    // Editor only: layout customize mode lets the counter be dragged
    customizing?: boolean;
    onMove?: (position: FpsPosition | null) => void;
}

const EMPTY_SNAPSHOT: FpsSnapshot = {
    fps: 0,
    avgMs: 0,
    low1PctFps: 0,
    maxMs: 0,
    sampleCount: 0,
};

function clamp01(n: number): number {
    return Math.min(1, Math.max(0, n));
}

// Height of the bars currently stacked at the top of the counter's area
// (editor: stage mode bars such as Customize / Playtest / Reference; home:
// the library scan banner), so the counter moves below them
function measureTopInset(el: HTMLElement, placement: FpsPlacement): number {
    let containerTop = 0;
    let bars: Element[];
    if (placement === "editor") {
        const parent = el.parentElement;
        if (!parent) return 0;
        containerTop = parent.getBoundingClientRect().top;
        bars = Array.from(parent.querySelectorAll(":scope > .stage-mode-bar"));
    } else if (placement === "home") {
        bars = Array.from(document.querySelectorAll(".home-page > .scan-banner"));
    } else {
        return 0;
    }
    return stackedBarsInset(
        bars.map((b) => {
            const r = b.getBoundingClientRect();
            return { top: r.top - containerTop, bottom: r.bottom - containerTop };
        }),
        el.offsetHeight,
    );
}

export function FpsOverlay({
    enabled,
    placement,
    position = null,
    customizing = false,
    onMove,
}: FpsOverlayProps) {
    const [snap, setSnap] = useState<FpsSnapshot>(EMPTY_SNAPSHOT);
    const rootRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{
        pointerId: number;
        grabX: number;
        grabY: number;
    } | null>(null);
    const [dragging, setDragging] = useState(false);
    // Last applied top inset (px), written straight to a CSS variable
    const topInsetRef = useRef(-1);

    function applyTopInset() {
        const el = rootRef.current;
        if (!el) return;
        const inset = measureTopInset(el, placement);
        if (inset === topInsetRef.current) return;
        topInsetRef.current = inset;
        el.style.setProperty("--fps-top-inset", `${inset}px`);
    }

    useEffect(() => {
        if (!enabled) return;
        const tracker = new FpsTracker(500);
        let lastUiUpdate = performance.now();
        let rafId = 0;

        const step = (nowMs: number) => {
            tracker.record(nowMs);
            if (nowMs - lastUiUpdate >= 150) {
                lastUiUpdate = nowMs;
                setSnap(tracker.snapshot());
                // Bars come and go (customize, playtest, library scan…)
                applyTopInset();
            }
            rafId = window.requestAnimationFrame(step);
        };

        rafId = window.requestAnimationFrame(step);

        return () => {
            window.cancelAnimationFrame(rafId);
            setSnap(EMPTY_SNAPSHOT);
        };
    }, [enabled]);

    if (!enabled) return null;

    const fpsRounded = Math.round(snap.fps);
    const lowRounded = Math.round(snap.low1PctFps);
    const fpsColor =
        snap.sampleCount === 0
            ? "var(--text-muted)"
            : fpsRounded >= 55
              ? "var(--ok-text)"
              : fpsRounded >= 35
                ? "var(--warn-text)"
                : "var(--danger-text)";

    const movable = placement === "editor" && customizing && onMove;

    // Stored spot: fraction of the stage area the counter can move in (below
    // the bars stacked at the top of the stage)
    let style: React.CSSProperties | undefined;
    if (placement === "editor" && position) {
        style = {
            left: `calc((100% - var(--fps-w, 0px)) * ${position.x})`,
            top: `calc(var(--fps-top-inset, 0px) + (100% - var(--fps-top-inset, 0px) - var(--fps-h, 0px)) * ${position.y})`,
            right: "auto",
        };
    }

    function measuredStyleVars() {
        const el = rootRef.current;
        if (!el) return;
        el.style.setProperty("--fps-w", `${el.offsetWidth}px`);
        el.style.setProperty("--fps-h", `${el.offsetHeight}px`);
    }

    function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
        if (!movable || e.button !== 0) return;
        const el = rootRef.current;
        if (!el) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        const rect = el.getBoundingClientRect();
        dragRef.current = {
            pointerId: e.pointerId,
            grabX: e.clientX - rect.left,
            grabY: e.clientY - rect.top,
        };
        measuredStyleVars();
        setDragging(true);
    }

    function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        const el = rootRef.current;
        const parent = el?.parentElement;
        if (!drag || e.pointerId !== drag.pointerId || !el || !parent) return;
        const area = parent.getBoundingClientRect();
        const inset = Math.max(0, topInsetRef.current);
        const freeW = Math.max(1, area.width - el.offsetWidth);
        const freeH = Math.max(1, area.height - inset - el.offsetHeight);
        onMove?.({
            x: clamp01((e.clientX - drag.grabX - area.left) / freeW),
            y: clamp01((e.clientY - drag.grabY - area.top - inset) / freeH),
        });
    }

    function finishDrag(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        dragRef.current = null;
        setDragging(false);
    }

    return (
        <div
            ref={(el) => {
                rootRef.current = el;
                if (el) {
                    el.style.setProperty("--fps-w", `${el.offsetWidth}px`);
                    el.style.setProperty("--fps-h", `${el.offsetHeight}px`);
                    // A new element starts without the variable
                    topInsetRef.current = -1;
                    applyTopInset();
                }
            }}
            aria-label="FPS counter"
            className={`fps-overlay ${placement}${movable ? " movable" : ""}${
                dragging ? " dragging" : ""
            }`}
            style={style}
            title={
                movable
                    ? "Drag to move the FPS counter (double click to reset)"
                    : undefined
            }
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            onDoubleClick={() => {
                if (movable) onMove?.(null);
            }}
        >
            <strong style={{ color: fpsColor }}>
                {snap.sampleCount > 0 ? `${fpsRounded} FPS` : "… FPS"}
            </strong>
            <span className="fps-overlay-ms">
                {snap.sampleCount > 0 ? `${snap.avgMs.toFixed(1)} ms` : "— ms"}
            </span>
            <span className="fps-overlay-low">
                1% {snap.sampleCount > 0 ? lowRounded : "—"}
            </span>
        </div>
    );
}
