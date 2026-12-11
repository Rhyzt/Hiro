import { useEffect, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
    exportLayoutPreset,
    MAX_LAYOUT_PRESETS,
    MAX_PRESET_NAME,
    parseSharedLayout,
    sharedLayoutFileName,
    type LayoutPreset,
    type UiLayout,
} from "../core/uiLayout";
import { readClipboardText, writeClipboardText } from "../platform/clipboard";
import { readTextTemplate, writeExportFile } from "../platform/tauriFs";
import { Modal } from "./Modal";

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
    // Adds a shared preset; false when the preset limit is reached
    onImport: (name: string, layout: UiLayout) => boolean;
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
    onImport,
    onClose,
}: LayoutPresetsModalProps) {
    const [newName, setNewName] = useState("");
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState("");
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [notice, setNotice] = useState<{
        text: string;
        error: boolean;
    } | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const atLimit = presets.length >= MAX_LAYOUT_PRESETS;

    function importText(text: string | null, from: string) {
        const shared = text === null ? null : parseSharedLayout(text);
        if (!shared) {
            setNotice({
                text: `The ${from} does not hold a Hiro layout preset.`,
                error: true,
            });
            return;
        }
        if (!onImport(shared.name, shared.layout)) {
            setNotice({
                text: `Preset limit reached (${MAX_LAYOUT_PRESETS}). Delete one first.`,
                error: true,
            });
            return;
        }
        setNotice({ text: `Imported "${shared.name}".`, error: false });
    }

    async function importFile() {
        try {
            const picked = await open({
                multiple: false,
                directory: false,
                filters: [{ name: "Hiro layout", extensions: ["json"] }],
            });
            if (typeof picked !== "string") return;
            importText(await readTextTemplate(picked), "file");
        } catch (e) {
            setNotice({
                text: e instanceof Error ? e.message : String(e),
                error: true,
            });
        }
    }

    async function pasteImport() {
        importText(await readClipboardText(), "clipboard");
    }

    async function exportFile(preset: LayoutPreset) {
        try {
            const picked = await save({
                defaultPath: sharedLayoutFileName(preset.name),
                filters: [{ name: "Hiro layout", extensions: ["json"] }],
            });
            if (!picked) return;
            await writeExportFile(picked, exportLayoutPreset(preset));
            setNotice({ text: `Exported "${preset.name}".`, error: false });
        } catch (e) {
            setNotice({
                text: e instanceof Error ? e.message : String(e),
                error: true,
            });
        }
    }

    async function copyPreset(preset: LayoutPreset) {
        const ok = await writeClipboardText(exportLayoutPreset(preset));
        setNotice(
            ok
                ? {
                      text: `Copied "${preset.name}": paste it in another Hiro with “Paste”.`,
                      error: false,
                  }
                : { text: "Could not write to the clipboard.", error: true },
        );
    }

    useEffect(() => {
        inputRef.current?.focus();
    }, []);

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
        <Modal
            className="modal-card layout-presets-modal"
            ariaLabel="Layout presets"
            onClose={onClose}
        >
            <h3 className="batch-modal-title">Layout presets</h3>
            <p className="batch-modal-sub">
                A preset stores the dock strips, docked and floating dock
                windows, the playfield position and the playtest HUD. Copy or
                export a preset to share it with other mappers.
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
                    Preset limit reached ({MAX_LAYOUT_PRESETS}). Delete one to
                    save another.
                </div>
            )}

            <div className="inline-row">
                <span className="field-label">Shared presets</span>
                <button
                    className="btn-compact"
                    disabled={atLimit}
                    title="Add a preset from a .hirolayout.json file"
                    onClick={() => void importFile()}
                >
                    Import file…
                </button>
                <button
                    className="btn-compact"
                    disabled={atLimit}
                    title="Add a preset copied from another Hiro"
                    onClick={() => void pasteImport()}
                >
                    Paste
                </button>
            </div>
            {notice && (
                <div
                    className={`panel-hint${notice.error ? " active" : " ok-hint"}`}
                >
                    {notice.text}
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
                                        onBlur={() => submitRename(preset.id)}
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
                                            onClick={() => onUpdate(preset.id)}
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
                                        className="btn-compact"
                                        title="Copy this preset to share it"
                                        onClick={() => void copyPreset(preset)}
                                    >
                                        Copy
                                    </button>
                                    <button
                                        className="btn-compact"
                                        title="Save this preset as a file to share it"
                                        onClick={() => void exportFile(preset)}
                                    >
                                        Export…
                                    </button>
                                    <button
                                        className={`btn-compact${
                                            confirmDeleteId === preset.id
                                                ? " btn-danger-solid"
                                                : " danger-text"
                                        }`}
                                        onClick={() => {
                                            if (confirmDeleteId === preset.id) {
                                                onDelete(preset.id);
                                                setConfirmDeleteId(null);
                                            } else {
                                                setConfirmDeleteId(preset.id);
                                            }
                                        }}
                                        onBlur={() => setConfirmDeleteId(null)}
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
        </Modal>
    );
}
