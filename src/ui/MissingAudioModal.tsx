import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { folderBaseName } from "../core/library";
import type { MissingAudioSibling } from "../core/relocateAudio";

export type RelocateAudioChoice =
    | { kind: "existing"; fileName: string }
    | { kind: "external"; sourcePath: string };

export interface MissingAudioModalProps {
    mapTitle: string;
    diffName: string;
    missingFileName: string;
    folderCandidates: readonly string[];
    siblings: readonly MissingAudioSibling[];
    droppedAudio?: { id: number; path: string } | null;
    busy: boolean;
    error: string | null;
    onCancel: () => void;
    onConfirm: (choice: RelocateAudioChoice, updateSiblings: boolean) => void;
}

export function MissingAudioModal({
    mapTitle,
    diffName,
    missingFileName,
    folderCandidates,
    siblings,
    droppedAudio,
    busy,
    error,
    onCancel,
    onConfirm,
}: MissingAudioModalProps) {
    const [choice, setChoice] = useState<RelocateAudioChoice | null>(() =>
        folderCandidates.length === 1
            ? { kind: "existing", fileName: folderCandidates[0] }
            : null,
    );
    const [updateSiblings, setUpdateSiblings] = useState(true);

    useEffect(() => {
        if (!droppedAudio?.path) return;
        setChoice({ kind: "external", sourcePath: droppedAudio.path });
    }, [droppedAudio]);

    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape" && !busy) {
                e.preventDefault();
                e.stopPropagation();
                onCancel();
            }
        }
        window.addEventListener("keydown", onKeyDown, { capture: true });
        return () =>
            window.removeEventListener("keydown", onKeyDown, { capture: true });
    }, [busy, onCancel]);

    async function handleBrowse() {
        const picked = await open({
            filters: [
                {
                    name: "Audio files",
                    extensions: ["mp3", "ogg", "wav", "flac", "m4a"],
                },
            ],
        });
        if (!picked) return;
        setChoice({ kind: "external", sourcePath: picked });
    }

    const displayTitle = mapTitle.trim() || "Untitled";
    const missingLabel = missingFileName.trim() || "(empty AudioFilename)";
    const externalLabel =
        choice?.kind === "external" ? folderBaseName(choice.sourcePath) : null;

    return (
        <div
            className="modal-backdrop"
            onMouseDown={() => {
                if (!busy) onCancel();
            }}
        >
            <div
                className="modal-card batch-modal"
                onMouseDown={(e) => e.stopPropagation()}
            >
                <h3 className="batch-modal-title">Audio file not found</h3>
                <p className="batch-modal-sub">
                    Hiro couldn&apos;t find the audio referenced by{" "}
                    <strong>
                        {displayTitle}
                        {diffName ? ` [${diffName}]` : ""}
                    </strong>
                    . Pick an audio file already in the beatmapset folder, or
                    choose / drag &amp; drop one from your computer to copy it
                    into the set and update the <code>.osu</code> file (a backup
                    is saved automatically).
                </p>

                <div className="import-file-pill" title={missingLabel}>
                    Missing: {missingLabel}
                </div>

                {folderCandidates.length > 0 && (
                    <div className="batch-group">
                        <span className="field-label">
                            Audio files found in this beatmapset folder
                        </span>
                        <div className="ref-picker-list">
                            {folderCandidates.map((file) => {
                                const selected =
                                    choice?.kind === "existing" &&
                                    choice.fileName === file;
                                return (
                                    <button
                                        key={file}
                                        type="button"
                                        className={`ref-picker-item${selected ? " active" : ""}`}
                                        disabled={busy}
                                        onClick={() =>
                                            setChoice({
                                                kind: "existing",
                                                fileName: file,
                                            })
                                        }
                                    >
                                        <span className="ref-picker-item-title">
                                            {file}
                                        </span>
                                        {selected && (
                                            <span className="pill accent">
                                                Selected
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}

                <div className="batch-group">
                    <span className="field-label">
                        {folderCandidates.length > 0
                            ? "Or pick / drop an audio file from your computer"
                            : "Choose or drag & drop an audio file"}
                    </span>
                    <div className="file-pick-row">
                        <div
                            className={`import-file-pill${
                                externalLabel ? "" : " placeholder"
                            }`}
                            title={
                                choice?.kind === "external"
                                    ? choice.sourcePath
                                    : undefined
                            }
                        >
                            {externalLabel ?? "No external audio selected…"}
                        </div>
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleBrowse()}
                        >
                            Browse…
                        </button>
                    </div>
                </div>

                {siblings.length > 0 && (
                    <label className="check-row">
                        <input
                            type="checkbox"
                            checked={updateSiblings}
                            disabled={busy}
                            onChange={(e) =>
                                setUpdateSiblings(e.target.checked)
                            }
                        />
                        <span>
                            Also update <code>AudioFilename</code> in{" "}
                            {siblings.length} other{" "}
                            {siblings.length === 1
                                ? "difficulty"
                                : "difficulties"}{" "}
                            using &ldquo;{missingLabel}&rdquo;
                        </span>
                    </label>
                )}

                {error && <div className="panel-hint danger-hint">{error}</div>}

                <div className="modal-actions">
                    <button disabled={busy} onClick={onCancel}>
                        Cancel
                    </button>
                    <button
                        className="btn-primary"
                        disabled={!choice || busy}
                        onClick={() => {
                            if (choice) onConfirm(choice, updateSiblings);
                        }}
                    >
                        {busy ? "Relocating…" : "Relocate & Open"}
                    </button>
                </div>
            </div>
        </div>
    );
}
