import {
    clampAudioOffset,
    MAX_AUDIO_OFFSET,
    MIN_AUDIO_OFFSET,
    type Settings,
} from "../core/settings";
import type { NoteHitsoundPatch } from "../core/hitsounds";
import type { BpmDetectionResult } from "../core/bpmDetector";
import {
    supportsRiceOnLn,
    type Chart,
    type ChartFormat,
    type Difficulty,
} from "../core/model";
import type { DifficultyPatch, MetadataPatch } from "../core/mapMeta";
import type { TimingPatch } from "../core/timingEdit";
import type { SvPatch } from "../core/svEdit";
import type { WaveformFilterConfig } from "../core/waveform";
import type { BreakPatch } from "../core/breakEdit";
import type { ChartIssue } from "../core/checks";
import type { ChartSection, SectionPatch } from "../core/sections";
import { clampZoom, MAX_ZOOM, MIN_ZOOM } from "../core/view";
import { memo, useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
    dockBlockDef,
    type DockBlockId,
    type DockSide,
    type DockWindowState,
} from "../core/dockLayout";
import {
    DOCK_SIDES,
    DOCK_SLOTS,
    snapFieldAnchor,
    type DockableBlockId,
    type DockDropPreview,
    type DockDropTarget,
    type DockSlot,
} from "../core/uiLayout";
import { DEFAULT_FIELD_ANCHOR } from "../core/view";
import {
    clampMinimapWidth,
    DEFAULT_MINIMAP_WIDTH,
    MAX_MINIMAP_WIDTH,
    MIN_MINIMAP_WIDTH,
    type MinimapLayout,
} from "../core/minimap";
import { MAX_PREVIEW_MS } from "../core/mapPreview";
import { MAX_VIDEO_OFFSET_MS, MIN_VIDEO_OFFSET_MS } from "../core/mapVideo";
import { usePlaybackClock } from "../app/playbackTime";
import { FloatingWindow } from "./FloatingWindow";
import { DOCK_ICONS } from "./dockIcons";
import { MapPanel, type MapPanelView } from "./MapPanel";
import type { SectionsCollab } from "./SectionsPanel";
import { NumberField } from "./NumberField";
import { OffsetStepper } from "./OffsetStepper";
import { TimingPanel } from "./TimingPanel";
import { PatternsPanel, type PatternsPanelView } from "./PatternsPanel";
import { PreviewTimeField } from "./PreviewTimeField";
import { WaveformSection } from "./WaveformSection";

const DEFAULT_DIFFICULTY: Difficulty = { hp: 5, od: 5 };

// Panels skip renders when their own props did not change (App passes
// stable callbacks, see app/editorViews.tsx)
const MemoMapPanel = memo(MapPanel);
const MemoTimingPanel = memo(TimingPanel);
const MemoPatternsPanel = memo(PatternsPanel);
const MemoWaveformSection = memo(WaveformSection);

export interface InspectorEditorContext {
    chart: Chart;
    chartFormat: ChartFormat;
    hasSession: boolean;
    maxTime: number;
    currentDivisor: number;
    selectedIds: ReadonlySet<number>;
    selectedCount: number;
    onSeek: (ms: number) => void;
    onSeekAndPause: (ms: number) => void;
}

export interface InspectorViewProps {
    settings: Settings;
    playfieldHidden: boolean;
    hidePlayfieldShortcut: string;
    canEditBackground: boolean;
    canBatchBackground: boolean;
    // Editor playfield center as a fraction of the pane width (0.5 = centered)
    fieldAnchor: number;
    // The position shown is the split view one (reference / playtest open)
    fieldAnchorSplit: boolean;
    onChangeFieldAnchor: (anchor: number) => void;
    // Minimap controls of the visible panes (editor, plus reference when open)
    minimaps: readonly InspectorMinimapControl[];
    onChangeSetting: <K extends keyof Settings>(
        key: K,
        value: Settings[K],
    ) => void;
    onToggleHidePlayfield: () => void;
    // Full-screen recording mode (background, auto playfield, map info)
    onEnterShowcase: () => void;
    onPickBackground: () => void;
    onRemoveBackground: () => void;
    onApplyBackgroundToSiblings: () => void;
    // Background video: only .osu maps save it (StepMania shows it read-only)
    canEditVideo: boolean;
    onPickVideo: () => void;
    onRemoveVideo: () => void;
    onChangeVideoOffset: (offsetMs: number) => void;
    // Song preview point
    canEditPreview: boolean;
    // The song is loaded and no playtest is using the player
    canPlayPreview: boolean;
    onChangePreviewTime: (timeMs: number) => void;
    onSetPreviewHere: () => void;
    onRemovePreview: () => void;
    onChangePreviewLength: (lengthMs: number) => void;
    onGoToPreview: () => void;
    onPlayPreview: () => void;
    onApplyPreviewToSiblings: () => void;
    onOpenVersionHistory: () => void;
}

