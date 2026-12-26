import { useEffect, useMemo, useRef, useState } from "react";
import { breakConflictIndices } from "../core/breakEdit";
import { notesInBox } from "../core/edit";
import { detectChartFormat } from "../core/formats/chartFormat";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import { mapEntryKey, type LibraryMapEntry } from "../core/library";
import type { Player } from "../platform/player";
import { isHoldNote, type Note, type NoteType } from "../core/model";
import {
    DEFAULT_SKIN_RENDER_CONTEXT,
    skinNoteHeadHeight,
    type SkinRenderContext,
} from "../render/skinDraw";
import {
    clampRefOffset,
    clampRefOpacity,
    filterReferenceCandidates,
    MAX_REF_OFFSET_MS,
    MAX_REF_OPACITY,
    MIN_REF_OFFSET_MS,
    MIN_REF_OPACITY,
    type LoadedReferenceMap,
    type ReferenceSiblingInfo,
    type ReferenceSyncState,
} from "../core/reference";
import { buildChartSvTrack } from "../core/smTiming";
import {
    buildSmScrollTrack,
    buildSmWarpTrack,
    createSmScrollFrame,
    smAxisToY,
    smBeatToY,
    smNotesInBox,
    smTimeToY,
    smTrackNoteAxis,
    smYToBeat,
    smYToTime,
} from "../core/smScroll";
import { svTimeToY, svYToTime } from "../core/svEdit";
import {
    computeFieldLayout,
    fieldLeft,
    timeToY,
    xToLane,
    yToTime,
} from "../core/view";
import {
    drawField,
    type SelectionAnchor,
    type SelectionBox,
} from "../render/field";
import { FieldAnchorHandle } from "./FieldAnchorHandle";
import { MinimapHandle } from "./MinimapHandle";
import type { MinimapLayout } from "../core/minimap";
import type { SnapColorConfig } from "../core/snapColors";
import { Minimap } from "./Minimap";
import { Modal } from "./Modal";
import { ArrowLeftIcon, ChevronDownIcon } from "./commonIcons";
import { NumberField } from "./NumberField";

function formatShortTime(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const minutes = Math.floor(safe / 60000);
    const seconds = Math.floor((safe % 60000) / 1000);
    const millis = safe % 1000;
    return (
        String(minutes).padStart(2, "0") +
        ":" +
        String(seconds).padStart(2, "0") +
        "." +
        String(millis).padStart(3, "0")
    );
}

export interface ReferenceLoadTarget {
    mapPath: string;
    chartIndex?: number;
    keyCount?: number;
    diffName?: string;
    rawText?: string;
}

export interface ExternalRefFileChoices {
    fileName: string;
    charts: ReferenceSiblingInfo[];
    rawText: string;
}

export interface ReferencePickerModalProps {
    activeTitle: string;
    activeEntryKey: string | null;
    currentRefEntryKey: string | null;
    loading: boolean;
    libraryMaps: readonly LibraryMapEntry[];
    externalFile: ExternalRefFileChoices | null;
    onClearExternalFile: () => void;
    onLoadSiblings: () => Promise<ReferenceSiblingInfo[]>;
    onSelectTarget: (target: ReferenceLoadTarget) => void;
    onBrowseFile: () => void;
    onClose: () => void;
}

