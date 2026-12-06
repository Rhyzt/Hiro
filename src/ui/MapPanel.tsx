import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { BreakPatch } from "../core/breakEdit";
import type {
    BreakPeriod,
    ChartFormat,
    Difficulty,
    Metadata,
    Note,
} from "../core/model";
import { BreaksPanel } from "./BreaksPanel";
import type { ChartSection, SectionPatch } from "../core/sections";
import { SectionsPanel } from "./SectionsPanel";
import type { ChartIssue } from "../core/checks";
import { ChecksPanel } from "./ChecksPanel";
import {
    ALL_SHARED_METADATA_FIELDS,
    clampDiffStat,
    formatSupportsField,
    formatTags,
    MAX_DIFF_STAT,
    MIN_DIFF_STAT,
    parseTags,
    type BatchApplyOptions,
    type BatchApplySummary,
    type DifficultyPatch,
    type MetadataPatch,
    type SharedMetadataField,
    type SiblingMapInfo,
    type TagsEditMode,
} from "../core/mapMeta";
import { NumberField } from "./NumberField";

interface TextFieldProps {
    label: string;
    value: string;
    placeholder?: string;
    onCommit: (next: string) => void;
}

function TextField({ label, value, placeholder, onCommit }: TextFieldProps) {
    const [draft, setDraft] = useState(value);

    useEffect(() => {
        setDraft(value);
    }, [value]);

    function commit() {
        if (draft.trim() !== value.trim()) {
            onCommit(draft);
        } else if (draft !== value) {
            setDraft(value);
        }
    }

    return (
        <label className="field-row">
            <span className="field-label">{label}</span>
            <input
                type="text"
                value={draft}
                placeholder={placeholder}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                    if (e.key === "Enter") {
                        commit();
                        e.currentTarget.blur();
                    } else if (e.key === "Escape") {
                        setDraft(value);
                        e.currentTarget.blur();
                    }
                }}
            />
        </label>
    );
}

const SHARED_FIELD_LABELS: Record<SharedMetadataField, string> = {
    title: "Title",
    artist: "Artist",
    mapper: "Mapper (Creator)",
    source: "Source",
    tags: "Tags",
};

// Setup dock block shows "meta", Structure shows "structure" (sections + breaks),
// Checks shows "checks"
export type MapPanelView = "meta" | "structure" | "checks";

type MapSubTab = "meta" | "breaks" | "sections" | "checks";

interface MapPanelProps {
    view: MapPanelView;
    metadata: Metadata;
    difficulty: Difficulty;
    keyCount: number;
    hasSession: boolean;
    breaks: BreakPeriod[];
    breakConflictIndices: ReadonlySet<number>;
    currentTime: number;
    maxTime: number;
    issues: readonly ChartIssue[];
    notes: readonly Note[];
    selectedCount: number;
    sections: readonly ChartSection[];
    ignoredIssues: readonly ChartIssue[];
    allowedSnaps: readonly number[];
    autoDetectedSnaps: readonly number[];
    currentDivisor: number;
    disabledAutoSnaps: readonly number[];
    canCreateDifficulty: boolean;
    chartFormat: ChartFormat;
    canBatchMetadata: boolean;
    canCreateRates: boolean;
    onCreateRates: () => void;
    onNewDifficulty: () => void;
    onToggleAutoSnap: (divisor: number) => void;
    onIgnoreIssue: (ignoreKey: string) => void;
    onRestoreIssue: (ignoreKey: string) => void;
    onRestoreAllIssues: () => void;
    onAddAllowedSnap: (divisor: number) => void;
    onRemoveAllowedSnap: (divisor: number) => void;
    onAddSection: () => void;
    onUpdateSection: (id: string, patch: SectionPatch) => void;
    onToggleSectionLock: (id: string) => void;
    onSetAllSectionsLocked: (locked: boolean) => void;
    onRemoveSection: (id: string) => void;
    onSelectNotes: (ids: number[]) => void;
    onSeek: (ms: number) => void;
    onAddBreakAtCursor: () => void;
    onAutoDetectBreaks: () => void;
    onUpdateBreak: (index: number, patch: BreakPatch) => void;
    onRemoveBreak: (index: number) => void;
    onUpdateMetadata: (patch: MetadataPatch) => void;
    onUpdateDifficulty: (patch: DifficultyPatch) => void;
    onLoadSiblings: () => Promise<SiblingMapInfo[]>;
    onBatchApply: (
        targetPaths: string[],
        fields: SharedMetadataField[],
        options?: BatchApplyOptions,
    ) => Promise<BatchApplySummary>;
}

