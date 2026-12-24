import { useRef, type MouseEvent, type PointerEvent } from "react";
import {
    clampHudScale,
    hudFractionFromPoint,
    type HudElementLayout,
} from "../core/hudLayout";
import { CloseIcon } from "./commonIcons";
import { NotesHiddenIcon, NotesVisibleIcon } from "./editorIcons";

export interface HudHandleBox {
    // Center and unscaled size (px, pane coordinates)
    x: number;
    y: number;
    w: number;
    h: number;
    scale: number;
    visible: boolean;
    label: string;
    // Only moves sideways (the playfield)
    lockY?: boolean;
}

interface HudHandlesProps<Id extends string> {
    boxes: Record<Id, HudHandleBox>;
    order: readonly Id[];
    paneWidth: number;
    paneHeight: number;
    // null resets the element to its default
    onChange: (id: Id, patch: Partial<HudElementLayout> | null) => void;
    // Elements that can be removed (stickers) show a cross instead of the eye
    onRemove?: (id: Id) => void;
    // Right-click on an element
    onContextMenu?: (id: Id, e: MouseEvent<HTMLElement>) => void;
}

type Drag =
    | {
          kind: "move";
          pointerId: number;
          startX: number;
          startY: number;
          originX: number;
          originY: number;
      }
    | {
          kind: "resize";
          pointerId: number;
          centerX: number;
          centerY: number;
          startDist: number;
          startScale: number;
      };

// Customize mode: a dashed box per overlay element. Drag it to move, drag
// the corner (or scroll) to resize, the eye hides it, double-click resets.
export function HudHandles<Id extends string>({
    boxes,
    order,
    paneWidth,
    paneHeight,
    onChange,
    onRemove,
    onContextMenu,
}: HudHandlesProps<Id>) {
    return (
        <div className="hud-handles">
            {order.map((id) => (
                <HudHandle
                    key={id}
                    box={boxes[id]}
                    paneWidth={paneWidth}
                    paneHeight={paneHeight}
                    onChange={(patch) => onChange(id, patch)}
                    onRemove={onRemove ? () => onRemove(id) : undefined}
                    onContextMenu={
                        onContextMenu ? (e) => onContextMenu(id, e) : undefined
                    }
                />
            ))}
        </div>
    );
}

function HudHandle({
    box,
    paneWidth,
    paneHeight,
    onChange,
    onRemove,
    onContextMenu,
}: {
    box: HudHandleBox;
    paneWidth: number;
    paneHeight: number;
    onChange: (patch: Partial<HudElementLayout> | null) => void;
    onRemove?: () => void;
    onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
}) {
    const dragRef = useRef<Drag | null>(null);
    const w = Math.max(24, box.w * box.scale);
    const h = Math.max(16, box.h * box.scale);

    function paneRect(el: HTMLElement): DOMRect | null {
        return el.closest(".hud-handles")?.getBoundingClientRect() ?? null;
    }

    function startMove(e: PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
            kind: "move",
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            originX: box.x,
            originY: box.y,
        };
    }

    function startResize(e: PointerEvent<HTMLSpanElement>) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = paneRect(e.currentTarget);
        if (!rect) return;
        const cx = rect.left + box.x;
        const cy = rect.top + box.y;
        const dist = Math.hypot(e.clientX - cx, e.clientY - cy);
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
            kind: "resize",
            pointerId: e.pointerId,
            centerX: cx,
            centerY: cy,
            startDist: Math.max(4, dist),
            startScale: box.scale,
        };
    }

    function onPointerMove(e: PointerEvent<HTMLElement>) {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        if (drag.kind === "move") {
            const pos = hudFractionFromPoint(
                {
                    x: drag.originX + (e.clientX - drag.startX),
                    y: box.lockY
                        ? drag.originY
                        : drag.originY + (e.clientY - drag.startY),
                },
                paneWidth,
                paneHeight,
                // The whole element stays inside the pane, not only its center
                { w: box.w, h: box.h, scale: box.scale },
            );
            onChange(pos);
        } else {
            const dist = Math.hypot(
                e.clientX - drag.centerX,
                e.clientY - drag.centerY,
            );
            onChange({
                scale: clampHudScale((drag.startScale * dist) / drag.startDist),
            });
        }
    }

    function endDrag(e: PointerEvent<HTMLElement>) {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        dragRef.current = null;
    }

    const eyeLabel = onRemove
        ? `Remove ${box.label}`
        : box.visible
          ? `Hide ${box.label}`
          : `Show ${box.label}`;

    return (
        <div
            className={`hud-handle${box.visible ? "" : " hidden-el"}`}
            style={{
                left: box.x - w / 2,
                top: box.y - h / 2,
                width: w,
                height: h,
            }}
            title={`${box.label}: drag to move, drag the corner or scroll to resize, double-click to reset`}
            onPointerDown={startMove}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onContextMenu={onContextMenu}
            onDoubleClick={(e) => {
                e.stopPropagation();
                onChange(null);
            }}
            onWheel={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
                if (delta === 0) return;
                onChange({
                    scale: clampHudScale(box.scale * (delta < 0 ? 1.1 : 1 / 1.1)),
                });
            }}
        >
            <span className="hud-handle-label">
                {box.label}
                {box.scale !== 1 ? ` · ${Math.round(box.scale * 100)}%` : ""}
            </span>
            <button
                type="button"
                className="hud-handle-eye"
                title={eyeLabel}
                aria-label={eyeLabel}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                    e.stopPropagation();
                    if (onRemove) onRemove();
                    else onChange({ visible: !box.visible });
                }}
            >
                {onRemove ? (
                    <CloseIcon size={12} className="icon-inline" />
                ) : box.visible ? (
                    <NotesVisibleIcon size={12} className="icon-inline" />
                ) : (
                    <NotesHiddenIcon size={12} className="icon-inline" />
                )}
            </button>
            <span
                className="hud-handle-resize"
                onPointerDown={startResize}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
            />
        </div>
    );
}
