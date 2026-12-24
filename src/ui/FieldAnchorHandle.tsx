import { useEffect, useRef, useState } from "react";
import {
    computeFieldLayout,
    DEFAULT_FIELD_ANCHOR,
    fieldLeft,
} from "../core/view";
import { fieldAnchorFromPointer, snapFieldAnchor } from "../core/uiLayout";
import { MoveHorizontalIcon } from "./commonIcons";

interface FieldAnchorHandleProps {
    keyCount: number;
    upscroll: boolean;
    preferredLaneWidth?: number;
    anchor?: number;
    onChange: (anchor: number) => void;
}

// Layout customize mode: drag handle that moves the playfield left/right
// inside its pane. Snaps to the center and thirds; double click recenters.
// It measures its parent, so it must be placed inside the pane container.
export function FieldAnchorHandle({
    keyCount,
    upscroll,
    preferredLaneWidth,
    anchor = DEFAULT_FIELD_ANCHOR,
    onChange,
}: FieldAnchorHandleProps) {
    const rootRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{ pointerId: number; grabOffset: number } | null>(
        null,
    );
    const [size, setSize] = useState({ width: 600, height: 500 });
    const [dragging, setDragging] = useState(false);

    useEffect(() => {
        const parent = rootRef.current?.parentElement;
        if (!parent) return;
        const update = () => {
            const width = Math.floor(parent.clientWidth);
            const height = Math.floor(parent.clientHeight);
            if (width > 0 && height > 0) {
                setSize((prev) =>
                    prev.width === width && prev.height === height
                        ? prev
                        : { width, height },
                );
            }
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(parent);
        return () => observer.disconnect();
    }, []);

    const layout = computeFieldLayout(
        size.width,
        size.height,
        keyCount,
        upscroll,
        preferredLaneWidth,
    );
    const fieldWidth = keyCount * layout.laneWidth;
    const x0 = fieldLeft(size.width, keyCount, layout.laneWidth, anchor);
    const centerX = x0 + fieldWidth / 2;

    function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        const parent = rootRef.current?.parentElement;
        if (!parent) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        const rect = parent.getBoundingClientRect();
        dragRef.current = {
            pointerId: e.pointerId,
            grabOffset: e.clientX - (rect.left + centerX),
        };
        setDragging(true);
    }

    function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        const parent = rootRef.current?.parentElement;
        if (!drag || e.pointerId !== drag.pointerId || !parent) return;
        const rect = parent.getBoundingClientRect();
        const raw = fieldAnchorFromPointer(
            e.clientX - drag.grabOffset,
            rect.left,
            rect.width,
        );
        onChange(snapFieldAnchor(raw));
    }

    function finishDrag(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        dragRef.current = null;
        setDragging(false);
    }

    return (
        <div ref={rootRef} className="field-anchor-handle" aria-hidden="false">
            <div
                className={`field-anchor-outline${dragging ? " dragging" : ""}`}
                style={{ left: x0, width: fieldWidth }}
            />
            <div
                className={`field-anchor-grip${dragging ? " dragging" : ""}`}
                style={{ left: centerX }}
                title="Drag to move the playfield left or right (double click to center)"
                role="slider"
                aria-label="Playfield position"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(anchor * 100)}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
                onDoubleClick={() => onChange(DEFAULT_FIELD_ANCHOR)}
            >
                <MoveHorizontalIcon size={12} className="icon-inline" />{" "}
                Playfield
            </div>
        </div>
    );
}
