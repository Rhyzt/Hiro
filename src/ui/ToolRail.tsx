import type { ComponentType } from "react";
import type { NoteType } from "../core/model";
import type { ToolMode } from "./Field";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import {
    EditToolIcon,
    KeyboardModeIcon,
    LiftToolIcon,
    LnToolIcon,
    MineToolIcon,
    NotesHiddenIcon,
    NotesVisibleIcon,
    RiceToolIcon,
    RollToolIcon,
} from "./editorIcons";

const RAIL_ICON_SIZE = 18;

interface ToolRailProps {
    mode: ToolMode;
    supportedTypes: readonly NoteType[];
    keyboardMode: boolean;
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    notesHidden: boolean;
    onToggleHideNotes: () => void;
    onModeChange: (mode: ToolMode) => void;
    onToggleKeyboard: () => void;
}

const MODES: readonly {
    id: ToolMode;
    noteType?: NoteType;
    action: ShortcutAction;
    label: string;
    tip: string;
    icon: ComponentType<{ size?: number; className?: string }>;
}[] = [
    {
        id: "edit",
        action: "modeEdit",
        label: "Edit",
        tip: "Select & move notes",
        icon: EditToolIcon,
    },
    {
        id: "rice",
        noteType: "rice",
        action: "modeRice",
        label: "Rice",
        tip: "Place rice notes (Ctrl+drag to fill a column)",
        icon: RiceToolIcon,
    },
    {
        id: "ln",
        noteType: "ln",
        action: "modeLn",
        label: "LN",
        tip: "Place & resize long notes",
        icon: LnToolIcon,
    },
    {
        id: "roll",
        noteType: "roll",
        action: "modeRoll",
        label: "Roll",
        tip: "Place & resize roll notes",
        icon: RollToolIcon,
    },
    {
        id: "mine",
        noteType: "mine",
        action: "modeMine",
        label: "Mine",
        tip: "Place mines (Ctrl+drag to fill a column)",
        icon: MineToolIcon,
    },
    {
        id: "lift",
        noteType: "lift",
        action: "modeLift",
        label: "Lift",
        tip: "Place lift notes (Ctrl+drag to fill a column)",
        icon: LiftToolIcon,
    },
];

// Selection actions (LN/Roll, Fake, Mirror, Swap, Delete) live in SelectionToolbar
export function ToolRail({
    mode,
    supportedTypes,
    keyboardMode,
    shortcuts,
    notesHidden,
    onToggleHideNotes,
    onModeChange,
    onToggleKeyboard,
}: ToolRailProps) {
    function tip(label: string, action: ShortcutAction): string {
        const key = formatShortcut(shortcuts[action]);
        return key ? `${label} (${key})` : label;
    }

    const visibleModes = MODES.filter(
        (m) => m.noteType === undefined || supportedTypes.includes(m.noteType),
    );

    return (
        <aside className="tool-rail" aria-label="Editing tools">
            {visibleModes.map((item) => (
                <button
                    key={item.id}
                    className={`rail-btn${mode === item.id ? " active" : ""}`}
                    title={tip(item.tip, item.action)}
                    onClick={() => onModeChange(item.id)}
                >
                    <item.icon className="rail-icon" size={RAIL_ICON_SIZE} />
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
                <KeyboardModeIcon className="rail-icon" size={RAIL_ICON_SIZE} />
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
                {notesHidden ? (
                    <NotesHiddenIcon className="rail-icon" size={RAIL_ICON_SIZE} />
                ) : (
                    <NotesVisibleIcon
                        className="rail-icon"
                        size={RAIL_ICON_SIZE}
                    />
                )}
                <span className="rail-label">
                    {notesHidden ? "Hidden" : "Notes"}
                </span>
            </button>
        </aside>
    );
}
