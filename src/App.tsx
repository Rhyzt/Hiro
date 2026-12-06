import { useEffect, useMemo, useRef, useState } from "react";
import { useAudioVisuals } from "./app/useAudioVisuals";
import { useLibrary } from "./app/useLibrary";
import { useSkins } from "./app/useSkins";
import { usePlugins } from "./app/usePlugins";
import {
    useChartSession,
    type ChartSessionEditorBridge,
} from "./app/useChartSession";
import { useWorkspaceFlows } from "./app/useWorkspaceFlows";
import {
    EMPTY_CHECK_PREFS,
    EMPTY_GHOSTS,
    EMPTY_LANES,
    loadSavedCheckPrefsStore,
    loadSavedMapAudioOffsets,
    loadSavedRecentCommands,
    loadSavedSettings,
    mapSectionStoreKey,
    pruneSelectedIds,
    saveCheckPrefsStoreToStorage,
    saveMapAudioOffsetsToStorage,
    saveRecentCommandsToStorage,
    saveSettingsToStorage,
    type AppView,
    type EditorSideMode,
} from "./app/storage";
import { buildPaletteCommands } from "./app/buildPaletteCommands";
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import {
    applyBackgroundToSiblings,
    listSiblingBackgroundMaps,
    setChartBackground,
} from "./core/mapBackground";
import { NewDifficultyModal } from "./ui/NewDifficultyModal";
import {
    clearNotesHitsound,
    updateNotesHitsound,
    type NoteHitsoundPatch,
} from "./core/hitsounds";
import { installBrowserGuard } from "./platform/browserGuard";
import { OptionsModal } from "./ui/OptionsModal";
import { StageVideo } from "./ui/StageVideo";
import { FpsOverlay } from "./ui/FpsOverlay";
import {
    detectBpmFromAudioBuffer,
    type BpmDetectionResult,
} from "./core/bpmDetector";
import { ExportModal } from "./ui/ExportModal";
import { ImportTargetModal } from "./ui/ImportTargetModal";
import { UnsavedChangesModal } from "./ui/UnsavedChangesModal";
import { PluginsPanel } from "./ui/PluginsPanel";
import { recordRecentCommand } from "./core/commandPalette";
import { CommandPalette } from "./ui/CommandPalette";
import { PluginsModal } from "./ui/PluginsModal";
import { SkinsModal } from "./ui/SkinsModal";
import "./App.css";
import { Field, type FieldPointer, type ToolMode } from "./ui/Field";
import type { FieldGhost, SelectionAnchor } from "./render/field";
import {
    computeRedLineAlignOffset,
    copyReferenceSelection,
    createReferenceSyncState,
    effectiveReferenceTime,
    listExternalFileCharts,
    listSiblingReferenceMaps,
    loadReferenceChart,
    loadReferenceChartFromText,
    setIndependentReferenceTime,
    setReferenceOffset,
    stepIndependentReferenceTime,
    toggleReferenceSyncState,
    type LoadedReferenceMap,
    type ReferenceSiblingInfo,
    type ReferenceSyncState,
} from "./core/reference";
import {
    ReferenceBar,
    ReferencePane,
    ReferencePickerModal,
    type ExternalRefFileChoices,
    type ReferenceLoadTarget,
} from "./ui/ReferencePane";
import {
    chartFormat,
    isHoldNote,
    isNoteTypeSupported,
    noteEnd,
    supportedNoteTypes,
    type NoteType,
} from "./core/model";
import { PlaytestBar, PlaytestPane } from "./ui/PlaytestPane";
import { parseOsu } from "./core/formats/osu";
import { VersionHistoryModal } from "./ui/VersionHistoryModal";
import { NewChartModal } from "./ui/NewChartModal";
import { Minimap } from "./ui/Minimap";
import {
    addCustomSnap,
    directSnapForKeyCode,
    cycleCommonSnap,
    removeCustomSnap,
} from "./core/snaps";
import { updateDifficulty, updateMetadata } from "./core/mapMeta";
import { AddLibraryModal } from "./ui/AddLibraryModal";
import { BatchMetadataModal } from "./ui/BatchMetadataModal";
import {
    addBreak,
    autoDetectBreaks,
    breakConflictIndices,
    removeBreak,
    suggestBreakAt,
    updateBreak,
} from "./core/breakEdit";
import {
    addSection,
    isNoteLocked,
    isRangeLocked,
    isTimeLocked,
    removeSection,
    setAllSectionsLocked,
    suggestSectionRange,
    toggleSectionLock,
    updateSection,
    type SectionPatch,
} from "./core/sections";
import {
    nextBookmark,
    prevBookmark,
    toggleBookmark,
} from "./core/timelineOverview";
import {
    addNote,
    addRices,
    copyNotes,
    isRangeOccupied,
    mirrorNotes,
    moveNotes,
    noteAt,
    pasteNotes,
    removeNote,
    removeNotes,
    resizeNote,
    toggleHoldType,
    toggleNote,
    type ClipboardNote,
    notesInBox,
    toggleFakeNotes,
    nudgeNotesBySnap,
} from "./core/edit";
import { addSvPoint, removeSvPoint, updateSvPoint } from "./core/svEdit";
import { addSmRangeFromSelection } from "./core/smTimingEdit";
import { dirName, relativePathInside, joinPath } from "./core/openMap";
import { snapTime, stepPlaybackBeats, stepSnap } from "./core/timing";
import {
    keyLabel,
    laneForKey,
    matchesShortcut,
    resolveLaneKeybinds,
    resolveShortcuts,
    sameCombo,
    type ShortcutAction,
    type ShortcutCombo,
    formatShortcut,
} from "./core/keybinds";
import { KeybindsModal } from "./ui/KeybindsModal";
import {
    findLibraryForPath,
    type LibraryMapEntry,
    type LibrarySource,
    type RecentMapEntry,
    chartToLibraryEntry,
    folderBaseName,
    HIRO_LIBRARY_ID,
    type BeatmapSetGroup,
    mapEntryKey,
} from "./core/library";
import { ClickScheduler } from "./platform/clicks";
import { loadBackgroundImage } from "./platform/media";
import type { LoadedImage } from "./platform/media";
import { Player } from "./platform/player";
import {
    backupDirFor,
    tauriFs,
    readExternalChartText,
    resolveLazerMapMedia,
    cloneLazerBeatmapset,
    importMapHitsounds,
    copyBackgroundIntoMapDir,
} from "./platform/tauriFs";
import { RateCreatorModal } from "./ui/RateCreatorModal";
import { MissingAudioModal } from "./ui/MissingAudioModal";
import { TopBar } from "./ui/TopBar";
import { ToolRail } from "./ui/ToolRail";
import { Inspector } from "./ui/Inspector";
import { TransportBar } from "./ui/TransportBar";
import { HomeView } from "./ui/HomeView";
import { LibraryView } from "./ui/LibraryView";
import { clampZoom } from "./core/view";
import {
    detectChartSnapDivisors,
    isStandardSnapDivisor,
    normalizeCheckPrefsKey,
    partitionIssuesByIgnored,
    runChartChecks,
    type MapCheckPrefs,
} from "./core/checks";
import {
    clampAudioOffset,
    defaultAudioOffsetForLibrary,
    normalizeMapAudioOffsetKey,
    resolveMapAudioOffset,
    type Settings,
} from "./core/settings";
import { buildChartSvTrack } from "./core/smTiming";
import { convertSmChartToSsc } from "./core/formats/sm";
import { VolumeOverlay } from "./ui/VolumeOverlay";
import { MetronomeScheduler } from "./platform/metronome";
import {
    addTimingPoint,
    removeTimingPoint,
    updateTimingPoint,
} from "./core/timingEdit";
import {
    convertToFullLn,
    convertToRice,
    rotateNotes,
    shortenLns,
    shuffleNotes,
    swapLanes,
} from "./core/patterns";

