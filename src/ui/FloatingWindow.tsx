import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const DEFAULT_WIN_WIDTH = 344;

let floatingZCounter = 1;
let floatingLayer: HTMLDivElement | null = null;

// Shared stacking order for every floating window (plugins and dock blocks)
export function nextFloatingZ(): number {
    floatingZCounter += 1;
    return floatingZCounter;
}

export function currentFloatingZ(): number {
    return floatingZCounter;
}

// Floating windows live in one fixed layer so their z-order never escapes above modals
function getFloatingLayer(): HTMLDivElement {
    if (floatingLayer && document.body.contains(floatingLayer)) {
        return floatingLayer;
    }
    const el = document.createElement("div");
    el.className = "floating-layer";
    document.body.appendChild(el);
    floatingLayer = el;
    return el;
}

export function clampWindowPos(
    x: number,
    y: number,
    width: number = DEFAULT_WIN_WIDTH,
    height: number = 120,
): { x: number; y: number } {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minX = 8;
    const minY = 42;
    const maxX = Math.max(minX, vw - Math.min(width, vw - 16) - 8);
    const maxY = Math.max(minY, vh - Math.min(height, 72) - 8);
    return {
        x: Math.round(Math.min(maxX, Math.max(minX, x))),
        y: Math.round(Math.min(maxY, Math.max(minY, y))),
    };
}

export interface FloatingWindowProps {
    title: ReactNode;
    ariaLabel: string;
    x: number;
    y: number;
    z: number;
    collapsed: boolean;
    className?: string;
    bodyClassName?: string;
    closeTitle?: string;
    onFocus: () => void;
    onMove: (x: number, y: number) => void;
    onToggleCollapse: () => void;
    onClose: () => void;
    children: ReactNode;
}

export function FloatingWindow({
    title,
    ariaLabel,
    x,
    y,
    z,
    collapsed,
    className,
    bodyClassName,
    closeTitle = "Close window",
    onFocus,
    onMove,
    onToggleCollapse,
    onClose,
    children,
}: FloatingWindowProps) {
    const winRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{
        pointerId: number;
        startClientX: number;
        startClientY: number;
        origX: number;
        origY: number;
        width: number;
        height: number;
        curX: number;
        curY: number;
    } | null>(null);
    const [dragging, setDragging] = useState(false);

    function handleHeaderPointerDown(e: React.PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement).closest("button")) return;
        const el = winRef.current;
        if (!el) return;
        onFocus();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const rect = el.getBoundingClientRect();
        dragRef.current = {
            pointerId: e.pointerId,
            startClientX: e.clientX,
            startClientY: e.clientY,
            origX: x,
            origY: y,
            width: rect.width,
            height: rect.height,
            curX: x,
            curY: y,
        };
        setDragging(true);
    }

    function handleHeaderPointerMove(e: React.PointerEvent<HTMLDivElement>) {
        const d = dragRef.current;
        const el = winRef.current;
        if (!d || e.pointerId !== d.pointerId || !el) return;
        const next = clampWindowPos(
            d.origX + (e.clientX - d.startClientX),
            d.origY + (e.clientY - d.startClientY),
            d.width,
            d.height,
        );
        d.curX = next.x;
        d.curY = next.y;
        el.style.left = `${next.x}px`;
        el.style.top = `${next.y}px`;
    }

    function finishDrag(e: React.PointerEvent<HTMLDivElement>) {
        const d = dragRef.current;
        if (!d || e.pointerId !== d.pointerId) return;
        dragRef.current = null;
        setDragging(false);
        onMove(d.curX, d.curY);
    }

    return createPortal(
        <section
            ref={winRef}
            className={`plugin-float-win${className ? ` ${className}` : ""}${
                dragging ? " dragging" : ""
            }${collapsed ? " collapsed" : ""}`}
            style={{ left: x, top: y, zIndex: z }}
            role="dialog"
            aria-label={ariaLabel}
            onMouseDown={onFocus}
        >
            <div
                className="plugin-float-header"
                title="Drag to move window"
                onPointerDown={handleHeaderPointerDown}
                onPointerMove={handleHeaderPointerMove}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
            >
                <div className="plugin-float-title">{title}</div>
                <div className="plugin-float-actions">
                    <button
                        className="btn-step"
                        title={collapsed ? "Expand window" : "Collapse window"}
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onToggleCollapse();
                        }}
                    >
                        {collapsed ? "+" : "−"}
                    </button>
                    <button
                        className="btn-step"
                        title={closeTitle}
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onClose();
                        }}
                    >
                        ✕
                    </button>
                </div>
            </div>

            {!collapsed && (
                <div
                    className={`plugin-float-body${
                        bodyClassName ? ` ${bodyClassName}` : ""
                    }`}
                >
                    {children}
                </div>
            )}
        </section>,
        getFloatingLayer(),
    );
}
