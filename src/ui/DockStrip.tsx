import { Fragment, useEffect, useRef, useState } from "react";
import { dockBlockDef, type DockBlockId, type DockSide } from "../core/dockLayout";
import {
    DOCK_SIDES,
    MAX_QUICK_LABEL,
    stripDropIndex,
    type StripItem,
    type StripSlot,
} from "../core/uiLayout";
import { usePopupPlacement } from "./usePopupPlacement";
import { PlusIcon, QuickActionIcon } from "./commonIcons";
import { DOCK_ICONS } from "./dockIcons";

// error / warn: problems or something waiting; info: something new to read
export type DockBadgeTone = "error" | "warn" | "info";

export interface StripDropMarker {
    side: DockSide;
    index: number;
}

interface DockStripProps {
    side: DockSide;
    items: readonly StripItem[];
    openIds: ReadonlySet<DockBlockId>;
    // The open ones whose content is on screen (not behind another tab, not
    // collapsed)
    visibleIds: ReadonlySet<DockBlockId>;
    badges?: Partial<Record<DockBlockId, DockBadgeTone>>;
    // Layout customize mode: buttons can be dragged, moved and removed
    customizing: boolean;
    dropMarker: StripDropMarker | null;
    canAddQuickAction: boolean;
    // Full title (and shortcut) of a pinned command, used as tooltip
    commandTitle: (commandId: string) => string;
    onToggle: (id: DockBlockId) => void;
    onRunCommand: (commandId: string) => void;
    onDragHover: (marker: StripDropMarker | null) => void;
    onMoveItem: (from: StripSlot, to: StripSlot) => void;
    onMoveToOtherSide: (index: number) => void;
    onRemoveItem: (index: number) => void;
    onRenameCommand: (commandId: string, label: string) => void;
    onAddQuickAction: () => void;
}

interface ItemMenu {
    index: number;
    x: number;
    y: number;
    renaming: boolean;
}

const DRAG_THRESHOLD_PX = 4;
const DOCK_ICON_SIZE = 16;

// Strip slot under a viewport point (searches both strips), or null
function slotFromPoint(x: number, y: number): StripSlot | null {
    for (const side of DOCK_SIDES) {
        const strip = document.querySelector<HTMLElement>(
            `.dock-strip.${side}`,
        );
        if (!strip) continue;
        const rect = strip.getBoundingClientRect();
        if (
            x < rect.left - 24 ||
            x > rect.right + 24 ||
            y < rect.top ||
            y > rect.bottom
        ) {
            continue;
        }
        const centers = Array.from(
            strip.querySelectorAll<HTMLElement>("[data-strip-item]"),
        ).map((el) => {
            const r = el.getBoundingClientRect();
            return r.top + r.height / 2;
        });
        return { side, index: stripDropIndex(centers, y) };
    }
    return null;
}

