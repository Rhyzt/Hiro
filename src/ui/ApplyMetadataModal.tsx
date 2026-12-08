import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
    ALL_SHARED_METADATA_FIELDS,
    formatSupportsField,
    type BatchApplyOptions,
    type BatchApplySummary,
    type SharedMetadataField,
    type SiblingMapInfo,
    type TagsEditMode,
} from "../core/mapMeta";
import type { ChartFormat, Difficulty } from "../core/model";
import { useModalLayer } from "../app/modalLayer";

const SHARED_FIELD_LABELS: Record<SharedMetadataField, string> = {
    title: "Title",
    artist: "Artist",
    mapper: "Mapper (Creator)",
    source: "Source",
    tags: "Tags",
};

interface ApplyMetadataModalProps {
    chartFormat: ChartFormat;
    difficulty: Difficulty;
    onLoadSiblings: () => Promise<SiblingMapInfo[]>;
    onBatchApply: (
        targetPaths: string[],
        fields: SharedMetadataField[],
        options?: BatchApplyOptions,
    ) => Promise<BatchApplySummary>;
    onClose: () => void;
}

// Portaled so the floating dock window does not clip the modal
export function ApplyMetadataModal({
    chartFormat,
    difficulty,
    onLoadSiblings,
    onBatchApply,
    onClose,
}: ApplyMetadataModalProps) {
    const [loadingSiblings, setLoadingSiblings] = useState(true);
    const [siblings, setSiblings] = useState<SiblingMapInfo[]>([]);
    const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
        () => new Set(),
    );
    const [selectedFields, setSelectedFields] = useState<
        Set<SharedMetadataField>
    >(
        () =>
            new Set(
                ALL_SHARED_METADATA_FIELDS.filter((f) =>
                    formatSupportsField(chartFormat, f),
                ),
            ),
    );
    const [tagsMode, setTagsMode] = useState<TagsEditMode>("replace");
    const [applyHp, setApplyHp] = useState(false);
    const [applyOd, setApplyOd] = useState(false);
    const [applying, setApplying] = useState(false);
    const [batchFeedback, setBatchFeedback] = useState<string | null>(null);

    // Blocks the editor shortcuts (Delete, Space, Ctrl+Z...) while open
    useModalLayer({
        onEscape: () => {
            if (!applying) onClose();
        },
    });

    useEffect(() => {
        let cancelled = false;
        void onLoadSiblings()
            .then((list) => {
                if (cancelled) return;
                setSiblings(list);
                setSelectedPaths(new Set(list.map((s) => s.mapPath)));
            })
            .finally(() => {
                if (!cancelled) setLoadingSiblings(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    function toggleField(field: SharedMetadataField) {
        setSelectedFields((prev) => {
            const next = new Set(prev);
            if (next.has(field)) next.delete(field);
            else next.add(field);
            return next;
        });
    }

    function togglePath(mapPath: string) {
        setSelectedPaths((prev) => {
            const next = new Set(prev);
            if (next.has(mapPath)) next.delete(mapPath);
            else next.add(mapPath);
            return next;
        });
    }

    async function runBatchApply() {
        const targets = [...selectedPaths];
        const fields = ALL_SHARED_METADATA_FIELDS.filter(
            (f) => selectedFields.has(f) && formatSupportsField(chartFormat, f),
        );
        const includeDiffStats = chartFormat === "osu" && (applyHp || applyOd);
        if (targets.length === 0 || (fields.length === 0 && !includeDiffStats))
            return;

        setApplying(true);
        setBatchFeedback(null);
        try {
            const res = await onBatchApply(targets, fields, {
                tagsMode,
                ...(includeDiffStats ? { difficulty, applyHp, applyOd } : {}),
            });
            const parts: string[] = [];
            parts.push(
                `Updated ${res.updatedPaths.length} ${res.updatedPaths.length === 1 ? "file" : "files"}`,
            );
            if (res.unchangedCount > 0) {
                parts.push(`${res.unchangedCount} unchanged`);
            }
            if (res.errors.length > 0) {
                parts.push(`${res.errors.length} failed`);
            }
            setBatchFeedback(parts.join(" · "));
        } finally {
            setApplying(false);
        }
    }

    return createPortal(
        <div className="modal-backdrop">
            <div className="modal-card batch-modal">
                <h3 className="batch-modal-title">
                    Apply metadata to beatmapset
                </h3>
                <p className="batch-modal-sub">
                    Copies selected fields from the open chart to other charts
                    (.osu, .qua, .sm, .ssc) in the same folder. Format-specific
                    fields are skipped automatically and backups are kept.
                </p>

                <div className="batch-group">
                    <span className="section-title">Fields to copy</span>
                    <div className="batch-checks">
                        {ALL_SHARED_METADATA_FIELDS.map((field) => {
                            const supported = formatSupportsField(
                                chartFormat,
                                field,
                            );
                            return (
                                <label
                                    key={field}
                                    className="check-row"
                                    style={
                                        supported
                                            ? undefined
                                            : { opacity: 0.45 }
                                    }
                                    title={
                                        supported
                                            ? undefined
                                            : `Not stored in .${chartFormat} files`
                                    }
                                >
                                    <input
                                        type="checkbox"
                                        disabled={!supported}
                                        checked={
                                            supported &&
                                            selectedFields.has(field)
                                        }
                                        onChange={() => toggleField(field)}
                                    />
                                    <span>{SHARED_FIELD_LABELS[field]}</span>
                                </label>
                            );
                        })}

                        {chartFormat === "osu" && (
                            <>
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={applyHp}
                                        onChange={(e) =>
                                            setApplyHp(e.target.checked)
                                        }
                                    />
                                    <span>
                                        HP Drain ({difficulty.hp.toFixed(1)})
                                    </span>
                                </label>
                                <label className="check-row">
                                    <input
                                        type="checkbox"
                                        checked={applyOd}
                                        onChange={(e) =>
                                            setApplyOd(e.target.checked)
                                        }
                                    />
                                    <span>OD ({difficulty.od.toFixed(1)})</span>
                                </label>
                            </>
                        )}
                    </div>

                    {formatSupportsField(chartFormat, "tags") &&
                        selectedFields.has("tags") && (
                            <div className="inline-row">
                                <span className="field-label">Tags mode</span>
                                <select
                                    value={tagsMode}
                                    onChange={(e) =>
                                        setTagsMode(
                                            e.target.value as TagsEditMode,
                                        )
                                    }
                                >
                                    <option value="replace">
                                        Replace all tags
                                    </option>
                                    <option value="add">
                                        Add missing tags
                                    </option>
                                    <option value="remove">
                                        Remove these tags
                                    </option>
                                </select>
                            </div>
                        )}
                </div>

                <div className="batch-group">
                    <div className="section-header-row">
                        <span className="section-title">
                            Target files ({selectedPaths.size}/{siblings.length}
                            )
                        </span>
                        {siblings.length > 0 && (
                            <button
                                className="btn-compact"
                                onClick={() =>
                                    setSelectedPaths((prev) =>
                                        prev.size === siblings.length
                                            ? new Set()
                                            : new Set(
                                                  siblings.map(
                                                      (s) => s.mapPath,
                                                  ),
                                              ),
                                    )
                                }
                            >
                                {selectedPaths.size === siblings.length
                                    ? "None"
                                    : "All"}
                            </button>
                        )}
                    </div>

                    {loadingSiblings ? (
                        <div className="panel-hint">
                            Scanning beatmapset folder…
                        </div>
                    ) : siblings.length === 0 ? (
                        <div className="panel-hint">
                            No other chart files found in this folder.
                        </div>
                    ) : (
                        <div className="batch-list">
                            {siblings.map((sib) => (
                                <label
                                    key={sib.mapPath}
                                    className="check-row batch-diff-row"
                                >
                                    <input
                                        type="checkbox"
                                        checked={selectedPaths.has(sib.mapPath)}
                                        onChange={() => togglePath(sib.mapPath)}
                                    />
                                    <span className="pill">.{sib.format}</span>
                                    <span className="pill">
                                        {sib.keyCount}K
                                    </span>
                                    <span className="batch-diff-name">
                                        {sib.chartCount > 1
                                            ? sib.diffName
                                            : `[${sib.diffName}]`}
                                    </span>
                                </label>
                            ))}
                        </div>
                    )}
                </div>

                {batchFeedback && (
                    <div className="panel-hint active">{batchFeedback}</div>
                )}

                <div className="modal-actions">
                    <button disabled={applying} onClick={onClose}>
                        Close
                    </button>
                    <button
                        className="btn-primary"
                        disabled={
                            applying ||
                            loadingSiblings ||
                            selectedPaths.size === 0 ||
                            (selectedFields.size === 0 &&
                                !(
                                    chartFormat === "osu" &&
                                    (applyHp || applyOd)
                                ))
                        }
                        onClick={() => void runBatchApply()}
                    >
                        {applying
                            ? "Applying…"
                            : `Apply to ${selectedPaths.size} ${selectedPaths.size === 1 ? "file" : "files"}`}
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    );
}
