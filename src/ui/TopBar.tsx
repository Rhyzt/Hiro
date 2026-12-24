import { useEffect, useRef, useState } from "react";
import type { PaletteCommand } from "../core/commandPalette";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import { mapTooltip, songLabel } from "../core/mapHeading";
import { EDITOR_MENUS, resolveMenuItems } from "../core/menuBar";
import type { ChartWorkTimer } from "../app/chartWorkTimer";
import { WorkTimerPill } from "./WorkTimerPill";
import { HiroMark } from "./HiroMark";
import {
    CommandBadge,
    DocksIcon,
    PlaytestIcon,
    RedoIcon,
    ReferenceIcon,
    StopIcon,
    UndoIcon,
} from "./commonIcons";
import { CollabPeersChip, type CollabChipControls } from "./CollabPeersChip";
import type { CollabMember } from "../app/useCollabSession";
import { formatClockHHMM } from "../app/storage";
import type { HostSaveState } from "../core/collab/protocol";

interface TopBarProps {
    dirty: boolean;
    hasSession: boolean;
    libraryName?: string;
    // "Read-only" or a pending ".sm → .ssc" conversion
    fileState?: string;
    mapper: string;
    artist: string;
    title: string;
    diffName: string;
    keyCount: number;
    noteCount: number;
    selectedCount: number;
    canUndo: boolean;
    canRedo: boolean;
    docksOpen: boolean;
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    playtestActive: boolean;
    referenceActive: boolean;
    // Palette commands backing the menu bar (only built while a menu is open)
    menuCommands: readonly PaletteCommand[];
    workTimer?: ChartWorkTimer;
    // Collab: everyone in the session (empty when not in one)
    collabMembers?: readonly CollabMember[];
    collabControls?: CollabChipControls;
    // Collab guests: whether the host's map is saved
    collabHostSave?: HostSaveState | null;
    // Collab: the host made this mapper a viewer
    collabViewer?: boolean;
    onMenuOpenChange: (open: boolean) => void;
    onToggleReference: () => void;
    onTogglePlaytest: () => void;
    onGoHome: () => void;
    onSave: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onToggleDocks: () => void;
}