export function DockStrip({
    side,
    items,
    openIds,
    visibleIds,
    badges,
    customizing,
    dropMarker,
    canAddQuickAction,
    commandTitle,
    onToggle,
    onRunCommand,
    onDragHover,
    onMoveItem,
    onMoveToOtherSide,
    onRemoveItem,
    onRenameCommand,
    onAddQuickAction,
}: DockStripProps) {
    const dragRef = useRef<{
        index: number;
        pointerId: number;
        startX: number;
        startY: number;
        active: boolean;
        target: StripSlot | null;
    } | null>(null);
    const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
    const [menu, setMenu] = useState<ItemMenu | null>(null);
    const [renameValue, setRenameValue] = useState("");
    const menuRef = useRef<HTMLDivElement>(null);
    // Flips the menu left/up when it would leave the viewport (right strip)
    const menuPos = usePopupPlacement(menuRef, menu);

    useEffect(() => {
        if (!customizing) {
            setMenu(null);
            setDraggingIndex(null);
            dragRef.current = null;
        }
    }, [customizing]);

    useEffect(() => {
        if (!menu) return;
        function onPointerDown(e: PointerEvent) {
            if (menuRef.current?.contains(e.target as Node)) return;
            setMenu(null);
        }
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape") {
                e.stopPropagation();
                setMenu(null);
            }
        }
        window.addEventListener("pointerdown", onPointerDown, true);
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("pointerdown", onPointerDown, true);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [menu]);

    function handlePointerDown(
        e: React.PointerEvent<HTMLButtonElement>,
        index: number,
    ) {
        if (!customizing || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
            index,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            active: false,
            target: null,
        };
    }

    function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        if (!drag.active) {
            const moved = Math.hypot(
                e.clientX - drag.startX,
                e.clientY - drag.startY,
            );
            if (moved < DRAG_THRESHOLD_PX) return;
            drag.active = true;
            setDraggingIndex(drag.index);
        }
        drag.target = slotFromPoint(e.clientX, e.clientY);
        onDragHover(drag.target);
    }

    function handlePointerEnd(e: React.PointerEvent<HTMLButtonElement>) {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;
        dragRef.current = null;
        setDraggingIndex(null);
        onDragHover(null);
        if (drag.active && drag.target && e.type === "pointerup") {
            onMoveItem({ side, index: drag.index }, drag.target);
        }
    }

    function openMenu(e: React.MouseEvent, index: number) {
        if (!customizing) return;
        e.preventDefault();
        const item = items[index];
        setRenameValue(item?.kind === "command" ? item.label : "");
        setMenu({ index, x: e.clientX, y: e.clientY, renaming: false });
    }

    function commitRename() {
        const item = menu ? items[menu.index] : undefined;
        if (item?.kind === "command") {
            onRenameCommand(item.commandId, renameValue);
        }
        setMenu(null);
    }

    const menuItem = menu ? items[menu.index] : undefined;

    return (
        <nav
            className={`dock-strip ${side}${customizing ? " customizing" : ""}`}
            aria-label={side === "left" ? "Editing panels" : "Map panels"}
        >
            {items.map((item, index) => {
                const marker = dropMarker?.side === side &&
                    dropMarker.index === index && (
                        <div className="dock-drop-marker" aria-hidden="true" />
                    );
                const dragClass =
                    draggingIndex === index ? " dragging" : "";
                const dragProps = {
                    "data-strip-item": "",
                    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) =>
                        handlePointerDown(e, index),
                    onPointerMove: handlePointerMove,
                    onPointerUp: handlePointerEnd,
                    onPointerCancel: handlePointerEnd,
                    onContextMenu: (e: React.MouseEvent) => openMenu(e, index),
                };

                if (item.kind === "block") {
                    const block = dockBlockDef(item.id);
                    const BlockIcon = DOCK_ICONS[item.id];
                    const badge = badges?.[item.id];
                    return (
                        <Fragment key={`block-${item.id}`}>
                            {marker}
                            <button
                                className={`dock-btn${
                                    visibleIds.has(item.id)
                                        ? " active"
                                        : openIds.has(item.id)
                                          ? " open"
                                          : ""
                                }${dragClass}`}
                                title={
                                    customizing
                                        ? `${block.name} — drag to move, double click to open, right click for options`
                                        : block.title
                                }
                                {...dragProps}
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    if (!customizing) onToggle(item.id);
                                }}
                                onDoubleClick={(e) => {
                                    e.currentTarget.blur();
                                    // Single clicks are reserved for dragging
                                    // while customizing
                                    if (customizing) onToggle(item.id);
                                }}
                            >
                                <BlockIcon className="dock-icon" size={DOCK_ICON_SIZE} />
                                <span className="dock-label">
                                    {block.label}
                                </span>
                                {badge && (
                                    <span
                                        className={`dock-badge ${badge}`}
                                        aria-label={
                                            badge === "error"
                                                ? "Has errors"
                                                : badge === "warn"
                                                  ? "Needs attention"
                                                  : "Something new"
                                        }
                                    />
                                )}
                            </button>
                        </Fragment>
                    );
                }

                return (
                    <Fragment key={`cmd-${item.commandId}`}>
                        {marker}
                        <button
                            className={`dock-btn quick${dragClass}`}
                            title={
                                customizing
                                    ? `${item.label} — drag to move, right click for options`
                                    : commandTitle(item.commandId)
                            }
                            {...dragProps}
                            onClick={(e) => {
                                e.currentTarget.blur();
                                if (!customizing) onRunCommand(item.commandId);
                            }}
                        >
                            <QuickActionIcon
                                className="dock-icon"
                                size={DOCK_ICON_SIZE}
                            />
                            <span className="dock-label">{item.label}</span>
                        </button>
                    </Fragment>
                );
            })}

            {dropMarker?.side === side && dropMarker.index >= items.length && (
                <div className="dock-drop-marker" aria-hidden="true" />
            )}

            {customizing && (
                <button
                    className="dock-btn dock-add"
                    disabled={!canAddQuickAction}
                    title={
                        canAddQuickAction
                            ? "Add a quick action button"
                            : "Quick action limit reached"
                    }
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onAddQuickAction();
                    }}
                >
                    <PlusIcon className="dock-icon" size={DOCK_ICON_SIZE} />
                    <span className="dock-label">Quick</span>
                </button>
            )}

            {menu && menuItem && menuPos && (
                <div
                    ref={menuRef}
                    className="menu dock-item-menu"
                    style={{ left: menuPos.x, top: menuPos.y }}
                    role="menu"
                >
                    {menu.renaming && menuItem.kind === "command" ? (
                        <div className="dock-item-rename">
                            <input
                                type="text"
                                autoFocus
                                value={renameValue}
                                maxLength={MAX_QUICK_LABEL}
                                onChange={(e) => setRenameValue(e.target.value)}
                                onKeyDown={(e) => {
                                    e.stopPropagation();
                                    if (e.key === "Enter") commitRename();
                                    if (e.key === "Escape") setMenu(null);
                                }}
                            />
                            <button
                                className="btn-compact btn-primary"
                                onClick={commitRename}
                            >
                                OK
                            </button>
                        </div>
                    ) : (
                        <>
                            <button
                                role="menuitem"
                                onClick={() => {
                                    onMoveToOtherSide(menu.index);
                                    setMenu(null);
                                }}
                            >
                                Move to the {side === "left" ? "right" : "left"}{" "}
                                strip
                            </button>
                            {menuItem.kind === "command" && (
                                <>
                                    <button
                                        role="menuitem"
                                        onClick={() =>
                                            setMenu({ ...menu, renaming: true })
                                        }
                                    >
                                        Rename label…
                                    </button>
                                    <button
                                        role="menuitem"
                                        onClick={() => {
                                            onRemoveItem(menu.index);
                                            setMenu(null);
                                        }}
                                    >
                                        Remove
                                    </button>
                                </>
                            )}
                            <button
                                role="menuitem"
                                disabled={!canAddQuickAction}
                                onClick={() => {
                                    onAddQuickAction();
                                    setMenu(null);
                                }}
                            >
                                Add quick action…
                            </button>
                        </>
                    )}
                </div>
            )}
        </nav>
    );
}