export function ReferencePickerModal({
    activeTitle,
    activeEntryKey,
    currentRefEntryKey,
    loading,
    libraryMaps,
    externalFile,
    onClearExternalFile,
    onLoadSiblings,
    onSelectTarget,
    onBrowseFile,
    onClose,
}: ReferencePickerModalProps) {
    const [siblings, setSiblings] = useState<ReferenceSiblingInfo[]>([]);
    const [loadingSiblings, setLoadingSiblings] = useState(true);
    const [mode, setMode] = useState<"set" | "library">("set");
    const [query, setQuery] = useState("");

    const loadSiblingsRef = useRef(onLoadSiblings);
    loadSiblingsRef.current = onLoadSiblings;

    useEffect(() => {
        let cancelled = false;
        setLoadingSiblings(true);
        void loadSiblingsRef
            .current()
            .then((list) => {
                if (!cancelled) setSiblings(list);
            })
            .catch(() => {
                if (!cancelled) setSiblings([]);
            })
            .finally(() => {
                if (!cancelled) setLoadingSiblings(false);
            });
        return () => {
            cancelled = true;
        };
    }, [activeEntryKey]);

    const candidates = useMemo(
        () =>
            mode === "library" && externalFile === null
                ? filterReferenceCandidates(
                      libraryMaps,
                      query,
                      activeEntryKey ?? undefined,
                      50,
                  )
                : [],
        [mode, externalFile, libraryMaps, query, activeEntryKey],
    );

    return (
        <Modal
            className="modal-card ref-picker-modal"
            ariaLabel="Select reference chart"
            busy={loading}
            onClose={onClose}
        >
            <div className="section-header-row">
                <h3 className="batch-modal-title">
                    {externalFile
                        ? `Select Difficulty — ${externalFile.fileName}`
                        : mode === "set"
                          ? "Select Reference Difficulty"
                          : "Search Library for Reference"}
                </h3>
                {externalFile ? (
                    <button
                        className="btn-compact btn-with-icon"
                        disabled={loading}
                        onClick={onClearExternalFile}
                    >
                        <ArrowLeftIcon size={12} />
                        Back
                    </button>
                ) : (
                    mode === "library" && (
                        <button
                            className="btn-compact btn-with-icon"
                            onClick={() => setMode("set")}
                        >
                            <ArrowLeftIcon size={12} />
                            Same folder
                        </button>
                    )
                )}
            </div>

            {externalFile ? (
                <>
                    <p className="batch-modal-sub">
                        This file contains {externalFile.charts.length}{" "}
                        playable difficulties. Pick one to open in read-only
                        reference mode.
                    </p>
                    <div className="ref-picker-list modal-list">
                        {externalFile.charts.map((item) => (
                            <button
                                key={item.entryKey}
                                className={`ref-picker-item${
                                    currentRefEntryKey === item.entryKey
                                        ? " active"
                                        : ""
                                }`}
                                disabled={loading}
                                onClick={() =>
                                    onSelectTarget({
                                        mapPath: item.mapPath,
                                        chartIndex: item.chartIndex,
                                        keyCount: item.keyCount,
                                        diffName: item.diffName,
                                        rawText: externalFile.rawText,
                                    })
                                }
                            >
                                <div className="ref-picker-item-info">
                                    <span className="ref-picker-item-title">
                                        [{item.diffName}]
                                    </span>
                                    {(item.title || item.mapper) && (
                                        <span className="ref-picker-item-sub">
                                            {[item.title, item.mapper]
                                                .filter(Boolean)
                                                .join(" · ")}
                                        </span>
                                    )}
                                </div>
                                <span className="inline-row">
                                    <span className="pill">
                                        .{item.format}
                                    </span>
                                    <span className="pill">
                                        {item.keyCount}K
                                    </span>
                                </span>
                            </button>
                        ))}
                    </div>
                </>
            ) : mode === "set" ? (
                <>
                    <p className="batch-modal-sub">
                        {activeTitle
                            ? `Other difficulties in "${activeTitle}" (opened read-only).`
                            : "Pick another difficulty from this song folder (read-only)."}
                    </p>

                    {loadingSiblings ? (
                        <div className="panel-hint">
                            Scanning song folder…
                        </div>
                    ) : siblings.length === 0 ? (
                        <div className="panel-hint">
                            No other playable difficulties found in this
                            folder. Pick another chart from your libraries
                            or browse for a chart file below.
                        </div>
                    ) : (
                        <div className="ref-picker-list modal-list">
                            {siblings.map((sib) => (
                                <button
                                    key={sib.entryKey}
                                    className={`ref-picker-item${
                                        currentRefEntryKey === sib.entryKey
                                            ? " active"
                                            : ""
                                    }`}
                                    disabled={loading}
                                    onClick={() =>
                                        onSelectTarget({
                                            mapPath: sib.mapPath,
                                            chartIndex: sib.chartIndex,
                                            keyCount: sib.keyCount,
                                            diffName: sib.diffName,
                                        })
                                    }
                                >
                                    <span className="ref-picker-item-title">
                                        [{sib.diffName}]
                                    </span>
                                    <span className="inline-row">
                                        <span className="pill">
                                            .{sib.format}
                                        </span>
                                        <span className="pill">
                                            {sib.keyCount}K
                                        </span>
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}
                </>
            ) : (
                <>
                    <input
                        type="text"
                        aria-label="Search charts"
                        placeholder="Search title, artist, mapper, pack, .qua/.sm, or 4K / 7K…"
                        value={query}
                        autoFocus
                        onChange={(e) => setQuery(e.target.value)}
                    />
                    <div className="ref-picker-list modal-list">
                        {candidates.length === 0 ? (
                            <div className="panel-hint">
                                No matching charts in your libraries.
                            </div>
                        ) : (
                            candidates.map((entry) => {
                                const entryKey = mapEntryKey(entry);
                                const fmt = detectChartFormat(
                                    entry.mapPath,
                                );
                                return (
                                    <button
                                        key={entryKey}
                                        className={`ref-picker-item${
                                            currentRefEntryKey === entryKey
                                                ? " active"
                                                : ""
                                        }`}
                                        disabled={loading}
                                        onClick={() =>
                                            onSelectTarget({
                                                mapPath: entry.mapPath,
                                                chartIndex:
                                                    entry.chartIndex,
                                                keyCount: entry.keyCount,
                                                diffName: entry.diffName,
                                            })
                                        }
                                    >
                                        <div className="ref-picker-item-info">
                                            <span className="ref-picker-item-title">
                                                {entry.title}{" "}
                                                <span className="map-diff">
                                                    [{entry.diffName}]
                                                </span>
                                            </span>
                                            <span className="ref-picker-item-sub">
                                                {[
                                                    entry.artist,
                                                    entry.mapper,
                                                    entry.packName,
                                                ]
                                                    .filter(Boolean)
                                                    .join(" · ")}
                                            </span>
                                        </div>
                                        <span className="inline-row">
                                            <span className="pill">
                                                .{fmt}
                                            </span>
                                            <span className="pill">
                                                {entry.keyCount}K
                                            </span>
                                        </span>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </>
            )}

            <div className="ref-modal-footer">
                <div className="ref-modal-alt-actions">
                    {!externalFile &&
                        mode === "set" &&
                        libraryMaps.length > 0 && (
                            <button
                                disabled={loading}
                                onClick={() => setMode("library")}
                            >
                                Search libraries…
                            </button>
                        )}
                    <button disabled={loading} onClick={onBrowseFile}>
                        Browse chart file…
                    </button>
                </div>
                <button disabled={loading} onClick={onClose}>
                    Cancel
                </button>
            </div>
        </Modal>
    );
}

export interface ReferenceBarProps {
    refMap: LoadedReferenceMap | null;
    sync: ReferenceSyncState;
    effectiveTimeMs: number;
    autoOffsetMs: number;
    selectedCount: number;
    svOn: boolean;
    opacity: number;
    loading: boolean;
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    onOpenPicker: () => void;
    onToggleSync: () => void;
    onChangeOffset: (offsetMs: number) => void;
    onAlignRedLine: () => void;
    onToggleSv: (enabled: boolean) => void;
    onChangeOpacity: (opacity: number) => void;
    onCopySelected: () => void;
    onClose: () => void;
}

export function ReferenceBar({
    refMap,
    sync,
    effectiveTimeMs,
    autoOffsetMs,
    selectedCount,
    svOn,
    opacity,
    loading,
    shortcuts,
    onOpenPicker,
    onToggleSync,
    onChangeOffset,
    onAlignRedLine,
    onToggleSv,
    onChangeOpacity,
    onCopySelected,
    onClose,
}: ReferenceBarProps) {
    const [copiedFlash, setCopiedFlash] = useState(false);

    const syncKey = formatShortcut(shortcuts.toggleReferenceSync);
    const copyKey = formatShortcut(shortcuts.copy);
    const refKey = formatShortcut(shortcuts.toggleReference);

    function triggerCopy() {
        onCopySelected();
        setCopiedFlash(true);
        window.setTimeout(() => setCopiedFlash(false), 900);
    }

    return (
        <div
            className="stage-mode-bar"
            role="toolbar"
            aria-label="Reference map controls"
        >
            <div className="side-pane-left">
                <span className="pill ref-pill">REF</span>

                <button
                    className="btn-compact ref-picker-btn"
                    title={
                        refMap
                            ? `Change reference chart — ${refMap.chart.metadata.artist} - ${refMap.chart.metadata.title} [${refMap.chart.metadata.diffName}]`
                            : "Select a reference chart"
                    }
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onOpenPicker();
                    }}
                >
                    <span className="ref-picker-label">
                        {loading
                            ? "Loading…"
                            : refMap
                              ? `${refMap.chart.metadata.title} [${refMap.chart.metadata.diffName}]`
                              : "Select reference chart…"}
                    </span>
                    <ChevronDownIcon size={12} className="snap-caret" />
                </button>

                {refMap && (
                    <>
                        <span className="pill">{refMap.chart.keyCount}K</span>
                        <span className="pill">.{refMap.format}</span>
                    </>
                )}

                {selectedCount > 0 && (
                    <button
                        className="btn-compact active-seg"
                        title={
                            copyKey
                                ? `Copy selected reference notes (${copyKey})`
                                : "Copy selected reference notes"
                        }
                        onClick={(e) => {
                            e.currentTarget.blur();
                            triggerCopy();
                        }}
                    >
                        {copiedFlash ? "Copied!" : `Copy (${selectedCount})`}
                    </button>
                )}
            </div>

            <div className="side-pane-controls">
                {refMap && !sync.synced && (
                    <span
                        className="side-pane-meta ref-time-readout"
                        title="Independent reference timestamp"
                    >
                        {formatShortTime(effectiveTimeMs)}
                    </span>
                )}

                <button
                    className={`btn-compact${
                        sync.synced ? " active-seg" : " ref-unsynced-btn"
                    }`}
                    disabled={!refMap}
                    title={
                        sync.synced
                            ? `Desync reference scrolling${syncKey ? ` (${syncKey})` : ""}`
                            : `Re-sync reference to mapping field${syncKey ? ` (${syncKey})` : ""}`
                    }
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleSync();
                    }}
                >
                    {sync.synced ? "Synced" : "Unsynced"}
                </button>

                <div
                    className="unit-input"
                    title="Reference time offset relative to active chart (ms)"
                >
                    <span className="side-pane-meta">Off</span>
                    <NumberField
                        ariaLabel="Reference offset"
                        unit="ms"
                        value={sync.offsetMs}
                        min={MIN_REF_OFFSET_MS}
                        max={MAX_REF_OFFSET_MS}
                        step={5}
                        width={62}
                        onChange={(v) => onChangeOffset(clampRefOffset(v))}
                    />
                    <span className="unit">ms</span>
                </div>

                {autoOffsetMs !== 0 && (
                    <span
                        className="side-pane-meta"
                        title="Automatic MP3 compensation between the active chart and the reference (added to Off). Read-only."
                    >
                        Auto {autoOffsetMs > 0 ? "+" : ""}
                        {autoOffsetMs} ms
                    </span>
                )}

                <button
                    className="btn-compact"
                    disabled={!refMap}
                    title="Align first red line with active chart"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onAlignRedLine();
                    }}
                >
                    Align
                </button>

                {sync.offsetMs !== 0 && (
                    <button
                        className="btn-compact"
                        title="Reset reference offset to 0 ms"
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onChangeOffset(0);
                        }}
                    >
                        0
                    </button>
                )}

                <button
                    className={`btn-compact${svOn ? " active-seg" : ""}`}
                    disabled={!refMap}
                    title="Toggle reference chart SV & gimmicks"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleSv(!svOn);
                    }}
                >
                    SV {svOn ? "ON" : "OFF"}
                </button>

                <label
                    className="ref-opacity-wrap"
                    title={`Reference opacity (${Math.round(opacity * 100)}%)`}
                >
                    <span className="side-pane-meta">
                        {Math.round(opacity * 100)}%
                    </span>
                    <input
                        type="range"
                        aria-label="Reference opacity"
                        aria-valuetext={`${Math.round(opacity * 100)}%`}
                        min={MIN_REF_OPACITY}
                        max={MAX_REF_OPACITY}
                        step={0.05}
                        value={opacity}
                        onChange={(e) =>
                            onChangeOpacity(
                                clampRefOpacity(Number(e.target.value)),
                            )
                        }
                    />
                </label>

                <button
                    className="btn-compact danger-text"
                    title={
                        refKey
                            ? `Close reference panel (${refKey})`
                            : "Close reference panel"
                    }
                    onClick={onClose}
                >
                    Close
                </button>
            </div>
        </div>
    );
}

