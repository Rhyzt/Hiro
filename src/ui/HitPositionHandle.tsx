import { useRef, useState } from "react";
import { MoveVerticalIcon } from "./commonIcons";

// Distance (px) from the default spot at which the drag snaps to it
const SNAP_PX = 8;

interface HitPositionHandleProps {
    x0: number;
    fieldWidth: number;
    paneHeight: number;
    hitY: number;
    defaultHitY: number;
    upscroll: boolean;
    // null: back to the default spot
    onChange: (position: number | null) => void;
}

// Layout customize mode: drag handle that moves the judgment line of the
// playtest up/down. Snaps to the default spot; double click restores it.
export function HitPositionHandle({
    x0,
    fieldWidth,
    paneHeight,
    hitY,
    defaultHitY,
    upscroll,
    onChange,
}: HitPositionHandleProps) {
    const dragRef = useRef<{ pointerId: number; grabOffset: number } | null>(
        null,
    );
    const [dragging, setDragging] = useState(false);

    function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
            pointerId: e.pointerId,
            grabOffset: e.clientY - hitY,
        };
        setDragging(true);
    }

    function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId || paneHeight <= 0) return;
        const y = e.clientY - drag.grabOffset;
        if (Math.abs(y - defaultHitY) <= SNAP_PX) {
            onChange(null);
            return;
        }
        onChange((upscroll ? y : paneHeight - y) / paneHeight);
    }

    function finishDrag(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        dragRef.current = null;
        setDragging(false);
    }

    return (
        <div className="field-anchor-handle" aria-hidden="false">
            <div
                className={`hit-position-line${dragging ? " dragging" : ""}`}
                style={{ left: x0, width: fieldWidth, top: hitY }}
            />
            <div
                className={`field-anchor-grip hit-position-grip${dragging ? " dragging" : ""}`}
                style={{ left: Math.max(0, x0), top: hitY }}
                title="Drag to move the hit position up or down (double click to reset)"
                role="slider"
                aria-label="Hit position"
                aria-orientation="vertical"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={
                    paneHeight > 0 ? Math.round((hitY / paneHeight) * 100) : 0
                }
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
                onDoubleClick={() => onChange(null)}
            >
                <MoveVerticalIcon size={12} className="icon-inline" /> Hit
                position
            </div>
        </div>
    );
}
