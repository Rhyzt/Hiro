import { useEffect, useMemo, useState } from "react";
import type { BeatmapSetGroup } from "../core/library";
import {
    parseTags,
    type BatchLibraryProgress,
    type BatchLibrarySummary,
    type LibraryMetadataBatchPatch,
    type TagsEditMode,
} from "../core/mapMeta";

interface BatchMetadataModalProps {
    sets: readonly BeatmapSetGroup[];
    onApply: (
        editableSets: readonly BeatmapSetGroup[],
        patch: LibraryMetadataBatchPatch,
        onProgress: (p: BatchLibraryProgress) => void,
    ) => Promise<BatchLibrarySummary>;
    onClose: () => void;
}

export function BatchMetadataModal({
    sets,
    onApply,
    onClose,
}: BatchMetadataModalProps) {
    const editableSets = useMemo(
        () => sets.filter((s) => s.libraryKind !== "osu-lazer"),
        [sets],
    );
    const readOnlySetCount = sets.length - editableSets.length;
    const totalFilesCount = useMemo(() => {
        const paths = new Set<string>();
        for (const s of editableSets) {
            for (const d of s.difficulties) {
                paths.add(d.mapPath.toLowerCase());
            }
        }
        return paths.size;
    }, [editableSets]);

    const [editArtist, setEditArtist] = useState(false);
    const [artist, setArtist] = useState(() =>
        editableSets.length === 1 ? editableSets[0].artist : "",
    );

    const [editMapper, setEditMapper] = useState(false);
    const [mapper, setMapper] = useState(() =>
        editableSets.length === 1 ? editableSets[0].mapper : "",
    );

    const [editSource, setEditSource] = useState(false);
    const [source, setSource] = useState("");

    const [editTags, setEditTags] = useState(false);
    const [tagsMode, setTagsMode] = useState<TagsEditMode>("add");
    const [tagsText, setTagsText] = useState("");

    const [applying, setApplying] = useState(false);
    const [progress, setProgress] = useState<BatchLibraryProgress | null>(null);
    const [summary, setSummary] = useState<BatchLibrarySummary | null>(null);

    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (e.key === "Escape" && !applying) {
                e.preventDefault();
                e.stopPropagation();
                onClose();
            }
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [applying, onClose]);

    const hasAnyAction = editArtist || editMapper || editSource || editTags;
    const canApply = !applying && editableSets.length > 0 && hasAnyAction;

    async function handleRun(e: React.FormEvent) {
        e.preventDefault();
        if (!canApply) return;

        const patch: LibraryMetadataBatchPatch = {
            ...(editArtist ? { artist: artist.trim() } : {}),
            ...(editMapper ? { mapper: mapper.trim() } : {}),
            ...(editSource ? { source: source.trim() } : {}),
            ...(editTags ? { tags: parseTags(tagsText), tagsMode } : {}),
        };

        setApplying(true);
        setSummary(null);
        setProgress({
            processed: 0,
            total: totalFilesCount,
            currentFile: "",
        });
        try {
            const res = await onApply(editableSets, patch, (p) =>
                setProgress(p),
            );
            setSummary(res);
        } finally {
            setApplying(false);
        }
    }

    return (
        <div
            className="modal-backdrop"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget && !applying) onClose();
            }}
        >
            <form
                className="modal-card batch-modal"
                style={{ width: "min(490px, 94vw)" }}
                onSubmit={(e) => void handleRun(e)}
            >
                <div className="section-header-row">
                    <h3 className="batch-modal-title">Batch Edit Metadata</h3>
                    <span className="pill">
                        {editableSets.length}{" "}
                        {editableSets.length === 1 ? "set" : "sets"} ·{" "}
                        {totalFilesCount}{" "}
                        {totalFilesCount === 1 ? "file" : "files"}
                    </span>
                </div>

                <p className="batch-modal-sub">
                    Check the fields you want to update across all selected
                    beatmapsets (.osu, .qua, .sm, .ssc). Unchecked fields stay
                    untouched and backups are created automatically.
                </p>

                {readOnlySetCount > 0 && (
                    <div className="panel-hint active">
                        {readOnlySetCount} osu!lazer{" "}
                        {readOnlySetCount === 1 ? "set is" : "sets are"}{" "}
                        read-only and will be skipped.
                    </div>
                )}

                {editableSets.length === 0 ? (
                    <div className="panel-hint danger-hint">
                        No editable beatmapsets in the current selection.
                    </div>
                ) : (
                    <div className="batch-group" style={{ gap: 10 }}>
                        <div className="field-row">
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={editArtist}
                                    disabled={applying}
                                    onChange={(e) =>
                                        setEditArtist(e.target.checked)
                                    }
                                />
                                <span>Artist</span>
                            </label>
                            {editArtist && (
                                <input
                                    type="text"
                                    value={artist}
                                    disabled={applying}
                                    placeholder="New artist name"
                                    onChange={(e) => setArtist(e.target.value)}
                                />
                            )}
                        </div>

                        <div className="field-row">
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={editMapper}
                                    disabled={applying}
                                    onChange={(e) =>
                                        setEditMapper(e.target.checked)
                                    }
                                />
                                <span>Mapper / Creator (#CREDIT)</span>
                            </label>
                            {editMapper && (
                                <input
                                    type="text"
                                    value={mapper}
                                    disabled={applying}
                                    placeholder="New mapper name"
                                    onChange={(e) => setMapper(e.target.value)}
                                />
                            )}
                        </div>

                        <div className="field-row">
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={editSource}
                                    disabled={applying}
                                    onChange={(e) =>
                                        setEditSource(e.target.checked)
                                    }
                                />
                                <span>Source (.osu / .qua only)</span>
                            </label>
                            {editSource && (
                                <input
                                    type="text"
                                    value={source}
                                    disabled={applying}
                                    placeholder="Album, game, anime… (leave empty to clear)"
                                    onChange={(e) => setSource(e.target.value)}
                                />
                            )}
                        </div>

                        <div className="field-row">
                            <div className="inline-row">
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={editTags}
                                        disabled={applying}
                                        onChange={(e) =>
                                            setEditTags(e.target.checked)
                                        }
                                    />
                                    <span>Tags (.osu / .qua only)</span>
                                </label>
                                {editTags && (
                                    <select
                                        value={tagsMode}
                                        disabled={applying}
                                        onChange={(e) =>
                                            setTagsMode(
                                                e.target.value as TagsEditMode,
                                            )
                                        }
                                    >
                                        <option value="add">Add tags</option>
                                        <option value="remove">
                                            Remove tags
                                        </option>
                                        <option value="replace">
                                            Replace all tags
                                        </option>
                                    </select>
                                )}
                            </div>
                            {editTags && (
                                <input
                                    type="text"
                                    value={tagsText}
                                    disabled={applying}
                                    placeholder="Space-separated tags (e.g. tournament 4k ln)"
                                    onChange={(e) =>
                                        setTagsText(e.target.value)
                                    }
                                />
                            )}
                        </div>
                    </div>
                )}

                {applying && progress && (
                    <div className="panel-hint active">
                        Updating {progress.processed} / {progress.total}
                        {progress.currentFile
                            ? ` · ${progress.currentFile}`
                            : "…"}
                    </div>
                )}

                {summary && (
                    <div
                        className={`panel-hint ${
                            summary.errors.length > 0
                                ? "danger-hint"
                                : "ok-hint"
                        }`}
                    >
                        {[
                            `Updated ${summary.updatedFiles.length} ${summary.updatedFiles.length === 1 ? "file" : "files"}`,
                            summary.unchangedCount > 0
                                ? `${summary.unchangedCount} unchanged`
                                : null,
                            summary.skippedActiveDirty > 0
                                ? `${summary.skippedActiveDirty} skipped (unsaved in editor)`
                                : null,
                            summary.errors.length > 0
                                ? `${summary.errors.length} failed`
                                : null,
                        ]
                            .filter(Boolean)
                            .join(" · ")}
                    </div>
                )}

                <div className="modal-actions">
                    <button type="button" disabled={applying} onClick={onClose}>
                        Close
                    </button>
                    <button
                        type="submit"
                        className="btn-primary"
                        disabled={!canApply}
                    >
                        {applying
                            ? "Applying…"
                            : `Apply to ${editableSets.length} ${editableSets.length === 1 ? "set" : "sets"}`}
                    </button>
                </div>
            </form>
        </div>
    );
}
