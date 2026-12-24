import { useEffect, useRef, useState } from "react";
import type { ChartWorkTimer } from "../app/chartWorkTimer";
import { formatWorkDuration } from "../core/workTimer";
import { TimerIcon } from "./commonIcons";
import { usePopupPlacement } from "./usePopupPlacement";

interface WorkTimerPillProps {
    timer: ChartWorkTimer;
}

// Top bar pill showing the time spent working on the open difficulty.
// Clicking it offers to reset that difficulty's timer.
export function WorkTimerPill({ timer }: WorkTimerPillProps) {
    const [snap, setSnap] = useState(() => timer.snapshot());
    // Viewport position of the reset menu (fixed, so the top bar's
    // overflow clipping never hides it); null when closed
    const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
    const menuOpen = menuAt !== null;
    const setMenuOpen = (open: boolean) => {
        if (!open) setMenuAt(null);
    };
    const wrapRef = useRef<HTMLSpanElement>(null);
    const menuRef = useRef<HTMLSpanElement>(null);
    // Anchored under the pill: pushed back inside instead of flipped
    const menuPos = usePopupPlacement(menuRef, menuAt, false);

    useEffect(() => {
        setSnap(timer.snapshot());
        return timer.subscribe(() => setSnap(timer.snapshot()));
    }, [timer]);

    useEffect(() => {
        if (!menuOpen) return;
        function onMouseDown(e: MouseEvent) {
            if (!wrapRef.current?.contains(e.target as Node)) {
                setMenuOpen(false);
            }
        }
        window.addEventListener("mousedown", onMouseDown);
        return () => window.removeEventListener("mousedown", onMouseDown);
    }, [menuOpen]);

    if (!snap.key) return null;

    return (
        <span className="work-timer" ref={wrapRef}>
            <button
                className={`pill work-timer-pill${snap.counting ? "" : " paused"}`}
                title={`Time worked on this difficulty: ${formatWorkDuration(
                    snap.totalMs,
                )} (this session: ${formatWorkDuration(snap.sessionMs)})${
                    snap.counting
                        ? ""
                        : " · Paused (idle for 5 minutes or window unfocused)"
                }`}
                onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    e.currentTarget.blur();
                    setMenuAt((cur) =>
                        cur ? null : { x: rect.left, y: rect.bottom + 4 },
                    );
                }}
            >
                <TimerIcon size={12} className="icon-inline" />{" "}
                {formatWorkDuration(snap.totalMs)}
            </button>
            {menuPos && (
                <span
                    ref={menuRef}
                    className="work-timer-menu"
                    role="menu"
                    style={{ left: menuPos.x, top: menuPos.y }}
                >
                    <span className="work-timer-menu-text">
                        Reset the work timer for this difficulty?
                    </span>
                    <button
                        className="btn-compact danger-text"
                        role="menuitem"
                        onClick={() => {
                            timer.resetCurrent();
                            setMenuOpen(false);
                        }}
                    >
                        Reset timer
                    </button>
                </span>
            )}
        </span>
    );
}
