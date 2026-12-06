import { useEffect, useRef, useState } from "react";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";

interface TopBarProps {
    dirty: boolean;
    hasSession: boolean;
    libraryName?: string;
    mapper: string;
    title: string;
    diffName: string;
    keyCount: number;
    noteCount: number;
    selectedCount: number;
    canUndo: boolean;
    canRedo: boolean;
    inspectorOpen: boolean;
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    playtestActive: boolean;
    referenceActive: boolean;
    pluginsOpen: boolean;
    canOpenMapFolder: boolean;
    canCreateDifficulty: boolean;
    canCreateRates: boolean;
    onOpenCommandPalette: () => void;
    onCreateRates: () => void;
    onNewDifficulty: () => void;
    onOpenMapFolder: () => void;
    onExport: () => void;
    onTogglePlugins: () => void;
    onOpenVersionHistory: () => void;
    onToggleReference: () => void;
    onTogglePlaytest: () => void;
    onSaveAndExit: () => void;
    onCloseMap: () => void;
    onNewChart: () => void;
    onGoHome: () => void;
    onOpenLibrary: () => void;
    onOpenOptions: () => void;
    onOpenMapFile: () => void;
    onSave: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onToggleInspector: () => void;
}

export function TopBar({
    dirty,
    hasSession,
    libraryName,
    mapper,
    title,
    diffName,
    keyCount,
    noteCount,
    selectedCount,
    canUndo,
    canRedo,
    inspectorOpen,
    shortcuts,
    playtestActive,
    referenceActive,
    pluginsOpen,
    canOpenMapFolder,
    canCreateDifficulty,
    canCreateRates,
    onOpenCommandPalette,
    onCreateRates,
    onNewDifficulty,
    onOpenMapFolder,
    onExport,
    onTogglePlugins,
    onOpenVersionHistory,
    onToggleReference,
    onTogglePlaytest,
    onSaveAndExit,
    onCloseMap,
    onNewChart,
    onGoHome,
    onOpenLibrary,
    onOpenOptions,
    onOpenMapFile,
    onSave,
    onUndo,
    onRedo,
    onToggleInspector,
}: TopBarProps) {
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!menuOpen) return;
        function onMouseDown(e: MouseEvent) {
            if (!menuRef.current?.contains(e.target as Node))
                setMenuOpen(false);
        }
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setMenuOpen(false);
            }
        }
        window.addEventListener("mousedown", onMouseDown);
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.removeEventListener("mousedown", onMouseDown);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [menuOpen]);

    function runAndClose(action: () => void) {
        setMenuOpen(false);
        action();
    }

    function tip(label: string, action: ShortcutAction): string {
        const key = formatShortcut(shortcuts[action]);
        return key ? `${label} (${key})` : label;
    }

    return (
        <header className="topbar">
            <div className="topbar-left">
                <button
                    className="btn-ghost brand"
                    title="Back to Home"
                    onClick={onGoHome}
                >
                    HIRO
                </button>

                <div className="menu-anchor" ref={menuRef}>
                    <button
                        className={`btn-ghost${menuOpen ? " active" : ""}`}
                        onClick={() => setMenuOpen((o) => !o)}
                    >
                        File ▾
                    </button>

                    {menuOpen && (
                        <div className="menu-dropdown">
                            <button onClick={() => runAndClose(onGoHome)}>
                                <span>Home</span>
                            </button>

                            <button onClick={() => runAndClose(onNewChart)}>
                                <span>New chart…</span>
                                {formatShortcut(shortcuts.newChart) && (
                                    <kbd>
                                        {formatShortcut(shortcuts.newChart)}
                                    </kbd>
                                )}
                            </button>

                            <button
                                disabled={!canCreateDifficulty}
                                onClick={() => runAndClose(onNewDifficulty)}
                            >
                                <span>New difficulty…</span>
                            </button>

                            <button
                                disabled={!canCreateRates}
                                onClick={() => runAndClose(onCreateRates)}
                            >
                                <span>Create rates…</span>
                            </button>

                            <button onClick={() => runAndClose(onOpenLibrary)}>
                                <span>Library Explorer</span>
                                <kbd>Esc</kbd>
                            </button>

                            <button onClick={() => runAndClose(onOpenMapFile)}>
                                <span>Open / Import…</span>
                            </button>

                            <button
                                disabled={!dirty}
                                onClick={() => runAndClose(onSave)}
                            >
                                <span>Save</span>
                                {formatShortcut(shortcuts.save) && (
                                    <kbd>{formatShortcut(shortcuts.save)}</kbd>
                                )}
                            </button>

                            <button onClick={() => runAndClose(onSaveAndExit)}>
                                <span>Save &amp; Exit</span>
                            </button>

                            <button
                                disabled={!hasSession}
                                onClick={() => runAndClose(onExport)}
                            >
                                <span>Export…</span>
                            </button>

                            <button
                                disabled={!canOpenMapFolder}
                                onClick={() => runAndClose(onOpenMapFolder)}
                            >
                                <span>Open map folder</span>
                            </button>

                            <button
                                disabled={!hasSession}
                                onClick={() =>
                                    runAndClose(onOpenVersionHistory)
                                }
                            >
                                <span>Version history…</span>
                            </button>

                            <button onClick={() => runAndClose(onCloseMap)}>
                                <span>Close map</span>
                                {formatShortcut(shortcuts.closeMap) && (
                                    <kbd>
                                        {formatShortcut(shortcuts.closeMap)}
                                    </kbd>
                                )}
                            </button>

                            <button
                                onClick={() =>
                                    runAndClose(onOpenCommandPalette)
                                }
                            >
                                <span>Command Palette…</span>
                                {formatShortcut(shortcuts.commandPalette) && (
                                    <kbd>
                                        {formatShortcut(
                                            shortcuts.commandPalette,
                                        )}
                                    </kbd>
                                )}
                            </button>

                            <div className="menu-sep" />
                            <button onClick={() => runAndClose(onOpenOptions)}>
                                <span>Options…</span>
                                {formatShortcut(shortcuts.openOptions) && (
                                    <kbd>
                                        {formatShortcut(shortcuts.openOptions)}
                                    </kbd>
                                )}
                            </button>
                        </div>
                    )}
                </div>

                <button
                    className="btn-ghost"
                    title="Library Explorer (Esc)"
                    onClick={onOpenLibrary}
                >
                    Library
                </button>

                <button
                    className="btn-ghost"
                    disabled={!hasSession || !dirty}
                    title={tip("Save", "save")}
                    onClick={onSave}
                >
                    Save
                </button>

                <button
                    className="btn-ghost"
                    title="Save changes and close the current map"
                    onClick={onSaveAndExit}
                >
                    Save &amp; Exit
                </button>

                <button
                    className={`btn-ghost${pluginsOpen ? " active" : ""}`}
                    title="Open Plugins panel"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onTogglePlugins();
                    }}
                >
                    Plugins
                </button>
            </div>

            <div className="topbar-center">
                {dirty && (
                    <span className="dirty-dot" title="Unsaved changes" />
                )}
                {libraryName && (
                    <span className="pill muted">{libraryName}</span>
                )}
                <span className="map-name">
                    {mapper} - {title}
                </span>
                <span className="map-diff">[{diffName}]</span>
                <span className="pill">{keyCount}K</span>
                <span className="pill muted">{noteCount} notes</span>
                {selectedCount > 0 && (
                    <span className="pill accent">{selectedCount} sel</span>
                )}
            </div>

            <div className="topbar-right">
                <button
                    className="btn-icon"
                    disabled={!canUndo}
                    title={tip("Undo", "undo")}
                    onClick={onUndo}
                >
                    ↶
                </button>

                <button
                    className="btn-icon"
                    disabled={!canRedo}
                    title={tip("Redo", "redo")}
                    onClick={onRedo}
                >
                    ↷
                </button>

                <div className="topbar-sep" />
                <button
                    className={`btn-ghost${playtestActive ? " active" : ""}`}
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
                    {playtestActive ? "■ Stop test" : "▶ Playtest"}
                </button>

                <button
                    className={`btn-ghost${referenceActive ? " active" : ""}`}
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
                    {referenceActive ? "◫ Ref ON" : "◫ Reference"}
                </button>

                <div className="topbar-sep" />
                <button
                    className={`btn-ghost${inspectorOpen ? " active" : ""}`}
                    title={inspectorOpen ? "Hide panel" : "Show panel"}
                    onClick={onToggleInspector}
                >
                    Panel {inspectorOpen ? "▸" : "◂"}
                </button>
            </div>
        </header>
    );
}