export function MapPanel({
    view,
    metadata,
    difficulty,
    keyCount,
    breaks,
    breakConflictIndices,
    currentTime,
    maxTime,
    issues,
    notes,
    selectedCount,
    sections,
    ignoredIssues,
    allowedSnaps,
    autoDetectedSnaps,
    currentDivisor,
    disabledAutoSnaps,
    canCreateDifficulty,
    chartFormat,
    canBatchMetadata,
    canCreateRates,
    onCreateRates,
    onNewDifficulty,
    onToggleAutoSnap,
    onIgnoreIssue,
    onRestoreIssue,
    onRestoreAllIssues,
    onAddAllowedSnap,
    onRemoveAllowedSnap,
    onAddSection,
    onUpdateSection,
    onToggleSectionLock,
    onSetAllSectionsLocked,
    onRemoveSection,
    onSelectNotes,
    onSeek,
    onAddBreakAtCursor,
    onAutoDetectBreaks,
    onUpdateBreak,
    onRemoveBreak,
    onUpdateMetadata,
    onUpdateDifficulty,
    onLoadSiblings,
    onBatchApply,
}: MapPanelProps) {
    const [batchOpen, setBatchOpen] = useState(false);
    const [loadingSiblings, setLoadingSiblings] = useState(false);
    const [siblings, setSiblings] = useState<SiblingMapInfo[]>([]);
    const [structureTab, setStructureTab] = useState<"sections" | "breaks">(
        "sections",
    );
    // Breaks are native to osu! only; other formats show Sections alone
    const supportsBreaks = chartFormat === "osu";
    const subTab: MapSubTab =
        view === "structure"
            ? supportsBreaks
                ? structureTab
                : "sections"
            : view;
    const lockedSectionsCount = sections.filter((s) => s.locked).length;

    const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
        () => new Set(),
    );
    const [selectedFields, setSelectedFields] = useState<
        Set<SharedMetadataField>
    >(() => new Set(ALL_SHARED_METADATA_FIELDS));
    const [tagsMode, setTagsMode] = useState<TagsEditMode>("replace");
    const [applyHp, setApplyHp] = useState(false);
    const [applyOd, setApplyOd] = useState(false);
    const [applying, setApplying] = useState(false);
    const [batchFeedback, setBatchFeedback] = useState<string | null>(null);

    async function openBatchModal() {
        setBatchOpen(true);
        setLoadingSiblings(true);
        setBatchFeedback(null);
        setApplyHp(false);
        setApplyOd(false);
        setSelectedFields(
            new Set(
                ALL_SHARED_METADATA_FIELDS.filter((f) =>
                    formatSupportsField(chartFormat, f),
                ),
            ),
        );
        try {
            const list = await onLoadSiblings();
            setSiblings(list);
            setSelectedPaths(new Set(list.map((s) => s.mapPath)));
        } finally {
            setLoadingSiblings(false);
        }
    }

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

    return (
        <>
            {view === "structure" && supportsBreaks && (
                <div className="sub-tabs">
                    <button
                        className={`sub-tab section${subTab === "sections" ? " active" : ""}`}
                        onClick={() => setStructureTab("sections")}
                    >
                        Sections ({sections.length})
                        {lockedSectionsCount > 0
                            ? ` · ${lockedSectionsCount}L`
                            : ""}
                    </button>
                    <button
                        className={`sub-tab break${subTab === "breaks" ? " active" : ""}`}
                        onClick={() => setStructureTab("breaks")}
                    >
                        Breaks ({breaks.length})
                        {breakConflictIndices.size > 0 ? " !" : ""}
                    </button>
                </div>
            )}

            {subTab === "meta" ? (
                <>
                    <section className="panel-section">
                        <h3 className="section-title">Metadata</h3>

                        <TextField
                            label="Title"
                            value={metadata.title}
                            placeholder="Song title"
                            onCommit={(title) => onUpdateMetadata({ title })}
                        />
                        <TextField
                            label="Artist"
                            value={metadata.artist}
                            placeholder="Song artist"
                            onCommit={(artist) => onUpdateMetadata({ artist })}
                        />
                        <TextField
                            label="Mapper"
                            value={metadata.mapper}
                            placeholder="Creator"
                            onCommit={(mapper) => onUpdateMetadata({ mapper })}
                        />
                        <TextField
                            label="Difficulty"
                            value={metadata.diffName}
                            placeholder="Difficulty name"
                            onCommit={(diffName) =>
                                onUpdateMetadata({ diffName })
                            }
                        />
                        <TextField
                            label="Source"
                            value={metadata.source}
                            placeholder="Album, game, anime…"
                            onCommit={(source) => onUpdateMetadata({ source })}
                        />
                        <TextField
                            label="Tags"
                            value={formatTags(metadata.tags)}
                            placeholder="Space-separated tags"
                            onCommit={(text) =>
                                onUpdateMetadata({ tags: parseTags(text) })
                            }
                        />

                        <button
                            className="full-btn"
                            disabled={!canBatchMetadata}
                            title="Copy shared metadata fields to other mania difficulties in this beatmapset"
                            onClick={() => void openBatchModal()}
                        >
                            Apply metadata to set…
                        </button>
                    </section>

                    <section className="panel-section">
                        <h3 className="section-title">Difficulty</h3>

                        <div className="inline-row">
                            <span>Keymode</span>
                            <span className="pill">{keyCount}K</span>
                        </div>

                        <div className="field-row">
                            <div className="field-header">
                                <span>HP Drain</span>
                                <NumberField
                                    value={difficulty.hp}
                                    min={MIN_DIFF_STAT}
                                    max={MAX_DIFF_STAT}
                                    step={0.1}
                                    width={58}
                                    onChange={(hp) =>
                                        onUpdateDifficulty({
                                            hp: clampDiffStat(hp),
                                        })
                                    }
                                />
                            </div>
                            <input
                                type="range"
                                min={MIN_DIFF_STAT}
                                max={MAX_DIFF_STAT}
                                step={0.1}
                                value={difficulty.hp}
                                onChange={(e) =>
                                    onUpdateDifficulty({
                                        hp: clampDiffStat(
                                            Number(e.target.value),
                                        ),
                                    })
                                }
                            />
                        </div>

                        <div className="field-row">
                            <div className="field-header">
                                <span>OD (Accuracy)</span>
                                <NumberField
                                    value={difficulty.od}
                                    min={MIN_DIFF_STAT}
                                    max={MAX_DIFF_STAT}
                                    step={0.1}
                                    width={58}
                                    onChange={(od) =>
                                        onUpdateDifficulty({
                                            od: clampDiffStat(od),
                                        })
                                    }
                                />
                            </div>
                            <input
                                type="range"
                                min={MIN_DIFF_STAT}
                                max={MAX_DIFF_STAT}
                                step={0.1}
                                value={difficulty.od}
                                onChange={(e) =>
                                    onUpdateDifficulty({
                                        od: clampDiffStat(
                                            Number(e.target.value),
                                        ),
                                    })
                                }
                            />
                        </div>

                        <button
                            className="full-btn"
                            disabled={!canCreateDifficulty}
                            title="Create a new difficulty inside this beatmapset"
                            onClick={onNewDifficulty}
                        >
                            New difficulty…
                        </button>

                        {chartFormat === "osu" && (
                            <button
                                className="full-btn"
                                disabled={!canCreateRates}
                                title="Generate sped-up or slowed-down .osu difficulties with MP3 audio"
                                onClick={onCreateRates}
                            >
                                Create rates…
                            </button>
                        )}
                    </section>
                </>
            ) : subTab === "breaks" ? (
                <BreaksPanel
                    breaks={breaks}
                    conflictIndices={breakConflictIndices}
                    currentTime={currentTime}
                    maxTime={maxTime}
                    onSeek={onSeek}
                    onAddAtCursor={onAddBreakAtCursor}
                    onAutoDetect={onAutoDetectBreaks}
                    onUpdate={onUpdateBreak}
                    onRemove={onRemoveBreak}
                />
            ) : subTab === "sections" ? (
                <SectionsPanel
                    sections={sections}
                    notes={notes}
                    selectedCount={selectedCount}
                    currentTime={currentTime}
                    maxTime={maxTime}
                    onSeek={onSeek}
                    onSelectNotes={onSelectNotes}
                    onAdd={onAddSection}
                    onUpdate={onUpdateSection}
                    onToggleLock={onToggleSectionLock}
                    onSetAllLocked={onSetAllSectionsLocked}
                    onRemove={onRemoveSection}
                />
            ) : (
                <ChecksPanel
                    issues={issues}
                    ignoredIssues={ignoredIssues}
                    allowedSnaps={allowedSnaps}
                    autoDetectedSnaps={autoDetectedSnaps}
                    currentDivisor={currentDivisor}
                    disabledAutoSnaps={disabledAutoSnaps}
                    onToggleAutoSnap={onToggleAutoSnap}
                    onSeek={onSeek}
                    onSelectNotes={onSelectNotes}
                    onIgnoreIssue={onIgnoreIssue}
                    onRestoreIssue={onRestoreIssue}
                    onRestoreAllIssues={onRestoreAllIssues}
                    onAddAllowedSnap={onAddAllowedSnap}
                    onRemoveAllowedSnap={onRemoveAllowedSnap}
                />
            )}

            {/* Portaled so the floating dock window does not clip the modal */}
            {batchOpen &&
                createPortal(
                    <div className="modal-backdrop">
                        <div className="modal-card batch-modal">
                            <h3 className="batch-modal-title">
                                Apply metadata to beatmapset
                            </h3>
                            <p className="batch-modal-sub">
                                Copies selected fields from the open chart to
                                other charts (.osu, .qua, .sm, .ssc) in the same
                                folder. Format-specific fields are skipped
                                automatically and backups are kept.
                            </p>

                            <div className="batch-group">
                                <span className="section-title">
                                    Fields to copy
                                </span>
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
                                                        selectedFields.has(
                                                            field,
                                                        )
                                                    }
                                                    onChange={() =>
                                                        toggleField(field)
                                                    }
                                                />
                                                <span>
                                                    {SHARED_FIELD_LABELS[field]}
                                                </span>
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
                                                        setApplyHp(
                                                            e.target.checked,
                                                        )
                                                    }
                                                />
                                                <span>
                                                    HP Drain (
                                                    {difficulty.hp.toFixed(1)})
                                                </span>
                                            </label>
                                            <label className="check-row">
                                                <input
                                                    type="checkbox"
                                                    checked={applyOd}
                                                    onChange={(e) =>
                                                        setApplyOd(
                                                            e.target.checked,
                                                        )
                                                    }
                                                />
                                                <span>
                                                    OD (
                                                    {difficulty.od.toFixed(1)})
                                                </span>
                                            </label>
                                        </>
                                    )}
                                </div>

                                {formatSupportsField(chartFormat, "tags") &&
                                    selectedFields.has("tags") && (
                                        <div className="inline-row">
                                            <span className="field-label">
                                                Tags mode
                                            </span>
                                            <select
                                                value={tagsMode}
                                                onChange={(e) =>
                                                    setTagsMode(
                                                        e.target
                                                            .value as TagsEditMode,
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
                                        Target files ({selectedPaths.size}/
                                        {siblings.length})
                                    </span>
                                    {siblings.length > 0 && (
                                        <button
                                            className="btn-compact"
                                            onClick={() =>
                                                setSelectedPaths((prev) =>
                                                    prev.size ===
                                                    siblings.length
                                                        ? new Set()
                                                        : new Set(
                                                              siblings.map(
                                                                  (s) =>
                                                                      s.mapPath,
                                                              ),
                                                          ),
                                                )
                                            }
                                        >
                                            {selectedPaths.size ===
                                            siblings.length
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
                                        No other chart files found in this
                                        folder.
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
                                                    checked={selectedPaths.has(
                                                        sib.mapPath,
                                                    )}
                                                    onChange={() =>
                                                        togglePath(sib.mapPath)
                                                    }
                                                />
                                                <span className="pill">
                                                    .{sib.format}
                                                </span>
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
                                <div className="panel-hint active">
                                    {batchFeedback}
                                </div>
                            )}

                            <div className="modal-actions">
                                <button
                                    disabled={applying}
                                    onClick={() => setBatchOpen(false)}
                                >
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
                )}
        </>
    );
}
