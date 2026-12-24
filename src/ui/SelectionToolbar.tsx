import { useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import { DeleteIcon, MirrorIcon } from "./commonIcons";
import { usePopupPlacement } from "./usePopupPlacement";

interface SelectionToolbarProps {
    // Viewport coordinates of the right-click that opened the toolbar
    x: number;
    y: number;
    selectedCount: number;
    supportsRolls: boolean;
    hasSelectedHolds: boolean;
    hasSelectedRices: boolean;
    // The two lanes of the selection (null: it takes any other number)
    lanePair: readonly [number, number] | null;
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    onToggleHoldType: () => void;
    onToggleFake: () => void;
    onMirror: () => void;
    onSwap: (laneA: number, laneB: number) => void;
    onDelete: () => void;
    onClose: () => void;
}

// Floating actions for the current note selection (opened with right-click)
export function SelectionToolbar({
    x,
    y,
    selectedCount,
    supportsRolls,
    hasSelectedHolds,
    hasSelectedRices,
    lanePair,
    shortcuts,
    onToggleHoldType,
    onToggleFake,
    onMirror,
    onSwap,
    onDelete,
    onClose,
}: SelectionToolbarProps) {
    const ref = useRef<HTMLDivElement>(null);
    // Keep the toolbar fully inside the viewport (pushed back, not flipped)
    const anchor = useMemo(() => ({ x, y }), [x, y]);
    const pos = usePopupPlacement(ref, anchor, false) ?? anchor;

    // Any press outside the toolbar closes it
    useEffect(() => {
        function onMouseDown(e: MouseEvent) {
            if (!ref.current?.contains(e.target as Node)) onClose();
        }
        window.addEventListener("mousedown", onMouseDown, true);
        return () => window.removeEventListener("mousedown", onMouseDown, true);
    }, [onClose]);

    function tip(label: string, action: ShortcutAction): string {
        const key = formatShortcut(shortcuts[action]);
        return key ? `${label} (${key})` : label;
    }

    return createPortal(
        <div
            ref={ref}
            className="selection-toolbar"
            role="toolbar"
            aria-label="Selection actions"
            style={{ left: pos.x, top: pos.y }}
            onContextMenu={(e) => e.preventDefault()}
        >
            <span className="selection-toolbar-count">
                {selectedCount} selected
            </span>

            {supportsRolls && (
                <button
                    className="btn-compact"
                    disabled={!hasSelectedHolds}
                    title={tip(
                        "Toggle selected holds between LN and Roll",
                        "toggleHoldType",
                    )}
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleHoldType();
                    }}
                >
                    LN/Roll
                </button>
            )}

            {supportsRolls && (
                <button
                    className="btn-compact"
                    disabled={!hasSelectedRices}
                    title={tip(
                        "Toggle selected rice notes as Fake taps (F)",
                        "toggleFake",
                    )}
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleFake();
                    }}
                >
                    Fake
                </button>
            )}

            <button
                className="btn-compact btn-with-icon"
                title={tip("Mirror selected notes horizontally", "mirror")}
                onClick={(e) => {
                    e.currentTarget.blur();
                    onMirror();
                }}
            >
                <MirrorIcon size={12} />
                Mirror
            </button>

            {lanePair && (
                <button
                    className="btn-compact"
                    title={`Swap the selected notes of K${lanePair[0] + 1} and K${lanePair[1] + 1}`}
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onSwap(lanePair[0], lanePair[1]);
                    }}
                >
                    Swap
                </button>
            )}

            <button
                className="btn-compact btn-with-icon danger-text"
                title={tip("Delete selected notes", "deleteSelected")}
                onClick={() => {
                    onDelete();
                    onClose();
                }}
            >
                <DeleteIcon size={12} />
                Delete
            </button>
        </div>,
        document.body,
    );
}
