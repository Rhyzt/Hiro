import { useState } from "react";
import {
    clampAudioOffset,
    MAX_AUDIO_OFFSET,
    MIN_AUDIO_OFFSET,
    type Settings,
} from "../core/settings";
import type { NoteHitsoundPatch } from "../core/hitsounds";
import type { BpmDetectionResult } from "../core/bpmDetector";
import type { Chart, ChartFormat, Difficulty } from "../core/model";
import type {
    BatchApplyOptions,
    BatchApplySummary,
    DifficultyPatch,
    MetadataPatch,
    SharedMetadataField,
    SiblingMapInfo,
} from "../core/mapMeta";
import type { TimingPatch } from "../core/timingEdit";
import type { SvPatch } from "../core/svEdit";
import type { WaveformFilterConfig } from "../core/waveform";
import type { BreakPatch } from "../core/breakEdit";
import type { ChartIssue } from "../core/checks";
import type { ChartSection, SectionPatch } from "../core/sections";
import { clampZoom, MAX_ZOOM, MIN_ZOOM } from "../core/view";
import { MapPanel } from "./MapPanel";
import { NumberField } from "./NumberField";
import { TimingPanel } from "./TimingPanel";
import { PatternsPanel } from "./PatternsPanel";
import { WaveformSection } from "./WaveformSection";

const DEFAULT_DIFFICULTY: Difficulty = { hp: 5, od: 5 };

export interface InspectorEditorContext {
    chart: Chart;
    chartFormat: ChartFormat;
    hasSession: boolean;
    currentTime: number;
    maxTime: number;
    currentDivisor: number;
    selectedIds: ReadonlySet<number>;
    selectedCount: number;
    onSeek: (ms: number) => void;
}

export interface InspectorViewProps {
    settings: Settings;
    playfieldHidden: boolean;
    hidePlayfieldShortcut: string;
    canEditBackground: boolean;
    canBatchBackground: boolean;
    onChangeSetting: <K extends keyof Settings>(
        key: K,
        value: Settings[K],
    ) => void;
    onToggleHidePlayfield: () => void;
    onPickBackground: () => void;
    onRemoveBackground: () => void;
    onApplyBackgroundToSiblings: () => void;
    onOpenVersionHistory: () => void;
}

export interface InspectorAudioProps {
    hasAudio: boolean;
    audioKey: number;
    waveformFilter: WaveformFilterConfig;
    auditionFilter: boolean;
    spectrogramLoading?: boolean;
    effectiveAudioOffset: number;
    libraryDefaultAudioOffset: number;
    mapAudioOffsetOverridden: boolean;
    // Read-only MP3 compensation applied on top of the map offset (null = not applicable)
    autoAudioOffsetMs: number | null;
    // True when the Rust decoder already applied that compensation to the audio
    autoAudioOffsetInDecoder: boolean;
    onChangeWaveformFilter: (next: WaveformFilterConfig) => void;
    onToggleAuditionFilter: (enabled: boolean) => void;
    onChangeMapAudioOffset: (offsetMs: number) => void;
    onResetMapAudioOffset: () => void;
}

export interface InspectorTimingProps {
    svPreview: boolean;
    pendingSscUpgrade?: boolean;
    hasBpmSelectionRange: boolean;
    onToggleSvPreview: (enabled: boolean) => void;
    onAddTimingPoint: (time: number, bpm?: number) => void;
    onUpdateTimingPoint: (index: number, patch: TimingPatch) => void;
    onRemoveTimingPoint: (index: number) => void;
    onAddSvPoint: (time: number) => void;
    onUpdateSvPoint: (index: number, patch: SvPatch) => void;
    onRemoveSvPoint: (index: number) => void;
    onDetectBpm: (
        scope: "full" | "selection",
    ) => Promise<BpmDetectionResult | null>;
    onApplyTimingTool: (updater: (c: Chart) => Chart, toast?: string) => void;
    onApplySmTiming: (updater: (c: Chart) => Chart, mergeKey?: string) => void;
    onConvertToSsc?: () => void;
    onAddSmRangeFromSelection: (field: "warps" | "fakes") => void;
}