export default function App() {
    const [view, setView] = useState<AppView>("home");

    const [mapSampleFiles, setMapSampleFiles] = useState<string[]>([]);

    const [pendingLazerAction, setPendingLazerAction] = useState<{
        mode: "open" | "clone-only";
        library: LibrarySource;
        mapPath: string;
        title: string;
        diffName: string;
        keyCount: number;
    } | null>(null);
    const pendingLazerRef = useRef(pendingLazerAction);
    pendingLazerRef.current = pendingLazerAction;
    const [lazerTargetLibId, setLazerTargetLibId] =
        useState<string>(HIRO_LIBRARY_ID);
    const [cloningLazer, setCloningLazer] = useState(false);

    const [time, setTime] = useState(0); // ms
    const [divisor, setDivisor] = useState(4);
    const [settings, setSettings] = useState<Settings>(loadSavedSettings);
    const [checkPrefsStore, setCheckPrefsStore] = useState<
        Record<string, MapCheckPrefs>
    >(loadSavedCheckPrefsStore);

    useEffect(() => {
        saveCheckPrefsStoreToStorage(checkPrefsStore);
    }, [checkPrefsStore]);

    const [mapAudioOffsets, setMapAudioOffsets] = useState<
        Record<string, number>
    >(loadSavedMapAudioOffsets);

    const [background, setBackground] = useState<LoadedImage | null>(null);
    const loadedBgPathRef = useRef<string | null>(null);
    const [videoPath, setVideoPath] = useState<string | null>(null);
    const [videoAvailable, setVideoAvailable] = useState(false);

    const [mode, setMode] = useState<ToolMode>("rice");
    const [inspectorOpen, setInspectorOpen] = useState(true);
    const [keybindsOpen, setKeybindsOpen] = useState(false);
    const keybindsOpenRef = useRef(keybindsOpen);
    keybindsOpenRef.current = keybindsOpen;

    const [optionsOpen, setOptionsOpen] = useState(false);
    const optionsOpenRef = useRef(optionsOpen);
    optionsOpenRef.current = optionsOpen;

    const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
    const commandPaletteOpenRef = useRef(commandPaletteOpen);
    commandPaletteOpenRef.current = commandPaletteOpen;
    const [recentCommandIds, setRecentCommandIds] = useState<string[]>(
        loadSavedRecentCommands,
    );

    const [autosaveToast, setAutosaveToast] = useState<{
        text: string;
        kind: "ok" | "warn";
    } | null>(null);
    const autosaveToastTimerRef = useRef<number | null>(null);

    const [sideMode, setSideMode] = useState<EditorSideMode>("none");
    const sideModeRef = useRef<EditorSideMode>(sideMode);
    sideModeRef.current = sideMode;
    const [playtestRun, setPlaytestRun] = useState<{
        startTimeMs: number;
        runId: number;
    }>({ startTimeMs: 0, runId: 0 });
    const [playtestAuto, setPlaytestAuto] = useState(false);
    const [refMap, setRefMap] = useState<LoadedReferenceMap | null>(null);
    const refMapRef = useRef<LoadedReferenceMap | null>(refMap);
    refMapRef.current = refMap;
    const [refSync, setRefSync] = useState<ReferenceSyncState>(() =>
        createReferenceSyncState(0),
    );
    const [refSelectedIds, setRefSelectedIds] = useState<ReadonlySet<number>>(
        () => new Set(),
    );
    const refSelectedIdsRef = useRef<ReadonlySet<number>>(refSelectedIds);
    refSelectedIdsRef.current = refSelectedIds;
    const [refLoading, setRefLoading] = useState(false);
    const [refPickerOpen, setRefPickerOpen] = useState(false);
    const refPickerOpenRef = useRef(refPickerOpen);
    refPickerOpenRef.current = refPickerOpen;
    const [refSeekVersion, setRefSeekVersion] = useState(0);
    const refSyncRef = useRef(refSync);
    refSyncRef.current = refSync;

    const [pendingRefFile, setPendingRefFile] =
        useState<ExternalRefFileChoices | null>(null);

    const [svPreview, setSvPreview] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [duration, setDuration] = useState(0);
    const [audioVersion, setAudioVersion] = useState(0);

    const [keyboardMode, setKeyboardMode] = useState(false);
    const [notesHidden, setNotesHidden] = useState(false);
    const notesHiddenRef = useRef(notesHidden);
    notesHiddenRef.current = notesHidden;
    const [playfieldHidden, setPlayfieldHidden] = useState(false);
    const playfieldHiddenRef = useRef(playfieldHidden);
    playfieldHiddenRef.current = playfieldHidden;
    const isEditingLocked = () =>
        notesHiddenRef.current || playfieldHiddenRef.current;

    // Lanes currently held down while paused: lane -> start time (ms)
    const [heldLanes, setHeldLanes] = useState<Record<number, number>>({});
    const [selectAnchor, setSelectAnchor] = useState<SelectionAnchor | null>(
        null,
    );
    const selectAnchorRef = useRef(selectAnchor);
    selectAnchorRef.current = selectAnchor;
    const getFieldPointerRef = useRef<(() => FieldPointer | null) | null>(null);
    const [fieldDragging, setFieldDragging] = useState(false);
    const [seekVersion, setSeekVersion] = useState(0);

    const [clipboard, setClipboard] = useState<ClipboardNote[]>([]);

    // Sound: the player is the master clock; the editor follows its time
    const [player] = useState(() => new Player());
    const [clicker] = useState(() => new ClickScheduler(player));
    const [metronome] = useState(() => new MetronomeScheduler(player));

    // Editor-side resets the chart session triggers when a map opens, reloads
    // or closes (stage media, playtest, reference, hitsounds).
    const chartSessionBridge: ChartSessionEditorBridge = {
        resetForOpen: ({ loadedBg, backgroundPath, videoPath, entryKey }) => {
            player.pause();
            clicker.reset(0);
            metronome.reset();
            setPlaying(false);
            setDuration(player.durationMs);
            setAudioVersion((v) => v + 1);
            setBackground(loadedBg);
            loadedBgPathRef.current = loadedBg
                ? (backgroundPath ?? null)
                : null;
            setVideoPath(videoPath ?? null);
            setVideoAvailable(false);
            setNotesHidden(false);
            setPlayfieldHidden(false);
            setAutosaveToast(null);
            setPlaytestAuto(false);
            setSelectAnchor(null);
            setSideMode("none");
            setRefSelectedIds(new Set());
            if (refMapRef.current && refMapRef.current.entryKey === entryKey) {
                setRefMap(null);
                setRefSync(createReferenceSyncState(0));
            }
        },
        onMapOpened: (mapPath, openedChart, lazerFileMap) => {
            setMapSampleFiles([]);
            void clicker
                .loadMapHitsounds(mapPath, openedChart, lazerFileMap)
                .then(() => {
                    setMapSampleFiles(
                        clicker.listMapSampleFiles(openedChart.audioFile),
                    );
                });
            setTime(0);
        },
        onMapReloaded: (mapPath, reloaded) => {
            void clicker.loadMapHitsounds(mapPath, reloaded).then(() => {
                setMapSampleFiles(
                    clicker.listMapSampleFiles(reloaded.audioFile),
                );
            });
            setSelectAnchor(null);
        },
        clearSelectAnchor: () => setSelectAnchor(null),
        resetForClose: () => {
            player.unload();
            clicker.reset(0);
            metronome.reset();
            setSideMode("none");
            clearHeldLanes();
            setPlaying(false);
            setDuration(0);
            setAudioVersion((v) => v + 1);
            setBackground(null);
            loadedBgPathRef.current = null;
            setVideoPath(null);
            setVideoAvailable(false);
            clearAudioVisuals();
            setNotesHidden(false);
            setPlayfieldHidden(false);
            clicker.clearMapHitsounds();
            setMapSampleFiles([]);
            setAutosaveToast(null);
            setSelectAnchor(null);
            setRefMap(null);
            setPlaytestAuto(false);
            setRefPickerOpen(false);
            setPendingRefFile(null);
            setRefSelectedIds(new Set());
            setRefSync(createReferenceSyncState(0));
            setTime(0);
        },
    };

    const {
        session,
        history,
        chart,
        selectedIds,
        dirty,
        sections,
        openingPath,
        edit,
        changeSelection,
        undoHistory,
        redoHistory,
        commitChartWithSelection,
        commitPluginChart,
        updateCurrentSections,
        guardUnsaved,
        save,
        saveAndExitMap,
        requestCloseMap,
        closeActiveMap,
        openMapByPath,
        reloadCleanActiveMap,
        applyActiveSmTextUpdate,
        externalChange,
        reloadMapFromDisk,
        dismissExternalNotice,
        openVersionHistory,
        missingAudioOpen,
        receiveMissingAudioDrop,
        isUnsavedPromptOpen,
        isVersionHistoryOpen,
        isMissingAudioOpen,
        unsavedModalProps,
        versionHistoryModalProps,
        missingAudioModalProps,
    } = useChartSession({
        view,
        setView,
        settings,
        player,
        library: {
            getLibraries: () => libraries,
            upsertLibraryEntries: (entries, upsertOptions) =>
                upsertLibraryEntries(entries, upsertOptions),
            recordRecent: (entry) => recordRecent(entry),
        },
        editor: chartSessionBridge,
        isAutosaveBlocked: () =>
            fieldDraggingRef.current || sideModeRef.current === "playtest",
        showStageToast,
        onRequestLazerCopy: (lazerLibrary, info) =>
            promptLazerAction("open", lazerLibrary, info),
    });

    const activeMapOffsetKey = session
        ? normalizeMapAudioOffsetKey(session.mapPath)
        : null;
    const libraryDefaultAudioOffset = defaultAudioOffsetForLibrary(
        session?.libraryKind ?? null,
        settings.libraryAudioOffsets,
    );
    const mapAudioOffsetOverride =
        activeMapOffsetKey !== null && activeMapOffsetKey in mapAudioOffsets
            ? mapAudioOffsets[activeMapOffsetKey]
            : null;
    const mapAudioOffset = resolveMapAudioOffset(
        session?.libraryKind ?? null,
        settings.libraryAudioOffsets,
        mapAudioOffsetOverride,
    );
    const effectiveAudioOffset =
        mapAudioOffset + (session?.autoAudioOffsetMs ?? 0);

    const {
        waveformFilter,
        setWaveformFilter,
        auditionFilter,
        setAuditionFilter,
        spectrogramLoading,
        waveformState,
        spectrogramState,
        effectiveMusicVolume,
        showVolumeHud,
        stepVolume,
        isVolumeHudHovered,
        clearAudioVisuals,
        getPluginWaveformData,
        volumeOverlayProps,
    } = useAudioVisuals({
        player,
        clicker,
        metronome,
        settings,
        setSettings,
        audioVersion,
        effectiveAudioOffset,
    });

    const activeFormat = chartFormat(chart);
    const allowedNoteTypes = useMemo(
        () => supportedNoteTypes(activeFormat),
        [activeFormat],
    );

    const isPendingSscUpgrade =
        session !== null && session.format === "sm" && activeFormat === "ssc";

    const keybinds = useMemo(
        () => resolveLaneKeybinds(settings.laneKeybinds, chart.keyCount),
        [settings.laneKeybinds, chart.keyCount],
    );
    const shortcuts = useMemo(
        () => resolveShortcuts(settings.shortcuts),
        [settings.shortcuts],
    );

    const {
        skinsOpen,
        setSkinsOpen,
        isSkinsOpen,
        allSkins,
        editorSkinCtx,
        playtestSkinCtx,
        referenceSkinCtx,
        editorLaneWidth,
        playtestLaneWidth,
        referenceLaneWidth,
        skinsModalProps,
    } = useSkins({
        settings,
        setSettings,
        activeKeyCount: chart.keyCount,
        referenceKeyCount: refMap?.chart.keyCount,
    });

    function handleRecordRecentCommand(id: string) {
        setRecentCommandIds((prev) => {
            const next = recordRecentCommand(prev, id);
            saveRecentCommandsToStorage(next);
            return next;
        });
    }

    // Keep only ids that still exist in the current chart (handles undo/redo/delete)
    const validSelectedIds = useMemo(
        () => pruneSelectedIds(chart, selectedIds),
        [chart, selectedIds],
    );

    const selectedHasHold = useMemo(() => {
        if (validSelectedIds.size === 0) return false;
        return chart.notes.some(
            (n) => validSelectedIds.has(n.id) && isHoldNote(n),
        );
    }, [validSelectedIds, chart.notes]);

    const selectedHasRice = useMemo(() => {
        if (validSelectedIds.size === 0) return false;
        return chart.notes.some(
            (n) => validSelectedIds.has(n.id) && n.type === "rice",
        );
    }, [validSelectedIds, chart.notes]);

    useEffect(() => {
        if (mode !== "edit" && !allowedNoteTypes.includes(mode)) {
            setMode("rice");
        }
    }, [mode, allowedNoteTypes]);

    function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
        setSettings((prev) =>
            prev[key] === value ? prev : { ...prev, [key]: value },
        );
    }

    // Event handlers registered once would see old values; these refs keep
    // them pointing at the latest ones.
    const viewRef = useRef<AppView>(view);
    viewRef.current = view;
    const requestCloseMapRef = useRef<() => void>(() => {});
    const navigateToRef = useRef<(next: AppView) => void>(() => {});
    const saveRef = useRef<() => Promise<boolean>>(async () => false);
    const togglePlayRef = useRef<() => void>(() => {});
    const scrollStepRef = useRef<(direction: 1 | -1) => void>(() => {});
    const seekRef = useRef<(ms: number) => void>(() => {});
    seekRef.current = seek;

    const sessionRef = useRef(session);
    sessionRef.current = session;
    const fieldDraggingRef = useRef(fieldDragging);
    fieldDraggingRef.current = fieldDragging;

    const clicksOnRef = useRef(settings.clicksOn);
    clicksOnRef.current = settings.clicksOn;
    const mapHitsoundsOnRef = useRef(settings.mapHitsoundsOn);
    mapHitsoundsOnRef.current = settings.mapHitsoundsOn;
    const metronomeOnRef = useRef(settings.metronomeOn);
    metronomeOnRef.current = settings.metronomeOn;
    const clickOffsetRef = useRef(settings.clickOffsetMs);
    clickOffsetRef.current = settings.clickOffsetMs;

    const chartRef = useRef(chart);
    chartRef.current = chart;
    const notesRef = useRef(chart.notes);
    notesRef.current = chart.notes;
    const timeRef = useRef(0);
    timeRef.current = time;
    const divisorRef = useRef(divisor);
    divisorRef.current = divisor;
    const playingRef = useRef(playing);
    playingRef.current = playing;
    const keyboardModeRef = useRef(keyboardMode);
    keyboardModeRef.current = keyboardMode;
    const modeRef = useRef<ToolMode>(mode);
    modeRef.current = mode;
    const allowedNoteTypesRef = useRef<readonly NoteType[]>(allowedNoteTypes);
    allowedNoteTypesRef.current = allowedNoteTypes;
    const keybindsRef = useRef(keybinds);
    keybindsRef.current = keybinds;
    const shortcutsRef = useRef(shortcuts);
    shortcutsRef.current = shortcuts;
    const selectedIdsRef = useRef(validSelectedIds);
    selectedIdsRef.current = validSelectedIds;
    const clipboardRef = useRef(clipboard);
    clipboardRef.current = clipboard;
    const heldLanesRef = useRef<Record<number, number>>({});

    function clearHeldLanes() {
        if (Object.keys(heldLanesRef.current).length === 0) return;
        heldLanesRef.current = {};
        setHeldLanes({});
    }

    function navigateTo(nextView: AppView) {
        if (nextView !== "editor") {
            sideModeRef.current = "none";
            setSideMode("none");
            setPlayfieldHidden(false);
            setPlaytestAuto(false);
            if (player.playing) {
                player.pause();
                setTime(player.timeMs());
                setPlaying(false);
            }
        }
        setView(nextView);
    }

    navigateToRef.current = navigateTo;

    const {
        libraries,
        libraryMaps,
        editableLibraries,
        scanning,
        defaultTargetLibraryId,
        setDefaultTargetLibraryId,
        addLibraryEntry,
        upsertLibraryEntries,
        syncLibraryFingerprint,
        recordRecent,
        revealSetInExplorer,
        reshuffleRandomSeed,
        rescanLibraries,
        addLibraryFolder,
        handleToggleHideLazerStableLinks,
        handleOpenFolder,
        loadSiblingMaps,
        applyBatchMetadataToSet,
        isAddLibraryOpen,
        isBatchMetadataOpen,
        addLibraryModalProps,
        batchMetadataModalProps,
        libraryViewProps,
        homeViewLibraryProps,
        optionsLibraryProps,
    } = useLibrary({
        settings,
        setSettings,
        view,
        navigateTo,
        session,
        dirty,
        chart,
        closeActiveMap,
        pruneMapAudioOffsets,
        reloadCleanActiveMap,
    });

    function pruneMapAudioOffsets(mapPaths: readonly string[]) {
        setMapAudioOffsets((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const p of mapPaths) {
                const key = normalizeMapAudioOffsetKey(p);
                if (key in next) {
                    delete next[key];
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }

    const {
        requestNewChart,
        openFromFileDialog,
        requestNewDifficulty,
        openRateCreatorForActive,
        openExportForActiveSession,
        canCreateDifficulty,
        canCreateRates,
        isFlowModalOpen,
        dropOverlayMessage,
        homeViewFlowProps,
        libraryViewFlowProps,
        topBarFlowProps,
        importModalProps,
        newChartModalProps,
        newDifficultyModalProps,
        rateCreatorModalProps,
        exportModalProps,
    } = useWorkspaceFlows({
        view,
        navigateTo,
        session,
        chart,
        library: {
            libraries,
            editableLibraries,
            defaultTargetLibraryId,
            setDefaultTargetLibraryId,
            upsertLibraryEntries,
            syncLibraryFingerprint,
            revealSetInExplorer,
        },
        onOpenMap: openMapByPath,
        guardUnsaved,
        onActiveSmTextChanged: applyActiveSmTextUpdate,
        showStageToast,
        seedImportedMapOffsets,
        missingAudioOpen,
        onMissingAudioDrop: receiveMissingAudioDrop,
        onEditorImageDrop: (imagePath) =>
            void handleAssignBackgroundFromPath(imagePath),
    });

    // The slider covers the song (or the notes, while there is no audio)
    const lastTime = chart.notes.reduce(
        (max, n) => Math.max(max, noteEnd(n)),
        0,
    );
    const maxTime = duration > 0 ? duration : Math.ceil(lastTime) + 5000;

    const {
        pluginsPanelRef,
        pluginsOpen,
        setPluginsOpen,
        pluginsModalOpen,
        setPluginsModalOpen,
        isPluginsModalOpen,
        pluginCatalog,
        handleRunPlugin,
        pluginsModalProps,
    } = usePlugins({
        player,
        settings,
        setSettings,
        libraries,
        session,
        chart,
        selectedIds: validSelectedIds,
        playing,
        time,
        divisor,
        maxTime,
        getPluginWaveformData,
        commitPluginChart,
        onAddLibraryEntry: addLibraryEntry,
        seek,
        showStageToast,
    });

    const breakConflictsSet = useMemo(
        () => breakConflictIndices(chart),
        [chart.breaks, chart.notes],
    );

    const activeCheckPrefsKey = session
        ? normalizeCheckPrefsKey(
              mapSectionStoreKey(session.mapPath, session.chartIndex),
          )
        : "__draft__";
    const activeCheckPrefsKeyRef = useRef(activeCheckPrefsKey);
    activeCheckPrefsKeyRef.current = activeCheckPrefsKey;

    const currentCheckPrefs =
        checkPrefsStore[activeCheckPrefsKey] ?? EMPTY_CHECK_PREFS;

    function updateCurrentCheckPrefs(
        updater: (prev: MapCheckPrefs) => MapCheckPrefs,
    ) {
        const key = activeCheckPrefsKeyRef.current;
        setCheckPrefsStore((prev) => {
            const cur = prev[key] ?? EMPTY_CHECK_PREFS;
            const next = updater(cur);
            if (
                next.ignoredKeys.length === 0 &&
                next.allowedSnaps.length === 0 &&
                next.disabledAutoSnaps.length === 0
            ) {
                if (!(key in prev)) return prev;
                const copy = { ...prev };
                delete copy[key];
                return copy;
            }
            return { ...prev, [key]: next };
        });
    }

    function recordActiveSnapIfCustom(d: number = divisorRef.current) {
        if (isStandardSnapDivisor(d)) return;
        updateCurrentCheckPrefs((prev) => {
            if (prev.disabledAutoSnaps.some((s) => Math.abs(s - d) < 1e-6)) {
                return prev;
            }
            if (prev.allowedSnaps.some((s) => Math.abs(s - d) < 1e-6)) {
                return prev;
            }
            return {
                ...prev,
                allowedSnaps: [...prev.allowedSnaps, d].sort((a, b) => a - b),
            };
        });
    }

    const autoDetectedSnaps = useMemo(
        () => detectChartSnapDivisors(chart),
        [chart],
    );

    const { active: chartIssues, ignored: ignoredChartIssues } = useMemo(() => {
        const all = runChartChecks(chart, {
            extraDivisors: [
                divisor,
                ...currentCheckPrefs.allowedSnaps,
                ...settings.customSnaps,
            ],
            excludedDivisors: currentCheckPrefs.disabledAutoSnaps,
        });
        return partitionIssuesByIgnored(
            all,
            new Set(currentCheckPrefs.ignoredKeys),
        );
    }, [
        chart,
        divisor,
        currentCheckPrefs.allowedSnaps,
        currentCheckPrefs.disabledAutoSnaps,
        currentCheckPrefs.ignoredKeys,
        settings.customSnaps,
    ]);

    const svTrack = useMemo(
        () => (svPreview ? buildChartSvTrack(chart, maxTime) : undefined),
        [
            svPreview,
            chart.timingPoints,
            chart.svPoints,
            chart.smTiming,
            maxTime,
        ],
    );

    // Live preview for lanes currently held down in keyboard mode (stable refs when empty)
    const keyboardKeyLabels = useMemo(
        () => (keyboardMode ? keybinds.map(keyLabel) : undefined),
        [keyboardMode, keybinds],
    );
    const heldLaneEntries = useMemo(
        () => Object.entries(heldLanes),
        [heldLanes],
    );
    const snappedNow =
        heldLaneEntries.length > 0
            ? snapTime(chart.timingPoints, time, divisor)
            : 0;
    const keyboardGhosts: FieldGhost[] = useMemo(() => {
        if (heldLaneEntries.length === 0) return EMPTY_GHOSTS;
        return heldLaneEntries.map(([laneKey, startTime]) => {
            const lane = Number(laneKey);
            const start = Math.min(startTime, snappedNow);
            const end = Math.max(startTime, snappedNow);
            const invalid =
                start < 0 ||
                isRangeLocked(sections, start, end) ||
                isRangeOccupied(chart.notes, lane, start, end);
            return {
                lane,
                time: start,
                release: end - start < 1 ? undefined : end,
                noteType:
                    end - start < 1 ? "rice" : mode === "roll" ? "roll" : "ln",
                invalid,
            };
        });
    }, [heldLaneEntries, snappedNow, sections, chart.notes, mode]);
    const activeLanes = useMemo(
        () =>
            heldLaneEntries.length === 0
                ? EMPTY_LANES
                : heldLaneEntries.map(([laneKey]) => Number(laneKey)),
        [heldLaneEntries],
    );

    function handleUndo() {
        undoHistory();
        if (refSelectedIdsRef.current.size > 0) setRefSelectedIds(new Set());
    }

    function handleRedo() {
        redoHistory();
        if (refSelectedIdsRef.current.size > 0) setRefSelectedIds(new Set());
    }

    function deleteSelected() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        edit((c) => removeNotes(c, ids, c.sections), undefined, new Set());
    }

    function mirrorSelected() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        edit((c) => mirrorNotes(c, ids, c.sections));
    }

    function nudgeSelectedBySnap(direction: 1 | -1) {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        const d = divisorRef.current;
        if (
            nudgeNotesBySnap(
                chartRef.current,
                ids,
                d,
                direction,
                chartRef.current.sections,
            ) === chartRef.current
        ) {
            return;
        }
        recordActiveSnapIfCustom(d);
        edit((c) => nudgeNotesBySnap(c, ids, d, direction, c.sections));
    }

    function toggleSelectedHoldType() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        if (!isNoteTypeSupported(chartFormat(chartRef.current), "roll")) return;
        edit((c) => toggleHoldType(c, ids, c.sections));
    }

    function toggleSelectedFake() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        const fmt = chartFormat(chartRef.current);
        if (fmt !== "sm" && fmt !== "ssc") return;
        edit((c) => toggleFakeNotes(c, ids, c.sections));
    }

    function copySelected() {
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        setClipboard(copyNotes(chartRef.current.notes, ids));
    }

    function selectEditorNotes(ids: ReadonlySet<number>) {
        changeSelection(ids);
        if (ids.size > 0 && refSelectedIdsRef.current.size > 0) {
            setRefSelectedIds(new Set());
        }
    }

    function selectReferenceNotes(ids: ReadonlySet<number>) {
        setRefSelectedIds(ids);
        if (ids.size > 0) {
            if (selectedIdsRef.current.size > 0) changeSelection(new Set());
            if (selectAnchorRef.current !== null) setSelectAnchor(null);
        }
    }

    function copyReferenceNotes() {
        const loaded = refMapRef.current;
        const ids = refSelectedIdsRef.current;
        if (!loaded || ids.size === 0) return;
        const clip = copyReferenceSelection(loaded.chart, ids);
        if (clip.length > 0) setClipboard(clip);
    }

    function cutSelected() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        setClipboard(copyNotes(chartRef.current.notes, ids));
        edit((c) => removeNotes(c, ids, c.sections), undefined, new Set());
    }

    function pasteAtCurrent() {
        if (isEditingLocked()) return;
        const items = clipboardRef.current;
        if (items.length === 0) return;
        const current = playingRef.current ? player.timeMs() : timeRef.current;
        const target = snapTime(
            chartRef.current.timingPoints,
            current,
            divisorRef.current,
        );
        if (target < 0) return;
        const { chart: nextChart, pastedIds } = pasteNotes(
            chartRef.current,
            items,
            target,
            chartRef.current.sections,
            { smartAdapt: settings.smartPasteAdapt },
        );
        if (pastedIds.length === 0) return;
        recordActiveSnapIfCustom();
        commitChartWithSelection(nextChart, new Set(pastedIds));
    }

    function completeAnchorSelect(point: FieldPointer) {
        const anchor = selectAnchorRef.current;
        if (anchor === null) return;
        const minLane = Math.min(anchor.lane, point.lane);
        const maxLane = Math.max(anchor.lane, point.lane);
        const minTime = Math.min(anchor.time, point.time);
        const maxTime = Math.max(anchor.time, point.time);
        const inside = notesInBox(
            chartRef.current.notes,
            minLane,
            maxLane,
            minTime - point.halfMs,
            maxTime - point.halfMs,
            point.halfMs,
        );
        changeSelection(new Set(inside.map((n) => n.id)));
        setSelectAnchor(null);
    }

    // Returns true if the map is safely on disk
    function showStageToast(text: string, kind: "ok" | "warn" = "ok") {
        setAutosaveToast({ text, kind });
        if (autosaveToastTimerRef.current !== null) {
            window.clearTimeout(autosaveToastTimerRef.current);
        }
        autosaveToastTimerRef.current = window.setTimeout(() => {
            setAutosaveToast(null);
            autosaveToastTimerRef.current = null;
        }, 3600);
    }

    saveRef.current = save;

    requestCloseMapRef.current = () => requestCloseMap(true);

    function startPlaytest(fromMs: number) {
        if (player.playing) {
            player.pause();
            setPlaying(false);
        }
        setNotesHidden(false);
        setPlayfieldHidden(false);
        clicker.reset(0);
        metronome.reset();
        clearHeldLanes();
        setPlaytestRun((prev) => ({
            startTimeMs: Math.max(0, fromMs),
            runId: prev.runId + 1,
        }));
        setSideMode("playtest");
    }

    function exitPlaytest(finalTimeMs?: number) {
        player.pause();
        clicker.reset(0);
        metronome.reset();
        setPlaying(false);
        setPlaytestAuto(false);
        sideModeRef.current = "none";
        setSideMode("none");
        if (finalTimeMs !== undefined && Number.isFinite(finalTimeMs)) {
            const clamped = Math.min(Math.max(finalTimeMs, 0), maxTime);
            seek(clamped);
        }
    }

    const startPlaytestRef = useRef(startPlaytest);
    startPlaytestRef.current = startPlaytest;

    function toggleReferenceMode() {
        if (sideModeRef.current === "reference") {
            sideModeRef.current = "none";
            setSideMode("none");
            setRefSelectedIds(new Set());
            return;
        }
        if (sideModeRef.current === "playtest") {
            const stoppedAt = player.playing
                ? player.timeMs()
                : timeRef.current;
            player.pause();
            clicker.reset(0);
            metronome.reset();
            setPlaying(false);
            setPlaytestAuto(false);
            setTime(stoppedAt);
            sideModeRef.current = "none";
            setSideMode("none");
        }
        if (refMapRef.current === null) {
            setRefPickerOpen(true);
            return;
        }
        sideModeRef.current = "reference";
        setPlayfieldHidden(false);
        setSideMode("reference");
    }

    function seekReference(targetRefMs: number) {
        const loaded = refMapRef.current;
        if (!loaded) return;
        if (refSyncRef.current.synced) {
            const editorMs = Math.min(
                maxTime,
                Math.max(0, targetRefMs - refSyncRef.current.offsetMs),
            );
            seek(editorMs);
            return;
        }
        setRefSync((prev) =>
            setIndependentReferenceTime(prev, targetRefMs, loaded.maxTimeMs),
        );
        setRefSeekVersion((v) => v + 1);
    }

    async function loadReferenceSiblings(): Promise<ReferenceSiblingInfo[]> {
        if (!session) return [];
        if (session.libraryKind === "osu-lazer") {
            const media = await resolveLazerMapMedia(session.mapPath);
            const siblings: ReferenceSiblingInfo[] = [];
            for (const item of media.siblingOsuFiles) {
                const entryKey = mapEntryKey({ mapPath: item.mapPath });
                if (entryKey === session.entryKey) continue;
                try {
                    const text = await tauriFs.readText(item.mapPath);
                    const loaded = loadReferenceChartFromText(
                        item.mapPath,
                        text,
                    );
                    siblings.push({
                        mapPath: item.mapPath,
                        fileName: item.fileName,
                        format: "osu",
                        entryKey,
                        diffName:
                            loaded.chart.metadata.diffName || item.fileName,
                        keyCount: loaded.chart.keyCount,
                        title: loaded.chart.metadata.title,
                        artist: loaded.chart.metadata.artist,
                        mapper: loaded.chart.metadata.mapper,
                    });
                } catch {
                    // Skip non-mania difficulties in the same set
                }
            }
            siblings.sort(
                (a, b) =>
                    a.keyCount - b.keyCount ||
                    a.diffName.localeCompare(b.diffName, undefined, {
                        numeric: true,
                        sensitivity: "base",
                    }),
            );
            return siblings;
        }
        return listSiblingReferenceMaps(
            tauriFs,
            session.mapPath,
            session.chartIndex,
        );
    }

    async function loadReferenceTarget(target: ReferenceLoadTarget) {
        setRefLoading(true);
        try {
            const parseOpts = {
                chartIndex: target.chartIndex,
                keyCount: target.keyCount,
                diffName: target.diffName,
            };
            const loaded =
                target.rawText !== undefined
                    ? loadReferenceChartFromText(
                          target.mapPath,
                          target.rawText,
                          parseOpts,
                      )
                    : findLibraryForPath(libraries, target.mapPath)
                      ? await loadReferenceChart(
                            tauriFs,
                            target.mapPath,
                            parseOpts,
                        )
                      : loadReferenceChartFromText(
                            target.mapPath,
                            await readExternalChartText(target.mapPath),
                            parseOpts,
                        );
            setRefMap(loaded);
            setRefSelectedIds(new Set());
            setRefSync(createReferenceSyncState(0));
            setRefSeekVersion((v) => v + 1);
            setPendingRefFile(null);
            setRefPickerOpen(false);
            sideModeRef.current = "reference";
            setSideMode("reference");
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setRefLoading(false);
        }
    }

    function toggleReferenceSync() {
        if (!refMapRef.current) return;
        const now = playingRef.current ? player.timeMs() : timeRef.current;
        setRefSync((prev) => toggleReferenceSyncState(prev, now));
    }

    async function browseReferenceFile() {
        const defaultRoot =
            libraries.find((l) => l.id === session?.libraryId)?.rootPath ??
            libraries.find((l) => l.kind === "osu-stable")?.rootPath ??
            libraries[0]?.rootPath;
        const picked = await open({
            ...(defaultRoot ? { defaultPath: defaultRoot } : {}),
            filters: [
                {
                    name: "VSRG Charts",
                    extensions: ["osu", "qua", "sm", "ssc"],
                },
                { name: "osu! beatmap", extensions: ["osu"] },
                { name: "Quaver chart", extensions: ["qua"] },
                { name: "StepMania / Etterna", extensions: ["sm", "ssc"] },
            ],
        });
        if (picked === null) return;

        setRefLoading(true);
        try {
            const text = await readExternalChartText(picked);
            const charts = listExternalFileCharts(picked, text);
            if (charts.length === 0) {
                throw new Error(
                    "No playable difficulties were found in the selected file.",
                );
            }
            if (charts.length === 1) {
                const only = charts[0];
                await loadReferenceTarget({
                    mapPath: only.mapPath,
                    chartIndex: only.chartIndex,
                    keyCount: only.keyCount,
                    diffName: only.diffName,
                    rawText: text,
                });
                return;
            }
            setPendingRefFile({
                fileName: folderBaseName(picked),
                charts,
                rawText: text,
            });
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setRefLoading(false);
        }
    }

    const toggleReferenceModeRef = useRef(toggleReferenceMode);
    toggleReferenceModeRef.current = toggleReferenceMode;
    const toggleReferenceSyncRef = useRef(toggleReferenceSync);
    toggleReferenceSyncRef.current = toggleReferenceSync;

    function togglePlay() {
        if (session === null) return; // no map, no audio
        if (sideModeRef.current === "playtest") {
            if (player.playing) player.pause();
            else startPlaytest(timeRef.current);
            return;
        }
        if (playing) {
            player.pause();
            setTime(player.timeMs());
            setPlaying(false);
        } else {
            // At the very end, play again from the start
            const from = duration > 0 && time >= duration - 50 ? 0 : time;
            player.play(from);
            clicker.reset(from);
            metronome.reset();
            setTime(from);
            setPlaying(true);
        }
    }
    togglePlayRef.current = togglePlay;

    // Moves the editor and the sound to the same moment
    function seek(ms: number) {
        timeRef.current = ms;
        setTime(ms);
        setSeekVersion((v) => v + 1);
        if (sideModeRef.current === "playtest") {
            setPlaytestRun((prev) => ({
                startTimeMs: Math.max(0, ms),
                runId: prev.runId + 1,
            }));
            return;
        }
        player.seek(ms);
        clicker.reset(ms);
        metronome.reset();
    }

    function toggleBookmarkAt(ms?: number) {
        const target =
            ms !== undefined
                ? ms
                : player.playing
                  ? player.timeMs()
                  : timeRef.current;
        edit((c) => toggleBookmark(c, target));
    }

    function jumpBookmark(direction: -1 | 1) {
        const current = player.playing ? player.timeMs() : timeRef.current;
        const target =
            direction < 0
                ? prevBookmark(chartRef.current.bookmarks, current)
                : nextBookmark(chartRef.current.bookmarks, current);
        if (target !== null) seekRef.current(target);
    }

    // Paused: steps one active snap line. Playing + Fast scroll: steps multiples of 1/1 beat.
    function scrollStep(direction: 1 | -1) {
        const current = player.playing ? player.timeMs() : timeRef.current;
        const target =
            player.playing && settings.fastScrollOnPlay
                ? stepPlaybackBeats(
                      chart.timingPoints,
                      current,
                      settings.fastScrollBeats,
                      direction,
                      settings.playbackRate,
                  )
                : stepSnap(chart.timingPoints, current, divisor, direction);
        seek(Math.min(Math.max(target, 0), maxTime));
    }

    scrollStepRef.current = scrollStep;

    function wheelScroll(direction: 1 | -1) {
        scrollStep(
            settings.invertScroll ? (direction === 1 ? -1 : 1) : direction,
        );
    }

    function zoomStep(direction: 1 | -1) {
        setSettings((prev) => {
            const factor = direction > 0 ? 1.1 : 1 / 1.1;
            const pxPerMs = clampZoom(
                Math.round(prev.pxPerMs * factor * 100) / 100,
            );
            return pxPerMs === prev.pxPerMs ? prev : { ...prev, pxPerMs };
        });
    }

    // Persist user settings whenever any preference changes
    useEffect(() => saveSettingsToStorage(settings), [settings]);

    useEffect(
        () => saveMapAudioOffsetsToStorage(mapAudioOffsets),
        [mapAudioOffsets],
    );

    useEffect(() => {
        return () => {
            if (autosaveToastTimerRef.current !== null) {
                window.clearTimeout(autosaveToastTimerRef.current);
            }
        };
    }, []);

    // Release the previous background's object URL when replaced or unmounted
    useEffect(() => {
        return () => background?.dispose();
    }, [background]);

    // Keep rendered background synced with chart.backgroundFile (edits, Undo/Redo, restore)
    useEffect(() => {
        if (!session || session.libraryKind === "osu-lazer") return;
        const rawBg = chart.backgroundFile?.trim() ?? "";
        const targetPath = rawBg
            ? joinPath(dirName(session.mapPath), rawBg)
            : null;
        if (targetPath === loadedBgPathRef.current) return;

        if (!targetPath) {
            loadedBgPathRef.current = null;
            setBackground(null);
            return;
        }

        let cancelled = false;
        void loadBackgroundImage(targetPath)
            .then((loaded) => {
                if (cancelled) {
                    loaded.dispose();
                    return;
                }
                loadedBgPathRef.current = targetPath;
                setBackground(loaded);
            })
            .catch(() => {
                if (cancelled) return;
                loadedBgPathRef.current = targetPath;
                setBackground(null);
            });
        return () => {
            cancelled = true;
        };
    }, [session?.mapPath, session?.libraryKind, chart.backgroundFile]);

    // The song reached its end
    useEffect(() => {
        player.onEnded = () => {
            setPlaying(false);
            setTime(player.durationMs);
        };
    }, [player]);

    useEffect(() => {
        player.setRate(settings.playbackRate);
        if (player.playing) {
            clicker.reset(player.timeMs());
            metronome.reset();
        }
    }, [player, clicker, settings.playbackRate]);

    useEffect(() => {
        player.setPreservePitch(settings.preservePitch);
        if (player.playing) {
            clicker.reset(player.timeMs());
            metronome.reset();
        }
    }, [player, clicker, settings.preservePitch]);

    useEffect(() => {
        if (player.playing) {
            clicker.reset(player.timeMs());
            metronome.reset();
        }
    }, [player, clicker, settings.clickOffsetMs]);

    const selectionRangeMs = useMemo(() => {
        if (validSelectedIds.size === 0) return null;
        let startMs = Infinity;
        let endMs = -Infinity;
        for (const n of chart.notes) {
            if (!validSelectedIds.has(n.id)) continue;
            if (n.time < startMs) startMs = n.time;
            const end = noteEnd(n);
            if (end > endMs) endMs = end;
        }
        return startMs <= endMs ? { startMs, endMs } : null;
    }, [validSelectedIds, chart.notes]);

    const hasBpmSelectionRange =
        selectionRangeMs !== null &&
        selectionRangeMs.endMs - selectionRangeMs.startMs >= 1500;

    async function handleDetectBpm(
        scope: "full" | "selection",
    ): Promise<BpmDetectionResult | null> {
        const buffer = player.audioBuffer;
        if (!buffer) return null;
        // Yield a tick so React renders the "Analyzing..." state before CPU work.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        if (scope === "selection" && selectionRangeMs) {
            return detectBpmFromAudioBuffer(buffer, {
                startMs: selectionRangeMs.startMs,
                endMs: selectionRangeMs.endMs,
                audioOffsetMs: effectiveAudioOffset,
            });
        }
        return detectBpmFromAudioBuffer(buffer, {
            audioOffsetMs: effectiveAudioOffset,
        });
    }

    function handleChangeMapAudioOffset(offsetMs: number) {
        if (!activeMapOffsetKey) return;
        const clamped = clampAudioOffset(offsetMs);
        setMapAudioOffsets((prev) =>
            prev[activeMapOffsetKey] === clamped
                ? prev
                : { ...prev, [activeMapOffsetKey]: clamped },
        );
    }

    function handleResetMapAudioOffset() {
        if (!activeMapOffsetKey) return;
        setMapAudioOffsets((prev) => {
            if (!(activeMapOffsetKey in prev)) return prev;
            const next = { ...prev };
            delete next[activeMapOffsetKey];
            return next;
        });
    }

    function handleChangeLibraryAudioOffset(
        libraryKind: string,
        offsetMs: number,
    ) {
        const clamped = clampAudioOffset(offsetMs);
        setSettings((prev) => ({
            ...prev,
            ...(libraryKind === "osu-stable"
                ? { stableAudioOffsetMs: clamped }
                : {}),
            libraryAudioOffsets: {
                ...prev.libraryAudioOffsets,
                [libraryKind]: clamped,
            },
        }));
    }

    function seedImportedMapOffsets(
        mapPaths: readonly string[],
        sourceGameKind: string,
        targetLibraryKind: string,
    ) {
        if (mapPaths.length === 0 || sourceGameKind === targetLibraryKind) {
            return;
        }
        const sourceDefault = defaultAudioOffsetForLibrary(
            sourceGameKind,
            settings.libraryAudioOffsets,
        );
        const targetDefault = defaultAudioOffsetForLibrary(
            targetLibraryKind,
            settings.libraryAudioOffsets,
        );
        if (sourceDefault === targetDefault) return;

        setMapAudioOffsets((prev) => {
            const next = { ...prev };
            for (const p of mapPaths) {
                next[normalizeMapAudioOffsetKey(p)] = sourceDefault;
            }
            return next;
        });
    }

    useEffect(() => {
        player.setAudioOffset(effectiveAudioOffset);
        if (player.playing) {
            clicker.reset(player.timeMs());
            metronome.reset();
        }
    }, [player, clicker, metronome, effectiveAudioOffset]);

    // If notes change while playing (edit, undo, redo), reschedule upcoming clicks
    useEffect(() => {
        if (!player.playing) return;
        clicker.reset(player.timeMs());
        metronome.reset();
    }, [chart.notes, player, clicker]);

    useEffect(() => {
        if (session === null) return;
        void clicker.ensureChartHitsounds(chart);
    }, [
        session?.mapPath,
        chart.notes,
        chart.timingPoints,
        chart.svPoints,
        clicker,
    ]);

    useEffect(() => {
        if (!player.playing) return;
        clicker.reset(player.timeMs());
    }, [settings.mapHitsoundsOn, player, clicker]);

    // While playing, keep hitsounds & metronome scheduled via a lightweight timer
    // (off the rAF compositor) and refresh React UI chrome at ~12 Hz.
    // Field drives its own canvas directly at full maxFps from `player`.
    useEffect(() => {
        if (!playing) return;
        let lastUiSync = performance.now();
        const id = window.setInterval(() => {
            if (!player.playing) return;
            const songMs = player.timeMs();
            timeRef.current = songMs;
            if (clicksOnRef.current) {
                clicker.tick(
                    chartRef.current,
                    clickOffsetRef.current,
                    mapHitsoundsOnRef.current,
                );
            }
            if (metronomeOnRef.current) {
                metronome.tick(
                    chartRef.current.timingPoints,
                    clickOffsetRef.current,
                );
            }
            const now = performance.now();
            if (now - lastUiSync >= 85) {
                lastUiSync = now;
                setTime(songMs);
            }
        }, 16);
        return () => {
            window.clearInterval(id);
            clicker.reset(0);
            metronome.reset();
        };
    }, [playing, player, clicker, metronome]);

    // Cancel pending keyboard holds if mode changes, playback starts, modal opens, or keybinds change
    useEffect(() => {
        clearHeldLanes();
    }, [keyboardMode, playing, chart.keyCount, keybindsOpen, keybinds]);

    // Shift + Wheel cycles common snaps (1/1..1/32) anywhere in the editor
    useEffect(() => {
        let accumulated = 0;
        function onShiftWheel(e: WheelEvent) {
            if (viewRef.current !== "editor") return;
            if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
            if (
                isVolumeHudHovered() ||
                (e.target as HTMLElement | null)?.closest?.(".volume-hud")
            ) {
                return;
            }
            // Windows/Chromium often maps Shift+Wheel to deltaX
            const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
            if (delta === 0) return;

            e.preventDefault();
            e.stopPropagation();
            accumulated += delta;
            while (Math.abs(accumulated) >= 100) {
                const dir: 1 | -1 = accumulated < 0 ? 1 : -1;
                setDivisor((prev) => cycleCommonSnap(prev, dir));
                accumulated -= Math.sign(accumulated) * 100;
            }
        }
        window.addEventListener("wheel", onShiftWheel, {
            passive: false,
            capture: true,
        });
        return () =>
            window.removeEventListener("wheel", onShiftWheel, {
                capture: true,
            });
    }, []);

    function isTextInput(target: HTMLElement): boolean {
        if (target.tagName === "TEXTAREA") return true;
        if (target.tagName !== "INPUT") return false;
        const type = (target as HTMLInputElement).type;
        return type !== "checkbox" && type !== "range" && type !== "button";
    }

    function isBoundToAny(
        e: KeyboardEvent,
        sc: Record<ShortcutAction, ShortcutCombo | null>,
    ): boolean {
        for (const combo of Object.values(sc)) {
            if (matchesShortcut(e, combo)) return true;
        }
        return false;
    }

    function onKeyDown(e: KeyboardEvent) {
        const otherModalOpen =
            keybindsOpenRef.current ||
            isSkinsOpen() ||
            isFlowModalOpen() ||
            isPluginsModalOpen() ||
            isAddLibraryOpen() ||
            isBatchMetadataOpen() ||
            isVersionHistoryOpen() ||
            isUnsavedPromptOpen() ||
            pendingLazerRef.current !== null ||
            refPickerOpenRef.current ||
            isMissingAudioOpen() ||
            sideModeRef.current === "playtest";

        if (
            !otherModalOpen &&
            !commandPaletteOpenRef.current &&
            !e.defaultPrevented &&
            matchesShortcut(e, shortcutsRef.current.openOptions)
        ) {
            e.preventDefault();
            setOptionsOpen((openNow) => !openNow);
            return;
        }

        if (
            !otherModalOpen &&
            !optionsOpenRef.current &&
            !e.defaultPrevented &&
            matchesShortcut(e, shortcutsRef.current.commandPalette)
        ) {
            e.preventDefault();
            setCommandPaletteOpen((openNow) => !openNow);
            return;
        }

        if (
            otherModalOpen ||
            optionsOpenRef.current ||
            commandPaletteOpenRef.current ||
            e.defaultPrevented
        ) {
            return;
        }

        const target = e.target as HTMLElement;
        const inText = isTextInput(target);
        const sc = shortcutsRef.current;

        const match = (
            action: ShortcutAction,
            allowModifiedInText = false,
        ): boolean => {
            const combo = sc[action];
            if (!combo || !matchesShortcut(e, combo)) return false;
            if (inText) {
                return allowModifiedInText && Boolean(combo.ctrl || combo.alt);
            }
            return true;
        };

        // Global shortcuts (work from Home, Library Explorer, and Editor
        if (match("newChart", true)) {
            e.preventDefault();
            requestNewChart();
            return;
        }

        if (viewRef.current !== "editor") return;

        // Toggle keyboard placement mode
        if (match("toggleKeyboardMode")) {
            e.preventDefault();
            target.blur();
            setKeyboardMode((on) => !on);
            return;
        }

        if (match("toggleHidePlayfield")) {
            e.preventDefault();
            target.blur();
            setPlayfieldHidden((hidden) => {
                const next = !hidden;
                if (next) {
                    clearHeldLanes();
                    setSelectAnchor(null);
                }
                return next;
            });
            return;
        }

        if (match("toggleHideNotes") && !playfieldHiddenRef.current) {
            e.preventDefault();
            target.blur();
            setNotesHidden((hidden) => !hidden);
            return;
        }

        // Shift+Space fallback for Play/Pause (handy when Space is a lane key, e.g. 7K)
        if (
            e.code === "Space" &&
            e.shiftKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !inText &&
            !isBoundToAny(e, sc)
        ) {
            e.preventDefault();
            target.blur();
            togglePlayRef.current();
            return;
        }

        // Escape cancels a pending Ctrl+A mark first; otherwise returns to Library Explorer
        if (e.code === "Escape" && !inText) {
            e.preventDefault();
            if (playfieldHiddenRef.current) {
                setPlayfieldHidden(false);
            } else if (selectAnchorRef.current !== null) {
                setSelectAnchor(null);
            } else {
                navigateToRef.current("library");
            }
            return;
        }

        // Save (commits focused text field first if triggered with Ctrl/Alt)
        if (match("save", true)) {
            e.preventDefault();
            if (inText) {
                target.blur();
                window.setTimeout(() => void saveRef.current(), 0);
            } else {
                void saveRef.current();
            }
            return;
        }

        // Close active map
        if (match("closeMap", true)) {
            e.preventDefault();
            requestCloseMapRef.current();
            return;
        }

        // Lane keys take precedence over plain keys when keyboard mode is ON
        if (
            keyboardModeRef.current &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !notesHiddenRef.current &&
            !e.shiftKey &&
            !inText
        ) {
            const lane = laneForKey(keybindsRef.current, e.code);
            if (lane !== -1) {
                e.preventDefault();
                if (e.code === "Space") target.blur();
                if (e.repeat) return;

                const current = playingRef.current
                    ? player.timeMs()
                    : timeRef.current;
                const t = snapTime(
                    chartRef.current.timingPoints,
                    current,
                    divisorRef.current,
                );
                if (t < 0) return;

                const activeMode = modeRef.current;
                const singlePlaceType: "rice" | "mine" | "lift" =
                    activeMode === "mine" || activeMode === "lift"
                        ? activeMode
                        : "rice";

                if (playingRef.current) {
                    recordActiveSnapIfCustom();
                    edit((c) =>
                        toggleNote(c, lane, t, c.sections, singlePlaceType),
                    );
                    return;
                }

                const existing = noteAt(chartRef.current.notes, lane, t, 1);
                if (existing) {
                    if (!isNoteLocked(chartRef.current.sections, existing)) {
                        edit((c) => removeNote(c, existing.id, c.sections));
                    }
                    return;
                }
                if (isTimeLocked(chartRef.current.sections, t)) return;

                if (activeMode === "mine" || activeMode === "lift") {
                    recordActiveSnapIfCustom();
                    edit((c) => addNote(c, lane, t, t, c.sections, activeMode));
                    return;
                }

                const next = { ...heldLanesRef.current, [lane]: t };
                heldLanesRef.current = next;
                setHeldLanes(next);
                return;
            }
        }

        if (inText) return;

        // Delete selected notes (+ Backspace fallback when Delete is default)
        if (
            !isEditingLocked() &&
            (match("deleteSelected") ||
                (e.code === "Backspace" &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.altKey &&
                    !e.shiftKey &&
                    sameCombo(sc.deleteSelected, { code: "Delete" }) &&
                    !isBoundToAny(e, sc)))
        ) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                deleteSelected();
            }
            return;
        }

        // Step forward / backward 1 snap
        if (target.tagName !== "SELECT" && target.tagName !== "INPUT") {
            if (match("stepForward")) {
                e.preventDefault();
                scrollStepRef.current(1);
                return;
            }
            if (match("stepBackward")) {
                e.preventDefault();
                scrollStepRef.current(-1);
                return;
            }
        }

        // Play / Pause
        if (target.tagName !== "SELECT" && match("playPause")) {
            e.preventDefault();
            target.blur();
            togglePlayRef.current();
            return;
        }

        // Playtest shortcuts
        if (match("playtestFromStart")) {
            e.preventDefault();
            target.blur();
            startPlaytestRef.current(0);
            return;
        }
        if (match("playtestFromCursor")) {
            e.preventDefault();
            target.blur();
            startPlaytestRef.current(timeRef.current);
            return;
        }

        // Reference map shortcuts
        if (match("toggleReferenceSync")) {
            if (sideModeRef.current === "reference") {
                e.preventDefault();
                target.blur();
                toggleReferenceSyncRef.current();
            }
            return;
        }
        if (match("toggleReference")) {
            e.preventDefault();
            target.blur();
            toggleReferenceModeRef.current();
            return;
        }

        // Tool modes
        if (target.tagName !== "SELECT") {
            if (match("modeEdit")) {
                e.preventDefault();
                setMode("edit");
                return;
            }
            if (match("modeRice")) {
                e.preventDefault();
                setMode("rice");
                return;
            }
            if (match("modeLn")) {
                e.preventDefault();
                setMode("ln");
                return;
            }

            if (match("modeRoll")) {
                if (allowedNoteTypesRef.current.includes("roll")) {
                    e.preventDefault();
                    setMode("roll");
                }
                return;
            }
            if (match("modeMine")) {
                if (allowedNoteTypesRef.current.includes("mine")) {
                    e.preventDefault();
                    setMode("mine");
                }
                return;
            }
            if (match("modeLift")) {
                if (allowedNoteTypesRef.current.includes("lift")) {
                    e.preventDefault();
                    setMode("lift");
                }
                return;
            }
        }

        // History
        if (match("undo")) {
            e.preventDefault();
            handleUndo();
            return;
        }
        if (
            match("redo") ||
            ((e.ctrlKey || e.metaKey) &&
                e.shiftKey &&
                !e.altKey &&
                e.code === "KeyZ" &&
                sameCombo(sc.redo, { code: "KeyY", ctrl: true }) &&
                !isBoundToAny(e, sc))
        ) {
            e.preventDefault();
            handleRedo();
            return;
        }

        // Bookmarks
        if (match("toggleBookmark")) {
            e.preventDefault();
            const now = playingRef.current ? player.timeMs() : timeRef.current;
            edit((c) => toggleBookmark(c, now));
            return;
        }
        if (match("prevBookmark")) {
            e.preventDefault();
            const now = playingRef.current ? player.timeMs() : timeRef.current;
            const bm = prevBookmark(chartRef.current.bookmarks, now);
            if (bm !== null) seekRef.current(bm);
            return;
        }
        if (match("nextBookmark")) {
            e.preventDefault();
            const now = playingRef.current ? player.timeMs() : timeRef.current;
            const bm = nextBookmark(chartRef.current.bookmarks, now);
            if (bm !== null) seekRef.current(bm);
            return;
        }

        // Selection & batch editing
        if (match("selectAll") && !isEditingLocked()) {
            e.preventDefault();
            setSelectAnchor(null);
            changeSelection(new Set(chartRef.current.notes.map((n) => n.id)));
            return;
        }

        if (match("deselect")) {
            e.preventDefault();
            setSelectAnchor(null);
            changeSelection(new Set());
            setRefSelectedIds(new Set());
            return;
        }

        if (match("selectRange") && !isEditingLocked()) {
            e.preventDefault();
            const point = getFieldPointerRef.current?.();
            if (!point) return;
            const anchor = selectAnchorRef.current;
            if (anchor === null) {
                setSelectAnchor({ lane: point.lane, time: point.time });
            } else {
                completeAnchorSelect(point);
            }
            return;
        }

        if (match("copy")) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                copySelected();
            } else if (
                sideModeRef.current === "reference" &&
                refSelectedIdsRef.current.size > 0
            ) {
                e.preventDefault();
                copyReferenceNotes();
            }
            return;
        }

        if (match("cut") && !isEditingLocked()) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                cutSelected();
            }
            return;
        }
        if (match("paste") && !isEditingLocked()) {
            if (clipboardRef.current.length > 0) {
                e.preventDefault();
                pasteAtCurrent();
            }
            return;
        }
        if (match("mirror") && !isEditingLocked()) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                mirrorSelected();
            }
            return;
        }
        if (match("nudgeNotesUp") && !isEditingLocked()) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                nudgeSelectedBySnap(settings.upscroll ? -1 : 1);
            }
            return;
        }
        if (match("nudgeNotesDown") && !isEditingLocked()) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                nudgeSelectedBySnap(settings.upscroll ? 1 : -1);
            }
            return;
        }
        if (match("toggleHoldType") && !isEditingLocked()) {
            if (
                selectedIdsRef.current.size > 0 &&
                allowedNoteTypesRef.current.includes("roll")
            ) {
                e.preventDefault();
                toggleSelectedHoldType();
            }
            return;
        }
        if (match("toggleFake") && !isEditingLocked()) {
            if (
                selectedIdsRef.current.size > 0 &&
                allowedNoteTypesRef.current.includes("roll")
            ) {
                e.preventDefault();
                toggleSelectedFake();
            }
            return;
        }

        // Direct snap shortcuts (Shift+1..9, Shift+0)
        if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const snapTarget = directSnapForKeyCode(e.code);
            if (snapTarget !== null) {
                e.preventDefault();
                setDivisor(snapTarget);
            }
        }
    }

    function onKeyUp(e: KeyboardEvent) {
        if (
            keybindsOpenRef.current ||
            refPickerOpenRef.current ||
            isFlowModalOpen() ||
            commandPaletteOpenRef.current ||
            optionsOpenRef.current ||
            pendingLazerRef.current !== null ||
            isSkinsOpen() ||
            isMissingAudioOpen() ||
            isPluginsModalOpen() ||
            playfieldHiddenRef.current ||
            sideModeRef.current === "playtest" ||
            viewRef.current !== "editor"
        ) {
            return;
        }
        const lane = laneForKey(keybindsRef.current, e.code);
        if (lane === -1) return;

        const startTime = heldLanesRef.current[lane];
        if (startTime === undefined) return;

        const next = { ...heldLanesRef.current };
        delete next[lane];
        heldLanesRef.current = next;
        setHeldLanes(next);

        const endTime = snapTime(
            chartRef.current.timingPoints,
            timeRef.current,
            divisorRef.current,
        );
        const start = Math.min(startTime, endTime);
        const end = Math.max(startTime, endTime);
        if (start >= 0) {
            const holdType = modeRef.current === "roll" ? "roll" : undefined;
            recordActiveSnapIfCustom();
            edit((c) => addNote(c, lane, start, end, c.sections, holdType));
        }
    }

    const onKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
    onKeyDownRef.current = onKeyDown;
    const onKeyUpRef = useRef<(e: KeyboardEvent) => void>(() => {});
    onKeyUpRef.current = onKeyUp;

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => onKeyDownRef.current(e);
        const handleKeyUp = (e: KeyboardEvent) => onKeyUpRef.current(e);
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", clearHeldLanes);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", clearHeldLanes);
        };
    }, []);

    // Suppress native browser shortcuts & context menus not handled by Hiro
    useEffect(() => installBrowserGuard(), []);

    function defaultEditableLibraryId(): string {
        if (
            defaultTargetLibraryId &&
            editableLibraries.some((l) => l.id === defaultTargetLibraryId)
        ) {
            return defaultTargetLibraryId;
        }
        return (
            editableLibraries.find((l) => l.id === HIRO_LIBRARY_ID)?.id ??
            editableLibraries[0]?.id ??
            HIRO_LIBRARY_ID
        );
    }

    function promptLazerAction(
        mode: "open" | "clone-only",
        library: LibrarySource,
        info: {
            mapPath: string;
            title: string;
            diffName: string;
            keyCount: number;
        },
    ) {
        setLazerTargetLibId(defaultEditableLibraryId());
        setPendingLazerAction({ mode, library, ...info });
    }

    async function handleCloneLazerAndMaybeOpen(openAfterClone: boolean) {
        const action = pendingLazerRef.current;
        if (!action) return;
        const targetLibrary = editableLibraries.find(
            (l) => l.id === lazerTargetLibId,
        );
        if (!targetLibrary) return;

        setCloningLazer(true);
        try {
            const cloned = await cloneLazerBeatmapset(
                action.mapPath,
                targetLibrary.rootPath,
            );
            const addedEntries: LibraryMapEntry[] = [];
            for (const osuPath of cloned.osuPaths) {
                try {
                    const text = await tauriFs.readText(osuPath);
                    const parsed = parseOsu(text);
                    addedEntries.push(
                        chartToLibraryEntry(
                            targetLibrary,
                            osuPath,
                            cloned.folderName,
                            parsed,
                        ),
                    );
                } catch {
                    // Skip non-mania diffs
                }
            }
            if (addedEntries.length > 0) {
                upsertLibraryEntries(addedEntries);
            }

            setPendingLazerAction(null);

            if (openAfterClone) {
                await openMapByPath(targetLibrary, cloned.openedMapPath);
                showStageToast(
                    `Copied to ${targetLibrary.name} — ready to edit`,
                    "ok",
                );
            } else {
                revealSetInExplorer(targetLibrary.id, cloned.folderName);
                setView("library");
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Copy from osu!lazer",
                kind: "error",
            });
        } finally {
            setCloningLazer(false);
        }
    }

    function handleCloneLazerSet(set: BeatmapSetGroup) {
        const lib = libraries.find((l) => l.id === set.libraryId);
        const first = set.difficulties[0];
        if (!lib || !first) return;
        promptLazerAction("clone-only", lib, {
            mapPath: first.mapPath,
            title: set.title,
            diffName: first.diffName,
            keyCount: first.keyCount,
        });
    }

    function handleUpdateNotesHitsound(patch: NoteHitsoundPatch) {
        if (selectedIds.size === 0) return;
        const next = updateNotesHitsound(chart, selectedIds, patch, sections);
        if (next !== chart) {
            edit((c) => updateNotesHitsound(c, selectedIds, patch, sections));
            void clicker.ensureChartHitsounds(next);
        }
        // Instant audible feedback when toggling additions
        if (patch.whistle === true) clicker.previewAddition("whistle");
        else if (patch.finish === true) clicker.previewAddition("finish");
        else if (patch.clap === true) clicker.previewAddition("clap");
    }

    function handleClearNotesHitsound() {
        if (selectedIds.size === 0) return;
        const next = clearNotesHitsound(chart, selectedIds, sections);
        if (next !== chart)
            edit((c) => clearNotesHitsound(c, selectedIds, sections));
    }

    function handlePreviewSelectedHitsound() {
        if (selectedIds.size === 0) return;
        const first = chart.notes.find((n) => selectedIds.has(n.id));
        if (!first) return;
        clicker.playNoteNow(chart, first, settings.mapHitsoundsOn);
    }

    async function handleImportHitsounds() {
        if (!session || session.readOnly) return;
        const picked = await open({
            multiple: true,
            title: "Import Hitsound Audio Files",
            filters: [
                {
                    name: "Audio files",
                    extensions: ["wav", "ogg", "mp3", "flac", "m4a"],
                },
            ],
        });
        if (!picked) return;
        const paths = Array.isArray(picked) ? picked : [picked];
        if (paths.length === 0) return;

        try {
            const imported = await importMapHitsounds(session.mapPath, paths);
            for (const item of imported) {
                clicker.registerMapSampleFile(item.relPath, item.fullPath);
            }
            setMapSampleFiles(clicker.listMapSampleFiles(chart.audioFile));

            // If 1 file was imported while notes are selected, assign and preview it directly
            if (imported.length === 1 && selectedIds.size > 0) {
                handleUpdateNotesHitsound({ filename: imported[0].relPath });
                void clicker.previewSampleFile(imported[0].relPath);
            } else if (imported.length > 0) {
                void clicker.previewSampleFile(imported[0].relPath);
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Import Hitsounds",
                kind: "error",
            });
        }
    }

    async function handleAssignBackgroundFromPath(sourceBgPath: string) {
        const activeSession = sessionRef.current;
        if (!activeSession) return;
        if (activeSession.readOnly) {
            showStageToast(
                "Read-only map — copy to an editable library to change background",
                "warn",
            );
            return;
        }
        try {
            const res = await copyBackgroundIntoMapDir(
                activeSession.mapPath,
                sourceBgPath,
            );
            edit((c) => setChartBackground(c, res.fileName));
            showStageToast(
                res.copied
                    ? `Background set: ${res.fileName} (copied to map folder)`
                    : `Background set: ${res.fileName}`,
                "ok",
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Background",
                kind: "error",
            });
        }
    }
    async function handlePickBackground() {
        const activeSession = sessionRef.current;
        if (!activeSession || activeSession.readOnly) return;
        const picked = await open({
            title: "Select Background Image",
            defaultPath: dirName(activeSession.mapPath),
            filters: [
                {
                    name: "Images",
                    extensions: ["jpg", "jpeg", "png", "webp", "bmp"],
                },
            ],
        });
        if (!picked || Array.isArray(picked)) return;
        await handleAssignBackgroundFromPath(picked);
    }

    function handleRemoveBackground() {
        const activeSession = sessionRef.current;
        if (!activeSession || activeSession.readOnly) return;
        if (!chartRef.current.backgroundFile) return;
        edit((c) => setChartBackground(c, undefined));
        showStageToast("Background removed — Ctrl+Z to undo", "ok");
    }

    async function handleApplyBackgroundToSiblings() {
        const activeSession = sessionRef.current;
        if (!activeSession || activeSession.readOnly) return;
        if (activeSession.format !== "osu" && activeSession.format !== "qua") {
            return;
        }
        const library = libraries.find((l) => l.id === activeSession.libraryId);
        if (!library) return;

        const siblingPaths = await listSiblingBackgroundMaps(
            tauriFs,
            activeSession.mapPath,
            activeSession.format,
        );
        if (siblingPaths.length === 0) {
            showStageToast(
                "No sibling difficulties found in this folder",
                "ok",
            );
            return;
        }

        const currentBg = chartRef.current.backgroundFile?.trim() || undefined;
        const confirmed = await ask(
            currentBg
                ? `Set "${currentBg}" as the background for ${siblingPaths.length} sibling ${siblingPaths.length === 1 ? "difficulty" : "difficulties"} in this folder?`
                : `Remove the background from ${siblingPaths.length} sibling ${siblingPaths.length === 1 ? "difficulty" : "difficulties"} in this folder? (Image files on disk will not be deleted.)`,
            { title: "Hiro — Apply Background to Set", kind: "info" },
        );
        if (!confirmed) return;

        const targets = [];
        for (const p of siblingPaths) {
            const rel = relativePathInside(library.rootPath, p);
            if (rel === null) continue;
            const backupDir = await backupDirFor(library.id, rel);
            targets.push({ mapPath: p, backupDir });
        }

        const summary = await applyBackgroundToSiblings(
            tauriFs,
            targets,
            currentBg,
            new Date(),
        );
        if (summary.errors.length > 0) {
            await message(summary.errors.join("\n"), {
                title: "Hiro — Apply Background",
                kind: "warning",
            });
        }
        showStageToast(
            summary.updatedPaths.length > 0
                ? `Updated background on ${summary.updatedPaths.length} sibling ${summary.updatedPaths.length === 1 ? "difficulty" : "difficulties"}`
                : "All sibling difficulties already match",
            "ok",
        );
    }

    function openFromExplorer(entry: LibraryMapEntry) {
        const library = libraries.find((l) => l.id === entry.libraryId);
        if (!library) return;

        const targetKey = mapEntryKey(entry);
        if (session && session.entryKey === targetKey) {
            setView("editor");
            return;
        }

        if (library.kind === "osu-lazer") {
            guardUnsaved(() =>
                promptLazerAction("open", library, {
                    mapPath: entry.mapPath,
                    title: entry.title,
                    diffName: entry.diffName,
                    keyCount: entry.keyCount,
                }),
            );
            return;
        }

        guardUnsaved(
            () =>
                void openMapByPath(library, entry.mapPath, {
                    chartIndex: entry.chartIndex,
                    keyCount: entry.keyCount,
                    diffName: entry.diffName,
                    entryKey: targetKey,
                }),
        );
    }

    function openFromRecent(entry: RecentMapEntry) {
        const library =
            libraries.find((l) => l.id === entry.libraryId) ??
            findLibraryForPath(libraries, entry.mapPath)?.library;
        if (!library) {
            void message(
                "The library for this map is no longer configured. Add its folder again to open it.",
                { title: "Hiro", kind: "info" },
            );
            return;
        }

        const targetKey = mapEntryKey(entry);
        if (session && session.entryKey === targetKey) {
            setView("editor");
            return;
        }

        guardUnsaved(
            () =>
                void openMapByPath(library, entry.mapPath, {
                    chartIndex: entry.chartIndex,
                    keyCount: entry.keyCount,
                    diffName: entry.diffName,
                    entryKey: targetKey,
                }),
        );
    }

    const activeSessionSummary = session
        ? {
              mapPath: session.mapPath,
              title: chart.metadata.title,
              diffName: chart.metadata.diffName,
              keyCount: chart.keyCount,
              dirty,
              chartIndex: session.chartIndex,
              entryKey: session.entryKey,
          }
        : null;

    const paletteCommands = useMemo(() => {
        if (!commandPaletteOpen) return [];
        return buildPaletteCommands({
            view,
            shortcuts,
            scanning,
            libraries,
            session,
            chart,
            dirty,
            settings,
            playing,
            sideMode,
            refMap,
            refSync,
            mode,
            allowedNoteTypes,
            keyboardMode,
            canUndo: history.past.length > 0,
            canRedo: history.future.length > 0,
            selectedCount: validSelectedIds.size,
            notesHidden,
            playfieldHidden,
            hasClipboard: clipboard.length > 0,
            selectedHasHold,
            selectedHasRice,
            activeFormat,
            svPreview,
            sectionsCount: sections.length,
            inspectorOpen,
            pluginsOpen,
            pluginCatalog,
            actions: {
                navigateTo,
                resumeEditor: () => setView("editor"),
                requestNewChart,
                openFromFileDialog: () => void openFromFileDialog(),
                addLibraryFolder: () => void addLibraryFolder(),
                rescanLibraries: () => void rescanLibraries(),
                saveAndExitMap: (returnToHub) =>
                    void saveAndExitMap(returnToHub),
                openOptions: () => setOptionsOpen(true),
                openSkins: () => setSkinsOpen(true),
                openKeybinds: () => setKeybindsOpen(true),
                showVolumeHud: () => showVolumeHud("master"),
                setSetting,
                shuffleLibraryOrder: () => {
                    reshuffleRandomSeed();
                    setSetting("librarySortBy", "random");
                },
                toggleHideLazerStableLinks: () =>
                    void handleToggleHideLazerStableLinks(
                        !settings.hideLazerStableLinks,
                    ),

                save: () => void save(),
                requestNewDifficulty,
                openRateCreator: openRateCreatorForActive,
                openExport: () => void openExportForActiveSession(),
                openVersionHistory,
                openMapFolder: () => {
                    if (session) void handleOpenFolder(session.mapPath, true);
                },
                requestCloseMap: () => requestCloseMap(true),
                togglePlay,
                startPlaytestFromCursor: () => startPlaytest(timeRef.current),
                startPlaytestFromStart: () => startPlaytest(0),
                toggleReferenceMode,
                openReferencePicker: () => setRefPickerOpen(true),
                toggleReferenceSync,
                alignReferenceRedLine: () => {
                    if (!refMap) return;
                    const offset = computeRedLineAlignOffset(
                        chart,
                        refMap.chart,
                    );
                    setRefSync((prev) => setReferenceOffset(prev, offset));
                },
                toggleBookmarkAtCursor: () => toggleBookmarkAt(),
                jumpBookmark,
                seekToStart: () => seek(0),
                setMode,
                toggleKeyboardMode: () => setKeyboardMode((on) => !on),
                undo: handleUndo,
                redo: handleRedo,
                selectAllNotes: () =>
                    changeSelection(new Set(chart.notes.map((n) => n.id))),
                clearSelection: () => {
                    setSelectAnchor(null);
                    changeSelection(new Set());
                },
                copySelected,
                cutSelected,
                pasteAtCurrent,
                deleteSelected,
                nudgeSelected: nudgeSelectedBySnap,
                toggleSelectedHoldType,
                toggleSelectedFake,
                mirrorSelected,
                rotateSelected: (delta) =>
                    edit((c) =>
                        rotateNotes(
                            c,
                            selectedIdsRef.current,
                            delta,
                            c.sections,
                        ),
                    ),
                shuffleSelected: () =>
                    edit((c) =>
                        shuffleNotes(
                            c,
                            selectedIdsRef.current,
                            { avoidMinijacks: true, minJackDivisor: 4 },
                            c.sections,
                        ),
                    ),
                convertSelectedToFullLn: () =>
                    edit((c) =>
                        convertToFullLn(
                            c,
                            selectedIdsRef.current,
                            4,
                            c.sections,
                        ),
                    ),
                shortenSelectedLns: () =>
                    edit((c) =>
                        shortenLns(c, selectedIdsRef.current, 4, c.sections),
                    ),
                convertSelectedToRice: () =>
                    edit((c) =>
                        convertToRice(c, selectedIdsRef.current, c.sections),
                    ),
                toggleSvPreview: () => setSvPreview((v) => !v),
                addTimingPointAtCursor: () =>
                    edit((c) =>
                        addTimingPoint(
                            c,
                            playingRef.current
                                ? player.timeMs()
                                : timeRef.current,
                        ),
                    ),
                addSvPointAtCursor: () =>
                    edit((c) =>
                        addSvPoint(
                            c,
                            playingRef.current
                                ? player.timeMs()
                                : timeRef.current,
                        ),
                    ),
                addBreakAtCursor: () =>
                    edit((c) => {
                        const suggested = suggestBreakAt(
                            c,
                            timeRef.current,
                            maxTime,
                        );
                        return addBreak(c, suggested.start, suggested.end);
                    }),
                autoDetectBreaks: () => edit((c) => autoDetectBreaks(c)),
                convertToSsc: () => {
                    edit((c) => convertSmChartToSsc(c));
                    showStageToast(
                        "Converted to .ssc in memory — Ctrl+S to save as .ssc",
                        "ok",
                    );
                },
                addSectionAtCursor: () => {
                    const range = suggestSectionRange(
                        chartRef.current,
                        selectedIdsRef.current,
                        timeRef.current,
                        maxTime,
                    );
                    updateCurrentSections((prev) => addSection(prev, range));
                },
                setAllSectionsLocked: (locked) =>
                    updateCurrentSections((prev) =>
                        setAllSectionsLocked(prev, locked),
                    ),
                toggleNotesHidden: () => setNotesHidden((h) => !h),
                togglePlayfieldHidden: () =>
                    setPlayfieldHidden((h) => {
                        const next = !h;
                        if (next) {
                            clearHeldLanes();
                            setSelectAnchor(null);
                        }
                        return next;
                    }),
                toggleInspector: () => setInspectorOpen((o) => !o),
                togglePluginsDrawer: () => setPluginsOpen((o) => !o),
                openPluginsModal: () => setPluginsModalOpen(true),
                pickBackground: () => void handlePickBackground(),
                removeBackground: handleRemoveBackground,
                toggleClicks: () => {
                    setSetting("clicksOn", !settings.clicksOn);
                    clicker.reset(player.timeMs());
                },
                toggleMetronome: () => {
                    setSetting("metronomeOn", !settings.metronomeOn);
                    metronome.reset();
                },
                openPlugin: (pluginId) =>
                    pluginsPanelRef.current?.openPlugin(pluginId),
                runPluginNow: (pluginId) =>
                    pluginsPanelRef.current?.runPluginNow(pluginId),
            },
        });
    }, [
        commandPaletteOpen,
        view,
        shortcuts,
        scanning,
        libraries,
        session,
        chart,
        dirty,
        settings,
        playing,
        sideMode,
        refMap,
        refSync,
        mode,
        allowedNoteTypes,
        keyboardMode,
        history.past.length,
        history.future.length,
        validSelectedIds.size,
        notesHidden,
        playfieldHidden,
        clipboard.length,
        selectedHasHold,
        selectedHasRice,
        activeFormat,
        svPreview,
        maxTime,
        sections.length,
        inspectorOpen,
        pluginsOpen,
        pluginCatalog,
    ]);

    const commandPaletteModal = commandPaletteOpen && (
        <CommandPalette
            commands={paletteCommands}
            recentIds={recentCommandIds}
            editorQuickActions={
                view === "editor"
                    ? {
                          maxTimeMs: maxTime,
                          onSeek: seek,
                          onSetSnap: setDivisor,
                          onSetRate: (r) => setSetting("playbackRate", r),
                      }
                    : undefined
            }
            onRecordRecent={handleRecordRecentCommand}
            onClose={() => setCommandPaletteOpen(false)}
        />
    );

    const unsavedModal = unsavedModalProps !== null && (
        <UnsavedChangesModal {...unsavedModalProps} />
    );

    const rateCreatorModal = rateCreatorModalProps !== null && (
        <RateCreatorModal {...rateCreatorModalProps} />
    );

    const batchLibraryModal = batchMetadataModalProps !== null && (
        <BatchMetadataModal {...batchMetadataModalProps} />
    );

    const volumeOverlay = <VolumeOverlay {...volumeOverlayProps} />;

    const fpsOverlay = <FpsOverlay enabled={settings.showFpsCounter} />;

    const importModal = importModalProps !== null && (
        <ImportTargetModal {...importModalProps} />
    );

    const addLibraryModal = addLibraryModalProps !== null && (
        <AddLibraryModal {...addLibraryModalProps} />
    );

    const lazerOpenModal = pendingLazerAction !== null && (
        <div
            className="modal-backdrop"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget && !cloningLazer) {
                    setPendingLazerAction(null);
                }
            }}
        >
            <div className="modal-card batch-modal">
                <h3 className="batch-modal-title">
                    {pendingLazerAction.mode === "clone-only"
                        ? "Copy osu!lazer Beatmapset"
                        : "Open osu!lazer Map"}
                </h3>
                <p className="batch-modal-sub">
                    <strong>{pendingLazerAction.title}</strong> [
                    {pendingLazerAction.diffName}] (
                    {pendingLazerAction.keyCount}K). Editing files directly
                    inside osu!lazer&apos;s hash store would corrupt{" "}
                    <code>client.realm</code>.
                </p>

                <label className="field-row">
                    <span className="field-label">
                        Copy destination library
                    </span>
                    <select
                        value={lazerTargetLibId}
                        disabled={cloningLazer}
                        onChange={(e) => setLazerTargetLibId(e.target.value)}
                    >
                        {editableLibraries.map((lib) => (
                            <option key={lib.id} value={lib.id}>
                                {lib.name}
                            </option>
                        ))}
                    </select>
                </label>

                <div className="modal-actions">
                    <button
                        disabled={cloningLazer}
                        onClick={() => setPendingLazerAction(null)}
                    >
                        Cancel
                    </button>
                    {pendingLazerAction.mode === "open" && (
                        <button
                            disabled={cloningLazer}
                            onClick={() => {
                                const act = pendingLazerAction;
                                setPendingLazerAction(null);
                                void openMapByPath(act.library, act.mapPath);
                            }}
                        >
                            Open Read-Only
                        </button>
                    )}
                    <button
                        className="btn-primary"
                        disabled={
                            cloningLazer || editableLibraries.length === 0
                        }
                        onClick={() =>
                            void handleCloneLazerAndMaybeOpen(
                                pendingLazerAction.mode === "open",
                            )
                        }
                    >
                        {cloningLazer
                            ? "Copying…"
                            : pendingLazerAction.mode === "open"
                              ? "Copy & Edit"
                              : "Copy Set"}
                    </button>
                </div>
            </div>
        </div>
    );

    const missingAudioModal = missingAudioModalProps !== null && (
        <MissingAudioModal {...missingAudioModalProps} />
    );

    const newChartModal = newChartModalProps !== null && (
        <NewChartModal {...newChartModalProps} />
    );

    const newDifficultyModal = newDifficultyModalProps !== null && (
        <NewDifficultyModal {...newDifficultyModalProps} />
    );

    const keybindsModal = keybindsOpen && (
        <KeybindsModal
            initialKeyCount={chart.keyCount}
            laneKeybinds={settings.laneKeybinds}
            shortcuts={settings.shortcuts}
            onChangeLaneKeybinds={(next) => setSetting("laneKeybinds", next)}
            onChangeShortcuts={(next) => setSetting("shortcuts", next)}
            onClose={() => setKeybindsOpen(false)}
        />
    );

    const optionsModal = optionsOpen && (
        <OptionsModal
            {...optionsLibraryProps}
            settings={settings}
            skins={allSkins}
            onChange={setSetting}
            onToggleClicks={(enabled) => {
                setSetting("clicksOn", enabled);
                clicker.reset(player.timeMs());
            }}
            onToggleMetronome={(enabled) => {
                setSetting("metronomeOn", enabled);
                metronome.reset();
            }}
            onChangeLibraryAudioOffset={handleChangeLibraryAudioOffset}
            onOpenSkins={() => setSkinsOpen(true)}
            onOpenKeybinds={() => setKeybindsOpen(true)}
            onClose={() => setOptionsOpen(false)}
        />
    );

    const referencePickerModal = refPickerOpen && (
        <ReferencePickerModal
            activeTitle={chart.metadata.title}
            activeEntryKey={session?.entryKey ?? null}
            currentRefEntryKey={refMap?.entryKey ?? null}
            loading={refLoading}
            libraryMaps={libraryMaps}
            externalFile={pendingRefFile}
            onClearExternalFile={() => setPendingRefFile(null)}
            onLoadSiblings={loadReferenceSiblings}
            onSelectTarget={(target) => void loadReferenceTarget(target)}
            onBrowseFile={() => void browseReferenceFile()}
            onClose={() => {
                setPendingRefFile(null);
                setRefPickerOpen(false);
            }}
        />
    );

    const skinsModal = skinsOpen && <SkinsModal {...skinsModalProps} />;

    const versionHistoryModal = versionHistoryModalProps !== null && (
        <VersionHistoryModal {...versionHistoryModalProps} />
    );

    const exportModal = exportModalProps !== null && (
        <ExportModal {...exportModalProps} />
    );

    const pluginsModal = pluginsModalOpen && (
        <PluginsModal {...pluginsModalProps} />
    );

    const dropOverlay = dropOverlayMessage !== null && (
        <div className="drop-overlay">
            <div className="drop-overlay-card">{dropOverlayMessage}</div>
        </div>
    );

    if (view === "home") {
        return (
            <>
                <HomeView
                    {...homeViewLibraryProps}
                    {...homeViewFlowProps}
                    openingPath={openingPath}
                    activeSession={activeSessionSummary}
                    masterVolume={settings.masterVolume}
                    masterMuted={settings.masterMuted}
                    onShowVolume={() => showVolumeHud("master")}
                    onStepVolume={(dir, fine) =>
                        stepVolume("master", dir, fine)
                    }
                    optionsShortcut={formatShortcut(shortcuts.openOptions)}
                    onOpenOptions={() => setOptionsOpen(true)}
                    onSaveAndCloseSession={() => void saveAndExitMap(false)}
                    onOpenRecent={openFromRecent}
                    onResumeEditor={() => setView("editor")}
                />
                {volumeOverlay}
                {unsavedModal}
                {importModal}
                {dropOverlay}
                {newChartModal}
                {missingAudioModal}
                {addLibraryModal}
                {lazerOpenModal}
                {optionsModal}
                {keybindsModal}
                {skinsModal}
                {fpsOverlay}
                {commandPaletteModal}
            </>
        );
    }

    if (view === "library") {
        return (
            <>
                <LibraryView
                    {...libraryViewProps}
                    {...libraryViewFlowProps}
                    openingPath={openingPath}
                    activeSession={activeSessionSummary}
                    optionsShortcut={formatShortcut(shortcuts.openOptions)}
                    previewVolume={effectiveMusicVolume}
                    masterVolume={settings.masterVolume}
                    masterMuted={settings.masterMuted}
                    onShowVolume={() => showVolumeHud("master")}
                    onStepVolume={(dir, fine) =>
                        stepVolume("master", dir, fine)
                    }
                    onOpenOptions={() => setOptionsOpen(true)}
                    onCloneLazerSet={handleCloneLazerSet}
                    onSaveAndCloseSession={() => void saveAndExitMap(false)}
                    onGoHome={() => navigateTo("home")}
                    onResumeEditor={() => setView("editor")}
                    onOpenMap={openFromExplorer}
                />
                {volumeOverlay}
                {unsavedModal}
                {importModal}
                {dropOverlay}
                {newChartModal}
                {missingAudioModal}
                {addLibraryModal}
                {exportModal}
                {lazerOpenModal}
                {optionsModal}
                {keybindsModal}
                {skinsModal}
                {fpsOverlay}
                {batchLibraryModal}
                {commandPaletteModal}
                {rateCreatorModal}
            </>
        );
    }

    return (
        <main className="app">
            <TopBar
                dirty={dirty}
                hasSession={session !== null}
                libraryName={
                    session
                        ? isPendingSscUpgrade
                            ? `${session.libraryName} · .sm → .ssc`
                            : session.readOnly
                              ? `${session.libraryName} · Read-only`
                              : session.libraryName
                        : undefined
                }
                mapper={chart.metadata.mapper}
                title={chart.metadata.title}
                diffName={chart.metadata.diffName}
                keyCount={chart.keyCount}
                noteCount={chart.notes.length}
                selectedCount={validSelectedIds.size}
                canUndo={history.past.length > 0}
                canRedo={history.future.length > 0}
                inspectorOpen={inspectorOpen}
                shortcuts={shortcuts}
                playtestActive={sideMode === "playtest"}
                pluginsOpen={pluginsOpen}
                canOpenMapFolder={
                    session !== null && session.libraryKind !== "osu-lazer"
                }
                {...topBarFlowProps}
                onOpenCommandPalette={() => setCommandPaletteOpen(true)}
                onOpenMapFolder={() => {
                    if (session) void handleOpenFolder(session.mapPath, true);
                }}
                onTogglePlugins={() => setPluginsOpen((o) => !o)}
                onOpenVersionHistory={openVersionHistory}
                onTogglePlaytest={() => {
                    if (sideMode === "playtest") exitPlaytest(timeRef.current);
                    else startPlaytest(timeRef.current);
                }}
                referenceActive={sideMode === "reference"}
                onToggleReference={toggleReferenceMode}
                onSaveAndExit={() => void saveAndExitMap(true)}
                onCloseMap={() => requestCloseMap(true)}
                onGoHome={() => navigateTo("home")}
                onOpenLibrary={() => navigateTo("library")}
                onOpenOptions={() => setOptionsOpen(true)}
                onSave={() => void save()}
                onUndo={handleUndo}
                onRedo={handleRedo}
                onToggleInspector={() => setInspectorOpen((o) => !o)}
            />

            <div className="workspace">
                <ToolRail
                    mode={mode}
                    supportedTypes={allowedNoteTypes}
                    keyboardMode={keyboardMode}
                    selectedCount={
                        notesHidden || playfieldHidden
                            ? 0
                            : validSelectedIds.size
                    }
                    hasSelectedHolds={
                        notesHidden || playfieldHidden ? false : selectedHasHold
                    }
                    hasSelectedRices={
                        notesHidden || playfieldHidden ? false : selectedHasRice
                    }
                    shortcuts={shortcuts}
                    notesHidden={notesHidden}
                    onToggleHideNotes={() => setNotesHidden((h) => !h)}
                    onToggleFake={toggleSelectedFake}
                    onModeChange={setMode}
                    onToggleKeyboard={() => setKeyboardMode((on) => !on)}
                    onToggleHoldType={toggleSelectedHoldType}
                    onMirror={mirrorSelected}
                    onDelete={deleteSelected}
                />

                <div className="stage">
                    {background && (
                        <img
                            className="stage-bg"
                            src={background.image.src}
                            alt=""
                            draggable={false}
                        />
                    )}
                    {videoPath && settings.videoEnabled && (
                        <StageVideo
                            videoPath={videoPath}
                            videoOffsetMs={chart.videoOffsetMs ?? 0}
                            player={player}
                            timeMs={time}
                            playing={playing}
                            playtestActive={sideMode === "playtest"}
                            playbackRate={settings.playbackRate}
                            seekVersion={seekVersion}
                            onAvailabilityChange={setVideoAvailable}
                        />
                    )}
                    {(background ||
                        (videoPath &&
                            settings.videoEnabled &&
                            videoAvailable)) &&
                        settings.backgroundDim > 0 &&
                        !playfieldHidden && (
                            <div
                                className="stage-bg-dim"
                                style={{
                                    opacity: Math.min(
                                        1,
                                        Math.max(0, settings.backgroundDim),
                                    ),
                                }}
                            />
                        )}
                    {sideMode === "playtest" && (
                        <PlaytestBar
                            playbackRate={settings.playbackRate}
                            pxPerMs={settings.playtestPxPerMs}
                            svOn={settings.playtestSvOn}
                            judgmentMode={settings.playtestJudgmentMode}
                            customWindows={settings.playtestCustomWindows}
                            mapOd={chart.difficulty?.od ?? 8}
                            startTimeMs={playtestRun.startTimeMs}
                            hitsoundsOn={settings.playtestHitsoundsOn}
                            autoOn={playtestAuto}
                            onToggleAuto={() => setPlaytestAuto((a) => !a)}
                            onToggleHitsounds={(on) =>
                                setSetting("playtestHitsoundsOn", on)
                            }
                            onChangeSpeed={(v) =>
                                setSetting("playtestPxPerMs", v)
                            }
                            onToggleSv={(on) => setSetting("playtestSvOn", on)}
                            onChangeJudgmentMode={(m) =>
                                setSetting("playtestJudgmentMode", m)
                            }
                            onChangeCustomWindows={(w) =>
                                setSetting("playtestCustomWindows", w)
                            }
                            onRestart={(fromMs) => startPlaytest(fromMs)}
                            onExit={() => exitPlaytest(timeRef.current)}
                        />
                    )}
                    {sideMode === "reference" && !playfieldHidden && (
                        <ReferenceBar
                            refMap={refMap}
                            sync={refSync}
                            effectiveTimeMs={effectiveReferenceTime(
                                refSync,
                                time,
                            )}
                            selectedCount={refSelectedIds.size}
                            svOn={settings.referenceSvOn}
                            opacity={settings.referenceOpacity}
                            loading={refLoading}
                            shortcuts={shortcuts}
                            onOpenPicker={() => setRefPickerOpen(true)}
                            onToggleSync={toggleReferenceSync}
                            onChangeOffset={(ms) =>
                                setRefSync((prev) =>
                                    setReferenceOffset(prev, ms),
                                )
                            }
                            onAlignRedLine={() => {
                                if (!refMap) return;
                                const offset = computeRedLineAlignOffset(
                                    chart,
                                    refMap.chart,
                                );
                                setRefSync((prev) =>
                                    setReferenceOffset(prev, offset),
                                );
                            }}
                            onToggleSv={(on) => setSetting("referenceSvOn", on)}
                            onChangeOpacity={(v) =>
                                setSetting("referenceOpacity", v)
                            }
                            onCopySelected={copyReferenceNotes}
                            onClose={toggleReferenceMode}
                        />
                    )}

                    {notesHidden && !playfieldHidden && (
                        <div
                            className="stage-mode-bar"
                            role="status"
                            aria-label="Notes hidden"
                        >
                            <div className="side-pane-left">
                                <span className="pill accent">
                                    NOTES HIDDEN
                                </span>
                                <span className="side-pane-meta">
                                    Editing locked — inspect waveform
                                </span>
                            </div>
                            <div className="side-pane-controls">
                                <button
                                    className="btn-compact"
                                    title={`Show notes (${formatShortcut(shortcuts.toggleHideNotes) || "Tab"})`}
                                    onClick={(e) => {
                                        e.currentTarget.blur();
                                        setNotesHidden(false);
                                    }}
                                >
                                    Show notes (
                                    {formatShortcut(
                                        shortcuts.toggleHideNotes,
                                    ) || "Tab"}
                                    )
                                </button>
                            </div>
                        </div>
                    )}

                    {playfieldHidden && (
                        <div
                            style={{
                                position: "absolute",
                                top: 10,
                                right: 10,
                                zIndex: 12,
                                opacity: 0.72,
                            }}
                        >
                            <button
                                className="btn-compact"
                                title={`Show playfield (${formatShortcut(shortcuts.toggleHidePlayfield) || "Shift+Tab"})`}
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    setPlayfieldHidden(false);
                                }}
                            >
                                Show playfield (
                                {formatShortcut(
                                    shortcuts.toggleHidePlayfield,
                                ) || "Shift+Tab"}
                                )
                            </button>
                        </div>
                    )}

                    {!playfieldHidden && (
                        <div className="stage-columns">
                            <div className="stage-pane">
                                <Field
                                    chart={chart}
                                    currentTime={time}
                                    pxPerMs={settings.pxPerMs}
                                    snapDivisor={divisor}
                                    waveform={waveformState}
                                    mode={mode}
                                    skin={editorSkinCtx}
                                    upscroll={settings.upscroll}
                                    selectedIds={validSelectedIds}
                                    selectionAnchor={selectAnchor ?? undefined}
                                    pointerGetterRef={getFieldPointerRef}
                                    background={background?.image}
                                    svTrack={svTrack}
                                    preferredLaneWidth={editorLaneWidth}
                                    backgroundDim={settings.backgroundDim}
                                    spectrogram={spectrogramState}
                                    transparentBackdrop
                                    extraGhosts={
                                        notesHidden ? undefined : keyboardGhosts
                                    }
                                    sections={sections}
                                    hideNotes={notesHidden}
                                    fieldOpacity={settings.fieldOpacity}
                                    player={player}
                                    snapColors={settings.snapColors}
                                    showTimingLines={settings.showTimingLines}
                                    playing={
                                        playing ||
                                        (sideMode === "playtest" &&
                                            session !== null)
                                    }
                                    onPlace={(lane, start, end, noteType) => {
                                        recordActiveSnapIfCustom();
                                        edit((c) =>
                                            addNote(
                                                c,
                                                lane,
                                                start,
                                                end,
                                                c.sections,
                                                noteType,
                                            ),
                                        );
                                    }}
                                    onPlaceRices={(lane, times, noteType) => {
                                        recordActiveSnapIfCustom();
                                        edit((c) =>
                                            addRices(
                                                c,
                                                lane,
                                                times,
                                                c.sections,
                                                noteType,
                                            ),
                                        );
                                    }}
                                    onResize={(id, release, holdType) => {
                                        recordActiveSnapIfCustom();
                                        edit((c) =>
                                            resizeNote(
                                                c,
                                                id,
                                                release,
                                                c.sections,
                                                holdType,
                                            ),
                                        );
                                    }}
                                    onMoveNotes={(
                                        ids,
                                        deltaLane,
                                        deltaTime,
                                    ) => {
                                        recordActiveSnapIfCustom();
                                        edit((c) =>
                                            moveNotes(
                                                c,
                                                ids,
                                                deltaLane,
                                                deltaTime,
                                                c.sections,
                                            ),
                                        );
                                    }}
                                    onRemove={(lane, t, halfMs) =>
                                        edit((c) => {
                                            const note = noteAt(
                                                c.notes,
                                                lane,
                                                t,
                                                halfMs,
                                            );
                                            return note
                                                ? removeNote(
                                                      c,
                                                      note.id,
                                                      c.sections,
                                                  )
                                                : c;
                                        })
                                    }
                                    onCompleteAnchorSelect={
                                        completeAnchorSelect
                                    }
                                    onDraggingChange={setFieldDragging}
                                    keyLabels={keyboardKeyLabels}
                                    activeLanes={activeLanes}
                                    onSelect={selectEditorNotes}
                                    onScroll={wheelScroll}
                                    onZoom={zoomStep}
                                />
                                <Minimap
                                    chart={chart}
                                    currentTime={time}
                                    maxTime={maxTime}
                                    pxPerMs={settings.pxPerMs}
                                    upscroll={settings.upscroll}
                                    sections={sections}
                                    skin={editorSkinCtx}
                                    player={player}
                                    playing={
                                        playing ||
                                        (sideMode === "playtest" &&
                                            session !== null)
                                    }
                                    invertScroll={settings.invertScroll}
                                    selectedIds={validSelectedIds}
                                    seekVersion={seekVersion}
                                    preferredLaneWidth={editorLaneWidth}
                                    ignorePointer={fieldDragging}
                                    onSeek={seek}
                                />

                                {(autosaveToast !== null ||
                                    externalChange !== null) && (
                                    <div className="stage-notices">
                                        {externalChange !== null && (
                                            <div
                                                className="stage-alert"
                                                role="status"
                                            >
                                                <span className="stage-alert-dot" />
                                                <span>
                                                    {externalChange ===
                                                    "missing"
                                                        ? "Map file was removed on disk"
                                                        : "Map file changed outside Hiro"}
                                                </span>
                                                {externalChange ===
                                                    "modified" && (
                                                    <button
                                                        className="btn-compact"
                                                        onClick={() =>
                                                            void reloadMapFromDisk()
                                                        }
                                                    >
                                                        Reload
                                                    </button>
                                                )}
                                                <button
                                                    className="btn-step"
                                                    title="Dismiss notice"
                                                    onClick={() =>
                                                        void dismissExternalNotice()
                                                    }
                                                >
                                                    ✕
                                                </button>
                                            </div>
                                        )}
                                        {autosaveToast !== null && (
                                            <div
                                                className={`stage-toast ${autosaveToast.kind}`}
                                                role="status"
                                            >
                                                <span className="stage-toast-dot" />
                                                <span>
                                                    {autosaveToast.text}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                            {sideMode === "playtest" && (
                                <PlaytestPane
                                    chart={chart}
                                    player={player}
                                    hasAudio={session !== null}
                                    startTimeMs={playtestRun.startTimeMs}
                                    runId={playtestRun.runId}
                                    maxTime={maxTime}
                                    skin={playtestSkinCtx}
                                    pxPerMs={settings.playtestPxPerMs}
                                    svOn={settings.playtestSvOn}
                                    judgmentMode={settings.playtestJudgmentMode}
                                    customWindows={
                                        settings.playtestCustomWindows
                                    }
                                    upscroll={settings.upscroll}
                                    playbackRate={settings.playbackRate}
                                    hitsoundsOn={settings.playtestHitsoundsOn}
                                    keybinds={keybinds}
                                    shortcuts={shortcuts}
                                    preferredLaneWidth={playtestLaneWidth}
                                    autoOn={playtestAuto}
                                    fieldOpacity={settings.fieldOpacity}
                                    onToggleAuto={() =>
                                        setPlaytestAuto((a) => !a)
                                    }
                                    onToggleReference={(finalMs) => {
                                        exitPlaytest(finalMs);
                                        toggleReferenceMode();
                                    }}
                                    onChangeSpeed={(v) =>
                                        setSetting("playtestPxPerMs", v)
                                    }
                                    onKeyHit={(note) =>
                                        clicker.playNoteNow(
                                            chartRef.current,
                                            note,
                                            mapHitsoundsOnRef.current,
                                        )
                                    }
                                    onRestart={(fromMs) =>
                                        startPlaytest(fromMs)
                                    }
                                    onSyncEditorTime={(ms) => {
                                        timeRef.current = ms;
                                        setTime(ms);
                                    }}
                                    onExit={(finalMs) => exitPlaytest(finalMs)}
                                />
                            )}
                            {sideMode === "reference" && (
                                <ReferencePane
                                    refMap={refMap}
                                    currentTime={effectiveReferenceTime(
                                        refSync,
                                        time,
                                    )}
                                    pxPerMs={settings.pxPerMs}
                                    snapDivisor={divisor}
                                    upscroll={settings.upscroll}
                                    invertScroll={settings.invertScroll}
                                    synced={refSync.synced}
                                    skin={referenceSkinCtx}
                                    svOn={settings.referenceSvOn}
                                    opacity={settings.referenceOpacity}
                                    selectedIds={refSelectedIds}
                                    preferredLaneWidth={referenceLaneWidth}
                                    seekVersion={
                                        refSync.synced
                                            ? seekVersion
                                            : refSeekVersion
                                    }
                                    player={player}
                                    playing={playing}
                                    offsetMs={refSync.offsetMs}
                                    onSelect={selectReferenceNotes}
                                    onSeek={seekReference}
                                    onEditorScroll={wheelScroll}
                                    fieldOpacity={settings.fieldOpacity}
                                    onStepIndependent={(dir) => {
                                        if (!refMap) return;
                                        const stepDir: 1 | -1 =
                                            settings.invertScroll
                                                ? dir === 1
                                                    ? -1
                                                    : 1
                                                : dir;
                                        setRefSync((prev) =>
                                            stepIndependentReferenceTime(
                                                prev,
                                                refMap.chart,
                                                divisor,
                                                stepDir,
                                                refMap.maxTimeMs,
                                            ),
                                        );
                                        setRefSeekVersion((v) => v + 1);
                                    }}
                                    onZoom={zoomStep}
                                    onOpenPicker={() => setRefPickerOpen(true)}
                                />
                            )}
                        </div>
                    )}
                </div>

                <PluginsPanel
                    drawerOpen={pluginsOpen}
                    catalog={pluginCatalog}
                    currentTime={time}
                    keyCount={chart.keyCount}
                    selectedCount={validSelectedIds.size}
                    hasSession={session !== null}
                    actionsRef={pluginsPanelRef}
                    onRunPlugin={handleRunPlugin}
                    onOpenManager={() => setPluginsModalOpen(true)}
                    onSeek={seek}
                    onSelectNotes={(ids) => changeSelection(new Set(ids))}
                    onOpenCreatedDiff={(mapPath) => {
                        const lib = session
                            ? libraries.find((l) => l.id === session.libraryId)
                            : undefined;
                        if (!lib) return;
                        guardUnsaved(() => void openMapByPath(lib, mapPath));
                    }}
                    onLoadCreatedInReference={(mapPath) =>
                        void loadReferenceTarget({ mapPath })
                    }
                    onClose={() => setPluginsOpen(false)}
                />

                {inspectorOpen && (
                    <Inspector
                        editor={{
                            chart,
                            chartFormat: activeFormat,
                            hasSession: session !== null,
                            currentTime: time,
                            maxTime,
                            currentDivisor: divisor,
                            selectedIds,
                            selectedCount: validSelectedIds.size,
                            onSeek: seek,
                        }}
                        view={{
                            settings,
                            playfieldHidden,
                            hidePlayfieldShortcut: formatShortcut(
                                shortcuts.toggleHidePlayfield,
                            ),
                            canEditBackground: Boolean(
                                session && !session.readOnly,
                            ),
                            canBatchBackground:
                                activeFormat === "osu" ||
                                activeFormat === "qua",
                            onChangeSetting: setSetting,
                            onToggleHidePlayfield: () =>
                                setPlayfieldHidden((h) => {
                                    const next = !h;
                                    if (next) {
                                        clearHeldLanes();
                                        setSelectAnchor(null);
                                    }
                                    return next;
                                }),
                            onPickBackground: () => void handlePickBackground(),
                            onRemoveBackground: handleRemoveBackground,
                            onApplyBackgroundToSiblings: () =>
                                void handleApplyBackgroundToSiblings(),
                            onOpenVersionHistory: openVersionHistory,
                        }}
                        audio={{
                            hasAudio: player.audioBuffer !== null,
                            audioKey: audioVersion,
                            waveformFilter,
                            auditionFilter,
                            spectrogramLoading,
                            effectiveAudioOffset: mapAudioOffset,
                            libraryDefaultAudioOffset,
                            mapAudioOffsetOverridden:
                                mapAudioOffsetOverride !== null,
                            onChangeWaveformFilter: setWaveformFilter,
                            onToggleAuditionFilter: setAuditionFilter,
                            onChangeMapAudioOffset: handleChangeMapAudioOffset,
                            onResetMapAudioOffset: handleResetMapAudioOffset,
                        }}
                        timing={{
                            svPreview,
                            pendingSscUpgrade: isPendingSscUpgrade,
                            hasBpmSelectionRange,
                            onToggleSvPreview: setSvPreview,
                            onAddTimingPoint: (t, bpm) =>
                                edit((c) => addTimingPoint(c, t, bpm)),
                            onUpdateTimingPoint: (index, patch) => {
                                const key =
                                    patch.time !== undefined
                                        ? "timing:time"
                                        : patch.bpm !== undefined
                                          ? `timing:bpm:${index}`
                                          : patch.meter !== undefined
                                            ? `timing:meter:${index}`
                                            : `timing:sound:${index}`;
                                edit(
                                    (c) => updateTimingPoint(c, index, patch),
                                    key,
                                );
                            },
                            onRemoveTimingPoint: (index) =>
                                edit((c) => removeTimingPoint(c, index)),
                            onAddSvPoint: (t) => edit((c) => addSvPoint(c, t)),
                            onUpdateSvPoint: (index, patch) => {
                                const key =
                                    patch.time !== undefined
                                        ? "sv:time"
                                        : `sv:mult:${index}`;
                                edit(
                                    (c) => updateSvPoint(c, index, patch),
                                    key,
                                );
                            },
                            onRemoveSvPoint: (index) =>
                                edit((c) => removeSvPoint(c, index)),
                            onDetectBpm: handleDetectBpm,
                            onApplyTimingTool: (updater, toast) => {
                                edit(updater);
                                if (toast) showStageToast(toast, "ok");
                            },
                            onApplySmTiming: edit,
                            onConvertToSsc: () => {
                                edit((c) => convertSmChartToSsc(c));
                                showStageToast(
                                    "Converted to .ssc in memory — Ctrl+S to save as .ssc",
                                    "ok",
                                );
                            },
                            onAddSmRangeFromSelection: (field) =>
                                edit((c) =>
                                    addSmRangeFromSelection(
                                        c,
                                        field,
                                        selectedIdsRef.current,
                                    ),
                                ),
                        }}
                        map={{
                            sections,
                            breakConflictIndices: breakConflictsSet,
                            issues: chartIssues,
                            ignoredIssues: ignoredChartIssues,
                            allowedSnaps: currentCheckPrefs.allowedSnaps,
                            autoDetectedSnaps,
                            disabledAutoSnaps:
                                currentCheckPrefs.disabledAutoSnaps,
                            canBatchMetadata:
                                session !== null && !session.readOnly,
                            canCreateDifficulty,
                            canCreateRates,
                            onCreateRates: openRateCreatorForActive,
                            onNewDifficulty: requestNewDifficulty,
                            onUpdateMetadata: (patch) =>
                                edit((c) => updateMetadata(c, patch)),
                            onUpdateDifficulty: (patch) => {
                                const key =
                                    patch.hp !== undefined &&
                                    patch.od === undefined
                                        ? "diff:hp"
                                        : patch.od !== undefined &&
                                            patch.hp === undefined
                                          ? "diff:od"
                                          : "diff";
                                edit((c) => updateDifficulty(c, patch), key);
                            },
                            onLoadSiblings: loadSiblingMaps,
                            onBatchApplyMetadata: applyBatchMetadataToSet,
                            onAddBreakAtCursor: () =>
                                edit((c) => {
                                    const suggested = suggestBreakAt(
                                        c,
                                        timeRef.current,
                                        maxTime,
                                    );
                                    return addBreak(
                                        c,
                                        suggested.start,
                                        suggested.end,
                                    );
                                }),
                            onAutoDetectBreaks: () =>
                                edit((c) => autoDetectBreaks(c)),
                            onUpdateBreak: (index, patch) => {
                                const key =
                                    patch.start !== undefined
                                        ? "break:start"
                                        : `break:end:${index}`;
                                edit((c) => updateBreak(c, index, patch), key);
                            },
                            onRemoveBreak: (index) =>
                                edit((c) => removeBreak(c, index)),
                            onAddSection: () => {
                                const range = suggestSectionRange(
                                    chartRef.current,
                                    selectedIdsRef.current,
                                    timeRef.current,
                                    maxTime,
                                );
                                updateCurrentSections((prev) =>
                                    addSection(prev, range),
                                );
                            },
                            onUpdateSection: (
                                id: string,
                                patch: SectionPatch,
                            ) => {
                                const key =
                                    patch.start !== undefined &&
                                    patch.end === undefined
                                        ? `section:start:${id}`
                                        : patch.end !== undefined &&
                                            patch.start === undefined
                                          ? `section:end:${id}`
                                          : undefined;
                                updateCurrentSections(
                                    (prev) => updateSection(prev, id, patch),
                                    key,
                                );
                            },
                            onToggleSectionLock: (id: string) =>
                                updateCurrentSections((prev) =>
                                    toggleSectionLock(prev, id),
                                ),
                            onSetAllSectionsLocked: (locked: boolean) =>
                                updateCurrentSections((prev) =>
                                    setAllSectionsLocked(prev, locked),
                                ),
                            onRemoveSection: (id: string) =>
                                updateCurrentSections((prev) =>
                                    removeSection(prev, id),
                                ),
                            onSelectNotes: (ids) =>
                                changeSelection(new Set(ids)),
                            onToggleAutoSnap: (d) =>
                                updateCurrentCheckPrefs((prev) => {
                                    const isDisabled =
                                        prev.disabledAutoSnaps.some(
                                            (s) => Math.abs(s - d) < 1e-6,
                                        );
                                    if (isDisabled) {
                                        return {
                                            ...prev,
                                            disabledAutoSnaps:
                                                prev.disabledAutoSnaps.filter(
                                                    (s) =>
                                                        Math.abs(s - d) >= 1e-6,
                                                ),
                                        };
                                    }
                                    return {
                                        ...prev,
                                        allowedSnaps: prev.allowedSnaps.filter(
                                            (s) => Math.abs(s - d) >= 1e-6,
                                        ),
                                        disabledAutoSnaps: [
                                            ...prev.disabledAutoSnaps,
                                            d,
                                        ].sort((a, b) => a - b),
                                    };
                                }),
                            onIgnoreIssue: (ignoreKey) =>
                                updateCurrentCheckPrefs((prev) =>
                                    prev.ignoredKeys.includes(ignoreKey)
                                        ? prev
                                        : {
                                              ...prev,
                                              ignoredKeys: [
                                                  ...prev.ignoredKeys,
                                                  ignoreKey,
                                              ],
                                          },
                                ),
                            onRestoreIssue: (ignoreKey) =>
                                updateCurrentCheckPrefs((prev) => ({
                                    ...prev,
                                    ignoredKeys: prev.ignoredKeys.filter(
                                        (k) => k !== ignoreKey,
                                    ),
                                })),
                            onRestoreAllIssues: () =>
                                updateCurrentCheckPrefs((prev) => ({
                                    ...prev,
                                    ignoredKeys: [],
                                })),
                            onAddAllowedSnap: (d) =>
                                recordActiveSnapIfCustom(d),
                            onRemoveAllowedSnap: (d) =>
                                updateCurrentCheckPrefs((prev) => ({
                                    ...prev,
                                    allowedSnaps: prev.allowedSnaps.filter(
                                        (s) => Math.abs(s - d) >= 1e-6,
                                    ),
                                })),
                        }}
                        patterns={{
                            mapSampleFiles,
                            canImportHitsounds: Boolean(
                                session && !session.readOnly,
                            ),
                            onMirror: mirrorSelected,
                            onRotate: (delta) =>
                                edit((c) =>
                                    rotateNotes(
                                        c,
                                        selectedIdsRef.current,
                                        delta,
                                        c.sections,
                                    ),
                                ),
                            onSwapLanes: (a, b) =>
                                edit((c) =>
                                    swapLanes(
                                        c,
                                        selectedIdsRef.current,
                                        a,
                                        b,
                                        c.sections,
                                    ),
                                ),
                            onShuffle: (avoidMinijacks, minJackDivisor) =>
                                edit((c) =>
                                    shuffleNotes(
                                        c,
                                        selectedIdsRef.current,
                                        {
                                            avoidMinijacks,
                                            minJackDivisor,
                                        },
                                        c.sections,
                                    ),
                                ),
                            onFullLn: (gapDivisor) =>
                                edit((c) =>
                                    convertToFullLn(
                                        c,
                                        selectedIdsRef.current,
                                        gapDivisor,
                                        c.sections,
                                    ),
                                ),
                            onShortenLn: (stepDivisor) =>
                                edit((c) =>
                                    shortenLns(
                                        c,
                                        selectedIdsRef.current,
                                        stepDivisor,
                                        c.sections,
                                    ),
                                ),
                            onToRice: () =>
                                edit((c) =>
                                    convertToRice(
                                        c,
                                        selectedIdsRef.current,
                                        c.sections,
                                    ),
                                ),
                            onUpdateNotesHitsound: handleUpdateNotesHitsound,
                            onClearNotesHitsound: handleClearNotesHitsound,
                            onPreviewSampleFile: (key) => {
                                void clicker.previewSampleFile(key);
                            },
                            onPreviewSelectedHitsound:
                                handlePreviewSelectedHitsound,
                            onImportHitsounds: () => {
                                void handleImportHitsounds();
                            },
                        }}
                    />
                )}
            </div>

            <TransportBar
                chart={chart}
                playing={playing}
                canPlay={session !== null}
                time={time}
                maxTime={maxTime}
                divisor={divisor}
                playbackRate={settings.playbackRate}
                preservePitch={settings.preservePitch}
                customSnaps={settings.customSnaps}
                sections={sections}
                shortcuts={shortcuts}
                onAddCustomSnap={(d) =>
                    setSettings((prev) => ({
                        ...prev,
                        customSnaps: addCustomSnap(prev.customSnaps, d),
                    }))
                }
                onRemoveCustomSnap={(d) =>
                    setSettings((prev) => ({
                        ...prev,
                        customSnaps: removeCustomSnap(prev.customSnaps, d),
                    }))
                }
                onTogglePlay={togglePlay}
                onSeek={seek}
                onToggleBookmark={toggleBookmarkAt}
                onPrevBookmark={() => jumpBookmark(-1)}
                onNextBookmark={() => jumpBookmark(1)}
                onDivisorChange={setDivisor}
                onRateChange={(rate) => setSetting("playbackRate", rate)}
                onPreservePitchChange={(preserve) =>
                    setSetting("preservePitch", preserve)
                }
            />
            {volumeOverlay}
            {unsavedModal}
            {importModal}
            {dropOverlay}
            {newChartModal}
            {keybindsModal}
            {referencePickerModal}
            {skinsModal}
            {versionHistoryModal}
            {pluginsModal}
            {missingAudioModal}
            {addLibraryModal}
            {exportModal}
            {lazerOpenModal}
            {optionsModal}
            {fpsOverlay}
            {newDifficultyModal}
            {rateCreatorModal}
            {commandPaletteModal}
        </main>
    );
}