export interface InspectorMinimapControl {
    key: string;
    label: string;
    layout: MinimapLayout;
    onChange: (patch: Partial<MinimapLayout>) => void;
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
    // Collab session: assigning sections to mappers
    sectionsCollab?: SectionsCollab;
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
    canConvertFormat: boolean;
    onConvertFormat: () => void;
    onNewDifficulty: () => void;
    onUpdateMetadata: (patch: MetadataPatch) => void;
    onUpdateDifficulty: (patch: DifficultyPatch) => void;
    onOpenApplyMetadata: () => void;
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

export interface InspectorWindowsProps {
    open: readonly DockWindowState[];
    // Layout customize mode: windows can be docked by dropping them at an edge
    customizing: boolean;
    onFocus: (id: DockBlockId) => void;
    onMove: (id: DockBlockId, x: number, y: number) => void;
    onToggleCollapse: (id: DockBlockId) => void;
    onClose: (id: DockBlockId) => void;
    onDock: (id: DockBlockId, target: DockDropTarget) => void;
    // Dock group (and column area) a window dragged to this point would take
    previewDock: (clientX: number, clientY: number) => DockDropPreview | null;
}

// Blocks docked into the side zones: the active one of each group is rendered
// into that group's body element through a portal
export interface InspectorDockedProps {
    active: Record<DockSide, Record<DockSlot, DockableBlockId | null>>;
    hosts: Record<DockSide, Record<DockSlot, HTMLElement | null>>;
}

export interface InspectorProps {
    editor: InspectorEditorContext;
    view: InspectorViewProps;
    audio: InspectorAudioProps;
    timing: InspectorTimingProps;
    map: InspectorMapProps;
    patterns: InspectorPatternsProps;
    windows: InspectorWindowsProps;
    docked: InspectorDockedProps;
    // The Collab block's content (CollabPanel, built by App)
    collab: ReactNode;
    // The History block's content (HistoryPanel, built by App)
    history: ReactNode;
}

// Hosts the floating windows opened from the editor dock strips
export function Inspector({
    editor,
    view,
    audio,
    timing,
    map,
    patterns,
    windows,
    docked,
    collab,
    history,
}: InspectorProps) {
    const labelId = useId();
    const { chart } = editor;
    const backgroundFile = chart.backgroundFile;
    const videoFile = chart.videoFile;
    const videoIsOsu = editor.chartFormat === "osu";
    // .qua has no video; StepMania only shows the one it has
    const showVideo =
        videoIsOsu ||
        (Boolean(videoFile) &&
            (editor.chartFormat === "sm" || editor.chartFormat === "ssc"));
    const previewTimeMs = chart.previewTimeMs;
    const isStepMania =
        editor.chartFormat === "sm" || editor.chartFormat === "ssc";
    const playbackClock = usePlaybackClock();

    function renderPatterns(panelView: PatternsPanelView) {
        return (
            <MemoPatternsPanel
                view={panelView}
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
                onPreviewSelectedHitsound={patterns.onPreviewSelectedHitsound}
                onImportHitsounds={patterns.onImportHitsounds}
                onMirror={patterns.onMirror}
                onRotate={patterns.onRotate}
                onSwapLanes={patterns.onSwapLanes}
                onShuffle={patterns.onShuffle}
                onFullLn={patterns.onFullLn}
                onShortenLn={patterns.onShortenLn}
                onToRice={patterns.onToRice}
            />
        );
    }

    function renderMap(panelView: MapPanelView) {
        return (
            <MemoMapPanel
                view={panelView}
                metadata={chart.metadata}
                difficulty={chart.difficulty ?? DEFAULT_DIFFICULTY}
                keyCount={chart.keyCount}
                hasSession={editor.hasSession}
                breaks={chart.breaks}
                issues={map.issues}
                breakConflictIndices={map.breakConflictIndices}
                maxTime={editor.maxTime}
                notes={chart.notes}
                selectedCount={editor.selectedCount}
                sections={map.sections}
                sectionsCollab={map.sectionsCollab}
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
                canConvertFormat={map.canConvertFormat}
                onConvertFormat={map.onConvertFormat}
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
                onOpenApplyMetadata={map.onOpenApplyMetadata}
            />
        );
    }

    function renderTiming() {
        return (
            <MemoTimingPanel
                chartFormat={editor.chartFormat}
                smTiming={chart.smTiming}
                timingPoints={chart.timingPoints}
                svPoints={chart.svPoints}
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
                onSeekAndPause={editor.onSeekAndPause}
                onAdd={timing.onAddTimingPoint}
                onUpdate={timing.onUpdateTimingPoint}
                onRemove={timing.onRemoveTimingPoint}
                onAddSv={timing.onAddSvPoint}
                onUpdateSv={timing.onUpdateSvPoint}
                onRemoveSv={timing.onRemoveSvPoint}
            />
        );
    }

    function renderSongPreview() {
        return (
            <section className="panel-section">
                <h3 className="section-title">Song preview</h3>
                <fieldset
                    className="plain-fieldset"
                    disabled={!view.canEditPreview}
                >
                    <div className="field-row">
                        <div className="inline-row">
                            <span title="Where the game starts playing the song in its song list">
                                Starts at
                            </span>
                            <div className="unit-input">
                                <PreviewTimeField
                                    timeMs={previewTimeMs}
                                    onChange={view.onChangePreviewTime}
                                />
                                <button
                                    type="button"
                                    className="btn-compact"
                                    title="Set the preview point at the current playback time"
                                    onClick={view.onSetPreviewHere}
                                >
                                    Here
                                </button>
                                <button
                                    type="button"
                                    className="btn-compact"
                                    disabled={previewTimeMs === undefined}
                                    title={
                                        editor.chartFormat === "qua"
                                            ? "Remove the preview point (Quaver then plays the song from 0:00)"
                                            : "Remove the preview point (the game picks one)"
                                    }
                                    onClick={view.onRemovePreview}
                                >
                                    Remove
                                </button>
                            </div>
                        </div>
                        {isStepMania && (
                            <div
                                className="inline-row"
                                title="#SAMPLELENGTH. 0 uses the game's default. A preview that would end after the song makes the game pick its own start."
                            >
                                <span id={`${labelId}-preview-length`}>
                                    Length
                                </span>
                                <div className="unit-input">
                                    <NumberField
                                        ariaLabelledBy={`${labelId}-preview-length`}
                                        unit="s"
                                        value={
                                            (chart.previewLengthMs ?? 0) / 1000
                                        }
                                        min={0}
                                        max={MAX_PREVIEW_MS / 1000}
                                        step={1}
                                        width={76}
                                        onChange={(sec) =>
                                            view.onChangePreviewLength(
                                                sec * 1000,
                                            )
                                        }
                                    />
                                    <span className="unit">s</span>
                                </div>
                            </div>
                        )}
                    </div>
                </fieldset>
                <div className="inline-row">
                    <button
                        type="button"
                        className="btn-compact"
                        style={{ flex: 1 }}
                        disabled={previewTimeMs === undefined}
                        title="Move to the preview point"
                        onClick={view.onGoToPreview}
                    >
                        Go to
                    </button>
                    <button
                        type="button"
                        className="btn-compact"
                        style={{ flex: 1 }}
                        disabled={
                            previewTimeMs === undefined || !view.canPlayPreview
                        }
                        title="Play the song from the preview point"
                        onClick={view.onPlayPreview}
                    >
                        Play
                    </button>
                </div>
                {!isStepMania ? (
                    <button
                        type="button"
                        className="btn-compact"
                        disabled={!view.canEditPreview}
                        title="Apply the current preview point (or its removal) to the sibling difficulties that use the same audio file"
                        onClick={view.onApplyPreviewToSiblings}
                    >
                        Apply preview to all diffs
                    </button>
                ) : (
                    <div className="panel-hint">
                        Shared by every difficulty of this file.
                    </div>
                )}
            </section>
        );
    }

    function renderSetupExtras() {
        return (
            <>
                {editor.hasSession && (
                    <section className="panel-section">
                        <h3 className="section-title">Audio sync</h3>
                        <div
                            className="inline-row"
                            title={
                                audio.mapAudioOffsetOverridden
                                    ? `Custom offset for this map (library default: ${audio.libraryDefaultAudioOffset} ms)`
                                    : `Using library default (${audio.libraryDefaultAudioOffset} ms). Edit to set a custom offset for this map.`
                            }
                        >
                            <span id={`${labelId}-map-offset`}>
                                Map offset
                                {audio.mapAudioOffsetOverridden ? " *" : ""}
                            </span>
                            <div className="unit-input">
                                {audio.mapAudioOffsetOverridden && (
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        title={`Reset to library default (${audio.libraryDefaultAudioOffset} ms)`}
                                        onClick={audio.onResetMapAudioOffset}
                                    >
                                        Reset
                                    </button>
                                )}
                                <NumberField
                                    ariaLabelledBy={`${labelId}-map-offset`}
                                    unit="ms"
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

                        {audio.autoAudioOffsetMs !== null && (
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
                    </section>
                )}

                {editor.hasSession && renderSongPreview()}

                <section className="panel-section">
                    <h3 className="section-title">Assets</h3>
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
                                    onClick={view.onApplyBackgroundToSiblings}
                                >
                                    Apply BG to all diffs
                                </button>
                            )}
                        </div>
                    )}

                    {editor.hasSession && showVideo && (
                        <div className="field-row">
                            <div className="field-header">
                                <span>Video</span>
                                <span
                                    className="field-value"
                                    title={
                                        videoFile ||
                                        "No background video assigned"
                                    }
                                    style={{
                                        maxWidth: 150,
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap",
                                    }}
                                >
                                    {videoFile || "None"}
                                </span>
                            </div>
                            {videoFile && (
                                <fieldset
                                    className="plain-fieldset"
                                    disabled={!view.canEditVideo}
                                >
                                    <div className="inline-row">
                                        <span
                                            id={`${labelId}-video-offset`}
                                            title="Song time at which the video starts"
                                        >
                                            Offset
                                        </span>
                                        <div className="unit-input">
                                            <OffsetStepper
                                                ariaLabelledBy={`${labelId}-video-offset`}
                                                unit="ms"
                                                value={chart.videoOffsetMs ?? 0}
                                                min={MIN_VIDEO_OFFSET_MS}
                                                max={MAX_VIDEO_OFFSET_MS}
                                                coarseStep={10}
                                                fineStep={1}
                                                onChange={view.onChangeVideoOffset}
                                            />
                                            <span className="unit">ms</span>
                                            <button
                                                type="button"
                                                className="btn-compact"
                                                title="Start the video at the current playback time"
                                                onClick={() =>
                                                    view.onChangeVideoOffset(
                                                        playbackClock.getSnapshot(),
                                                    )
                                                }
                                            >
                                                Here
                                            </button>
                                        </div>
                                    </div>
                                </fieldset>
                            )}
                            {videoIsOsu ? (
                                <div className="inline-row">
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        style={{ flex: 1 }}
                                        disabled={!view.canEditVideo}
                                        title={
                                            view.canEditVideo
                                                ? "Choose a video file for this difficulty"
                                                : "Read-only map — copy to an editable library first"
                                        }
                                        onClick={view.onPickVideo}
                                    >
                                        Change…
                                    </button>
                                    <button
                                        type="button"
                                        className="btn-compact"
                                        disabled={
                                            !view.canEditVideo || !videoFile
                                        }
                                        title="Unlink the video from this difficulty (keeps the file on disk)"
                                        onClick={view.onRemoveVideo}
                                    >
                                        Remove
                                    </button>
                                </div>
                            ) : (
                                <div className="panel-hint">
                                    StepMania stores the video offset as a
                                    beat in #BGCHANGES: Hiro only edits it in
                                    .osu maps.
                                </div>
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
        );
    }

    function renderMinimapControls(mm: InspectorMinimapControl) {
        const { layout } = mm;
        const free = typeof layout.position === "number";
        const isDefault =
            layout.position === "left" &&
            layout.width === DEFAULT_MINIMAP_WIDTH &&
            !layout.hidden;
        return (
            <div className="field-row" key={mm.key}>
                <div className="field-header">
                    <span id={`${labelId}-minimap-${mm.key}`}>{mm.label}</span>
                    <span className="field-value">
                        {layout.hidden ? "Hidden" : `${layout.width} px`}
                    </span>
                </div>
                <label
                    className="check-row"
                    title="Show or hide this pane's minimap"
                >
                    <input
                        type="checkbox"
                        checked={!layout.hidden}
                        onChange={(e) =>
                            mm.onChange({ hidden: !e.target.checked })
                        }
                    />
                    <span>Show minimap</span>
                </label>
                {!layout.hidden && (
                    <>
                        <div className="inline-row">
                            <span id={`${labelId}-minimap-${mm.key}-position`}>
                                Position
                            </span>
                            <select
                                aria-labelledby={`${labelId}-minimap-${mm.key} ${labelId}-minimap-${mm.key}-position`}
                                title="Side of the playfield the minimap is attached to (Customize layout also allows a free spot)"
                                value={free ? "free" : String(layout.position)}
                                onChange={(e) => {
                                    const v = e.target.value;
                                    if (v === "left" || v === "right") {
                                        mm.onChange({ position: v });
                                    }
                                }}
                            >
                                <option value="left">Left of playfield</option>
                                <option value="right">
                                    Right of playfield
                                </option>
                                {free && (
                                    <option value="free" disabled>
                                        Free (set in Customize layout)
                                    </option>
                                )}
                            </select>
                        </div>
                        <input
                            type="range"
                            aria-label={`${mm.label} width`}
                            aria-valuetext={`${layout.width} px`}
                            title="Minimap width"
                            min={MIN_MINIMAP_WIDTH}
                            max={MAX_MINIMAP_WIDTH}
                            step={1}
                            value={layout.width}
                            onChange={(e) =>
                                mm.onChange({
                                    width: clampMinimapWidth(
                                        Number(e.target.value),
                                    ),
                                })
                            }
                        />
                    </>
                )}
                <button
                    type="button"
                    className="btn-compact"
                    disabled={isDefault}
                    title="Attach the minimap left of the playfield at the default width"
                    onClick={() =>
                        mm.onChange({
                            position: "left",
                            width: DEFAULT_MINIMAP_WIDTH,
                            hidden: false,
                        })
                    }
                >
                    Reset minimap
                </button>
            </div>
        );
    }

    function renderView() {
        const riceOnLnSupported = supportsRiceOnLn(editor.chartFormat);
        return (
            <>
                <section className="panel-section">
                    <h3 className="section-title">View</h3>
                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-zoom`}>Zoom</span>
                            <span className="field-value">
                                {view.settings.pxPerMs.toFixed(2)}
                            </span>
                        </div>
                        <input
                            type="range"
                            aria-labelledby={`${labelId}-zoom`}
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

                    <label
                        className="check-row"
                        title="Show BPM red lines, SV green lines, and SM/SSC gimmick markers on the playfield"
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

                    <label
                        className={`check-row${riceOnLnSupported ? "" : " is-disabled"}`}
                        title={
                            riceOnLnSupported
                                ? "Rices can go on the body of an LN, and an LN can cross rices (never on its head or tail)"
                                : "Only for .osu and .qua: StepMania drops an LN that has a rice on it"
                        }
                    >
                        <input
                            type="checkbox"
                            disabled={!riceOnLnSupported}
                            checked={riceOnLnSupported && view.settings.riceOnLn}
                            onChange={(e) =>
                                view.onChangeSetting("riceOnLn", e.target.checked)
                            }
                        />
                        <span>Allow rice on LN bodies</span>
                    </label>

                    <label
                        className="check-row"
                        title="The preview of the note to place follows the mouse; the note still lands on the closest snap line"
                    >
                        <input
                            type="checkbox"
                            checked={view.settings.freeGhost}
                            onChange={(e) =>
                                view.onChangeSetting(
                                    "freeGhost",
                                    e.target.checked,
                                )
                            }
                        />
                        <span>Free placement ghost</span>
                    </label>

                    <label
                        className="check-row"
                        title="At rates other than 1.00x, the mapping field, reference and playtest scroll as fast on screen as at 1.00x, and the playtest judges with the 1.00x windows in real time (as when playing a rate in game)"
                    >
                        <input
                            type="checkbox"
                            checked={view.settings.rateIndependentScroll}
                            onChange={(e) =>
                                view.onChangeSetting(
                                    "rateIndependentScroll",
                                    e.target.checked,
                                )
                            }
                        />
                        <span>Keep scroll speed at any rate</span>
                    </label>

                    <div className="field-row">
                        <div className="field-header">
                            <span id={`${labelId}-field-position`}>
                                Playfield position
                                {view.fieldAnchorSplit ? " (split view)" : ""}
                            </span>
                            <span className="field-value">
                                {Math.round(view.fieldAnchor * 100)}%
                            </span>
                        </div>
                        <div className="inline-row">
                            <input
                                type="range"
                                aria-labelledby={`${labelId}-field-position`}
                                aria-valuetext={`${Math.round(view.fieldAnchor * 100)}%`}
                                style={{ flex: 1 }}
                                title={
                                    view.fieldAnchorSplit
                                        ? "Move the editor playfield while the reference / playtest pane is open"
                                        : "Move the editor playfield left or right"
                                }
                                min={0}
                                max={1}
                                step={0.01}
                                value={view.fieldAnchor}
                                onChange={(e) =>
                                    view.onChangeFieldAnchor(
                                        snapFieldAnchor(
                                            Number(e.target.value),
                                            0.015,
                                        ),
                                    )
                                }
                            />
                            <button
                                type="button"
                                className="btn-compact"
                                disabled={
                                    view.fieldAnchor === DEFAULT_FIELD_ANCHOR
                                }
                                title="Center the playfield"
                                onClick={() =>
                                    view.onChangeFieldAnchor(
                                        DEFAULT_FIELD_ANCHOR,
                                    )
                                }
                            >
                                Center
                            </button>
                        </div>
                    </div>

                    {view.minimaps.map((mm) => renderMinimapControls(mm))}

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
                    <button
                        className="full-btn"
                        title="Full screen with the background, the auto-played playfield and the map info, to record the map (Esc to leave)"
                        onClick={(e) => {
                            e.currentTarget.blur();
                            view.onEnterShowcase();
                        }}
                    >
                        Showcase mode (record)
                    </button>
                </section>

                <MemoWaveformSection
                    settings={view.settings}
                    filter={audio.waveformFilter}
                    auditionFilter={audio.auditionFilter}
                    spectrogramLoading={audio.spectrogramLoading}
                    onChangeSetting={view.onChangeSetting}
                    onChangeFilter={audio.onChangeWaveformFilter}
                    onToggleAudition={audio.onToggleAuditionFilter}
                />
            </>
        );
    }

    function renderBlock(id: DockBlockId) {
        switch (id) {
            case "compose":
                return renderPatterns("transform");
            case "hitsounds":
                return renderPatterns("hitsounds");
            case "timing":
                return renderTiming();
            case "structure":
                return renderMap("structure");
            case "history":
                return history;
            case "setup":
                return (
                    <>
                        {renderMap("meta")}
                        {renderSetupExtras()}
                    </>
                );
            case "checks":
                return renderMap("checks");
            case "view":
                return renderView();
            case "collab":
                return collab;
            case "plugins":
                // The plugins catalog is hosted by PluginsPanel
                return null;
        }
    }

    const errorCount = map.issues.filter((i) => i.severity === "error").length;

    return (
        <>
            {windows.open.map((win) => {
                const def = dockBlockDef(win.id);
                const BlockIcon = DOCK_ICONS[win.id];
                return (
                    <FloatingWindow
                        key={win.id}
                        title={
                            <>
                                <BlockIcon className="dock-win-icon" size={14} />
                                <strong className="plugin-float-name">
                                    {def.name}
                                </strong>
                                {win.id === "checks" &&
                                    map.issues.length > 0 && (
                                        <span
                                            className={`pill ${errorCount > 0 ? "danger-pill" : "warn-pill"}`}
                                        >
                                            {map.issues.length}
                                        </span>
                                    )}
                            </>
                        }
                        ariaLabel={def.name}
                        x={win.x}
                        y={win.y}
                        z={win.z}
                        collapsed={win.collapsed}
                        className="dock-float-win"
                        bodyClassName="dock-float-body"
                        closeTitle={`Close ${def.name}`}
                        dockDrop={{
                            enabled: windows.customizing,
                            preview: windows.previewDock,
                            onDrop: (target) => windows.onDock(win.id, target),
                        }}
                        onFocus={() => windows.onFocus(win.id)}
                        onMove={(x, y) => windows.onMove(win.id, x, y)}
                        onToggleCollapse={() =>
                            windows.onToggleCollapse(win.id)
                        }
                        onClose={() => windows.onClose(win.id)}
                    >
                        {renderBlock(win.id)}
                    </FloatingWindow>
                );
            })}
            {DOCK_SIDES.flatMap((side) =>
                DOCK_SLOTS.map((slot) => {
                    const id = docked.active[side][slot];
                    const host = docked.hosts[side][slot];
                    if (!id || !host) return null;
                    return createPortal(
                        renderBlock(id),
                        host,
                        `${side}-${slot}-${id}`,
                    );
                }),
            )}
        </>
    );
}