interface ReferencePaneProps {
    refMap: LoadedReferenceMap | null;
    currentTime: number;
    pxPerMs: number;
    snapDivisor: number;
    upscroll: boolean;
    invertScroll: boolean;
    synced: boolean;
    svOn: boolean;
    opacity: number;
    selectedIds: ReadonlySet<number>;
    seekVersion: number;
    skin?: SkinRenderContext;
    preferredLaneWidth?: number;
    // Field center as a fraction of the pane width (0.5 = centered)
    fieldAnchor?: number;
    // Layout customize mode: shows the playfield position handle
    customizing?: boolean;
    onFieldAnchorChange?: (anchor: number) => void;
    // Minimap position, width and visibility of this pane
    minimapLayout?: MinimapLayout;
    onMinimapLayoutChange?: (patch: Partial<MinimapLayout>) => void;
    fieldOpacity?: number;
    snapColors?: SnapColorConfig;
    coarseSnapOpacity?: number;
    player?: Player;
    playing?: boolean;
    offsetMs?: number;
    // Ctrl+A two-click range select, shared with the editor field
    rangeSelectArmed?: boolean;
    rangeSelectAnchor?: SelectionAnchor | null;
    onRangeSelectPoint?: (point: {
        lane: number;
        time: number;
        halfMs: number;
        // The same in StepMania beats, when the field scrolls by them
        beat?: number;
        halfBeats?: number;
    }) => void;
    // Marks the reference as the active pane for keyboard selection
    onPaneMouseDown?: () => void;
    onSelect: (ids: ReadonlySet<number>) => void;
    onSeek: (ms: number) => void;
    onEditorScroll: (direction: 1 | -1) => void;
    onStepIndependent: (direction: 1 | -1) => void;
    onZoom: (direction: 1 | -1) => void;
    onOpenPicker: () => void;
}

