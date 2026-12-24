import { useEffect, useRef, useState } from "react";
import {
    computeMinimapPlacement,
    defaultMinimapLayout,
    minimapFallbackCenter,
    resizeMinimapLayout,
    snapMinimapPosition,
    type MinimapLayout,
} from "../core/minimap";
import { MoveHorizontalIcon } from "./commonIcons";

interface MinimapHandleProps {
    keyCount: number;
    preferredLaneWidth?: number;
    fieldAnchor?: number;
    layout: MinimapLayout;
    onChange: (patch: Partial<MinimapLayout>) => void;
}

type DragMode = "move" | "resize";

// Layout customize mode: moves the minimap anywhere across its pane (snapping
// to the playfield sides and the pane edges) and resizes it from its outer
// edge. Double click on the grip restores the default spot and width.
// It measures its parent, so it must be placed inside the pane container.
export function MinimapHandle({
    keyCount,
    preferredLaneWidth,
    fieldAnchor,
    layout,
    onChange,
}: MinimapHandleProps) {
    const rootRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{
        pointerId: number;
        mode: DragMode;
        grabOffset: number;
    } | null>(null);
    const [size, setSize] = useState({ width: 600, height: 500 });
    const [dragging, setDragging] = useState<DragMode | null>(null);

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

    const placement = computeMinimapPlacement(
        size.width,
        size.height,
        keyCount,
        layout,
        preferredLaneWidth,
        fieldAnchor,
    );
    const centerX = placement
        ? placement.left + placement.width / 2
        : minimapFallbackCenter(
              layout,
              size.width,
              size.height,
              keyCount,
              preferredLaneWidth,
              fieldAnchor,
          );
    // The resize edge is the one away from the playfield
    const resizeX = placement
        ? placement.side === "left"
            ? placement.left
            : placement.left + placement.width
        : null;

    function paneLeft(): number | null {
        const parent = rootRef.current?.parentElement;
        return parent ? parent.getBoundingClientRect().left : null;
    }

    function beginDrag(e: React.PointerEvent<HTMLDivElement>, mode: DragMode) {
        if (e.button !== 0) return;
        const left = paneLeft();
        if (left === null) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
            pointerId: e.pointerId,
            mode,
            grabOffset:
                mode === "move"
                    ? e.clientX - (left + centerX)
                    : e.clientX - (left + (resizeX ?? centerX)),
        };
        setDragging(mode);
    }

    function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        const left = paneLeft();
        if (!drag || e.pointerId !== drag.pointerId || left === null) return;
        const x = e.clientX - drag.grabOffset - left;
        if (drag.mode === "move") {
            onChange({
                position: snapMinimapPosition(
                    x,
                    layout.width,
                    size.width,
                    size.height,
                    keyCount,
                    preferredLaneWidth,
                    fieldAnchor,
                ),
            });
            return;
        }
        if (!placement) return;
        onChange(resizeMinimapLayout(layout, placement, x, size.width));
    }

    function finishDrag(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        dragRef.current = null;
        setDragging(null);
    }

    const { hidden: _hidden, ...defaults } = defaultMinimapLayout();

    return (
        <div ref={rootRef} className="minimap-handle">
            {placement && (
                <div
                    className={`minimap-handle-outline${dragging ? " dragging" : ""}`}
                    style={{ left: placement.left, width: placement.width }}
                />
            )}
            {placement && resizeX !== null && (
                <div
                    className={`minimap-handle-resize${
                        dragging === "resize" ? " dragging" : ""
                    }`}
                    style={{ left: resizeX }}
                    title="Drag to resize the minimap"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Minimap width"
                    aria-valuenow={placement.width}
                    onPointerDown={(e) => beginDrag(e, "resize")}
                    onPointerMove={handlePointerMove}
                    onPointerUp={finishDrag}
                    onPointerCancel={finishDrag}
                />
            )}
            <div
                className={`minimap-handle-grip${
                    dragging === "move" ? " dragging" : ""
                }${placement ? "" : " no-room"}`}
                style={{ left: centerX }}
                title={
                    placement
                        ? "Drag to move the minimap (snaps to the playfield sides and pane edges; double click to reset)"
                        : "No room for the minimap here: drag it to a free spot (double click to reset)"
                }
                role="slider"
                aria-label="Minimap position"
                aria-valuemin={0}
                aria-valuemax={size.width}
                aria-valuenow={Math.round(centerX)}
                onPointerDown={(e) => beginDrag(e, "move")}
                onPointerMove={handlePointerMove}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
                onDoubleClick={() => onChange(defaults)}
            >
                <MoveHorizontalIcon size={12} className="icon-inline" /> Minimap
            </div>
        </div>
    );
}
