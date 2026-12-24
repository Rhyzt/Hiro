import { useEffect, useId, useState } from "react";
import type { BreakPatch } from "../core/breakEdit";
import { convertTargetFor } from "../core/convertChart";
import type {
    BreakPeriod,
    ChartFormat,
    Difficulty,
    Metadata,
    Note,
} from "../core/model";
import { BreaksPanel } from "./BreaksPanel";
import type { ChartSection, SectionPatch } from "../core/sections";
import { SectionsPanel, type SectionsCollab } from "./SectionsPanel";
import type { ChartIssue } from "../core/checks";
import { ChecksPanel } from "./ChecksPanel";
import {
    clampDiffStat,
    formatTags,
    MAX_DIFF_STAT,
    MIN_DIFF_STAT,
    parseTags,
    type DifficultyPatch,
    type MetadataPatch,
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
    maxTime: number;
    issues: readonly ChartIssue[];
    notes: readonly Note[];
    selectedCount: number;
    sections: readonly ChartSection[];
    // Collab session: assigning sections to mappers
    sectionsCollab?: SectionsCollab;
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
    canConvertFormat: boolean;
    onConvertFormat: () => void;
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
    // Opens the "Apply metadata to set" dialog (owned by App so the command
    // palette can open it too)
    onOpenApplyMetadata: () => void;
}

export function MapPanel({
    view,
    metadata,
    difficulty,
    keyCount,
    breaks,
    breakConflictIndices,
    maxTime,
    issues,
    notes,
    selectedCount,
    sections,
    sectionsCollab,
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
    canConvertFormat,
    onConvertFormat,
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
    onOpenApplyMetadata,
}: MapPanelProps) {
    const labelId = useId();
    const [structureTab, setStructureTab] = useState<"sections" | "breaks">(
        "sections",
    );
    // Breaks are native to osu! only; other formats show Sections alone
    const supportsBreaks = chartFormat === "osu";
    // Format-specific metadata: Unicode title/artist in .osu, subtitle and
    // transliterated tags in .sm / .ssc
    const isOsu = chartFormat === "osu";
    const isSm = chartFormat === "sm" || chartFormat === "ssc";
    const convertTarget = convertTargetFor(chartFormat);
    const subTab: MapSubTab =
        view === "structure"
            ? supportsBreaks
                ? structureTab
                : "sections"
            : view;
    const lockedSectionsCount = sections.filter((s) => s.locked).length;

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
                            label={isOsu ? "Title (romanised)" : "Title"}
                            value={metadata.title}
                            placeholder={
                                isOsu ? "Title in Latin letters" : "Song title"
                            }
                            onCommit={(title) => onUpdateMetadata({ title })}
                        />
                        {isOsu && (
                            <TextField
                                label="Title (Unicode)"
                                value={metadata.titleUnicode ?? ""}
                                placeholder="Title in its original script"
                                onCommit={(titleUnicode) =>
                                    onUpdateMetadata({ titleUnicode })
                                }
                            />
                        )}
                        {isSm && (
                            <>
                                <TextField
                                    label="Subtitle"
                                    value={metadata.subtitle ?? ""}
                                    placeholder="e.g. (Extended Mix)"
                                    onCommit={(subtitle) =>
                                        onUpdateMetadata({ subtitle })
                                    }
                                />
                                <TextField
                                    label="Title (translit)"
                                    value={metadata.titleTranslit ?? ""}
                                    placeholder="Title in Latin letters"
                                    onCommit={(titleTranslit) =>
                                        onUpdateMetadata({ titleTranslit })
                                    }
                                />
                                <TextField
                                    label="Subtitle (translit)"
                                    value={metadata.subtitleTranslit ?? ""}
                                    placeholder="Subtitle in Latin letters"
                                    onCommit={(subtitleTranslit) =>
                                        onUpdateMetadata({ subtitleTranslit })
                                    }
                                />
                            </>
                        )}
                        <TextField
                            label={isOsu ? "Artist (romanised)" : "Artist"}
                            value={metadata.artist}
                            placeholder={
                                isOsu ? "Artist in Latin letters" : "Song artist"
                            }
                            onCommit={(artist) => onUpdateMetadata({ artist })}
                        />
                        {isOsu && (
                            <TextField
                                label="Artist (Unicode)"
                                value={metadata.artistUnicode ?? ""}
                                placeholder="Artist in its original script"
                                onCommit={(artistUnicode) =>
                                    onUpdateMetadata({ artistUnicode })
                                }
                            />
                        )}
                        {isSm && (
                            <TextField
                                label="Artist (translit)"
                                value={metadata.artistTranslit ?? ""}
                                placeholder="Artist in Latin letters"
                                onCommit={(artistTranslit) =>
                                    onUpdateMetadata({ artistTranslit })
                                }
                            />
                        )}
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
                            title="Copy shared metadata fields to other difficulties in this beatmapset"
                            onClick={onOpenApplyMetadata}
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

                        {/* Only .osu stores HP / OD (other formats get them
                            when exported to .osu) */}
                        {chartFormat === "osu" && (
                            <>
                                <div className="field-row">
                                    <div className="field-header">
                                        <span id={`${labelId}-hp`}>
                                            HP Drain
                                        </span>
                                        <NumberField
                                            ariaLabelledBy={`${labelId}-hp`}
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
                                        aria-labelledby={`${labelId}-hp`}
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
                                        <span id={`${labelId}-od`}>
                                            OD (Accuracy)
                                        </span>
                                        <NumberField
                                            ariaLabelledBy={`${labelId}-od`}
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
                                        aria-labelledby={`${labelId}-od`}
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
                            </>
                        )}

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

                        {convertTarget !== null && (
                            <button
                                className="full-btn"
                                disabled={!canConvertFormat}
                                title={`Make a .${convertTarget} of this difficulty (the .${chartFormat} stays as it is)`}
                                onClick={onConvertFormat}
                            >
                                Convert to .{convertTarget}…
                            </button>
                        )}
                    </section>
                </>
            ) : subTab === "breaks" ? (
                <BreaksPanel
                    breaks={breaks}
                    conflictIndices={breakConflictIndices}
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
                    maxTime={maxTime}
                    collab={sectionsCollab}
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
        </>
    );
}