interface RefDragState {
    startX: number;
    startY: number;
    startTime: number;
    // Set when the field scrolls by beats
    startBeat?: number;
    clickedNote: Note | undefined;
    additive: boolean;
    moved: boolean;
}

export function ReferencePane({
    refMap,
    currentTime,
    pxPerMs,
    snapDivisor,
    upscroll,
    invertScroll,
    synced,
    svOn,
    opacity,
    selectedIds,
    seekVersion,
    skin,
    preferredLaneWidth,
    fieldAnchor,
    customizing = false,
    onFieldAnchorChange,
    minimapLayout,
    onMinimapLayoutChange,
    fieldOpacity,
    snapColors,
    coarseSnapOpacity,
    player,
    playing = false,
    offsetMs = 0,
    rangeSelectArmed = false,
    rangeSelectAnchor = null,
    onRangeSelectPoint,
    onPaneMouseDown,
    onSelect,
    onSeek,
    onEditorScroll,
    onStepIndependent,
    onZoom,
    onOpenPicker,
}: ReferencePaneProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [size, setSize] = useState({ width: 420, height: 500 });
    const [selectionBox, setSelectionBox] = useState<SelectionBox | undefined>(
        undefined,
    );
    const [dragging, setDragging] = useState(false);
    const dragRef = useRef<RefDragState | null>(null);
    const livePointerRef = useRef<{ x: number; y: number } | null>(null);
    // Live mouse spot while a reference range-select anchor is set
    const [anchorPointer, setAnchorPointer] = useState<SelectionAnchor | null>(
        null,
    );
    const pointerSpot = rangeSelectAnchor ? anchorPointer : null;

    const chart = refMap?.chart ?? null;
    const livePlaying = Boolean(playing && synced && player);

    const currentTimeRef = useRef(currentTime);
    currentTimeRef.current = currentTime;
    const offsetMsRef = useRef(offsetMs);
    offsetMsRef.current = offsetMs;
    const livePlayingRef = useRef(livePlaying);
    livePlayingRef.current = livePlaying;

    // Computed once per chart so drawField does not scan the notes for every
    // visible break on each frame
    const breakConflicts = useMemo(
        () => (chart ? breakConflictIndices(chart) : undefined),
        [chart?.breaks, chart?.notes],
    );

    const svTrack = useMemo(
        () =>
            chart && svOn && refMap && !chart.smTiming
                ? buildChartSvTrack(chart, refMap.maxTimeMs)
                : undefined,
        [chart, svOn, refMap],
    );
    const smScroll = useMemo(
        () =>
            // With SV off only the warps show as in the game
            chart?.smTiming && refMap
                ? svOn
                    ? buildSmScrollTrack(chart.smTiming, refMap.maxTimeMs)
                    : buildSmWarpTrack(chart.smTiming, refMap.maxTimeMs)
                : undefined,
        [chart, svOn, refMap],
    );

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const update = () => {
            const width = Math.floor(el.clientWidth);
            const height = Math.floor(el.clientHeight);
            if (width > 0 && height > 0) {
                setSize((prev) =>
                    prev.width === width && prev.height === height
                        ? prev
                        : { width, height },
                );
            }
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    const layout = useMemo(
        () =>
            computeFieldLayout(
                size.width,
                size.height,
                chart?.keyCount ?? 4,
                upscroll,
                preferredLaneWidth,
            ),
        [
            size.width,
            size.height,
            chart?.keyCount,
            upscroll,
            preferredLaneWidth,
        ],
    );

    const halfMs = layout.noteHeight / 2 / pxPerMs;

    function getActiveTimeMs(): number {
        if (livePlayingRef.current && player) {
            return Math.max(0, player.visualTimeMs() + offsetMsRef.current);
        }
        return currentTimeRef.current;
    }

    function mapTimeToYAt(t: number, nowMs: number): number {
        if (smScroll) {
            const frame = createSmScrollFrame(smScroll, nowMs);
            return smTimeToY(frame, t, pxPerMs, layout.hitY, upscroll);
        }
        return svTrack
            ? svTimeToY(svTrack, t, nowMs, pxPerMs, layout.hitY, upscroll)
            : timeToY(t, nowMs, pxPerMs, layout.hitY, upscroll);
    }

    function mapYToBeatAt(y: number, nowMs: number): number | undefined {
        if (!smScroll) return undefined;
        const frame = createSmScrollFrame(smScroll, nowMs);
        return smYToBeat(frame, y, pxPerMs, layout.hitY, upscroll);
    }

    function mapYToTimeAt(y: number, nowMs: number): number {
        if (smScroll) {
            const frame = createSmScrollFrame(smScroll, nowMs);
            return smYToTime(frame, y, pxPerMs, layout.hitY, upscroll);
        }
        return svTrack
            ? svYToTime(svTrack, y, nowMs, pxPerMs, layout.hitY, upscroll)
            : yToTime(y, nowMs, pxPerMs, layout.hitY, upscroll);
    }

    function visualHeadHeight(lane: number, noteType: NoteType): number {
        const skinCtx = skin ?? DEFAULT_SKIN_RENDER_CONTEXT;
        return skinNoteHeadHeight(
            skinCtx,
            chart?.keyCount ?? 4,
            lane,
            layout.laneWidth,
            layout.noteHeight,
            noteType,
        );
    }

    function hitTestNote(
        lane: number,
        mouseY: number,
        nowMs: number,
    ): Note | undefined {
        if (!chart || lane < 0 || lane >= chart.keyCount) return undefined;
        const clickPadPx = 3;
        let best: Note | undefined;
        let bestScore = Infinity;

        // The notes of a warp share one time, but not their beats
        const frame = smScroll ? createSmScrollFrame(smScroll, nowMs) : null;
        const yOf = (n: Note, end: boolean): number => {
            if (!frame) {
                return mapTimeToYAt(
                    end && isHoldNote(n) ? n.release : n.time,
                    nowMs,
                );
            }
            const axis = smTrackNoteAxis(frame.track, n);
            return smAxisToY(
                frame,
                end ? axis.tail : axis.head,
                pxPerMs,
                layout.hitY,
                upscroll,
            );
        };

        for (const n of chart.notes) {
            if (n.lane !== lane) continue;
            const yHead = yOf(n, false);
            if (!Number.isFinite(yHead)) continue;

            const headH = visualHeadHeight(lane, n.type);
            const headTop = upscroll ? yHead : yHead - headH;
            const headBot = headTop + headH;

            let minY = headTop;
            let maxY = headBot;
            if (isHoldNote(n)) {
                const yTail = yOf(n, true);
                if (Number.isFinite(yTail)) {
                    minY = Math.min(minY, yTail);
                    maxY = Math.max(maxY, yTail);
                }
            }

            const outDist =
                mouseY < minY
                    ? minY - mouseY
                    : mouseY > maxY
                      ? mouseY - maxY
                      : 0;
            if (outDist > clickPadPx) continue;

            const headCenter = (headTop + headBot) / 2;
            const score =
                outDist > 0 ? 1000 + outDist : Math.abs(mouseY - headCenter);
            if (score < bestScore) {
                best = n;
                bestScore = score;
            }
        }
        return best;
    }

    const renderStateRef = useRef({
        chart,
        fieldAnchor,
        pxPerMs,
        layout,
        upscroll,
        snapDivisor,
        selectedIds,
        selectionBox,
        fieldOpacity,
        snapColors,
        coarseSnapOpacity,
        svTrack,
        smScroll,
        breakConflicts,
        skin,
        size,
        halfMs,
        onSelect,
        rangeSelectAnchor,
        pointerSpot,
    });
    renderStateRef.current = {
        chart,
        fieldAnchor,
        pxPerMs,
        layout,
        upscroll,
        snapDivisor,
        selectedIds,
        selectionBox,
        fieldOpacity,
        snapColors,
        coarseSnapOpacity,
        svTrack,
        smScroll,
        breakConflicts,
        skin,
        size,
        halfMs,
        onSelect,
        rangeSelectAnchor,
        pointerSpot,
    };

    function drawFrameAt(nowMs: number) {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        const st = renderStateRef.current;
        if (!canvas || !ctx || !st.chart) return;

        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(st.size.width * dpr);
        const pixelH = Math.round(st.size.height * dpr);
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // Keep drag selection box visually anchored to startTime while scrolling
        let activeBox = st.selectionBox;
        const drag = dragRef.current;
        const ptr = livePointerRef.current;
        if (drag && drag.moved && ptr) {
            const smFrame = st.smScroll
                ? createSmScrollFrame(st.smScroll, nowMs)
                : null;
            const startYNow = smFrame
                ? smBeatToY(
                      smFrame,
                      drag.startBeat ??
                          smFrame.track.clock.msToBeat(drag.startTime),
                      st.pxPerMs,
                      st.layout.hitY,
                      st.upscroll,
                  )
                : st.svTrack
                  ? svTimeToY(
                        st.svTrack,
                        drag.startTime,
                        nowMs,
                        st.pxPerMs,
                        st.layout.hitY,
                        st.upscroll,
                    )
                  : timeToY(
                        drag.startTime,
                        nowMs,
                        st.pxPerMs,
                        st.layout.hitY,
                        st.upscroll,
                    );
            activeBox = {
                x1: drag.startX,
                y1: startYNow,
                x2: ptr.x,
                y2: ptr.y,
            };
        }

        drawField(
            ctx,
            st.chart,
            {
                currentTime: nowMs,
                pxPerMs: st.pxPerMs,
                laneWidth: st.layout.laneWidth,
                hitY: st.layout.hitY,
                noteHeight: st.layout.noteHeight,
                fieldAnchor: st.fieldAnchor,
                upscroll: st.upscroll,
                snapDivisor: st.snapDivisor,
                selectedIds: st.selectedIds,
                selectionBox: activeBox,
                fieldOpacity: st.fieldOpacity,
                snapColors: st.snapColors,
                coarseSnapOpacity: st.coarseSnapOpacity,
                svTrack: st.svTrack,
                smScroll: st.smScroll,
                breakConflicts: st.breakConflicts,
                transparentBackdrop: true,
                skin: st.skin,
                selectionAnchor: st.rangeSelectAnchor ?? undefined,
                pointerSpot: st.pointerSpot ?? undefined,
            },
            st.size.width,
            st.size.height,
        );
    }

    // Draw on view state changes while paused or unsynced
    useEffect(() => {
        if (livePlaying) return;
        drawFrameAt(currentTime);
    }, [
        livePlaying,
        currentTime,
        pxPerMs,
        skin,
        upscroll,
        snapDivisor,
        selectedIds,
        chart,
        layout,
        fieldAnchor,
        selectionBox,
        svTrack,
        smScroll,
        size.width,
        size.height,
        fieldOpacity,
        snapColors,
        coarseSnapOpacity,
        rangeSelectAnchor,
        pointerSpot,
    ]);

    // Dedicated full-Hz rAF loop while playing & synced (zero React re-renders)
    useEffect(() => {
        if (!livePlaying || !player || !chart) return;
        let rafId = 0;
        const tick = () => {
            const nowMs = Math.max(0, player.visualTimeMs() + offsetMsRef.current);
            drawFrameAt(nowMs);
            rafId = window.requestAnimationFrame(tick);
        };
        rafId = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(rafId);
    }, [livePlaying, player, chart]);

    // Wheel scrolls the editor when synced, or steps the reference independently when unsynced
    const wheelCallbacksRef = useRef({
        synced,
        onEditorScroll,
        onStepIndependent,
        onZoom,
    });
    wheelCallbacksRef.current = {
        synced,
        onEditorScroll,
        onStepIndependent,
        onZoom,
    };

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        let accumulated = 0;

        function onWheel(e: WheelEvent) {
            if (e.altKey || e.shiftKey) return;
            e.preventDefault();
            const cb = wheelCallbacksRef.current;
            if (e.ctrlKey || e.metaKey) {
                if (e.deltaY !== 0) cb.onZoom(e.deltaY < 0 ? 1 : -1);
                return;
            }
            accumulated += e.deltaY;
            while (Math.abs(accumulated) >= 100) {
                const dir: 1 | -1 = accumulated < 0 ? 1 : -1;
                if (cb.synced) cb.onEditorScroll(dir);
                else cb.onStepIndependent(dir);
                accumulated -= Math.sign(accumulated) * 100;
            }
        }

        canvas.addEventListener("wheel", onWheel, { passive: false });
        return () => canvas.removeEventListener("wheel", onWheel);
    }, [chart]);

    function updateBoxSelection(
        drag: RefDragState,
        x: number,
        y: number,
        nowMs: number,
    ) {
        if (!chart) return;
        const x0 = fieldLeft(
            size.width,
            chart.keyCount,
            layout.laneWidth,
            fieldAnchor,
        );
        const minX = Math.min(drag.startX, x);
        const maxX = Math.max(drag.startX, x);
        const laneA = Math.floor((minX - x0) / layout.laneWidth);
        const laneB = Math.floor((maxX - x0) / layout.laneWidth);
        if (laneB < 0 || laneA >= chart.keyCount) {
            onSelect(new Set());
            return;
        }
        const minLane = Math.max(0, laneA);
        const maxLane = Math.min(chart.keyCount - 1, laneB);
        const curBeat = mapYToBeatAt(y, nowMs);
        if (
            smScroll &&
            curBeat !== undefined &&
            drag.startBeat !== undefined
        ) {
            const halfBeats = halfMs / smScroll.msPerBeat;
            const inside = smNotesInBox(
                smScroll.clock,
                chart.notes,
                minLane,
                maxLane,
                Math.min(drag.startBeat, curBeat) - halfBeats,
                Math.max(drag.startBeat, curBeat) - halfBeats,
                halfBeats,
            );
            onSelect(new Set(inside.map((n) => n.id)));
            return;
        }
        const curTime = mapYToTimeAt(y, nowMs);
        const inside = notesInBox(
            chart.notes,
            minLane,
            maxLane,
            Math.min(drag.startTime, curTime) - halfMs,
            Math.max(drag.startTime, curTime) - halfMs,
            halfMs,
        );
        onSelect(new Set(inside.map((n) => n.id)));
    }

    // Same point shape as the editor field's range select (lane clamped)
    function rangePointAt(x: number, y: number, nowMs: number) {
        const keyCount = chart?.keyCount ?? 4;
        const x0 = fieldLeft(
            size.width,
            keyCount,
            layout.laneWidth,
            fieldAnchor,
        );
        const lane = Math.max(
            0,
            Math.min(keyCount - 1, Math.floor((x - x0) / layout.laneWidth)),
        );
        const beat = mapYToBeatAt(y, nowMs);
        return {
            lane,
            time: mapYToTimeAt(y, nowMs),
            halfMs,
            ...(smScroll && beat !== undefined
                ? { beat, halfBeats: halfMs / smScroll.msPerBeat }
                : {}),
        };
    }

    function handleMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
        if (e.button !== 0 || !chart) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const nowMs = getActiveTimeMs();

        // Armed Ctrl+A range select: clicks set the first and second points
        if (rangeSelectArmed && onRangeSelectPoint) {
            const point = rangePointAt(x, y, nowMs);
            setAnchorPointer(point);
            onRangeSelectPoint(point);
            return;
        }

        const x0 = fieldLeft(
            size.width,
            chart.keyCount,
            layout.laneWidth,
            fieldAnchor,
        );
        const lane = xToLane(x, x0, layout.laneWidth, chart.keyCount);
        const rawTime = mapYToTimeAt(y, nowMs);
        const clickedNote =
            lane === -1 ? undefined : hitTestNote(lane, y, nowMs);

        livePointerRef.current = { x, y };
        dragRef.current = {
            startX: x,
            startY: y,
            startTime: rawTime,
            startBeat: mapYToBeatAt(y, nowMs),
            clickedNote,
            additive: e.shiftKey || e.ctrlKey || e.metaKey,
            moved: false,
        };
    }

    function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
        const drag = dragRef.current;
        if (!chart) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        if (rangeSelectAnchor) {
            const point = rangePointAt(x, y, getActiveTimeMs());
            setAnchorPointer(point);
        }
        if (!drag) return;
        livePointerRef.current = { x, y };

        if (!drag.moved) {
            const dx = x - drag.startX;
            const dy = y - drag.startY;
            if (dx * dx + dy * dy < 16) return;
            drag.moved = true;
            setDragging(true);
        }

        const nowMs = getActiveTimeMs();
        const startYNow =
            smScroll && drag.startBeat !== undefined
                ? smBeatToY(
                      createSmScrollFrame(smScroll, nowMs),
                      drag.startBeat,
                      pxPerMs,
                      layout.hitY,
                      upscroll,
                  )
                : mapTimeToYAt(drag.startTime, nowMs);
        setSelectionBox({ x1: drag.startX, y1: startYNow, x2: x, y2: y });
        updateBoxSelection(drag, x, y, nowMs);
    }

    function handleMouseUp(e: React.MouseEvent<HTMLCanvasElement>) {
        if (e.button !== 0) return;
        const drag = dragRef.current;
        const ptr = livePointerRef.current;
        dragRef.current = null;
        livePointerRef.current = null;
        setSelectionBox(undefined);
        setDragging(false);
        if (!drag) return;

        if (drag.moved) {
            if (ptr) updateBoxSelection(drag, ptr.x, ptr.y, getActiveTimeMs());
            return;
        }

        if (drag.clickedNote) {
            const id = drag.clickedNote.id;
            if (drag.additive) {
                const next = new Set(selectedIds);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                onSelect(next);
            } else {
                onSelect(new Set([id]));
            }
        } else if (!drag.additive) {
            onSelect(new Set());
        }
    }

    return (
        <section
            ref={containerRef}
            className="stage-side"
            aria-label="Reference map (read-only)"
            onMouseDownCapture={onPaneMouseDown}
        >
            {chart && refMap ? (
                <>
                    <canvas
                        ref={canvasRef}
                        style={{
                            display: "block",
                            width: size.width,
                            height: size.height,
                            background: "transparent",
                            opacity,
                            cursor: rangeSelectArmed ? "crosshair" : "default",
                        }}
                        onMouseDown={handleMouseDown}
                        onMouseMove={handleMouseMove}
                        onMouseUp={handleMouseUp}
                        onMouseLeave={() => {
                            dragRef.current = null;
                            livePointerRef.current = null;
                            setSelectionBox(undefined);
                            setDragging(false);
                        }}
                        onContextMenu={(e) => e.preventDefault()}
                    />
                    <Minimap
                        chart={chart}
                        skin={skin}
                        currentTime={currentTime}
                        maxTime={refMap.maxTimeMs}
                        pxPerMs={pxPerMs}
                        preferredLaneWidth={preferredLaneWidth}
                        fieldAnchor={fieldAnchor}
                        layout={minimapLayout}
                        upscroll={upscroll}
                        invertScroll={invertScroll}
                        selectedIds={selectedIds}
                        seekVersion={seekVersion}
                        player={player}
                        playing={livePlaying}
                        timeOffsetMs={offsetMs}
                        ignorePointer={dragging}
                        onSeek={onSeek}
                    />
                    {customizing && onFieldAnchorChange && (
                        <FieldAnchorHandle
                            keyCount={chart.keyCount}
                            upscroll={upscroll}
                            preferredLaneWidth={preferredLaneWidth}
                            anchor={fieldAnchor}
                            onChange={onFieldAnchorChange}
                        />
                    )}
                    {customizing &&
                        minimapLayout &&
                        !minimapLayout.hidden &&
                        onMinimapLayoutChange && (
                            <MinimapHandle
                                keyCount={chart.keyCount}
                                preferredLaneWidth={preferredLaneWidth}
                                fieldAnchor={fieldAnchor}
                                layout={minimapLayout}
                                onChange={onMinimapLayoutChange}
                            />
                        )}
                </>
            ) : (
                <div className="ref-empty-pane">
                    <div className="ref-empty-card">
                        <strong>No reference map loaded</strong>
                        <p>
                            Pick another difficulty from this folder or open any
                            .osu, .qua, .sm, or .ssc chart in read-only mode.
                        </p>
                        <button className="btn-primary" onClick={onOpenPicker}>
                            Choose reference chart…
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}
