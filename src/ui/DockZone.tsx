import { Fragment, useEffect, useRef, useState } from "react";
import type { DockSide } from "../core/dockLayout";
import {
    clampZoneSplit,
    DOCK_SLOTS,
    MAX_ZONE_WIDTH,
    MIN_ZONE_WIDTH,
    type DockableBlockId,
    type DockSlot,
} from "../core/uiLayout";
import { CloseIcon, FloatWindowIcon, SwapVerticalIcon } from "./commonIcons";
import { DOCK_ICONS } from "./dockIcons";

export interface DockZoneTab {
    id: DockableBlockId;
    name: string;
}

export interface DockZoneStack {
    tabs: readonly DockZoneTab[];
    activeId: DockableBlockId | null;
}

interface DockZoneProps {
    side: DockSide;
    width: number;
    // Largest width the stage still allows (resizing never exceeds it)
    maxWidth: number;
    // Not enough room: shows only the tab bar
    collapsed: boolean;
    // While collapsed: a click on a tab unfolds this column (folding the
    // other one); without room for a single column the tab floats instead
    canExpand: boolean;
    // Height of the top group as a fraction of the column
    split: number;
    stacks: Record<DockSlot, DockZoneStack>;
    onActivate: (id: DockableBlockId) => void;
    onClose: (id: DockableBlockId) => void;
    onFloat: (id: DockableBlockId) => void;
    onResize: (side: DockSide, width: number) => void;
    onResizeSplit: (side: DockSide, split: number) => void;
    onSwap: (side: DockSide) => void;
    // Stable callbacks receiving the element that hosts each group's content
    hostRefs: Record<DockSlot, (host: HTMLDivElement | null) => void>;
}

