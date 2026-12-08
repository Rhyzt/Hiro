import { useEffect, useRef, useState } from "react";
import {
    MAX_LAYOUT_PRESETS,
    MAX_PRESET_NAME,
    type LayoutPreset,
} from "../core/uiLayout";

interface LayoutPresetsModalProps {
    presets: readonly LayoutPreset[];
    activeId: string | null;
    // The current layout differs from the active preset
    modified: boolean;
    onSave: (name: string) => void;
    onApply: (id: string) => void;
    onUpdate: (id: string) => void;
    onRename: (id: string, name: string) => void;
    onDelete: (id: string) => void;
    onClose: () => void;
}

export function LayoutPresetsModal({
    presets,
    activeId,
    modified,
    onSave,
    onApply,
    onUpdate,
    onRename,
    onDelete,
    onClose,
}: LayoutPresetsModalProps) {
    const [newName, setNewName] = useState("");
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState("");
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const atLimit = presets.length >= MAX_LAYOUT_PRESETS;

    useEffect(() => {
        inputRef.current?.focus();
    }, []);

    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            onClose();
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [onClose]);

    function submitSave() {
        if (!newName.trim() || atLimit) return;
        onSave(newName);
        setNewName("");
    }

    function submitRename(id: string) {
        onRename(id, renameValue);
        setRenamingId(null);
    }

    return (
        <div
            className="modal-backdrop"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div
                className="modal-card layout-presets-modal"
                role="dialog"
                aria-label="Layout presets"
            >
                <h3 className="batch-modal-title">Layout presets</h3>
                <p className="batch-modal-sub">
                    A preset stores the dock strips, docked and floating dock
                    windows, and the playfield position.
                </p>

                <div className="layout-presets-save">
                    <input
                        ref={inputRef}
                        type="text"
                        placeholder="Save current layout as…"
                        value={newName}
                        maxLength={MAX_PRESET_NAME}
                        disabled={atLimit}
                        onChange={(e) => setNewName(e.target.value)}
                        onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") submitSave();
                        }}
                    />
                    <button
                        className="btn-primary"
                        disabled={!newName.trim() || atLimit}
                        onClick={submitSave}
                    >
                        Save
                    </button>
                </div>
                {atLimit && (
                    <div className="panel-hint active">
                        Preset limit reached ({MAX_LAYOUT_PRESETS}). Delete one
                        to save another.
                    </div>
                )}

                {presets.length === 0 ? (
                    <div className="panel-hint">No presets saved yet.</div>
                ) : (
                    <div className="layout-presets-list">
                        {presets.map((preset) => {
                            const isActive = preset.id === activeId;
                            return (
                                <div
                                    key={preset.id}
                                    className={`layout-preset-row${isActive ? " active" : ""}`}
                                >
                                    {renamingId === preset.id ? (
                                        <input
                                            type="text"
                                            autoFocus
                                            value={renameValue}
                                            maxLength={MAX_PRESET_NAME}
                                            onChange={(e) =>
                                                setRenameValue(e.target.value)
                                            }
                                            onKeyDown={(e) => {
                                                e.stopPropagation();
                                                if (e.key === "Enter") {
                                                    submitRename(preset.id);
                                                }
                                            }}
                                            onBlur={() =>
                                                submitRename(preset.id)
                                            }
                                        />
                                    ) : (
                                        <div className="layout-preset-name">
                                            <span>{preset.name}</span>
                                            {isActive && (
                                                <span className="pill accent">
                                                    {modified
                                                        ? "Active · modified"
                                                        : "Active"}
                                                </span>
                                            )}
                                        </div>
                                    )}
                                    <div className="layout-preset-actions">
                                        <button
                                            className="btn-compact"
                                            onClick={() => onApply(preset.id)}
                                        >
                                            Apply
                                        </button>
                                        {isActive && modified && (
                                            <button
                                                className="btn-compact"
                                                title="Overwrite this preset with the current layout"
                                                onClick={() =>
                                                    onUpdate(preset.id)
                                                }
                                            >
                                                Update
                                            </button>
                                        )}
                                        <button
                                            className="btn-compact"
                                            onClick={() => {
                                                setRenamingId(preset.id);
                                                setRenameValue(preset.name);
                                            }}
                                        >
                                            Rename
                                        </button>
                                        <button
                                            className={`btn-compact${
                                                confirmDeleteId === preset.id
                                                    ? " btn-danger-solid"
                                                    : " danger-text"
                                            }`}
                                            onClick={() => {
                                                if (
                                                    confirmDeleteId ===
                                                    preset.id
                                                ) {
                                                    onDelete(preset.id);
                                                    setConfirmDeleteId(null);
                                                } else {
                                                    setConfirmDeleteId(
                                                        preset.id,
                                                    );
                                                }
                                            }}
                                            onBlur={() =>
                                                setConfirmDeleteId(null)
                                            }
                                        >
                                            {confirmDeleteId === preset.id
                                                ? "Confirm"
                                                : "Delete"}
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}

                <div className="modal-actions">
                    <button onClick={onClose}>Close</button>
                </div>
            </div>
        </div>
    );
}
