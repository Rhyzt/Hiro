import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";

const VIEWPORT_MARGIN = 8;

interface SelectionToolbarProps {
    // Viewport coordinates of the right-click that opened the toolbar
    x: number;
    y: number;
    selectedCount: number;
    supportsRolls: boolean;
    hasSelectedHolds: boolean;
    hasSelectedRices: boolean;
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    onToggleHoldType: () => void;
    onToggleFake: () => void;
    onMirror: () => void;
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
    shortcuts,
    onToggleHoldType,
    onToggleFake,
    onMirror,
    onDelete,
    onClose,
}: SelectionToolbarProps) {
    const ref = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ x, y });

    // Keep the toolbar fully inside the viewport
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const maxX = window.innerWidth - rect.width - VIEWPORT_MARGIN;
        const maxY = window.innerHeight - rect.height - VIEWPORT_MARGIN;
        setPos({
            x: Math.max(VIEWPORT_MARGIN, Math.min(x, maxX)),
            y: Math.max(VIEWPORT_MARGIN, Math.min(y, maxY)),
        });
    }, [x, y]);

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
                className="btn-compact"
                title={tip("Mirror selected notes horizontally", "mirror")}
                onClick={(e) => {
                    e.currentTarget.blur();
                    onMirror();
                }}
            >
                ⇄ Mirror
            </button>

            <button
                className="btn-compact danger-text"
                title={tip("Delete selected notes", "deleteSelected")}
                onClick={() => {
                    onDelete();
                    onClose();
                }}
            >
                ✕ Delete
            </button>
        </div>,
        document.body,
    );
}