export interface InspectorMapProps {
    sections: readonly ChartSection[];
    breakConflictIndices: ReadonlySet<number>;
    issues: readonly ChartIssue[];
    ignoredIssues: readonly ChartIssue[];
    allowedSnaps: readonly number[];
    autoDetectedSnaps: readonly number[];
    disabledAutoSnaps: readonly number[];
    canBatchMetadata: boolean;
    canCreateDifficulty: boolean;
    canCreateRates: boolean;
    onCreateRates: () => void;
    onNewDifficulty: () => void;
    onUpdateMetadata: (patch: MetadataPatch) => void;
    onUpdateDifficulty: (patch: DifficultyPatch) => void;
    onLoadSiblings: () => Promise<SiblingMapInfo[]>;
    onBatchApplyMetadata: (
        targetPaths: string[],
        fields: SharedMetadataField[],
        options?: BatchApplyOptions,
    ) => Promise<BatchApplySummary>;
    onAddBreakAtCursor: () => void;
    onAutoDetectBreaks: () => void;
    onUpdateBreak: (index: number, patch: BreakPatch) => void;
    onRemoveBreak: (index: number) => void;
    onAddSection: () => void;
    onUpdateSection: (id: string, patch: SectionPatch) => void;
    onToggleSectionLock: (id: string) => void;
    onSetAllSectionsLocked: (locked: boolean) => void;
    onRemoveSection: (id: string) => void;
    onSelectNotes: (ids: number[]) => void;
    onToggleAutoSnap: (divisor: number) => void;
    onIgnoreIssue: (ignoreKey: string) => void;
    onRestoreIssue: (ignoreKey: string) => void;
    onRestoreAllIssues: () => void;
    onAddAllowedSnap: (divisor: number) => void;
    onRemoveAllowedSnap: (divisor: number) => void;
}

export interface InspectorPatternsProps {
    mapSampleFiles: readonly string[];
    canImportHitsounds: boolean;
    onMirror: () => void;
    onRotate: (delta: -1 | 1) => void;
    onSwapLanes: (laneA: number, laneB: number) => void;
    onShuffle: (avoidMinijacks: boolean, minJackDivisor: number) => void;
    onFullLn: (gapDivisor: number) => void;
    onShortenLn: (stepDivisor: number) => void;
    onToRice: () => void;
    onUpdateNotesHitsound: (patch: NoteHitsoundPatch) => void;
    onClearNotesHitsound: () => void;
    onPreviewSampleFile: (sampleKey: string) => void;
    onPreviewSelectedHitsound: () => void;
    onImportHitsounds: () => void;
}

export interface InspectorProps {
    editor: InspectorEditorContext;
    view: InspectorViewProps;
    audio: InspectorAudioProps;
    timing: InspectorTimingProps;
    map: InspectorMapProps;
    patterns: InspectorPatternsProps;
}

