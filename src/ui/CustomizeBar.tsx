import type { SidePaneSide } from "../core/uiLayout";

interface CustomizeBarProps {
    // Name of the active preset (null when none is applied)
    presetName: string | null;
    presetModified: boolean;
    onUpdatePreset: () => void;
    onReset: () => void;
    onOpenPresets: () => void;
    // Side of the stage the playtest / reference pane takes
    sidePaneSide: SidePaneSide;
    onSwapSidePane: () => void;
    onDone: () => void;
}

// Banner shown above the stage while the layout can be edited
export function CustomizeBar({
    presetName,
    presetModified,
    onUpdatePreset,
    onReset,
    onOpenPresets,
    sidePaneSide,
    onSwapSidePane,
    onDone,
}: CustomizeBarProps) {
    return (
        <div
            className="stage-mode-bar customize-bar"
            role="status"
            aria-label="Customizing layout"
        >
            <div className="side-pane-left">
                <span className="pill accent">CUSTOMIZING LAYOUT</span>
                <span className="side-pane-meta">
                    {presetName
                        ? `Preset: ${presetName}${presetModified ? " (modified)" : ""}`
                        : "Drag strip buttons, dock windows at an edge, move the playfield and minimap"}
                </span>
            </div>
            <div className="side-pane-controls">
                {presetName && presetModified && (
                    <button
                        className="btn-compact"
                        title={`Overwrite “${presetName}” with the current layout`}
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onUpdatePreset();
                        }}
                    >
                        Update preset
                    </button>
                )}
                <button
                    className="btn-compact"
                    title={`Swap the mapping field and the playtest / reference pane (that pane is now on the ${sidePaneSide}; the side is kept for the next time one opens)`}
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onSwapSidePane();
                    }}
                >
                    Swap panes
                </button>
                <button
                    className="btn-compact"
                    title="Restore the default layout"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onReset();
                    }}
                >
                    Reset
                </button>
                <button
                    className="btn-compact"
                    title="Save, apply or manage layout presets"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onOpenPresets();
                    }}
                >
                    Presets…
                </button>
                <button
                    className="btn-compact btn-primary"
                    title="Leave layout customization (Esc)"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onDone();
                    }}
                >
                    Done
                </button>
            </div>
        </div>
    );
}