// Docked column between a dock strip and the stage, with up to two stacked
// tab groups. The block content is rendered by the Inspector through a portal
// into each group's body element.
export function DockZone({
    side,
    width,
    maxWidth,
    collapsed,
    canExpand,
    split,
    stacks,
    onActivate,
    onClose,
    onFloat,
    onResize,
    onResizeSplit,
    onSwap,
    hostRefs,
}: DockZoneProps) {
    const asideRef = useRef<HTMLElement>(null);
    const [liveWidth, setLiveWidth] = useState<number | null>(null);
    const [liveSplit, setLiveSplit] = useState<number | null>(null);
    const dragRef = useRef<{
        pointerId: number;
        startX: number;
        startWidth: number;
        width: number;
    } | null>(null);
    const splitDragRef = useRef<{ pointerId: number; split: number } | null>(
        null,
    );
    const rafRef = useRef(0);
    const splitRafRef = useRef(0);

    useEffect(
        () => () => {
            window.cancelAnimationFrame(rafRef.current);
            window.cancelAnimationFrame(splitRafRef.current);
        },
        [],
    );

    function clampWidth(value: number): number {
        const upper = Math.max(MIN_ZONE_WIDTH, Math.min(MAX_ZONE_WIDTH, maxWidth));
        return Math.round(Math.min(upper, Math.max(MIN_ZONE_WIDTH, value)));
    }

    function handleResizeDown(e: React.PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startWidth: width,
            width,
        };
        setLiveWidth(width);
    }

    function handleResizeMove(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        const delta =
            side === "left" ? e.clientX - drag.startX : drag.startX - e.clientX;
        drag.width = clampWidth(drag.startWidth + delta);
        // One layout change per frame keeps the canvases from thrashing
        if (rafRef.current === 0) {
            rafRef.current = window.requestAnimationFrame(() => {
                rafRef.current = 0;
                const current = dragRef.current;
                if (current) setLiveWidth(current.width);
            });
        }
    }

    function handleResizeEnd(e: React.PointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        dragRef.current = null;
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
        setLiveWidth(null);
        if (drag.width !== width) onResize(side, drag.width);
    }

    function handleSplitDown(e: React.PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        splitDragRef.current = { pointerId: e.pointerId, split };
        setLiveSplit(split);
    }

    function handleSplitMove(e: React.PointerEvent<HTMLDivElement>) {
        const drag = splitDragRef.current;
        const aside = asideRef.current;
        if (!drag || e.pointerId !== drag.pointerId || !aside) return;
        const rect = aside.getBoundingClientRect();
        if (rect.height <= 0) return;
        drag.split = clampZoneSplit(
            (e.clientY - rect.top) / rect.height,
            rect.height,
        );
        if (splitRafRef.current === 0) {
            splitRafRef.current = window.requestAnimationFrame(() => {
                splitRafRef.current = 0;
                const current = splitDragRef.current;
                if (current) setLiveSplit(current.split);
            });
        }
    }

    function handleSplitEnd(e: React.PointerEvent<HTMLDivElement>) {
        const drag = splitDragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        splitDragRef.current = null;
        window.cancelAnimationFrame(splitRafRef.current);
        splitRafRef.current = 0;
        setLiveSplit(null);
        if (drag.split !== split) onResizeSplit(side, drag.split);
    }

    const shownWidth = collapsed ? width : (liveWidth ?? width);
    const shownSplit = liveSplit ?? split;
    const visibleSlots = DOCK_SLOTS.filter(
        (slot) => stacks[slot].activeId !== null,
    );
    const stacked = visibleSlots.length === 2;

    function renderTabs(slot: DockSlot) {
        const stack = stacks[slot];
        return stack.tabs.map((tab) => {
            const active = tab.id === stack.activeId;
            const TabIcon = DOCK_ICONS[tab.id];
            return (
                <div
                    key={tab.id}
                    className={`dock-zone-tab${active ? " active" : ""}`}
                >
                    <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className="dock-zone-tab-btn"
                        aria-label={tab.name}
                        title={
                            !collapsed
                                ? tab.name
                                : canExpand
                                  ? `${tab.name} — click to show it (folds the other side)`
                                  : `${tab.name} — not enough room, click to float`
                        }
                        onClick={(e) => {
                            e.currentTarget.blur();
                            if (collapsed && !canExpand) onFloat(tab.id);
                            else onActivate(tab.id);
                        }}
                    >
                        <TabIcon size={14} />
                        {!collapsed && <span>{tab.name}</span>}
                    </button>
                    {!collapsed && active && (
                        <>
                            <button
                                type="button"
                                className="btn-step"
                                title="Float this window"
                                aria-label="Float this window"
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    onFloat(tab.id);
                                }}
                            >
                                <FloatWindowIcon size={12} />
                            </button>
                            <button
                                type="button"
                                className="btn-step"
                                title={`Hide ${tab.name}`}
                                aria-label={`Hide ${tab.name}`}
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    onClose(tab.id);
                                }}
                            >
                                <CloseIcon size={12} />
                            </button>
                        </>
                    )}
                </div>
            );
        });
    }

    return (
        <aside
            ref={asideRef}
            className={`dock-zone ${side}${collapsed ? " collapsed" : ""}`}
            style={{ width: shownWidth }}
            aria-label={side === "left" ? "Left dock zone" : "Right dock zone"}
        >
            {collapsed ? (
                <div className="dock-zone-tabs" role="tablist">
                    {DOCK_SLOTS.map((slot) => renderTabs(slot))}
                </div>
            ) : (
                visibleSlots.map((slot, index) => (
                    <Fragment key={slot}>
                        {index === 1 && (
                            <div
                                className="dock-zone-split"
                                role="separator"
                                aria-orientation="horizontal"
                                title="Drag to resize the groups"
                                onPointerDown={handleSplitDown}
                                onPointerMove={handleSplitMove}
                                onPointerUp={handleSplitEnd}
                                onPointerCancel={handleSplitEnd}
                            >
                                <button
                                    type="button"
                                    className="btn-step dock-zone-swap"
                                    title="Swap the top and bottom groups"
                                    aria-label="Swap the top and bottom groups"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                        e.currentTarget.blur();
                                        onSwap(side);
                                    }}
                                >
                                    <SwapVerticalIcon size={14} />
                                </button>
                            </div>
                        )}
                        <section
                            className={`dock-zone-stack ${slot}`}
                            style={
                                stacked && index === 0
                                    ? { flex: `0 0 ${shownSplit * 100}%` }
                                    : { flex: 1 }
                            }
                        >
                            <div className="dock-zone-tabs" role="tablist">
                                {renderTabs(slot)}
                            </div>
                            <div
                                ref={hostRefs[slot]}
                                className="plugin-float-body dock-float-body dock-zone-body"
                            />
                        </section>
                    </Fragment>
                ))
            )}

            {!collapsed && (
                <div
                    className="dock-zone-resizer"
                    role="separator"
                    aria-orientation="vertical"
                    title="Drag to resize"
                    onPointerDown={handleResizeDown}
                    onPointerMove={handleResizeMove}
                    onPointerUp={handleResizeEnd}
                    onPointerCancel={handleResizeEnd}
                />
            )}
        </aside>
    );
}