export function Inspector({
    editor,
    view,
    audio,
    timing,
    map,
    patterns,
}: InspectorProps) {
    const [tab, setTab] = useState<"map" | "patterns" | "timing" | "settings">(
        "settings",
    );

    const { chart } = editor;
    const backgroundFile = chart.backgroundFile;

    return (
        <aside className="inspector" aria-label="Editor inspector">
            <div className="inspector-tabs">
                <button
                    className={`inspector-tab${tab === "patterns" ? " active" : ""}`}
                    onClick={() => setTab("patterns")}
                >
                    Patterns
                </button>

                <button
                    className={`inspector-tab${tab === "map" ? " active" : ""}`}
                    onClick={() => setTab("map")}
                >
                    Map
                    {map.issues.some((i) => i.severity === "error") ? (
                        <span className="tab-flag error"> !</span>
                    ) : map.issues.length > 0 ? (
                        <span className="tab-flag warn"> !</span>
                    ) : null}
                </button>

                <button
                    className={`inspector-tab${tab === "settings" ? " active" : ""}`}
                    onClick={() => setTab("settings")}
                >
                    Settings
                </button>

                <button
                    className={`inspector-tab${tab === "timing" ? " active" : ""}`}
                    onClick={() => setTab("timing")}
                >
                    Timing
                </button>
            </div>

            {tab === "settings" ? (
                <>
                    <section className="panel-section">
                        <h3 className="section-title">View</h3>
                        <div className="field-row">
                            <div className="field-header">
                                <span>Zoom</span>
                                <span className="field-value">
                                    {view.settings.pxPerMs.toFixed(2)}
                                </span>
                            </div>
                            <input
                                type="range"
                                title="Scroll speed (Ctrl + Wheel on the field)"
                                min={MIN_ZOOM}
                                max={MAX_ZOOM}
                                step={0.05}
                                value={view.settings.pxPerMs}
                                onChange={(e) =>
                                    view.onChangeSetting(
                                        "pxPerMs",
                                        clampZoom(Number(e.target.value)),
                                    )
                                }
                            />
                        </div>

                        <div className="field-row">
                            <div className="field-header">
                                <span>BG dim</span>
                                <span className="field-value">
                                    {Math.round(
                                        view.settings.backgroundDim * 100,
                                    )}
                                    %
                                </span>
                            </div>
                            <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.05}
                                value={view.settings.backgroundDim}
                                onChange={(e) =>
                                    view.onChangeSetting(
                                        "backgroundDim",
                                        Number(e.target.value),
                                    )
                                }
                            />
                        </div>

                        <div className="field-row">
                            <div className="field-header">
                                <span>Field opacity</span>
                                <span className="field-value">
                                    {Math.round(
                                        view.settings.fieldOpacity * 100,
                                    )}
                                    %
                                </span>
                            </div>
                            <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.01}
                                value={view.settings.fieldOpacity}
                                onChange={(e) =>
                                    view.onChangeSetting(
                                        "fieldOpacity",
                                        Number(e.target.value),
                                    )
                                }
                            />
                        </div>

                        <label
                            className="check-row"
                            title="Show BPM red lines, SV green lines, and SM/SSC gimmick markers on the playfield (snap lines and Preview SV stay active)"
                        >
                            <input
                                type="checkbox"
                                checked={view.settings.showTimingLines}
                                onChange={(e) =>
                                    view.onChangeSetting(
                                        "showTimingLines",
                                        e.target.checked,
                                    )
                                }
                            />
                            <span>Show timing lines</span>
                        </label>

                        <button
                            type="button"
                            className="full-btn"
                            title={
                                view.hidePlayfieldShortcut
                                    ? `Hide playfield to view clean background/video (${view.hidePlayfieldShortcut})`
                                    : "Hide playfield to view clean background/video"
                            }
                            onClick={(e) => {
                                e.currentTarget.blur();
                                view.onToggleHidePlayfield();
                            }}
                        >
                            {view.playfieldHidden
                                ? "Show playfield"
                                : "Hide playfield (clean BG)"}
                            {view.hidePlayfieldShortcut
                                ? ` (${view.hidePlayfieldShortcut})`
                                : ""}
                        </button>
                    </section>

                    <WaveformSection
                        settings={view.settings}
                        filter={audio.waveformFilter}
                        auditionFilter={audio.auditionFilter}
                        spectrogramLoading={audio.spectrogramLoading}
                        onChangeSetting={view.onChangeSetting}
                        onChangeFilter={audio.onChangeWaveformFilter}
                        onToggleAudition={audio.onToggleAuditionFilter}
                    />

                    <section className="panel-section">
                        <h3 className="section-title">Current map</h3>

                        {editor.hasSession && (
                            <div
                                className="inline-row"
                                title={
                                    audio.mapAudioOffsetOverridden
                                        ? `Custom offset for this map (library default: ${audio.libraryDefaultAudioOffset} ms)`
                                        : `Using library default (${audio.libraryDefaultAudioOffset} ms). Edit to set a custom offset for this map.`
                                }
                            >
                                <span>
                                    Map offset
                                    {audio.mapAudioOffsetOverridden ? " *" : ""}
                                </span>
                                <div className="unit-input">
                                    {audio.mapAudioOffsetOverridden && (
                                        <button
                                            type="button"
                                            className="btn-compact"
                                            title={`Reset to library default (${audio.libraryDefaultAudioOffset} ms)`}
                                            onClick={
                                                audio.onResetMapAudioOffset
                                            }
                                        >
                                            Reset
                                        </button>
                                    )}
                                    <NumberField
                                        value={audio.effectiveAudioOffset}
                                        min={MIN_AUDIO_OFFSET}
                                        max={MAX_AUDIO_OFFSET}
                                        step={1}
                                        width={68}
                                        onChange={(v) =>
                                            audio.onChangeMapAudioOffset(
                                                clampAudioOffset(v),
                                            )
                                        }
                                    />
                                    <span className="unit">ms</span>
                                </div>
                            </div>
                        )}

                        {editor.hasSession && audio.autoAudioOffsetMs !== null && (
                            <div
                                className="inline-row"
                                title={`Automatic MP3 compensation. StepMania skips or keeps different parts of the MP3 start than this app, so Hiro measures the difference from the file header (Info/Xing/VBRI). ${
                                    audio.autoAudioOffsetInDecoder
                                        ? "Already applied by the Rust decoder."
                                        : "Added on top of the map offset."
                                } Read-only.`}
                            >
                                <span>Auto MP3 comp.</span>
                                <div className="unit-input">
                                    <span className="field-value">
                                        {audio.autoAudioOffsetMs > 0 ? "+" : ""}
                                        {audio.autoAudioOffsetMs}
                                    </span>
                                    <span className="unit">ms</span>
                                </div>
                            </div>
                        )}

                        {editor.hasSession && (
                            <div className="field-row">
                                <div className="field-header">
                                    <span>Background</span>
                                    <span
                                        className="field-value"
                                        title={
                                            backgroundFile ||
                                            "No background image assigned"
                                        }
                                        style={{
                                            maxWidth: 150,
                                            overflow: "hidden",
                                            textOverflow: "ellipsis",
                                            whiteSpace: "nowrap",
                                        }}
                                    >
                                        {backgroundFile || "None"}
                                    </span>
                                </div>
                                <div className="inline-row">
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        style={{ flex: 1 }}
                                        disabled={!view.canEditBackground}
                                        title={
                                            view.canEditBackground
                                                ? "Choose an image file (or drag & drop one onto the editor)"
                                                : "Read-only map — copy to an editable library first"
                                        }
                                        onClick={view.onPickBackground}
                                    >
                                        Change…
                                    </button>
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        disabled={
                                            !view.canEditBackground ||
                                            !backgroundFile
                                        }
                                        title="Unlink background from this map (keeps the image file on disk)"
                                        onClick={view.onRemoveBackground}
                                    >
                                        Remove
                                    </button>
                                </div>
                                {view.canBatchBackground && (
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        disabled={!view.canEditBackground}
                                        title="Apply the current background (or removal) to all sibling difficulties in this folder"
                                        onClick={
                                            view.onApplyBackgroundToSiblings
                                        }
                                    >
                                        Apply BG to all diffs
                                    </button>
                                )}
                            </div>
                        )}

                        <button
                            className="full-btn"
                            disabled={!editor.hasSession}
                            onClick={view.onOpenVersionHistory}
                        >
                            Version history…
                        </button>
                    </section>
                </>
            ) : tab === "timing" ? (
                <TimingPanel
                    chartFormat={editor.chartFormat}
                    smTiming={chart.smTiming}
                    timingPoints={chart.timingPoints}
                    svPoints={chart.svPoints}
                    currentTime={editor.currentTime}
                    svPreview={timing.svPreview}
                    selectedCount={editor.selectedCount}
                    pendingSscUpgrade={timing.pendingSscUpgrade}
                    hasAudio={audio.hasAudio}
                    audioKey={audio.audioKey}
                    hasBpmSelectionRange={timing.hasBpmSelectionRange}
                    chart={chart}
                    selectedIds={editor.selectedIds}
                    currentDivisor={editor.currentDivisor}
                    onApplyTimingTool={timing.onApplyTimingTool}
                    onDetectBpm={timing.onDetectBpm}
                    onApplySmTiming={timing.onApplySmTiming}
                    onConvertToSsc={timing.onConvertToSsc}
                    onAddSmRangeFromSelection={timing.onAddSmRangeFromSelection}
                    onToggleSvPreview={timing.onToggleSvPreview}
                    onSeek={editor.onSeek}
                    onAdd={timing.onAddTimingPoint}
                    onUpdate={timing.onUpdateTimingPoint}
                    onRemove={timing.onRemoveTimingPoint}
                    onAddSv={timing.onAddSvPoint}
                    onUpdateSv={timing.onUpdateSvPoint}
                    onRemoveSv={timing.onRemoveSvPoint}
                />
            ) : tab === "map" ? (
                <MapPanel
                    metadata={chart.metadata}
                    difficulty={chart.difficulty ?? DEFAULT_DIFFICULTY}
                    keyCount={chart.keyCount}
                    hasSession={editor.hasSession}
                    currentTime={editor.currentTime}
                    breaks={chart.breaks}
                    issues={map.issues}
                    breakConflictIndices={map.breakConflictIndices}
                    maxTime={editor.maxTime}
                    notes={chart.notes}
                    selectedCount={editor.selectedCount}
                    sections={map.sections}
                    ignoredIssues={map.ignoredIssues}
                    allowedSnaps={map.allowedSnaps}
                    autoDetectedSnaps={map.autoDetectedSnaps}
                    currentDivisor={editor.currentDivisor}
                    disabledAutoSnaps={map.disabledAutoSnaps}
                    canCreateDifficulty={map.canCreateDifficulty}
                    chartFormat={editor.chartFormat}
                    canBatchMetadata={map.canBatchMetadata}
                    canCreateRates={map.canCreateRates}
                    onCreateRates={map.onCreateRates}
                    onNewDifficulty={map.onNewDifficulty}
                    onToggleAutoSnap={map.onToggleAutoSnap}
                    onIgnoreIssue={map.onIgnoreIssue}
                    onRestoreIssue={map.onRestoreIssue}
                    onRestoreAllIssues={map.onRestoreAllIssues}
                    onAddAllowedSnap={map.onAddAllowedSnap}
                    onRemoveAllowedSnap={map.onRemoveAllowedSnap}
                    onAddSection={map.onAddSection}
                    onUpdateSection={map.onUpdateSection}
                    onToggleSectionLock={map.onToggleSectionLock}
                    onSetAllSectionsLocked={map.onSetAllSectionsLocked}
                    onRemoveSection={map.onRemoveSection}
                    onSeek={editor.onSeek}
                    onSelectNotes={map.onSelectNotes}
                    onAddBreakAtCursor={map.onAddBreakAtCursor}
                    onAutoDetectBreaks={map.onAutoDetectBreaks}
                    onUpdateBreak={map.onUpdateBreak}
                    onRemoveBreak={map.onRemoveBreak}
                    onUpdateMetadata={map.onUpdateMetadata}
                    onUpdateDifficulty={map.onUpdateDifficulty}
                    onLoadSiblings={map.onLoadSiblings}
                    onBatchApply={map.onBatchApplyMetadata}
                />
            ) : (
                <PatternsPanel
                    keyCount={chart.keyCount}
                    selectedCount={editor.selectedCount}
                    notes={chart.notes}
                    selectedIds={editor.selectedIds}
                    chartFormat={editor.chartFormat}
                    canImportHitsounds={patterns.canImportHitsounds}
                    sampleFiles={patterns.mapSampleFiles}
                    onUpdateHitsound={patterns.onUpdateNotesHitsound}
                    onClearHitsound={patterns.onClearNotesHitsound}
                    onPreviewSampleFile={patterns.onPreviewSampleFile}
                    onPreviewSelectedHitsound={
                        patterns.onPreviewSelectedHitsound
                    }
                    onImportHitsounds={patterns.onImportHitsounds}
                    onMirror={patterns.onMirror}
                    onRotate={patterns.onRotate}
                    onSwapLanes={patterns.onSwapLanes}
                    onShuffle={patterns.onShuffle}
                    onFullLn={patterns.onFullLn}
                    onShortenLn={patterns.onShortenLn}
                    onToRice={patterns.onToRice}
                />
            )}
        </aside>
    );
}
