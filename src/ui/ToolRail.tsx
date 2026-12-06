import type { NoteType } from "../core/model";
import type { ToolMode } from "./Field";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";

interface ToolRailProps {
    mode: ToolMode;
    supportedTypes: readonly NoteType[];
    keyboardMode: boolean;
    selectedCount: number;
    hasSelectedHolds?: boolean;
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    hasSelectedRices?: boolean;
    notesHidden: boolean;
    onToggleHideNotes: () => void;
    onToggleFake?: () => void;
    onModeChange: (mode: ToolMode) => void;
    onToggleKeyboard: () => void;
    onToggleHoldType?: () => void;
    onMirror: () => void;
    onDelete: () => void;
}

const MODES: readonly {
    id: ToolMode;
    noteType?: NoteType;
    action: ShortcutAction;
    label: string;
    tip: string;
}[] = [
    {
        id: "edit",
        action: "modeEdit",
        label: "Edit",
        tip: "Select & move notes",
    },
    {
        id: "rice",
        noteType: "rice",
        action: "modeRice",
        label: "Rice",
        tip: "Place rice notes",
    },
    {
        id: "ln",
        noteType: "ln",
        action: "modeLn",
        label: "LN",
        tip: "Place & resize long notes",
    },
    {
        id: "roll",
        noteType: "roll",
        action: "modeRoll",
        label: "Roll",
        tip: "Place & resize roll notes",
    },
    {
        id: "mine",
        noteType: "mine",
        action: "modeMine",
        label: "Mine",
        tip: "Place mines",
    },
    {
        id: "lift",
        noteType: "lift",
        action: "modeLift",
        label: "Lift",
        tip: "Place lift notes",
    },
];

export function ToolRail({
    mode,
    supportedTypes,
    keyboardMode,
    selectedCount,
    hasSelectedHolds = false,
    shortcuts,
    hasSelectedRices = false,
    notesHidden,
    onToggleHideNotes,
    onToggleFake,
    onModeChange,
    onToggleKeyboard,
    onToggleHoldType,
    onMirror,
    onDelete,
}: ToolRailProps) {
    function tip(label: string, action: ShortcutAction): string {
        const key = formatShortcut(shortcuts[action]);
        return key ? `${label} (${key})` : label;
    }

    const visibleModes = MODES.filter(
        (m) => m.noteType === undefined || supportedTypes.includes(m.noteType),
    );
    const supportsRolls = supportedTypes.includes("roll");

    return (
        <aside className="tool-rail" aria-label="Editing tools">
            {visibleModes.map((item) => (
                <button
                    key={item.id}
                    className={`rail-btn${mode === item.id ? " active" : ""}`}
                    title={tip(item.tip, item.action)}
                    onClick={() => onModeChange(item.id)}
                >
                    <span className="rail-key">
                        {formatShortcut(shortcuts[item.action]) || "—"}
                    </span>
                    <span className="rail-label">{item.label}</span>
                </button>
            ))}

            <div className="rail-sep" />

            <button
                className={`rail-btn${keyboardMode ? " active" : ""}`}
                title={tip(
                    "Toggle keyboard placement mode",
                    "toggleKeyboardMode",
                )}
                onClick={(e) => {
                    e.currentTarget.blur();
                    onToggleKeyboard();
                }}
            >
                <span className="rail-key">
                    {formatShortcut(shortcuts.toggleKeyboardMode) || "—"}
                </span>
                <span className="rail-label">Keys</span>
            </button>

            <button
                className={`rail-btn${notesHidden ? " active" : ""}`}
                title={tip(
                    "Hide / show notes (inspect waveform)",
                    "toggleHideNotes",
                )}
                onClick={(e) => {
                    e.currentTarget.blur();
                    onToggleHideNotes();
                }}
            >
                <span className="rail-key">
                    {formatShortcut(shortcuts.toggleHideNotes) || "—"}
                </span>
                <span className="rail-label">
                    {notesHidden ? "Hidden" : "Notes"}
                </span>
            </button>

            <div className="rail-sep" />

            {supportsRolls && onToggleHoldType && (
                <button
                    className="rail-btn"
                    disabled={!hasSelectedHolds}
                    title={tip(
                        "Toggle selected holds between LN and Roll",
                        "toggleHoldType",
                    )}
                    onClick={onToggleHoldType}
                >
                    <span className="rail-key">
                        {formatShortcut(shortcuts.toggleHoldType) || "⇄R"}
                    </span>
                    <span className="rail-label">LN/Roll</span>
                </button>
            )}

            {supportsRolls && onToggleFake && (
                <button
                    className="rail-btn"
                    disabled={!hasSelectedRices}
                    title={tip(
                        "Toggle selected rice notes as Fake taps (F)",
                        "toggleFake",
                    )}
                    onClick={onToggleFake}
                >
                    <span className="rail-key">
                        {formatShortcut(shortcuts.toggleFake) || "F"}
                    </span>
                    <span className="rail-label">Fake</span>
                </button>
            )}

            <button
                className="rail-btn"
                disabled={selectedCount === 0}
                title={tip("Mirror selected notes horizontally", "mirror")}
                onClick={onMirror}
            >
                <span className="rail-key">⇄</span>
                <span className="rail-label">Mirror</span>
            </button>
            <button
                className="rail-btn danger"
                disabled={selectedCount === 0}
                title={tip("Delete selected notes", "deleteSelected")}
                onClick={onDelete}
            >
                <span className="rail-key">✕</span>
                <span className="rail-label">Del</span>
            </button>
        </aside>
    );
}