export function TopBar({
    dirty,
    hasSession,
    libraryName,
    fileState,
    mapper,
    artist,
    title,
    diffName,
    keyCount,
    noteCount,
    selectedCount,
    canUndo,
    canRedo,
    docksOpen,
    shortcuts,
    playtestActive,
    referenceActive,
    menuCommands,
    workTimer,
    collabMembers,
    collabControls,
    collabHostSave,
    collabViewer = false,
    onMenuOpenChange,
    onToggleReference,
    onTogglePlaytest,
    onGoHome,
    onSave,
    onUndo,
    onRedo,
    onToggleDocks,
}: TopBarProps) {
    const [openMenu, setOpenMenu] = useState<string | null>(null);
    const menuBarRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        onMenuOpenChange(openMenu !== null);
    }, [openMenu !== null]);

    useEffect(() => {
        if (openMenu === null) return;
        function onMouseDown(e: MouseEvent) {
            if (!menuBarRef.current?.contains(e.target as Node))
                setOpenMenu(null);
        }
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setOpenMenu(null);
            }
        }
        window.addEventListener("mousedown", onMouseDown);
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("mousedown", onMouseDown);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [openMenu]);

    function tip(label: string, action: ShortcutAction): string {
        const key = formatShortcut(shortcuts[action]);
        return key ? `${label} (${key})` : label;
    }

    const activeMenu = EDITOR_MENUS.find((m) => m.id === openMenu);
    const activeEntries = activeMenu
        ? resolveMenuItems(activeMenu.items, menuCommands)
        : [];

    const nameTip = mapTooltip({ artist, title, diffName, mapper });
    // The bar gives up its labels sooner with collab's extra chips and pills
    const inCollab = collabMembers !== undefined && collabMembers.length > 0;
    const hasCollabStatus = collabViewer || Boolean(collabHostSave);

    return (
        <header
            className={`topbar${inCollab ? " in-collab" : ""}${
                hasCollabStatus ? " collab-status" : ""
            }`}
        >
            <div className="topbar-left">
                <button
                    className="brand-btn"
                    title="Back to Home"
                    aria-label="Back to Home"
                    onClick={onGoHome}
                >
                    <HiroMark size={22} />
                </button>

                <div className="menu-bar" ref={menuBarRef} role="menubar">
                    {EDITOR_MENUS.map((menu) => (
                        <div key={menu.id} className="menu-anchor">
                            <button
                                className={`btn-ghost menu-title${
                                    openMenu === menu.id ? " active" : ""
                                }`}
                                role="menuitem"
                                aria-haspopup="menu"
                                aria-expanded={openMenu === menu.id}
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    setOpenMenu((cur) =>
                                        cur === menu.id ? null : menu.id,
                                    );
                                }}
                                onMouseEnter={() => {
                                    if (openMenu !== null) setOpenMenu(menu.id);
                                }}
                            >
                                {menu.label}
                            </button>

                            {openMenu === menu.id && (
                                <div className="menu menu-dropdown" role="menu">
                                    {activeEntries.length === 0 && (
                                        <span className="menu-empty">
                                            Nothing available
                                        </span>
                                    )}
                                    {activeEntries.map((entry, idx) =>
                                        entry.kind === "sep" ? (
                                            <div
                                                key={`sep-${idx}`}
                                                className="menu-sep"
                                            />
                                        ) : (
                                            <button
                                                key={entry.id}
                                                role="menuitem"
                                                disabled={entry.disabled}
                                                title={entry.disabledReason}
                                                onClick={() => {
                                                    setOpenMenu(null);
                                                    entry.run();
                                                }}
                                            >
                                                <span>{entry.label}</span>
                                                <span className="menu-item-meta">
                                                    {entry.badge && (
                                                        <span className="menu-badge">
                                                            <CommandBadge
                                                                badge={
                                                                    entry.badge
                                                                }
                                                            />
                                                        </span>
                                                    )}
                                                    {entry.shortcut && (
                                                        <kbd>
                                                            {entry.shortcut}
                                                        </kbd>
                                                    )}
                                                </span>
                                            </button>
                                        ),
                                    )}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            </div>

            <div className="topbar-center">
                {dirty && (
                    <span className="dirty-dot" title="Unsaved changes" />
                )}
                {collabViewer && (
                    <span
                        className="pill warn-pill"
                        title="The host made you a viewer: you can watch, chat and ping, but not edit"
                    >
                        View only
                    </span>
                )}
                {collabHostSave && (
                    <span
                        className={`pill ${collabHostSave.dirty ? "warn-pill" : "muted"}`}
                        title="Only the host saves the map of a collab session"
                    >
                        {collabHostSave.dirty
                            ? "Unsaved on host"
                            : collabHostSave.savedAt !== null
                              ? `Saved by host · ${formatClockHHMM(new Date(collabHostSave.savedAt))}`
                              : "Saved by host"}
                    </span>
                )}
                {fileState && <span className="pill muted">{fileState}</span>}
                {libraryName && (
                    <span className="pill muted topbar-library">
                        {libraryName}
                    </span>
                )}
                <span className="map-name" title={nameTip}>
                    {songLabel({ artist, title })}
                </span>
                <span className="map-diff" title={nameTip}>
                    [{diffName}]
                </span>
                <span className="pill topbar-keys">{keyCount}K</span>
                <span className="pill muted topbar-notes">
                    {noteCount} notes
                </span>
                {hasSession && workTimer && <WorkTimerPill timer={workTimer} />}
                {selectedCount > 0 && (
                    <span className="pill accent topbar-selected">
                        {selectedCount} sel
                    </span>
                )}
            </div>

            <div className="topbar-right">
                {collabMembers && collabMembers.length > 0 && (
                    <>
                        <CollabPeersChip
                            members={collabMembers}
                            controls={collabControls}
                        />
                        <div className="topbar-sep" />
                    </>
                )}
                <button
                    className="btn-ghost"
                    disabled={!hasSession || !dirty}
                    title={tip("Save", "save")}
                    onClick={onSave}
                >
                    Save
                </button>

                <button
                    className="btn-icon"
                    disabled={!canUndo}
                    title={tip("Undo", "undo")}
                    aria-label="Undo"
                    onClick={onUndo}
                >
                    <UndoIcon size={16} />
                </button>

                <button
                    className="btn-icon"
                    disabled={!canRedo}
                    title={tip("Redo", "redo")}
                    aria-label="Redo"
                    onClick={onRedo}
                >
                    <RedoIcon size={16} />
                </button>

                <div className="topbar-sep" />
                <button
                    className={`btn-ghost btn-with-icon${playtestActive ? " active" : ""}`}
                    aria-label={playtestActive ? "Stop test" : "Playtest"}
                    title={tip(
                        playtestActive
                            ? "Stop Playtest"
                            : "Playtest from cursor",
                        "playtestFromCursor",
                    )}
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onTogglePlaytest();
                    }}
                >
                    {playtestActive ? (
                        <StopIcon size={14} />
                    ) : (
                        <PlaytestIcon size={16} />
                    )}
                    <span className="topbar-btn-text">
                        {playtestActive ? "Stop test" : "Playtest"}
                    </span>
                </button>

                <button
                    className={`btn-ghost btn-with-icon${referenceActive ? " active" : ""}`}
                    aria-label={referenceActive ? "Ref ON" : "Reference"}
                    title={tip(
                        referenceActive
                            ? "Close Reference Map"
                            : "Open Reference Map",
                        "toggleReference",
                    )}
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleReference();
                    }}
                >
                    <ReferenceIcon size={16} />
                    <span className="topbar-btn-text">
                        {referenceActive ? "Ref ON" : "Reference"}
                    </span>
                </button>

                <div className="topbar-sep" />
                <button
                    className={`btn-ghost btn-with-icon${docksOpen ? " active" : ""}`}
                    aria-label="Docks"
                    title={
                        docksOpen
                            ? "Hide dock strips and their windows"
                            : "Show dock strips"
                    }
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleDocks();
                    }}
                >
                    <DocksIcon size={16} />
                    <span className="topbar-btn-text">Docks</span>
                </button>
            </div>
        </header>
    );
}
