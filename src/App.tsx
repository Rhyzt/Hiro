import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useDeferredValue,
    useState,
    type ReactNode,
} from "react";
import { message } from "@tauri-apps/plugin-dialog";
import { useAudioVisuals } from "./app/useAudioVisuals";
import { COLLAB_LOOPBACK_ENABLED } from "./app/collabBuild";
import { confirmDialog } from "./app/confirmDialog";
import type { CollabMember } from "./app/useCollabSession";
import type { CollabUi } from "./app/collabUi";
import { CollabPanel, type CollabPanelTab } from "./ui/CollabPanel";
import { HistoryPanel } from "./ui/HistoryPanel";
import { JoinSessionModal } from "./ui/JoinSessionModal";
import { CollabNameModal } from "./ui/CollabNameModal";
import { CollabEndedModal } from "./ui/CollabEndedModal";
import {
    MAX_COLLAB_PEERS,
    type CollabCursor,
} from "./core/collab/protocol";
import { useLibrary } from "./app/useLibrary";
import { useSkins } from "./app/useSkins";
import { usePlugins } from "./app/usePlugins";
import {
    useChartSession,
    type ChartSessionEditorBridge,
} from "./app/useChartSession";
import { useEditorActions } from "./app/useEditorActions";
import { usePlayback, type PlaytestPauseHandle } from "./app/usePlayback";
import { useEditorShortcuts } from "./app/useEditorShortcuts";
import { useHitsoundEditing } from "./app/useHitsoundEditing";
import { useDefaultHitsound } from "./app/useDefaultHitsound";
import {
    useReferencePlaytest,
    useReferencePlaytestState,
} from "./app/useReferencePlaytest";
import { usePreviewPoint } from "./app/usePreviewPoint";
import { useStageMedia } from "./app/useStageMedia";
import { useWorkspaceFlows } from "./app/useWorkspaceFlows";
import { useDiscordPresence } from "./app/useDiscordPresence";
import { useUpdater } from "./app/useUpdater";
import { useWhatsNew } from "./app/useWhatsNew";
import { PlaybackClock } from "./app/playbackClock";
import { PlaybackClockContext, PlaybackTime } from "./app/playbackTime";
import {
    StableInspector,
    StablePluginsPanel,
    StableToolRail,
    StableTopBar,
    StableTransportBar,
    useStableProps,
} from "./app/editorViews";
import {
    EMPTY_CHECK_PREFS,
    isCollabGuestSession,
    loadSavedCheckPrefsStore,
    loadSavedMapAudioOffsets,
    loadSavedRecentCommands,
    loadSavedSettings,
    mapSectionStoreKey,
    pruneSelectedIds,
    saveCheckPrefsStoreToStorage,
    saveMapAudioOffsetsToStorage,
    saveRecentCommandsToStorage,
    flushSettingsSave,
    scheduleSaveSettings,
    type AppView,
    type Session,
    type StageToastAction,
} from "./app/storage";
import { buildPaletteCommands } from "./app/buildPaletteCommands";
import { NewDifficultyModal } from "./ui/NewDifficultyModal";
import { OptionsModal, type OptionsTab } from "./ui/OptionsModal";
import { FeedbackModal } from "./ui/FeedbackModal";
import { StageBackdrop } from "./ui/StageBackdrop";
import { FpsOverlay } from "./ui/FpsOverlay";
import { ApplyMetadataModal } from "./ui/ApplyMetadataModal";
import {
    detectBpmFromAudioBuffer,
    type BpmDetectionResult,
} from "./core/bpmDetector";
import { ExportModal } from "./ui/ExportModal";
import { ImportTargetModal } from "./ui/ImportTargetModal";
import { UnsavedChangesModal } from "./ui/UnsavedChangesModal";
import { CollabOfferModal } from "./ui/CollabOfferModal";
import { lockForeignSections } from "./core/collab/sectionAccess";
import { LazerCopyModal } from "./ui/LazerCopyModal";
import { ConvertFormatModal } from "./ui/ConvertFormatModal";
import { CopyToLibraryModal } from "./ui/CopyToLibraryModal";
import { UnusedFilesModal } from "./ui/UnusedFilesModal";
import {
    recordRecentCommand,
    type PaletteCommand,
} from "./core/commandPalette";
import { MENU_COMMAND_PALETTE_ID, MENU_OPEN_IMPORT_ID } from "./core/menuBar";
import {
    formatModTimestamp,
    noteIdsForTimestamp,
    timestampSeekTime,
    type ModTimestampNote,
    type ParsedModTimestamp,
} from "./core/modTimestamp";
import { writeClipboardText } from "./platform/clipboard";
import { convertedAudioOffset } from "./core/convertChart";
import { mapEntryKey } from "./core/library";
import { shiftChartIndexKeys } from "./core/mapData";
import {
    clampDockWindows,
    closeDockWindow,
    dockBlockDef,
    patchDockWindow,
    sameDockLayout,
    toggleDockWindow,
    type DockBlockId,
    type DockLayoutSettings,
    type DockSide,
    type DockWindowState,
} from "./core/dockLayout";
import {
    DOCK_CHROME_WIDTH,
    DOCK_SIDES,
    DOCK_SLOTS,
    dockDropPreview,
    dockedTabs,
    floatingWindowsFromLayout,
    MAX_ZONE_WIDTH,
    MIN_STAGE_WIDTH,
    visibleDockBlocks,
    type DockSlot,
} from "./core/uiLayout";
import { judgementLineVisible } from "./core/skin";
import { DEFAULT_FIELD_ANCHOR, rateScrollSpeed } from "./core/view";
import { useUiLayout } from "./app/useUiLayout";
import { DockStrip, type DockBadgeTone } from "./ui/DockStrip";
import { DockZone, type DockZoneStack } from "./ui/DockZone";
import { CustomizeBar } from "./ui/CustomizeBar";
import { FieldAnchorHandle } from "./ui/FieldAnchorHandle";
import { MinimapHandle } from "./ui/MinimapHandle";
import { defaultMinimapLayout, type MinimapLayout } from "./core/minimap";
import { LayoutPresetsModal } from "./ui/LayoutPresetsModal";
import { SelectionToolbar } from "./ui/SelectionToolbar";
import { currentFloatingZ, nextFloatingZ } from "./ui/FloatingWindow";
import { CommandPalette } from "./ui/CommandPalette";
import { PluginsModal } from "./ui/PluginsModal";
import { SkinsModal } from "./ui/SkinsModal";
import "./App.css";
import { Field, type ToolMode } from "./ui/Field";
import type { SelectionAnchor } from "./render/field";
import {
    effectiveReferenceTime,
    referenceAutoOffsetMs,
    setReferenceOffset,
} from "./core/reference";
import {
    ReferenceBar,
    ReferencePane,
    ReferencePickerModal,
} from "./ui/ReferencePane";
import {
    chartFormat,
    isHoldNote,
    noteEnd,
    supportedNoteTypes,
    supportsRiceOnLn,
    type Chart,
    type NoteType,
} from "./core/model";
import { PlaytestBar, PlaytestPane } from "./ui/PlaytestPane";
import { VersionHistoryModal } from "./ui/VersionHistoryModal";
import { ConvertEncodingModal } from "./ui/ConvertEncodingModal";
import { NewChartModal } from "./ui/NewChartModal";
import { Minimap } from "./ui/Minimap";
import {
    addCustomSnap,
    cycleCommonSnap,
    formatSnapDivisor,
    isSmExactSnap,
    nearestSmExactSnap,
    removeCustomSnap,
} from "./core/snaps";
import { SmSnapBpmModal, type SmSnapBpmChoice } from "./ui/SmSnapBpmModal";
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
    removeSection,
    setAllSectionsLocked,
    suggestSectionRange,
    toggleSectionLock,
    updateSection,
    type SectionPatch,
} from "./core/sections";
import {
    addNote,
    addRiceGrid,
    moveNotesFrom,
    removeNote,
    resizeNote,
    holdToRice,
} from "./core/edit";
import { addSvPoint, removeSvPoint, updateSvPoint } from "./core/svEdit";
import {
    addSmRangeFromSelection,
    applySmSnapBpmSegment,
    planSmSnapBpmSegment,
    setSmSplitTiming,
    smChartSupportsScrolls,
} from "./core/smTimingEdit";
import {
    activeShortcuts,
    playtestPauseCombo,
    resolveLaneKeybinds,
    formatShortcut,
} from "./core/keybinds";
import { ClickScheduler } from "./platform/clicks";
import { setPreferredAudioOutput } from "./platform/audioOutput";
import { ChartWorkTimer } from "./app/chartWorkTimer";
import { traceOpenWork } from "./platform/openTrace";
import { Player } from "./platform/player";
import {
    requestAppExit,
    setAppFullscreen,
    setInterfaceScale,
} from "./platform/appWindow";
import { ShowcaseView } from "./ui/ShowcaseView";
import { onMapDataError } from "./platform/mapDataStore";
import { RateCreatorModal } from "./ui/RateCreatorModal";
import { MissingAudioModal } from "./ui/MissingAudioModal";
import { HomeView } from "./ui/HomeView";
import { LibraryView } from "./ui/LibraryView";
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
    effectiveChannelVolume,
    normalizeMapAudioOffsetKey,
    resolveMapAudioOffset,
    resolveSkinColumnWidth,
    stepRateOnGrid,
    type Settings,
} from "./core/settings";
import { buildSmScrollTrack, buildSmWarpTrack } from "./core/smScroll";
import { buildChartSvTrack } from "./core/smTiming";
import {
    convertSmChartToSsc,
    countSmFileCharts,
    smTextHasDisplayBpm,
} from "./core/formats/sm";
import { VolumeOverlay } from "./ui/VolumeOverlay";
import { UpdateNotice } from "./ui/UpdateNotice";
import { ReleaseNotesModal } from "./ui/ReleaseNotesModal";
import { MetronomeScheduler } from "./platform/metronome";
import { ChatSound } from "./platform/chatSound";
import { MAX_CHAT_POPUPS, newChatMessages } from "./app/chatPopups";
import { memberColor } from "./core/collab/roster";
import { ChatPopups, type ChatPopup } from "./ui/ChatPopups";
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
    selectedLanePair,
} from "./core/patterns";

export default function App() {
    const [view, setView] = useState<AppView>("home");

    const [divisor, setDivisor] = useState(4);
    // .sm / .ssc snap that needs a BPM segment, waiting for the user's answer
    const [snapBpmPrompt, setSnapBpmPrompt] = useState<{
        divisor: number;
        cursorMs: number;
        fileChartCount: number;
    } | null>(null);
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

    // Per-map data (sections, check prefs, offsets, work time) is saved in the
    // background: a failure is shown once per failure streak, in any view
    useEffect(
        () =>
            onMapDataError((text) => {
                void message(text, {
                    title: "Hiro — Per-map data",
                    kind: "warning",
                });
            }),
        [],
    );

    const [mode, setMode] = useState<ToolMode>("rice");
    // "Docks" toggle: shows/hides both dock strips and their floating windows.
    // Both are restored from settings.dockLayout and persisted on change.
    const [inspectorOpen, setInspectorOpen] = useState(
        () => settings.dockLayout.visible,
    );
    const [dockWindows, setDockWindows] = useState<DockWindowState[]>(() =>
        floatingWindowsFromLayout(
            settings.uiLayout,
            { width: window.innerWidth, height: window.innerHeight },
            nextFloatingZ,
        ),
    );
    const updateDockLayout = useCallback(
        (updater: (prev: DockLayoutSettings) => DockLayoutSettings) =>
            setSettings((prev) => {
                const next = updater(prev.dockLayout);
                return sameDockLayout(prev.dockLayout, next)
                    ? prev
                    : { ...prev, dockLayout: next };
            }),
        [],
    );

    // Dock window positions now live in settings.uiLayout (useUiLayout); the
    // legacy dockLayout.windows list is only read to migrate old settings
    useEffect(() => {
        updateDockLayout((prev) => ({
            ...prev,
            visible: inspectorOpen,
            windows: [],
        }));
    }, [inspectorOpen, updateDockLayout]);

    const uiLayoutState = useUiLayout({
        settings,
        setSettings,
        dockWindows,
        setDockWindows,
        setInspectorOpen,
    });
    // Elements that host the docked block content, one per zone group
    const [zoneHosts, setZoneHosts] = useState<
        Record<DockSide, Record<DockSlot, HTMLElement | null>>
    >({
        left: { top: null, bottom: null },
        right: { top: null, bottom: null },
    });
    // Stable ref callbacks (a new function per render would re-attach the ref)
    const zoneHostRefs = useMemo(() => {
        const make = (side: DockSide, slot: DockSlot) => (el: HTMLElement | null) =>
            setZoneHosts((prev) =>
                prev[side][slot] === el
                    ? prev
                    : { ...prev, [side]: { ...prev[side], [slot]: el } },
            );
        return {
            left: { top: make("left", "top"), bottom: make("left", "bottom") },
            right: {
                top: make("right", "top"),
                bottom: make("right", "bottom"),
            },
        };
    }, []);

    // Keep dock windows reachable when the viewport shrinks
    useEffect(() => {
        function onResize() {
            setDockWindows((prev) => {
                const next = clampDockWindows(prev, {
                    width: window.innerWidth,
                    height: window.innerHeight,
                });
                return next === prev ? prev : [...next];
            });
        }
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    const [menuBarOpen, setMenuBarOpen] = useState(false);
    // "Apply metadata to set" dialog (Map panel button and command palette)
    const [applyMetadataOpen, setApplyMetadataOpen] = useState(false);

    const [optionsOpen, setOptionsOpen] = useState(false);
    const optionsOpenRef = useRef(optionsOpen);
    optionsOpenRef.current = optionsOpen;
    const [optionsInitialTab, setOptionsInitialTab] =
        useState<OptionsTab>("general");
    function openOptions(tab: OptionsTab = "general") {
        setOptionsInitialTab(tab);
        setOptionsOpen(true);
    }
    // Ctrl+O and other plain openings always start on General
    useEffect(() => {
        if (!optionsOpen) setOptionsInitialTab("general");
    }, [optionsOpen]);

    // Report a bug / Suggest a feature (opens a GitHub issue form)
    const [feedbackOpen, setFeedbackOpen] = useState(false);

    const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
    const commandPaletteOpenRef = useRef(commandPaletteOpen);
    commandPaletteOpenRef.current = commandPaletteOpen;
    const [recentCommandIds, setRecentCommandIds] = useState<string[]>(
        loadSavedRecentCommands,
    );

    const [autosaveToast, setAutosaveToast] = useState<{
        text: string;
        kind: "ok" | "warn";
        action?: StageToastAction;
    } | null>(null);
    const autosaveToastTimerRef = useRef<number | null>(null);

    const referenceState = useReferencePlaytestState();
    const {
        sideMode,
        sideModeRef,
        playtestRun,
        setPlaytestRun,
        playtestAuto,
        setPlaytestAuto,
        refMap,
        refMapRef,
        refSync,
        setRefSync,
        refSelectedIds,
        setRefSelectedIds,
        refSelectedIdsRef,
        refLoading,
        setRefPickerOpen,
        refSeekVersion,
        clearSideMode,
        resetReferenceForOpen,
        resetReferenceForClose,
    } = referenceState;
    const [svPreview, setSvPreview] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [duration, setDuration] = useState(0);
    const [audioVersion, setAudioVersion] = useState(0);

    const [notesHidden, setNotesHidden] = useState(false);
    const notesHiddenRef = useRef(notesHidden);
    notesHiddenRef.current = notesHidden;
    const [playfieldHidden, setPlayfieldHidden] = useState(false);
    const playfieldHiddenRef = useRef(playfieldHidden);
    playfieldHiddenRef.current = playfieldHidden;
    const isEditingLocked = () =>
        notesHiddenRef.current ||
        playfieldHiddenRef.current ||
        uiLayoutState.customizingRef.current;

    const [selectAnchor, setSelectAnchor] = useState<SelectionAnchor | null>(
        null,
    );
    const selectAnchorRef = useRef(selectAnchor);
    selectAnchorRef.current = selectAnchor;
    // First range-select point when it was clicked in the reference pane
    const [refSelectAnchor, setRefSelectAnchor] =
        useState<SelectionAnchor | null>(null);
    const refSelectAnchorRef = useRef(refSelectAnchor);
    refSelectAnchorRef.current = refSelectAnchor;
    // Pane that received the last click; Select All acts on it
    const activePaneRef = useRef<"editor" | "reference">("editor");
    // Ctrl+A arms two-click range select; the first click sets selectAnchor
    const [rangeSelectArmed, setRangeSelectArmed] = useState(false);
    const rangeSelectArmedRef = useRef(rangeSelectArmed);
    rangeSelectArmedRef.current = rangeSelectArmed;
    function cancelRangeSelect() {
        setSelectAnchor(null);
        setRefSelectAnchor(null);
        setRangeSelectArmed(false);
    }
    function armRangeSelect() {
        setSelectAnchor(null);
        setRefSelectAnchor(null);
        setRangeSelectArmed(true);
    }
    // Floating selection toolbar position (viewport px), null when closed
    const [selectionToolbar, setSelectionToolbar] = useState<{
        x: number;
        y: number;
    } | null>(null);
    const selectionToolbarOpenRef = useRef(false);
    selectionToolbarOpenRef.current = selectionToolbar !== null;
    const closeSelectionToolbar = useCallback(
        () => setSelectionToolbar(null),
        [],
    );
    const [fieldDragging, setFieldDragging] = useState(false);
    // Last width of the editor's playfield pane, for the Auto column width
    const editorPaneWidthRef = useRef<number | undefined>(undefined);
    const [seekVersion, setSeekVersion] = useState(0);

    // Sound: the player is the master clock; the editor follows its time
    const [player] = useState(() => new Player());
    // Editor time lives outside React state: only subscribers re-render
    const [clock] = useState(() => new PlaybackClock(player));
    const [clicker] = useState(() => new ClickScheduler(player));
    const [metronome] = useState(() => new MetronomeScheduler(player));
    const [chatSound] = useState(() => new ChatSound(player));
    const [workTimer] = useState(() => new ChartWorkTimer());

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
            resetStageMediaForOpen({ loadedBg, backgroundPath, videoPath });
            setNotesHidden(false);
            setPlayfieldHidden(false);
            setAutosaveToast(null);
            cancelRangeSelect();
            resetReferenceForOpen(entryKey);
        },
        onMapOpened: (mapPath, openedChart, lazerFileMap) => {
            loadHitsoundsForOpenedMap(mapPath, openedChart, lazerFileMap);
            clock.publish(0);
        },
        onMapReloaded: (mapPath, reloaded) => {
            reloadHitsoundsForMap(mapPath, reloaded);
            cancelRangeSelect();
        },
        clearSelectAnchor: cancelRangeSelect,
        resetForClose: () => {
            player.unload();
            clicker.reset(0);
            metronome.reset();
            clearHeldLanes();
            setPlaying(false);
            setDuration(0);
            setAudioVersion((v) => v + 1);
            resetStageMediaForClose();
            clearAudioVisuals();
            setNotesHidden(false);
            setPlayfieldHidden(false);
            resetHitsoundsForClose();
            setAutosaveToast(null);
            cancelRangeSelect();
            resetReferenceForClose();
            clock.publish(0);
        },
        onEntryKeyChanged: (fromKey, toKey) =>
            workTimer.renameKey(fromKey, toKey),
        onAudioReady: () => {
            // While the song decoded, the position could go as far as the
            // notes do: bring it back inside the song
            if (clock.getNow() > player.durationMs) {
                clock.publish(player.durationMs);
                player.seek(player.durationMs);
                setSeekVersion((v) => v + 1);
            }
            clicker.reset(clock.getNow());
            metronome.reset();
            setDuration(player.durationMs);
            setAudioVersion((v) => v + 1);
        },
        setMapAudioOffset: (mapPath, offsetMs) => {
            const key = normalizeMapAudioOffsetKey(mapPath);
            setMapAudioOffsets((prev) => {
                if (offsetMs === null) {
                    if (!(key in prev)) return prev;
                    const next = { ...prev };
                    delete next[key];
                    return next;
                }
                const clamped = clampAudioOffset(offsetMs);
                return prev[key] === clamped ? prev : { ...prev, [key]: clamped };
            });
        },
        setStageVideoPath: (path) => setStageVideoPath(path),
        reloadMapHitsounds: (mapPath, reloaded) =>
            reloadHitsoundsForMap(mapPath, reloaded),
        registerMapSampleFile: (relPath, fullPath) =>
            registerImportedSample(relPath, fullPath),
    };

    const {
        session,
        history: editorHistory,
        chart,
        selectedIds,
        dirty,
        sections,
        openingPath,
        audioLoading,
        edit,
        editNotes,
        changeSelection,
        undoHistory,
        redoHistory,
        historyView,
        jumpToHistory,
        canUndo,
        canRedo,
        collabRole,
        collabMembers,
        collabSelf,
        collabHostSave,
        collabPresence,
        reportCollabPointer,
        reportCollabAfk,
        toggleCollabLoopbackTest,
        startCollabHost,
        requestJoinCollabSession,
        leaveCollabSession,
        collabMediaVersion,
        downloadCollabMapFiles,
        downloadCollabVideo,
        uploadCollabAsset,
        canSaveCollabCopy,
        saveCollabGuestCopy,
        collabUi,
        collabOfferModalProps,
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
        persistSectionsForMap,
        shiftSectionsAfterChartRemoval,
        applyActiveSmTextUpdate,
        withSaveLock,
        externalChange,
        reloadMapFromDisk,
        dismissExternalNotice,
        openVersionHistory,
        missingAudioOpen,
        receiveMissingAudioDrop,
        unsavedModalProps,
        versionHistoryModalProps,
        missingAudioModalProps,
        convertEncodingModalProps,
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
            recordWritten: (libraryId, mapPaths) =>
                recordWritten(libraryId, mapPaths),
        },
        editor: chartSessionBridge,
        isAutosaveBlocked: () =>
            fieldDraggingRef.current || sideModeRef.current === "playtest",
        showStageToast,
        onRequestLazerCopy: (lazerLibrary, info) =>
            promptLazerAction("open", lazerLibrary, info),
        referencedSampleFiles: (c) => clicker.referencedMapSampleFiles(c),
        setCollabProfileName: (name) => setSetting("collabProfileName", name),
        updateCollabWhitelist: (update) =>
            setSetting("collabWhitelist", update(settings.collabWhitelist)),
    });

    // Collab: the playfield shows sections assigned to other mappers as
    // locked (the tools already treat them so)
    const fieldSections = useMemo(
        () =>
            collabSelf === null
                ? sections
                : lockForeignSections(sections, collabSelf),
        [sections, collabSelf],
    );
    // Sections panel: who the host can assign sections to
    const sectionsCollab = useMemo(
        () =>
            collabSelf === null
                ? undefined
                : { members: collabMembers, self: collabSelf },
        [collabMembers, collabSelf],
    );
    // Collab: this mapper's selection shows in their own color, as the
    // others see it (default color outside a session)
    const collabSelectionColor =
        collabSelf === null
            ? undefined
            : collabMembers.find((m) => m.isSelf)?.color;

    // Collab: jump to where another mapper's mouse is (session popover)
    function jumpToCollabMember(member: CollabMember) {
        const cursor = collabPresence.cursorOf(member.clientId);
        if (cursor === null) {
            showStageToast(
                `${member.label} has not been on the playfield yet`,
                "warn",
            );
            return;
        }
        seek(Math.max(0, cursor.time));
    }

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
    // Collab host: guests apply this map's offset when it does not come from
    // the Hiro Workspace default (another library, or an override)
    const sharedCollabAudioOffset =
        session !== null &&
        (session.libraryKind !== "hiro" || mapAudioOffsetOverride !== null)
            ? mapAudioOffset
            : null;
    // The Rust decoder bakes the MP3 compensation into the audio, so it is not added again
    const effectiveAudioOffset =
        mapAudioOffset +
        (session?.audioAlignedByRust ? 0 : (session?.autoAudioOffsetMs ?? 0));
    const refAutoOffset = referenceAutoOffsetMs(
        session?.autoAudioOffsetMs ?? 0,
        refMap,
    );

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

    const riceOnLnSupported = supportsRiceOnLn(activeFormat);
    const riceOnLn = settings.riceOnLn && riceOnLnSupported;

    const isPendingSscUpgrade =
        session !== null && session.format === "sm" && activeFormat === "ssc";

    const keybinds = useMemo(
        () => resolveLaneKeybinds(settings.laneKeybinds, chart.keyCount),
        [settings.laneKeybinds, chart.keyCount],
    );
    const shortcuts = useMemo(
        () => activeShortcuts(settings.shortcuts, settings.disabledShortcuts),
        [settings.shortcuts, settings.disabledShortcuts],
    );

    const {
        skinsOpen,
        setSkinsOpen,
        allSkins,
        editorSkinCtx,
        playtestSkinCtx,
        referenceSkinCtx,
        editorLaneWidth,
        playtestLaneWidth,
        playtestJudgementLine,
        referenceLaneWidth,
        skinsModalProps,
    } = useSkins({
        editorPaneWidthRef,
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

    const selectedLanes = useMemo(
        () => selectedLanePair(chart.notes, validSelectedIds),
        [validSelectedIds, chart.notes],
    );

    useEffect(() => {
        if (mode !== "edit" && !allowedNoteTypes.includes(mode)) {
            setMode("rice");
        }
    }, [mode, allowedNoteTypes]);

    // Event handlers registered once would see old values; these refs keep
    // them pointing at the latest ones.
    const viewRef = useRef<AppView>(view);
    viewRef.current = view;
    const saveRef = useRef<() => Promise<boolean>>(async () => false);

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
    const divisorRef = useRef(divisor);
    divisorRef.current = divisor;
    const playingRef = useRef(playing);
    playingRef.current = playing;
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
    function navigateTo(nextView: AppView) {
        if (nextView !== "editor") {
            clearSideMode();
            setPlayfieldHidden(false);
            if (player.playing) {
                player.pause();
                clock.publish(player.timeMs());
                setPlaying(false);
            }
        }
        setView(nextView);
    }

    const {
        libraries,
        libraryMaps,
        editableLibraries,
        scanning,
        defaultTargetLibraryId,
        setDefaultTargetLibraryId,
        setSetting,
        addLibraryEntry,
        recordWritten,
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
        guardUnsaved,
        pruneMapAudioOffsets,
        reloadCleanActiveMap,
        onChartRemoved: (mapPath, chartIndex) => {
            shiftSectionsAfterChartRemoval(mapPath, chartIndex);
            setCheckPrefsStore((prev) =>
                shiftChartIndexKeys(prev, mapPath, chartIndex),
            );
            workTimer.shiftAfterChartRemoval(mapPath, chartIndex);
        },
    });

    const defaultHitsound = useDefaultHitsound({
        clicker,
        enabled: settings.customDefaultHitsound,
        setSetting,
    });

    useEffect(() => {
        void setPreferredAudioOutput(settings.audioOutputDeviceId);
    }, [settings.audioOutputDeviceId]);

    useEffect(() => {
        void setInterfaceScale(settings.uiScale);
    }, [settings.uiScale]);

    useEffect(() => {
        workTimer.start();
        return () => workTimer.stop();
    }, [workTimer]);

    useEffect(() => {
        // A collab guest's copy is temporary: its time is not stored
        const target =
            session !== null && !isCollabGuestSession(session)
                ? session.entryKey
                : null;
        workTimer.setTarget(target, view === "editor");
    }, [workTimer, session?.entryKey, session?.collabGuest, view]);

    useEffect(() => {
        workTimer.setPlaying(playing);
    }, [workTimer, playing]);

    // Collab: the others see this mapper as AFK after a while without input
    const reportCollabAfkRef = useRef(reportCollabAfk);
    reportCollabAfkRef.current = reportCollabAfk;
    useEffect(() => {
        const report = () =>
            reportCollabAfkRef.current(workTimer.snapshot().away);
        report();
        return workTimer.subscribe(report);
    }, [workTimer]);

    // Collab: Discord shows a party (a random id per session, never the
    // invite) with how many mappers are in it
    const inNetworkCollab = collabRole === "host" || collabRole === "guest";
    // Only the host may change the format of its file: from a guest just the
    // timing would go through (gimmicks a .sm cannot hold)
    const canConvertToSsc = collabRole !== "guest";
    function convertActiveToSsc() {
        if (!canConvertToSsc) {
            showStageToast("Only the host can convert the map to .ssc", "warn");
            return;
        }
        edit((c) => convertSmChartToSsc(c));
        showStageToast(
            "Converted to .ssc in memory — Ctrl+S to save as .ssc",
            "ok",
        );
    }
    const collabPartyId = useMemo(
        () => (inNetworkCollab ? crypto.randomUUID() : null),
        [inNetworkCollab],
    );
    useDiscordPresence({
        enabled: settings.discordPresenceEnabled,
        showMapDetails: settings.discordShowMapDetails,
        view,
        sideMode,
        entryKey: session?.entryKey ?? null,
        metadata: chart.metadata,
        keyCount: chart.keyCount,
        format: activeFormat,
        workTimer,
        collab:
            collabPartyId !== null
                ? {
                      partyId: collabPartyId,
                      size: collabMembers.length,
                      maxSize: MAX_COLLAB_PEERS,
                      others: collabMembers
                          .filter((m) => !m.isSelf)
                          .map((m) => m.label),
                  }
                : null,
        showCollabUsers: settings.discordShowCollabUsers,
    });

    const updater = useUpdater({
        checkOnStartup: settings.checkUpdatesOnStartup,
        guardUnsaved,
    });
    const whatsNew = useWhatsNew();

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
        promptLazerAction,
        requestNewChart,
        openFromFileDialog,
        requestNewDifficulty,
        openRateCreatorForActive,
        openExportForActiveSession,
        openCopyForActiveSession,
        requestConvertFormat,
        canCreateDifficulty,
        canCreateRates,
        canConvertFormat,
        dropOverlayMessage,
        homeViewFlowProps,
        libraryViewFlowProps,
        importModalProps,
        newChartModalProps,
        newDifficultyModalProps,
        rateCreatorModalProps,
        exportModalProps,
        lazerCopyModalProps,
        copyToLibraryModalProps,
        convertFormatModalProps,
        unusedFilesModalProps,
    } = useWorkspaceFlows({
        view,
        setView,
        navigateTo,
        session,
        chart,
        dirty,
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
        withSaveLock,
        showStageToast,
        seedImportedMapOffsets,
        onMapConverted: copyMapDataToConverted,
        collabHasOthers: collabMembers.some((m) => !m.isSelf),
        missingAudioOpen,
        onMissingAudioDrop: receiveMissingAudioDrop,
        onEditorImageDrop: (imagePath) =>
            void handleAssignBackgroundFromPath(imagePath),
    });

    // The slider covers the song (or the notes, while there is no audio)
    const lastTime = useMemo(
        () => chart.notes.reduce((max, n) => Math.max(max, noteEnd(n)), 0),
        [chart.notes],
    );
    const maxTime = duration > 0 ? duration : Math.ceil(lastTime) + 5000;
    // False while the song decodes and when it could not be loaded: playtest
    // then runs without the player, which has no time to follow
    const songLoaded = session !== null && !audioLoading && duration > 0;

    const {
        pluginsPanelRef,
        pluginsOpen,
        setPluginsOpen,
        pluginsModalOpen,
        setPluginsModalOpen,
        editorPlugins,
        showcasePlugins,
        pluginsHydrated,
        handleRunPlugin,
        runShowcasePlugin,
        handleApproveUserPlugin,
        pluginsModalProps,
    } = usePlugins({
        settings,
        setSettings,
        libraries,
        session,
        chart,
        selectedIds: validSelectedIds,
        clock,
        divisor,
        maxTime,
        getPluginWaveformData,
        commitPluginChart,
        onAddLibraryEntry: addLibraryEntry,
        seek: (ms) => seek(ms),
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

    // Checks run on a deferred copy of the chart: React finishes the edit
    // first and recomputes them when it is idle. The active divisor is not an
    // allowed snap (custom snaps used for placing are recorded per map).
    const checksChart = useDeferredValue(chart);

    const autoDetectedSnaps = useMemo(
        () =>
            traceOpenWork("checks: detect snap divisors", () =>
                detectChartSnapDivisors(checksChart),
            ),
        [checksChart],
    );

    const { active: chartIssues, ignored: ignoredChartIssues } = useMemo(() => {
        const all = traceOpenWork("checks: run chart checks", () =>
            runChartChecks(checksChart, {
                extraDivisors: [
                    ...currentCheckPrefs.allowedSnaps,
                    ...settings.customSnaps,
                ],
                excludedDivisors: currentCheckPrefs.disabledAutoSnaps,
            }),
        );
        return partitionIssuesByIgnored(
            all,
            new Set(currentCheckPrefs.ignoredKeys),
        );
    }, [
        checksChart,
        currentCheckPrefs.allowedSnaps,
        currentCheckPrefs.disabledAutoSnaps,
        currentCheckPrefs.ignoredKeys,
        settings.customSnaps,
    ]);

    const svTrack = useMemo(
        () =>
            svPreview && !chart.smTiming
                ? buildChartSvTrack(chart, maxTime)
                : undefined,
        [
            svPreview,
            chart.timingPoints,
            chart.svPoints,
            chart.smTiming,
            maxTime,
        ],
    );
    const smScroll = useMemo(
        () =>
            // With the preview off only the warps show as in the game
            chart.smTiming
                ? svPreview
                    ? buildSmScrollTrack(chart.smTiming, maxTime)
                    : buildSmWarpTrack(chart.smTiming, maxTime)
                : undefined,
        [svPreview, chart.smTiming, maxTime],
    );

    const {
        clipboard,
        clipboardRef,
        handleUndo,
        handleRedo,
        deleteSelected,
        mirrorSelected,
        swapSelectedLanes,
        nudgeSelectedBySnap,
        toggleSelectedHoldType,
        toggleSelectedFake,
        copySelected,
        selectEditorNotes,
        selectReferenceNotes,
        copyReferenceNotes,
        cutSelected,
        pasteAtCurrent,
        beginAnchorSelect,
        completeAnchorSelect,
        referenceRangeSelectPoint,
        selectAllReferenceNotes,
    } = useEditorActions({
        clock,
        settings,
        riceOnLn,
        isEditingLocked,
        edit: editNotes,
        changeSelection,
        undoHistory,
        redoHistory,
        commitChartWithSelection,
        recordActiveSnapIfCustom,
        setRefSelectedIds,
        setSelectAnchor,
        setRefSelectAnchor,
        cancelRangeSelect,
        refs: {
            chartRef,
            selectedIdsRef,
            divisorRef,
            refMapRef,
            refSelectedIdsRef,
            selectAnchorRef,
            refSelectAnchorRef,
        },
    });
    function hideStageToast() {
        if (autosaveToastTimerRef.current !== null) {
            window.clearTimeout(autosaveToastTimerRef.current);
            autosaveToastTimerRef.current = null;
        }
        setAutosaveToast(null);
    }

    function showStageToast(
        text: string,
        kind: "ok" | "warn" = "ok",
        action?: StageToastAction,
    ) {
        setAutosaveToast(action ? { text, kind, action } : { text, kind });
        if (autosaveToastTimerRef.current !== null) {
            window.clearTimeout(autosaveToastTimerRef.current);
        }
        // A toast with a button stays longer so there is time to click it
        autosaveToastTimerRef.current = window.setTimeout(
            () => {
                setAutosaveToast(null);
                autosaveToastTimerRef.current = null;
            },
            action ? 8000 : 3600,
        );
    }

    // --- Snaps on .sm / .ssc charts ---
    // StepMania stores 48 rows per beat. Exact snaps are set directly; any
    // other snap is reached by inserting a BPM segment (asked first unless the
    // user chose "don't ask again"), so its notes save exactly.

    function openSmFormat(): "sm" | "ssc" | null {
        if (!sessionRef.current) return null;
        const fmt = chartFormat(chartRef.current);
        return fmt === "sm" || fmt === "ssc" ? fmt : null;
    }

    function smFileText(c: typeof chart): string | undefined {
        const o = c.original;
        return o && (o.format === "sm" || o.format === "ssc")
            ? o.rawText
            : undefined;
    }

    function insertSnapBpmSegment(choice: SmSnapBpmChoice) {
        const { plan } = choice;
        edit((c) => {
            const base = choice.enableSplitTiming ? setSmSplitTiming(c, true) : c;
            return applySmSnapBpmSegment(base, plan, {
                compensateScroll: smChartSupportsScrolls(base),
                setDisplayBpm: !smTextHasDisplayBpm(smFileText(base)),
            });
        });
        if (choice.dontAskAgain) setSetting("smSnapBpmSkipPrompt", true);
        setDivisor(plan.placeDivisor);
        const span = `${plan.measures} ${plan.measures === 1 ? "measure" : "measures"}`;
        showStageToast(
            `Inserted ${Math.round(plan.newBpm * 1000) / 1000} BPM for ${span} — place ${formatSnapDivisor(plan.divisor)} notes with ${formatSnapDivisor(plan.placeDivisor)}`,
        );
    }

    // Every snap change from the UI goes through here
    function requestSnap(next: number) {
        const fmt = openSmFormat();
        if (fmt === null || isSmExactSnap(next)) {
            setDivisor(next);
            return;
        }
        const label = formatSnapDivisor(next);
        const active = sessionRef.current;
        if (!active || active.readOnly || isEditingLocked()) {
            showStageToast(`${label} can't be stored in .${fmt} files`, "warn");
            return;
        }
        const cursorMs = clock.getNow();
        const current = chartRef.current;
        const res = planSmSnapBpmSegment(current, cursorMs, next, 1);
        if (!res.ok) {
            showStageToast(res.reason, "warn");
            return;
        }
        const fileChartCount = countSmFileCharts(smFileText(current));
        if (settings.smSnapBpmSkipPrompt) {
            const shared =
                fileChartCount > 1 && !(current.smTiming?.splitTiming ?? false);
            insertSnapBpmSegment({
                plan: res.plan,
                // Recommended choice of the dialog: own timing for .ssc
                enableSplitTiming: fmt === "ssc" && shared,
                dontAskAgain: false,
            });
            if (fmt === "sm" && shared) {
                showStageToast(
                    `Inserted a BPM change for ${label}: the other ${fileChartCount - 1} charts of this .sm share its timing and will drift`,
                    "warn",
                );
            }
            return;
        }
        setSnapBpmPrompt({ divisor: next, cursorMs, fileChartCount });
    }

    // Shift + Wheel / picker wheel: only through snaps the chart can store
    function cycleSnap(direction: 1 | -1) {
        const allowed = openSmFormat() !== null ? isSmExactSnap : undefined;
        setDivisor((prev) => cycleCommonSnap(prev, direction, allowed));
    }

    // Opening a .sm / .ssc with a snap it cannot store falls back to the
    // nearest exact one (the snap is global across maps)
    const openFormat = session ? chartFormat(chart) : null;
    useEffect(() => {
        if (openFormat !== "sm" && openFormat !== "ssc") return;
        setDivisor((prev) =>
            isSmExactSnap(prev) ? prev : nearestSmExactSnap(prev),
        );
    }, [session?.mapPath, openFormat]);

    saveRef.current = save;

    // Reads refs: the palette commands are memoized and may outlive a render
    async function copySelectionTimestamp() {
        const ids = selectedIdsRef.current;
        const notes = chartRef.current.notes.filter((n) => ids.has(n.id));
        if (notes.length === 0) return;
        const text = formatModTimestamp(
            notes,
            chartFormat(chartRef.current) === "osu",
        );
        if (await writeClipboardText(text)) {
            showStageToast(
                `Copied timestamp ${text.slice(0, 9)} (${notes.length} ${notes.length === 1 ? "note" : "notes"})`,
            );
        } else {
            showStageToast("Could not copy the timestamp to the clipboard", "warn");
        }
    }

    // Selects the notes an osu! timestamp lists (reads refs, see above)
    function selectTimestampNotes(refs: readonly ModTimestampNote[]) {
        if (refs.length === 0) return;
        const ids = noteIdsForTimestamp(chartRef.current.notes, refs);
        if (ids.length === 0) {
            showStageToast("No notes match the timestamp", "warn");
            return;
        }
        changeSelection(new Set(ids));
        if (ids.length < refs.length) {
            showStageToast(
                `Selected ${ids.length} of ${refs.length} notes from the timestamp`,
                "warn",
            );
        }
    }

    const {
        startPlaytest,
        exitPlaytest,
        toggleReferenceMode,
        seekReference,
        loadReferenceTarget,
        toggleReferenceSync,
        alignReferenceRedLine,
        stepReferenceIndependent,
        referencePickerModalProps,
    } = useReferencePlaytest({
        state: referenceState,
        player,
        clicker,
        metronome,
        session,
        audioLoading,
        chart,
        libraries,
        libraryMaps,
        maxTime,
        divisor,
        invertScroll: settings.invertScroll,
        clock,
        setPlaying,
        setNotesHidden,
        setPlayfieldHidden,
        seek: (ms) => seek(ms),
        clearHeldLanes: () => clearHeldLanes(),
    });

    // Showcase mode (recording): full screen, editor hidden. The window's
    // full-screen state before entering is restored on exit.
    const [showcaseOpen, setShowcaseOpen] = useState(false);
    const fullscreenBeforeShowcaseRef = useRef<boolean | null>(null);
    // Editor position when the showcase opened (its auto-end returns there)
    const showcaseReturnMsRef = useRef(0);

    function enterShowcase() {
        if (session === null || showcaseOpen) return;
        showcaseReturnMsRef.current = clock.getNow();
        if (sideMode === "playtest") exitPlaytest(clock.getNow());
        uiLayoutState.exitCustomize();
        setShowcaseOpen(true);
        void setAppFullscreen(true).then((was) => {
            fullscreenBeforeShowcaseRef.current = was;
        });
    }

    function exitShowcase() {
        setShowcaseOpen(false);
        if (fullscreenBeforeShowcaseRef.current === false) {
            void setAppFullscreen(false);
        }
        fullscreenBeforeShowcaseRef.current = null;
    }

    // Closing the map or leaving the editor ends the showcase
    useEffect(() => {
        if (showcaseOpen && (session === null || view !== "editor")) {
            exitShowcase();
        }
    }, [showcaseOpen, session, view]);

    // Persist user settings whenever any preference changes
    // (debounced; flushed when the window closes or the page is hidden)
    useEffect(() => scheduleSaveSettings(settings), [settings]);
    useEffect(() => {
        window.addEventListener("pagehide", flushSettingsSave);
        return () => window.removeEventListener("pagehide", flushSettingsSave);
    }, []);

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

    const {
        background,
        videoPath,
        videoAvailable,
        setVideoAvailable,
        setStageVideoPath,
        handleAssignBackgroundFromPath,
        handlePickBackground,
        handleRemoveBackground,
        handleApplyBackgroundToSiblings,
        handlePickVideo,
        handleRemoveVideo,
        handleSetVideoOffset,
        resetStageMediaForOpen,
        resetStageMediaForClose,
    } = useStageMedia({
        session,
        chart,
        libraries,
        edit,
        showStageToast,
        mediaRefreshKey: collabMediaVersion,
        uploadCollabAsset,
        refs: { sessionRef, chartRef },
    });
    // Pause / resume of the mounted PlaytestPane (the ▶ button in playtest)
    const playtestPauseRef = useRef<PlaytestPauseHandle | null>(null);
    const [playtestPaused, setPlaytestPaused] = useState(false);
    // Scroll speed the editor and reference panes draw with (the stored
    // zoom, divided by the rate when the scroll is rate-independent)
    const editorScrollSpeed = rateScrollSpeed(
        settings.pxPerMs,
        settings.playbackRate,
        settings.rateIndependentScroll,
    );
    const {
        togglePlay,
        seek,
        seekAndPause,
        playFrom,
        toggleBookmarkAt,
        jumpBookmark,
        jumpTimingPoint,
        seekToEnd,
        scrollStep,
        wheelScroll,
        zoomStep,
    } = usePlayback({
        player,
        clicker,
        metronome,
        session,
        audioLoading,
        chart,
        settings,
        setSettings,
        clock,
        playing,
        setPlaying,
        divisor,
        maxTime,
        effectiveAudioOffset,
        setSeekVersion,
        setPlaytestRun,
        edit,
        startPlaytest,
        showStageToast,
        refs: {
            sideModeRef,
            chartRef,
            clicksOnRef,
            mapHitsoundsOnRef,
            metronomeOnRef,
            clickOffsetRef,
            playtestPauseRef,
        },
    });
    const {
        handleSetPreviewTime,
        handleSetPreviewHere,
        handleRemovePreview,
        handleSetPreviewLength,
        handleGoToPreview,
        handlePlayPreview,
        handleApplyPreviewToSiblings,
    } = usePreviewPoint({
        libraries,
        clock,
        edit,
        seek,
        playFrom,
        showStageToast,
        refs: { sessionRef, chartRef },
    });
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

    // "Apply metadata to set" rewrites the sibling files: host only
    function openApplyMetadata() {
        if (isCollabGuestSession(sessionRef.current)) {
            showStageToast(
                "Only the host can change the other difficulties",
                "warn",
            );
            return;
        }
        setApplyMetadataOpen(true);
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

    // The converted map starts with what Hiro keeps about the original outside
    // of its file. Anything left there by an older file of that name is
    // replaced.
    function copyMapDataToConverted(
        source: Session,
        convertedPath: string,
        targetLibraryKind: string,
        convertedSections: Chart["sections"],
    ) {
        persistSectionsForMap(convertedPath, convertedSections);

        const fromPrefsKey = normalizeCheckPrefsKey(
            mapSectionStoreKey(source.mapPath, source.chartIndex),
        );
        const toPrefsKey = normalizeCheckPrefsKey(convertedPath);
        setCheckPrefsStore((prev) => {
            const { [toPrefsKey]: _replaced, ...rest } = prev;
            return fromPrefsKey in prev
                ? { ...rest, [toPrefsKey]: prev[fromPrefsKey] }
                : rest;
        });

        chartSessionBridge.setMapAudioOffset(
            convertedPath,
            convertedAudioOffset(
                source.libraryKind,
                mapAudioOffsets[normalizeMapAudioOffsetKey(source.mapPath)] ??
                    null,
                targetLibraryKind,
                settings.libraryAudioOffsets,
            ),
        );

        workTimer.copyKey(
            source.entryKey,
            mapEntryKey({ mapPath: convertedPath }),
        );
    }

    const {
        keyboardMode,
        setKeyboardMode,
        clearHeldLanes,
        keyboardKeyLabels,
        keyboardGhosts,
        activeLanes,
    } = useEditorShortcuts({
        settings,
        riceOnLn,
        chart,
        sections,
        clock,
        divisor,
        mode,
        playing,
        optionsOpen,
        keybinds,
        refs: {
            viewRef,
            sideModeRef,
            shortcutsRef,
            keybindsRef,
            playingRef,
            chartRef,
            divisorRef,
            modeRef,
            allowedNoteTypesRef,
            selectedIdsRef,
            refSelectedIdsRef,
            clipboardRef,
            selectAnchorRef,
            activePaneRef,
            notesHiddenRef,
            playfieldHiddenRef,
            customizingRef: uiLayoutState.customizingRef,
            rangeSelectArmedRef,
            selectionToolbarOpenRef,
            optionsOpenRef,
            commandPaletteOpenRef,
            saveRef,
        },
        modals: {
            isVolumeHudHovered,
        },
        actions: {
            setOptionsOpen,
            setCommandPaletteOpen,
            setPlayfieldHidden,
            setNotesHidden,
            armRangeSelect,
            cancelRangeSelect,
            closeSelectionToolbar,
            exitCustomize: uiLayoutState.exitCustomize,
            setMode,
            requestSnap,
            cycleSnap,
            setRefSelectedIds,
            isEditingLocked,
            requestNewChart,
            edit: editNotes,
            changeSelection,
            recordActiveSnapIfCustom,
            deleteSelected,
            copySelected,
            copyReferenceNotes,
            selectAllReferenceNotes,
            cutSelected,
            pasteAtCurrent,
            mirrorSelected,
            nudgeSelectedBySnap,
            toggleSelectedHoldType,
            toggleSelectedFake,
            handleUndo,
            handleRedo,
            togglePlay,
            scrollStep,
            setPlaybackRate: (rate) => setSetting("playbackRate", rate),
            togglePreservePitch: () => {
                const next = !settings.preservePitch;
                setSetting("preservePitch", next);
                showStageToast(`Keep pitch: ${next ? "ON" : "OFF"}`, "ok");
            },
            toggleEditorMinimap: () =>
                uiLayoutState.toggleMinimapHidden(
                    sideModeRef.current === "none" ? "editor" : "editorSplit",
                ),
            toggleRiceOnLn: () => {
                if (!riceOnLnSupported) {
                    showStageToast(
                        "Rice on LN bodies only works in .osu and .qua",
                        "warn",
                    );
                    return;
                }
                const next = !settings.riceOnLn;
                setSetting("riceOnLn", next);
                showStageToast(
                    `Rice on LN bodies: ${next ? "ON" : "OFF"}`,
                    "ok",
                );
            },
            toggleFreeGhost: () => {
                const next = !settings.freeGhost;
                setSetting("freeGhost", next);
                showStageToast(
                    `Placement ghost: ${next ? "free" : "snapped"}`,
                    "ok",
                );
            },
            setPreviewHere: handleSetPreviewHere,
            seek,
            seekToEnd,
            jumpTimingPoint,
            zoomStep,
            startPlaytest,
            toggleReferenceMode,
            toggleReferenceSync,
            requestCloseMap: () => requestCloseMap(true),
            navigateTo,
            collabPing: () => pingCollabRef.current(true),
        },
    });

    const {
        mapSampleFiles,
        handleUpdateNotesHitsound,
        handleClearNotesHitsound,
        handlePreviewSelectedHitsound,
        handleImportHitsounds,
        loadHitsoundsForOpenedMap,
        reloadHitsoundsForMap,
        resetHitsoundsForClose,
        registerImportedSample,
    } = useHitsoundEditing({
        clicker,
        session,
        chart,
        selectedIds: validSelectedIds,
        sections,
        settings,
        edit,
        uploadCollabAsset,
    });
    const activeSessionSummary = session
        ? {
              mapPath: session.mapPath,
              title: chart.metadata.title,
              diffName: chart.metadata.diffName,
              keyCount: chart.keyCount,
              dirty,
              chartIndex: session.chartIndex,
              entryKey: session.entryKey,
              backgroundUrl: background?.image.src ?? null,
          }
        : null;

    // What the palette does inside Home and the Library Explorer (null while
    // it is not possible, e.g. nothing is selected)
    const toggleHomeMusicRef = useRef<(() => void) | null>(null);
    const toggleLibraryPreviewRef = useRef<(() => void) | null>(null);

    // Built for the Command Palette and for the editor menu bar
    // (also while quick action buttons are pinned, so they can be resolved)
    const hasPinnedQuickActions = uiLayoutState.hasQuickActions;
    const paletteCommands = useMemo(() => {
        if (!commandPaletteOpen && !menuBarOpen && !hasPinnedQuickActions) {
            return [];
        }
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
            canUndo,
            canRedo,
            collabRole,
            collabCanSaveCopy: canSaveCollabCopy,
            collabRoomLocked: collabUi.roomLocked,
            selectedCount: validSelectedIds.size,
            canSwapColumns: selectedLanes !== null,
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
            pluginCatalog: editorPlugins,
            customizingLayout: uiLayoutState.customizing,
            layoutPresets: uiLayoutState.presets,
            activeLayoutPresetId: settings.activeLayoutPresetId,
            playtestAuto,
            playtestPaused,
            editorMinimapHidden:
                uiLayoutState.uiLayout.minimap[
                    sideMode === "none" ? "editor" : "editorSplit"
                ].hidden,
            referenceMinimapHidden:
                uiLayoutState.uiLayout.minimap.reference.hidden,
            fpsPositionCustom: uiLayoutState.uiLayout.fpsPosition !== null,
            sidePaneSide: uiLayoutState.uiLayout.sidePaneSide,
            actions: {
                navigateTo,
                resumeEditor: () => setView("editor"),
                requestNewChart,
                openFromFileDialog: () => void openFromFileDialog(),
                addLibraryFolder: () => void addLibraryFolder(),
                rescanLibraries: () => void rescanLibraries(),
                saveAndExitMap: (returnToHub) =>
                    void saveAndExitMap(returnToHub),
                openOptions: () => openOptions(),
                openSkins: () => setSkinsOpen(true),
                openKeybinds: () => openOptions("controls"),
                checkForUpdates: updater.checkNow,
                openWhatsNew: whatsNew.showInstalled,
                openFeedback: () => setFeedbackOpen(true),
                exitApp: requestAppExit,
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
                toggleLibraryPreview: () => toggleLibraryPreviewRef.current?.(),
                toggleHomeMusic: () => toggleHomeMusicRef.current?.(),

                save: () => void save(),
                requestNewDifficulty,
                openRateCreator: openRateCreatorForActive,
                openExport: () => void openExportForActiveSession(),
                openCopyToLibrary: () => void openCopyForActiveSession(),
                openConvertFormat: requestConvertFormat,
                openVersionHistory,
                openMapFolder: () => {
                    if (session) void handleOpenFolder(session.mapPath, true);
                },
                requestCloseMap: () => requestCloseMap(true),
                togglePlay,
                startPlaytestFromCursor: () => startPlaytest(clock.getNow()),
                startPlaytestFromStart: () => startPlaytest(0),
                toggleReferenceMode,
                openReferencePicker: () => setRefPickerOpen(true),
                toggleReferenceSync,
                alignReferenceRedLine,
                toggleBookmarkAtCursor: () => toggleBookmarkAt(),
                jumpBookmark,
                setPreviewHere: handleSetPreviewHere,
                goToPreview: handleGoToPreview,
                playPreview: handlePlayPreview,
                removePreview: handleRemovePreview,
                applyPreviewToSiblings: () =>
                    void handleApplyPreviewToSiblings(),
                seekToStart: () => seek(0),
                seekToEnd,
                jumpTimingPoint,
                zoomField: zoomStep,
                copySelectionTimestamp: () =>
                    void copySelectionTimestamp(),
                setMode,
                toggleKeyboardMode: () => setKeyboardMode((on) => !on),
                undo: handleUndo,
                redo: handleRedo,
                selectAllNotes: () =>
                    changeSelection(new Set(chart.notes.map((n) => n.id))),
                armRangeSelect,
                clearSelection: () => {
                    cancelRangeSelect();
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
                swapSelectedColumns: () => {
                    if (selectedLanes !== null) swapSelectedLanes(...selectedLanes);
                },
                rotateSelected: (delta) =>
                    edit((c) =>
                        rotateNotes(
                            c,
                            selectedIdsRef.current,
                            delta,
                            c.sections,
                            riceOnLn,
                        ),
                    ),
                shuffleSelected: () =>
                    edit((c) =>
                        shuffleNotes(
                            c,
                            selectedIdsRef.current,
                            {
                                avoidMinijacks: true,
                                minJackDivisor: 4,
                                riceOnLn,
                            },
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
                        addTimingPoint(c, clock.getNow()),
                    ),
                addSvPointAtCursor: () =>
                    edit((c) =>
                        addSvPoint(c, clock.getNow()),
                    ),
                addBreakAtCursor: () =>
                    edit((c) => {
                        const suggested = suggestBreakAt(
                            c,
                            clock.getNow(),
                            maxTime,
                        );
                        return addBreak(c, suggested.start, suggested.end);
                    }),
                autoDetectBreaks: () => edit((c) => autoDetectBreaks(c)),
                convertToSsc: convertActiveToSsc,
                addSectionAtCursor: () => {
                    const range = suggestSectionRange(
                        chartRef.current,
                        selectedIdsRef.current,
                        clock.getNow(),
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
                            cancelRangeSelect();
                        }
                        return next;
                    }),
                toggleInspector: () => setInspectorOpen((o) => !o),
                togglePluginsDrawer: () => setPluginsOpen((o) => !o),
                openPluginsModal: () => setPluginsModalOpen(true),
                pickBackground: () => void handlePickBackground(),
                removeBackground: handleRemoveBackground,
                pickVideo: () => void handlePickVideo(),
                removeVideo: handleRemoveVideo,
                toggleClicks: () => {
                    setSetting("clicksOn", !settings.clicksOn);
                    clicker.reset(player.timeMs());
                },
                toggleMetronome: () => {
                    setSetting("metronomeOn", !settings.metronomeOn);
                    metronome.reset();
                },
                toggleCustomizeLayout: () =>
                    uiLayoutState.customizing
                        ? uiLayoutState.exitCustomize()
                        : uiLayoutState.enterCustomize(),
                resetLayout: uiLayoutState.resetLayout,
                swapSidePane: uiLayoutState.swapSidePane,
                openLayoutPresets: () =>
                    uiLayoutState.setPresetsModalOpen(true),
                applyLayoutPreset: uiLayoutState.applyPresetById,
                openPlugin: (pluginId) =>
                    pluginsPanelRef.current?.openPlugin(pluginId),
                runPluginNow: (pluginId) =>
                    pluginsPanelRef.current?.runPluginNow(pluginId),
                openOptionsTab: (tab) => openOptions(tab),
                openDockBlock: (id) => {
                    setInspectorOpen(true);
                    if (!openDockIds.has(id)) {
                        toggleDockBlock(id);
                    } else if (uiLayoutState.isDocked(id)) {
                        uiLayoutState.activateTab(id);
                    } else {
                        focusDockWindow(id);
                    }
                },
                applyBackgroundToSiblings: () =>
                    void handleApplyBackgroundToSiblings(),
                openApplyMetadata,
                resetFieldPosition: () =>
                    uiLayoutState.setFieldAnchorFor(
                        editorFieldPane,
                        DEFAULT_FIELD_ANCHOR,
                    ),
                resetWorkTimer: () =>
                    void (async () => {
                        const confirmed = await confirmDialog(
                            "Reset the work timer for this difficulty?",
                            {
                                title: "Reset work timer",
                                okLabel: "Reset",
                                danger: true,
                            },
                        );
                        if (confirmed) workTimer.resetCurrent();
                    })(),
                togglePlaytestAuto: () => setPlaytestAuto((a) => !a),
                togglePlaytestPause: () => {
                    playtestPauseRef.current?.togglePause();
                },
                toggleMinimap: (pane) =>
                    uiLayoutState.toggleMinimapHidden(
                        pane === "reference"
                            ? "reference"
                            : sideMode === "none"
                              ? "editor"
                              : "editorSplit",
                    ),
                resetMinimap: (pane) =>
                    uiLayoutState.setMinimapLayoutFor(
                        pane === "reference"
                            ? "reference"
                            : sideMode === "none"
                              ? "editor"
                              : "editorSplit",
                        defaultMinimapLayout(),
                    ),
                stepSnap: scrollStep,
                stepPlaybackRate: (direction) =>
                    setSetting(
                        "playbackRate",
                        stepRateOnGrid(
                            settings.playbackRate,
                            direction,
                            settings.rateStep,
                        ),
                    ),
                resetFpsPosition: () =>
                    uiLayoutState.setFpsPositionInLayout(null),
                enterShowcase: () => enterShowcase(),
                // Collab commands (the loopback test mode is dev only)
                ...(COLLAB_LOOPBACK_ENABLED ? { toggleCollabLoopbackTest } : {}),
                hostCollabSession: () =>
                    void startCollabHost(sharedCollabAudioOffset),
                joinCollabSession: () => requestJoinCollabSession(),
                leaveCollabSession,
                downloadCollabMapFiles,
                downloadCollabVideo,
                saveCollabCopy: () => void saveCollabGuestCopy(),
                openCollabPanel: () => openCollabPanelRef.current("session"),
                openCollabChat: () => openCollabPanelRef.current("chat"),
                copyCollabInvite: collabUi.copyInvite,
                renewCollabInvite: collabUi.newInvite,
                setCollabRoomLocked: collabUi.setRoomLocked,
                pingCollabCurrentTime: () => pingCollabRef.current(false),
            },
        });
    }, [
        playtestAuto,
        playtestPaused,
        selectedLanes,
        collabUi.roomLocked,
        uiLayoutState.uiLayout.minimap,
        uiLayoutState.uiLayout.fpsPosition,
        uiLayoutState.uiLayout.sidePaneSide,
        commandPaletteOpen,
        menuBarOpen,
        hasPinnedQuickActions,
        uiLayoutState.customizing,
        uiLayoutState.presets,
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
        canUndo,
        canRedo,
        collabRole,
        canSaveCollabCopy,
        sharedCollabAudioOffset,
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
        editorPlugins,
    ]);

    // The selection toolbar only lives while notes are selectable in the editor
    const selectionToolbarBlocked =
        validSelectedIds.size === 0 ||
        notesHidden ||
        playfieldHidden ||
        sideMode === "playtest" ||
        view !== "editor";
    useEffect(() => {
        if (selectionToolbarBlocked) setSelectionToolbar(null);
    }, [selectionToolbarBlocked]);

    // Dock strips: the plugins block maps to the plugins catalog window
    const openDockIds = useMemo(() => {
        const ids = new Set<DockBlockId>(dockWindows.map((w) => w.id));
        for (const side of DOCK_SIDES) {
            for (const slot of DOCK_SLOTS) {
                for (const id of dockedTabs(uiLayoutState.uiLayout, side, slot)) {
                    ids.add(id);
                }
            }
        }
        if (pluginsOpen) ids.add("plugins");
        return ids;
    }, [dockWindows, uiLayoutState.uiLayout, pluginsOpen]);
    const openDockIdsRef = useRef(openDockIds);
    openDockIdsRef.current = openDockIds;

    const pluginsCollapsed = settings.dockLayout.plugins.collapsed;
    const visibleDockIds = useMemo(() => {
        const ids = visibleDockBlocks(
            uiLayoutState.uiLayout,
            dockWindows,
            uiLayoutState.zoneWidths.collapsed,
        );
        if (pluginsOpen && !pluginsCollapsed) ids.add("plugins");
        return ids;
    }, [
        dockWindows,
        uiLayoutState.uiLayout,
        uiLayoutState.zoneWidths,
        pluginsOpen,
        pluginsCollapsed,
    ]);

    // --- Collab: the Collab block, unread chat, join requests, pings ---
    const [collabTab, setCollabTab] = useState<CollabPanelTab>("session");
    const collabInSession = collabUi.role !== null;
    const collabChatVisible =
        view === "editor" &&
        inspectorOpen &&
        openDockIds.has("collab") &&
        collabTab === "chat";
    const collabLines = collabUi.chat;
    const lastCollabLine =
        collabLines.length > 0 ? collabLines[collabLines.length - 1] : null;
    const collabSelfClientId = collabUi.self?.clientId;
    // The last chat line read (and the last one announced)
    const [collabSeenKey, setCollabSeenKey] = useState<string | null>(null);
    const announcedLineRef = useRef<string | null>(null);
    const [chatPopups, setChatPopups] = useState<ChatPopup[]>([]);
    const wasInCollabRef = useRef(false);

    function openCollabPanel(tab: CollabPanelTab) {
        setCollabTab(tab);
        if (viewRef.current !== "editor") navigateTo("editor");
        setInspectorOpen(true);
        if (!openDockIdsRef.current.has("collab")) toggleDockBlock("collab");
    }
    const openCollabPanelRef = useRef(openCollabPanel);
    openCollabPanelRef.current = openCollabPanel;

    // The history a mapper gets when joining counts as read; then each new
    // message from someone else pops up while the chat is not visible
    useEffect(() => {
        const justStarted = collabInSession && !wasInCollabRef.current;
        wasInCollabRef.current = collabInSession;
        if (!collabInSession) {
            announcedLineRef.current = null;
            setChatPopups([]);
            setCollabSeenKey(null);
            return;
        }
        if (justStarted) {
            announcedLineRef.current = lastCollabLine?.key ?? null;
            setCollabSeenKey(lastCollabLine?.key ?? null);
            return;
        }
        const lastKey = announcedLineRef.current;
        if (lastCollabLine === null || lastCollabLine.key === lastKey) return;
        announcedLineRef.current = lastCollabLine.key;
        // Showcase is for recording: nothing pops up or sounds there
        if (collabChatVisible || showcaseOpen) return;
        const messages = newChatMessages(collabLines, lastKey, collabSelfClientId);
        if (messages.length === 0) return;
        if (sideMode !== "playtest") {
            chatSound.play(
                effectiveChannelVolume(
                    settings.masterVolume,
                    settings.masterMuted,
                    settings.collabChatSoundVolume,
                    settings.collabChatSound,
                ),
            );
        }
        if (!settings.collabChatPopups) return;
        const added = messages.map((entry): ChatPopup => {
            const member = collabUi.members.find((m) => m.uid === entry.uid);
            return {
                id: entry.id,
                name: member?.label ?? entry.name,
                color: member?.color ?? memberColor(entry),
                ...(member?.avatar !== undefined ? { avatar: member.avatar } : {}),
                text: entry.text,
            };
        });
        setChatPopups((prev) => [...prev, ...added].slice(-MAX_CHAT_POPUPS));
    }, [collabInSession, lastCollabLine]);

    useEffect(() => {
        if (!collabChatVisible) return;
        setCollabSeenKey(lastCollabLine?.key ?? null);
        setChatPopups([]);
    }, [collabChatVisible, lastCollabLine]);

    const collabUnread = useMemo(() => {
        const seen =
            collabSeenKey === null
                ? -1
                : collabLines.findIndex((l) => l.key === collabSeenKey);
        let count = 0;
        for (let i = seen + 1; i < collabLines.length; i++) {
            const line = collabLines[i];
            if (line.kind === "message" && line.entry.clientId !== collabSelfClientId) {
                count++;
            }
        }
        return count;
    }, [collabLines, collabSeenKey, collabSelfClientId]);

    // Host: each new join request is announced once
    const announcedRequestsRef = useRef(new Set<number>());
    useEffect(() => {
        for (const request of collabUi.joinRequests) {
            if (announcedRequestsRef.current.has(request.requestId)) continue;
            announcedRequestsRef.current.add(request.requestId);
            showStageToast(`${request.name} wants to join the session`, "warn", {
                label: "Review",
                run: () => openCollabPanelRef.current("session"),
            });
        }
    }, [collabUi.joinRequests]);

    // Where this mapper's mouse is on the playfield (for "ping at mouse")
    const collabPointerRef = useRef<CollabCursor | null>(null);
    function reportFieldPointer(cursor: CollabCursor | null) {
        collabPointerRef.current = cursor;
        reportCollabPointer(cursor);
    }

    // A ping at the mouse (when it is on the playfield) or at the current time
    function pingCollab(atMouse: boolean) {
        if (collabUi.role === null) {
            showStageToast("Host or join a collab session to ping", "warn");
            return;
        }
        const pointer = atMouse ? collabPointerRef.current : null;
        const sent =
            pointer !== null
                ? collabUi.sendPing(pointer.time, pointer.x)
                : collabUi.sendPing(clock.getNow());
        if (!sent) showStageToast("Too many pings — wait a moment", "warn");
    }
    const pingCollabRef = useRef(pingCollab);
    pingCollabRef.current = pingCollab;

    // The timestamp Ctrl+C copies for the selection (the chat inserts it)
    function collabSelectionTimestamp(): string {
        const ids = selectedIdsRef.current;
        const notes = chartRef.current.notes.filter((n) => ids.has(n.id));
        if (notes.length === 0) return "";
        return formatModTimestamp(notes, chartFormat(chartRef.current) === "osu");
    }

    // A chat timestamp does what the time readout does with one
    function openCollabTimestamp(stamp: ParsedModTimestamp) {
        seek(Math.min(Math.max(0, timestampSeekTime(stamp)), maxTime));
        selectTimestampNotes(stamp.notes);
    }

    const collabPanelUi = useStableProps<CollabUi>({
        ...collabUi,
        host: () => void startCollabHost(sharedCollabAudioOffset),
    });
    const collabPanelProps = useStableProps({
        ui: collabPanelUi,
        settings,
        onChangeSetting: setSetting,
        tab: collabTab,
        onChangeTab: setCollabTab,
        unreadCount: collabUnread,
        selectionTimestamp: collabSelectionTimestamp,
        onOpenTimestamp: openCollabTimestamp,
        onPingCurrentTime: () => pingCollab(false),
    });
    // Memoized so the Inspector only renders again when the panel changes
    const collabPanel = useMemo(
        () => <CollabPanel {...collabPanelProps} />,
        [collabPanelProps],
    );

    // Rebuilt on every edit, undo or redo (the history changes alone, the
    // chart changes in a collab session), so the Inspector stays memoized
    const historyViewRef = useRef(historyView);
    historyViewRef.current = historyView;
    const jumpToHistoryRef = useRef(jumpToHistory);
    jumpToHistoryRef.current = jumpToHistory;
    const undoKeyLabel = formatShortcut(shortcuts.undo);
    const redoKeyLabel = formatShortcut(shortcuts.redo);
    const historyPanel = useMemo(
        () => (
            <HistoryPanel
                getView={() => historyViewRef.current()}
                collab={collabSelf !== null}
                undoShortcut={undoKeyLabel}
                redoShortcut={redoKeyLabel}
                onJump={(index) => jumpToHistoryRef.current(index)}
            />
        ),
        // editorHistory / chart: what the view is read from
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [editorHistory, chart, collabSelf, undoKeyLabel, redoKeyLabel],
    );

    const dockBadges = useMemo<Partial<Record<DockBlockId, DockBadgeTone>>>(
        () => {
            const badges: Partial<Record<DockBlockId, DockBadgeTone>> =
                chartIssues.some((i) => i.severity === "error")
                    ? { checks: "error" }
                    : chartIssues.length > 0
                      ? { checks: "warn" }
                      : {};
            if (collabUi.joinRequests.length > 0) badges.collab = "warn";
            else if (collabUnread > 0) badges.collab = "info";
            return badges;
        },
        [chartIssues, collabUi.joinRequests.length, collabUnread],
    );

    function toggleDockBlock(id: DockBlockId) {
        if (id === "plugins") {
            setPluginsOpen((o) => !o);
            return;
        }
        if (uiLayoutState.isDocked(id)) {
            uiLayoutState.toggleDocked(id);
            return;
        }
        const topZ = currentFloatingZ();
        const z = nextFloatingZ();
        const stripSide = uiLayoutState.stripSideFor(id);
        setDockWindows((prev) =>
            toggleDockWindow(
                prev,
                id,
                topZ,
                z,
                {
                    width: window.innerWidth,
                    height: window.innerHeight,
                },
                stripSide,
            ),
        );
    }

    function runQuickCommand(commandId: string) {
        const cmd = paletteCommands.find((c) => c.id === commandId);
        if (!cmd || cmd.disabled) {
            showStageToast("Quick action is not available right now", "warn");
            return;
        }
        cmd.run();
    }

    function quickCommandTitle(commandId: string): string {
        const cmd = paletteCommands.find((c) => c.id === commandId);
        if (!cmd) return commandId;
        return cmd.shortcut ? `${cmd.title} (${cmd.shortcut})` : cmd.title;
    }

    // Leaving the editor ends layout customization
    useEffect(() => {
        if (view !== "editor" && uiLayoutState.customizing) {
            uiLayoutState.exitCustomize();
        }
    }, [view, uiLayoutState.customizing]);

    // The editor pane is narrower while reference / playtest is beside it,
    // so each layout keeps its own playfield position
    const editorFieldPane = sideMode === "none" ? "editor" : "editorSplit";
    const editorFieldAnchor =
        uiLayoutState.uiLayout.fieldAnchor[editorFieldPane];
    // The minimap keeps one layout per editor pane width too
    const editorMinimapLayout =
        uiLayoutState.uiLayout.minimap[editorFieldPane];

    // Zone data for rendering: open tabs and active tab of each group
    const zoneStacks = useMemo(() => {
        const out = {} as Record<DockSide, Record<DockSlot, DockZoneStack>>;
        for (const side of DOCK_SIDES) {
            out[side] = {} as Record<DockSlot, DockZoneStack>;
            for (const slot of DOCK_SLOTS) {
                out[side][slot] = {
                    tabs: dockedTabs(uiLayoutState.uiLayout, side, slot).map(
                        (id) => {
                            const def = dockBlockDef(id);
                            return { id, name: def.name, icon: def.icon };
                        },
                    ),
                    activeId:
                        uiLayoutState.uiLayout.zones[side].stacks[slot]
                            .activeId,
                };
            }
        }
        return out;
    }, [uiLayoutState.uiLayout]);
    // Memoized: it is part of the Inspector props, which skip renders when unchanged
    const zoneActive = useMemo(
        () => ({
            left: {
                top: zoneStacks.left.top.activeId,
                bottom: zoneStacks.left.bottom.activeId,
            },
            right: {
                top: zoneStacks.right.top.activeId,
                bottom: zoneStacks.right.bottom.activeId,
            },
        }),
        [zoneStacks],
    );
    function zoneMaxWidth(side: DockSide): number {
        const other = side === "left" ? "right" : "left";
        const otherWidth = uiLayoutState.zoneWidths[other];
        return Math.min(
            MAX_ZONE_WIDTH,
            uiLayoutState.viewportWidth -
                DOCK_CHROME_WIDTH -
                MIN_STAGE_WIDTH -
                otherWidth,
        );
    }
    function renderDockZone(side: DockSide) {
        const width = uiLayoutState.zoneWidths[side];
        if (!inspectorOpen || width <= 0) return null;
        return (
            <DockZone
                side={side}
                width={width}
                maxWidth={zoneMaxWidth(side)}
                collapsed={uiLayoutState.zoneWidths.collapsed[side]}
                split={uiLayoutState.uiLayout.zones[side].split}
                stacks={zoneStacks[side]}
                onActivate={uiLayoutState.activateTab}
                onClose={uiLayoutState.closeTab}
                onFloat={uiLayoutState.floatDocked}
                onResize={uiLayoutState.resizeZone}
                onResizeSplit={uiLayoutState.resizeZoneSplit}
                onSwap={uiLayoutState.swapZoneGroups}
                hostRefs={zoneHostRefs[side]}
            />
        );
    }
    function renderDockStrip(side: DockSide, badges?: typeof dockBadges) {
        return (
            <DockStrip
                side={side}
                items={uiLayoutState.uiLayout.strips[side]}
                openIds={openDockIds}
                visibleIds={visibleDockIds}
                badges={badges}
                customizing={uiLayoutState.customizing}
                dropMarker={uiLayoutState.stripDropMarker}
                canAddQuickAction={uiLayoutState.canAddQuickAction}
                commandTitle={quickCommandTitle}
                onToggle={toggleDockBlock}
                onRunCommand={runQuickCommand}
                onDragHover={uiLayoutState.setStripDropMarker}
                onMoveItem={uiLayoutState.moveStrip}
                onMoveToOtherSide={(index) =>
                    uiLayoutState.moveStripToOtherSide(side, index)
                }
                onRemoveItem={(index) =>
                    uiLayoutState.removeStrip(side, index)
                }
                onRenameCommand={uiLayoutState.renameQuickLabel}
                onAddQuickAction={() => {
                    uiLayoutState.beginQuickActionPick(side);
                    setCommandPaletteOpen(true);
                }}
            />
        );
    }

    function focusDockWindow(id: DockBlockId) {
        setDockWindows((prev) => {
            const win = prev.find((w) => w.id === id);
            if (!win || win.z === currentFloatingZ()) return prev;
            return patchDockWindow(prev, id, { z: nextFloatingZ() });
        });
    }

    // Menu-only entries that are not palette commands
    const menuCommands = useMemo<PaletteCommand[]>(() => {
        if (!menuBarOpen) return [];
        return [
            ...paletteCommands,
            {
                id: MENU_OPEN_IMPORT_ID,
                title: "Open / Import…",
                category: "File",
                run: () => void openFromFileDialog(),
            },
            {
                id: MENU_COMMAND_PALETTE_ID,
                title: "Command Palette…",
                category: "Tools",
                shortcut: formatShortcut(shortcuts.commandPalette) || undefined,
                run: () => setCommandPaletteOpen(true),
            },
        ];
    }, [menuBarOpen, paletteCommands, shortcuts]);

    // A palette closed by any route (Esc, Ctrl+P, backdrop) ends quick action picking
    const quickPickSide = uiLayoutState.quickActionPickSide;
    useEffect(() => {
        if (!commandPaletteOpen && quickPickSide !== null) {
            uiLayoutState.cancelQuickActionPick();
        }
    }, [commandPaletteOpen, quickPickSide]);

    const commandPaletteModal = commandPaletteOpen && (
        <CommandPalette
            commands={paletteCommands}
            recentIds={recentCommandIds}
            editorQuickActions={
                view === "editor"
                    ? {
                          maxTimeMs: maxTime,
                          onSeek: seek,
                          onSelectTimestampNotes: selectTimestampNotes,
                          onSetSnap: requestSnap,
                          onSetRate: (r) => setSetting("playbackRate", r),
                      }
                    : undefined
            }
            pick={
                quickPickSide !== null
                    ? {
                          onPick: (cmd) =>
                              uiLayoutState.addQuickActionFromCommand(
                                  quickPickSide,
                                  cmd,
                              ),
                      }
                    : undefined
            }
            onRecordRecent={handleRecordRecentCommand}
            onClose={() => setCommandPaletteOpen(false)}
        />
    );

    const layoutPresetsModal = uiLayoutState.presetsModalOpen && (
        <LayoutPresetsModal
            presets={uiLayoutState.presets}
            activeId={settings.activeLayoutPresetId}
            modified={uiLayoutState.presetModified}
            onSave={uiLayoutState.savePresetAs}
            onApply={uiLayoutState.applyPresetById}
            onUpdate={() => uiLayoutState.updateActivePreset()}
            onRename={uiLayoutState.renamePresetById}
            onDelete={uiLayoutState.deletePresetById}
            onImport={uiLayoutState.importPreset}
            onClose={() => uiLayoutState.setPresetsModalOpen(false)}
        />
    );

    const unsavedModal = unsavedModalProps !== null && (
        <UnsavedChangesModal {...unsavedModalProps} />
    );

    const smSnapFormat = session ? chartFormat(chart) : null;
    const smSnapBpmModal = snapBpmPrompt !== null &&
        (smSnapFormat === "sm" || smSnapFormat === "ssc") && (
            <SmSnapBpmModal
                chart={chart}
                format={smSnapFormat}
                divisor={snapBpmPrompt.divisor}
                cursorMs={snapBpmPrompt.cursorMs}
                fileChartCount={snapBpmPrompt.fileChartCount}
                onCancel={() => setSnapBpmPrompt(null)}
                onInsert={(choice) => {
                    setSnapBpmPrompt(null);
                    insertSnapBpmSegment(choice);
                }}
            />
        );

    const rateCreatorModal = rateCreatorModalProps !== null && (
        <RateCreatorModal {...rateCreatorModalProps} />
    );

    const batchLibraryModal = batchMetadataModalProps !== null && (
        <BatchMetadataModal {...batchMetadataModalProps} />
    );

    const volumeOverlay = <VolumeOverlay {...volumeOverlayProps} />;

    const fpsOverlayFor = (placement: "home" | "library") => (
        <FpsOverlay enabled={settings.showFpsCounter} placement={placement} />
    );

    const importModal = importModalProps !== null && (
        <ImportTargetModal {...importModalProps} />
    );

    const addLibraryModal = addLibraryModalProps !== null && (
        <AddLibraryModal {...addLibraryModalProps} />
    );

    const lazerOpenModal = lazerCopyModalProps !== null && (
        <LazerCopyModal {...lazerCopyModalProps} />
    );

    const copyToLibraryModal = copyToLibraryModalProps !== null && (
        <CopyToLibraryModal {...copyToLibraryModalProps} />
    );

    const convertFormatModal = convertFormatModalProps !== null && (
        <ConvertFormatModal {...convertFormatModalProps} />
    );

    const unusedFilesModal = unusedFilesModalProps !== null && (
        <UnusedFilesModal {...unusedFilesModalProps} />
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

    const optionsModal = optionsOpen && (
        <OptionsModal
            {...optionsLibraryProps}
            settings={settings}
            skins={allSkins}
            initialTab={optionsInitialTab}
            activeKeyCount={chart.keyCount}
            defaultHitsound={defaultHitsound}
            collabActive={collabRole !== null}
            riceOnLnSupported={session === null || riceOnLnSupported}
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
            onCheckForUpdates={updater.checkNow}
            onClose={() => setOptionsOpen(false)}
        />
    );

    const feedbackModal = feedbackOpen && (
        <FeedbackModal
            screen={
                showcaseOpen
                    ? "Showcase"
                    : view === "home"
                      ? "Home"
                      : view === "library"
                        ? "Library Explorer"
                        : sideMode === "playtest"
                          ? "Editor (playtest)"
                          : sideMode === "reference"
                            ? "Editor (reference)"
                            : "Editor"
            }
            chartFormat={
                view === "editor" && session !== null ? activeFormat : null
            }
            keyCount={
                view === "editor" && session !== null ? chart.keyCount : null
            }
            onClose={() => setFeedbackOpen(false)}
        />
    );

    // The update card, the What's new window and new chat messages, on every
    // screen
    const updateNotice = (
        <>
            <ChatPopups
                popups={chatPopups}
                onOpen={() => openCollabPanel("chat")}
                onDismiss={(id) =>
                    setChatPopups((prev) => prev.filter((p) => p.id !== id))
                }
            />
            <UpdateNotice
                state={updater.state}
                onInstall={updater.install}
                onDismiss={updater.dismiss}
                onShowNotes={(version, notes) =>
                    whatsNew.showUpdateNotes(version, notes, updater.install)
                }
            />
            {whatsNew.view !== null && (
                <ReleaseNotesModal
                    title={whatsNew.view.title}
                    notes={whatsNew.view.notes}
                    seenVersion={whatsNew.view.seenVersion}
                    onInstall={whatsNew.view.onInstall}
                    onClose={whatsNew.close}
                />
            )}
        </>
    );

    const referencePickerModal = referencePickerModalProps !== null && (
        <ReferencePickerModal {...referencePickerModalProps} />
    );

    const skinsModal = skinsOpen && <SkinsModal {...skinsModalProps} />;

    const applyMetadataModal = applyMetadataOpen && session !== null && (
        <ApplyMetadataModal
            chartFormat={activeFormat}
            difficulty={chart.difficulty ?? { hp: 5, od: 5 }}
            onLoadSiblings={loadSiblingMaps}
            onBatchApply={applyBatchMetadataToSet}
            onClose={() => setApplyMetadataOpen(false)}
        />
    );

    const versionHistoryModal = versionHistoryModalProps !== null && (
        <VersionHistoryModal {...versionHistoryModalProps} />
    );

    const convertEncodingModal = convertEncodingModalProps !== null && (
        <ConvertEncodingModal {...convertEncodingModalProps} />
    );
    const collabOfferModal = collabOfferModalProps !== null && (
        <CollabOfferModal {...collabOfferModalProps} />
    );
    // Join Session, the first-time name and a guest's ended session: shown
    // on every screen (a join may start or end outside the editor)
    const collabModals = (
        <>
            {collabUi.joinDialogOpen && (
                <JoinSessionModal
                    connecting={collabUi.connecting}
                    waitingForHost={collabUi.waitingForHost}
                    waitingForOldConnection={collabUi.waitingForOldConnection}
                    needsName={settings.collabProfileName === ""}
                    error={collabUi.joinError}
                    onJoin={collabUi.join}
                    onCancelJoin={collabUi.cancelJoin}
                    onClose={collabUi.closeJoinDialog}
                />
            )}
            {collabUi.namePrompt && (
                <CollabNameModal onAnswer={collabUi.answerNamePrompt} />
            )}
            {collabUi.ended !== null && (
                <CollabEndedModal
                    ended={collabUi.ended}
                    canSaveCopy={collabUi.canSaveCopy}
                    onSaveCopy={collabUi.saveEndedCopy}
                    onClose={collabUi.dismissEnded}
                />
            )}
        </>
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

    const playtestPauseKey = formatShortcut(
        playtestPauseCombo(keybinds, shortcuts),
    );
    const hideNotesKey = formatShortcut(shortcuts.toggleHideNotes);
    const showNotesLabel = hideNotesKey
        ? `Show notes (${hideNotesKey})`
        : "Show notes";
    const hidePlayfieldKey = formatShortcut(shortcuts.toggleHidePlayfield);
    const showPlayfieldLabel = hidePlayfieldKey
        ? `Show playfield (${hidePlayfieldKey})`
        : "Show playfield";

    // Panels and bars read the playback time from this context
    function withClock(node: ReactNode) {
        return (
            <PlaybackClockContext.Provider value={clock}>
                {node}
            </PlaybackClockContext.Provider>
        );
    }

    if (view === "home") {
        return withClock(
            <>
                <HomeView
                    {...homeViewLibraryProps}
                    {...homeViewFlowProps}
                    usageSource={workTimer}
                    openingPath={openingPath}
                    activeSession={activeSessionSummary}
                    optionsShortcut={formatShortcut(shortcuts.openOptions)}
                    newChartShortcut={formatShortcut(shortcuts.newChart)}
                    musicVolume={effectiveMusicVolume}
                    musicPaused={settings.homeMusicPaused}
                    onMusicPausedChange={(paused) =>
                        setSetting("homeMusicPaused", paused)
                    }
                    toggleMusicRef={toggleHomeMusicRef}
                    mapNameMode={settings.homeMapNameMode}
                    onOpenOptions={() => openOptions()}
                    onOpenFeedback={() => setFeedbackOpen(true)}
                    onExit={requestAppExit}
                    onResumeEditor={() => setView("editor")}
                    onJoinSession={() => {
                        if (collabUi.role !== null) {
                            openCollabPanel("session");
                            return;
                        }
                        collabUi.openJoinDialog();
                    }}
                />
                {collabModals}
                {volumeOverlay}
                {updateNotice}
                {unsavedModal}
                {importModal}
                {dropOverlay}
                {newChartModal}
                {missingAudioModal}
                {addLibraryModal}
                {lazerOpenModal}
                {optionsModal}
                {feedbackModal}
                {skinsModal}
                {fpsOverlayFor("home")}
                {commandPaletteModal}
            </>
        );
    }

    if (view === "library") {
        return withClock(
            <>
                <LibraryView
                    {...libraryViewProps}
                    {...libraryViewFlowProps}
                    openingPath={openingPath}
                    activeSession={activeSessionSummary}
                    optionsShortcut={formatShortcut(shortcuts.openOptions)}
                    previewVolume={effectiveMusicVolume}
                    toggleChartPreviewRef={toggleLibraryPreviewRef}
                    chartPreview={{
                        shortcut: shortcuts.libraryPreview,
                        skin: playtestSkinCtx,
                        pxPerMs: settings.playtestPxPerMs,
                        upscroll: settings.playtestUpscroll,
                        svOn: settings.playtestSvOn,
                        fieldOpacity: settings.fieldOpacity,
                        densityColorMode: settings.densityColorMode,
                        laneWidthFor: (keyCount) =>
                            resolveSkinColumnWidth(
                                settings.skinColumnWidths,
                                playtestSkinCtx.skin.id,
                                keyCount,
                            ),
                        judgementLineFor: (keyCount) =>
                            judgementLineVisible(
                                settings.playtestJudgementLine,
                                playtestSkinCtx.skin,
                                keyCount,
                            ),
                        audioOffsetFor: (diff) =>
                            resolveMapAudioOffset(
                                diff.libraryKind,
                                settings.libraryAudioOffsets,
                                mapAudioOffsets[
                                    normalizeMapAudioOffsetKey(diff.mapPath)
                                ],
                            ),
                    }}
                    onOpenOptions={() => openOptions()}
                    onSaveAndCloseSession={() => void saveAndExitMap(false)}
                    onGoHome={() => navigateTo("home")}
                    onResumeEditor={() => setView("editor")}
                />
                {collabModals}
                {volumeOverlay}
                {updateNotice}
                {unsavedModal}
                {importModal}
                {dropOverlay}
                {newChartModal}
                {missingAudioModal}
                {addLibraryModal}
                {exportModal}
                {lazerOpenModal}
                {optionsModal}
                {feedbackModal}
                {skinsModal}
                {fpsOverlayFor("library")}
                {copyToLibraryModal}
                {unusedFilesModal}
                {batchLibraryModal}
                {commandPaletteModal}
                {rateCreatorModal}
            </>
        );
    }

    // Showcase mode replaces the whole editor screen (dock windows included)
    if (showcaseOpen && session !== null) {
        return withClock(
            <>
                <ShowcaseView
                    chart={chart}
                    player={player}
                    playing={playing}
                    maxTime={maxTime}
                    background={background}
                    skin={playtestSkinCtx}
                    // Rate-independent scroll: same on-screen speed as playtest
                    pxPerMs={rateScrollSpeed(
                        settings.playtestPxPerMs,
                        settings.playbackRate,
                        settings.rateIndependentScroll,
                    )}
                    upscroll={settings.playtestUpscroll}
                    svOn={settings.playtestSvOn}
                    laneWidth={playtestLaneWidth}
                    fieldOpacity={settings.fieldOpacity}
                    judgementLine={playtestJudgementLine}
                    playbackRate={settings.playbackRate}
                    layout={uiLayoutState.uiLayout.showcase}
                    onLayoutChange={uiLayoutState.updateShowcase}
                    hitsoundsOn={settings.clicksOn}
                    onToggleHitsounds={() => {
                        setSetting("clicksOn", !settings.clicksOn);
                        clicker.reset(player.timeMs());
                    }}
                    onTogglePlay={togglePlay}
                    onSeek={seek}
                    plugins={showcasePlugins}
                    onRunPlugin={runShowcasePlugin}
                    volumeHudVisible={volumeOverlayProps.visible}
                    onExit={exitShowcase}
                    onFinished={() => {
                        // Back where the editor was, paused, at full volume
                        seekAndPause(showcaseReturnMsRef.current);
                        player.resetOutputFade();
                        exitShowcase();
                    }}
                />
                {volumeOverlay}
                {unsavedModal}
                {collabModals}
                {optionsModal}
                {feedbackModal}
                {commandPaletteModal}
            </>,
        );
    }

    return withClock(
        <main className="app">
            <StableTopBar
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
                canUndo={canUndo}
                canRedo={canRedo}
                docksOpen={inspectorOpen}
                shortcuts={shortcuts}
                playtestActive={sideMode === "playtest"}
                menuCommands={menuCommands}
                workTimer={workTimer}
                collabMembers={collabMembers}
                collabControls={{
                    color: settings.collabProfileColor,
                    labelMode: settings.collabCursorLabel,
                    onColorChange: (color) =>
                        setSetting("collabProfileColor", color),
                    onLabelModeChange: (mode) =>
                        setSetting("collabCursorLabel", mode),
                    onJumpTo: jumpToCollabMember,
                    unread: collabUnread,
                    onOpenPanel: () =>
                        openCollabPanelRef.current(
                            collabUnread > 0 ? "chat" : "session",
                        ),
                }}
                collabViewer={collabUi.self?.role === "viewer"}
                collabHostSave={collabHostSave}
                onMenuOpenChange={setMenuBarOpen}
                onTogglePlaytest={() => {
                    if (sideMode === "playtest") exitPlaytest(clock.getNow());
                    else startPlaytest(clock.getNow());
                }}
                referenceActive={sideMode === "reference"}
                onToggleReference={toggleReferenceMode}
                onGoHome={() => navigateTo("home")}
                onSave={() => void save()}
                onUndo={handleUndo}
                onRedo={handleRedo}
                onToggleDocks={() => setInspectorOpen((o) => !o)}
            />

            <div className="workspace">
                <StableToolRail
                    mode={mode}
                    supportedTypes={allowedNoteTypes}
                    keyboardMode={keyboardMode}
                    shortcuts={shortcuts}
                    notesHidden={notesHidden}
                    onToggleHideNotes={() => setNotesHidden((h) => !h)}
                    onModeChange={setMode}
                    onToggleKeyboard={() => setKeyboardMode((on) => !on)}
                />

                {inspectorOpen && renderDockStrip("left")}
                {renderDockZone("left")}

                <div className="stage">
                    <FpsOverlay
                        enabled={settings.showFpsCounter}
                        placement="editor"
                        position={uiLayoutState.uiLayout.fpsPosition}
                        customizing={uiLayoutState.customizing}
                        onMove={uiLayoutState.setFpsPositionInLayout}
                    />
                    {uiLayoutState.customizing && (
                        <CustomizeBar
                            presetName={
                                uiLayoutState.activePreset?.name ?? null
                            }
                            presetModified={uiLayoutState.presetModified}
                            onUpdatePreset={uiLayoutState.updateActivePreset}
                            onReset={uiLayoutState.resetLayout}
                            onOpenPresets={() =>
                                uiLayoutState.setPresetsModalOpen(true)
                            }
                            sidePaneSide={uiLayoutState.uiLayout.sidePaneSide}
                            onSwapSidePane={uiLayoutState.swapSidePane}
                            onDone={uiLayoutState.exitCustomize}
                        />
                    )}
                    <PlaybackTime>
                        {(time) => (
                            <StageBackdrop
                                background={background}
                                videoPath={videoPath}
                                videoEnabled={settings.videoEnabled}
                                videoAvailable={videoAvailable}
                                videoOffsetMs={chart.videoOffsetMs ?? 0}
                                backgroundDim={settings.backgroundDim}
                                playfieldHidden={playfieldHidden}
                                player={player}
                                time={time}
                                playing={playing}
                                playtestActive={sideMode === "playtest"}
                                playbackRate={settings.playbackRate}
                                seekVersion={seekVersion}
                                onVideoAvailabilityChange={setVideoAvailable}
                            />
                        )}
                    </PlaybackTime>
                    {sideMode === "playtest" && (
                        <PlaytestBar
                            playbackRate={settings.playbackRate}
                            pxPerMs={settings.playtestPxPerMs}
                            svOn={settings.playtestSvOn}
                            judgmentMode={settings.playtestJudgmentMode}
                            customWindows={settings.playtestCustomWindows}
                            mapOd={chart.difficulty?.od ?? 8}
                            mapFormat={activeFormat}
                            startTimeMs={playtestRun.startTimeMs}
                            hitsoundsOn={settings.playtestHitsoundsOn}
                            autoOn={playtestAuto}
                            paused={playtestPaused}
                            pauseKey={playtestPauseKey}
                            onTogglePause={() => {
                                playtestPauseRef.current?.togglePause();
                            }}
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
                            onExit={() => exitPlaytest(clock.getNow())}
                        />
                    )}
                    {sideMode === "reference" && !playfieldHidden && (
                        <PlaybackTime>
                            {(time) => (
                                <ReferenceBar
                                    refMap={refMap}
                                    sync={refSync}
                                    effectiveTimeMs={effectiveReferenceTime(
                                        refSync,
                                        time,
                                        refAutoOffset,
                                    )}
                                    autoOffsetMs={refAutoOffset}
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
                                    onAlignRedLine={alignReferenceRedLine}
                                    onToggleSv={(on) => setSetting("referenceSvOn", on)}
                                    onChangeOpacity={(v) =>
                                        setSetting("referenceOpacity", v)
                                    }
                                    onCopySelected={copyReferenceNotes}
                                    onClose={toggleReferenceMode}
                                />
                            )}
                        </PlaybackTime>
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
                                    title={showNotesLabel}
                                    onClick={(e) => {
                                        e.currentTarget.blur();
                                        setNotesHidden(false);
                                    }}
                                >
                                    {showNotesLabel}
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
                                title={showPlayfieldLabel}
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    setPlayfieldHidden(false);
                                }}
                            >
                                {showPlayfieldLabel}
                            </button>
                        </div>
                    )}

                    {!playfieldHidden && (
                        <div
                            className={`stage-columns${
                                uiLayoutState.uiLayout.sidePaneSide === "left"
                                    ? " stage-columns-swapped"
                                    : ""
                            }`}
                        >
                            <div
                                className="stage-pane"
                                onMouseDownCapture={() => {
                                    activePaneRef.current = "editor";
                                }}
                            >
                                <PlaybackTime>
                                    {(time) => (
                                        <Field
                                            chart={chart}
                                            currentTime={time}
                                            pxPerMs={editorScrollSpeed}
                                            snapDivisor={divisor}
                                            waveform={waveformState}
                                            mode={mode}
                                            skin={editorSkinCtx}
                                            upscroll={settings.upscroll}
                                            selectedIds={validSelectedIds}
                                            selectionAnchor={selectAnchor ?? undefined}
                                            rangeSelectArmed={rangeSelectArmed}
                                            background={background?.image}
                                            svTrack={svTrack}
                                            smScroll={smScroll}
                                            preferredLaneWidth={editorLaneWidth}
                                            paneWidthRef={editorPaneWidthRef}
                                            songEndMs={duration}
                                            fieldAnchor={editorFieldAnchor}
                                            interactionLocked={uiLayoutState.customizing}
                                            backgroundDim={settings.backgroundDim}
                                            spectrogram={spectrogramState}
                                            transparentBackdrop
                                            breakConflictIndices={
                                                breakConflictsSet
                                            }
                                            extraGhosts={
                                                notesHidden ? undefined : keyboardGhosts
                                            }
                                            sections={fieldSections}
                                            sectionLabelFontSize={
                                                settings.sectionLabelFontSize
                                            }
                                            presence={
                                                collabSelf !== null
                                                    ? collabPresence
                                                    : undefined
                                            }
                                            onPointerMove={
                                                collabSelf !== null
                                                    ? reportFieldPointer
                                                    : undefined
                                            }
                                            pings={
                                                collabSelf !== null
                                                    ? collabUi.pings
                                                    : undefined
                                            }
                                            remoteLabelMode={
                                                settings.collabCursorLabel
                                            }
                                            selectionColor={collabSelectionColor}
                                            hideNotes={notesHidden}
                                            fieldOpacity={settings.fieldOpacity}
                                            player={player}
                                            snapColors={settings.snapColors}
                                            showTimingLines={settings.showTimingLines}
                                            riceOnLn={riceOnLn}
                                            freeGhost={settings.freeGhost}
                                            playing={
                                                playing ||
                                                (sideMode === "playtest" &&
                                                    songLoaded)
                                            }
                                            onPlace={(lane, start, end, noteType, at) => {
                                                recordActiveSnapIfCustom();
                                                editNotes((c) =>
                                                    addNote(
                                                        c,
                                                        lane,
                                                        start,
                                                        end,
                                                        c.sections,
                                                        noteType,
                                                        at,
                                                        riceOnLn,
                                                    ),
                                                );
                                            }}
                                            onPlaceRices={(lanes, spots, noteType) => {
                                                recordActiveSnapIfCustom();
                                                editNotes((c) =>
                                                    addRiceGrid(
                                                        c,
                                                        lanes,
                                                        spots.map((s) => s.time),
                                                        c.sections,
                                                        noteType,
                                                        spots.map((s) => s.beat),
                                                        riceOnLn,
                                                    ),
                                                );
                                            }}
                                            onResize={(id, release, holdType, beat) => {
                                                recordActiveSnapIfCustom();
                                                editNotes((c) =>
                                                    resizeNote(
                                                        c,
                                                        id,
                                                        release,
                                                        c.sections,
                                                        holdType,
                                                        beat,
                                                        riceOnLn,
                                                    ),
                                                );
                                            }}
                                            onConvertToRice={(id) =>
                                                editNotes((c) =>
                                                    holdToRice(c, id, c.sections),
                                                )
                                            }
                                            onMoveNotes={(
                                                origins,
                                                deltaLane,
                                                deltaTime,
                                                deltaBeats,
                                            ) => {
                                                recordActiveSnapIfCustom();
                                                editNotes((c) =>
                                                    moveNotesFrom(
                                                        c,
                                                        origins,
                                                        deltaLane,
                                                        deltaTime,
                                                        c.sections,
                                                        deltaBeats,
                                                        riceOnLn,
                                                    ),
                                                );
                                            }}
                                            onRemove={(id) =>
                                                edit((c) =>
                                                    removeNote(c, id, c.sections),
                                                )
                                            }
                                            onBeginAnchorSelect={beginAnchorSelect}
                                            onCompleteAnchorSelect={
                                                completeAnchorSelect
                                            }
                                            onOpenSelectionToolbar={(x, y) =>
                                                setSelectionToolbar({ x, y })
                                            }
                                            onDraggingChange={setFieldDragging}
                                            keyLabels={keyboardKeyLabels}
                                            activeLanes={activeLanes}
                                            onSelect={selectEditorNotes}
                                            onScroll={wheelScroll}
                                            onZoom={zoomStep}
                                        />
                                    )}
                                </PlaybackTime>
                                <PlaybackTime>
                                    {(time) => (
                                        <Minimap
                                            chart={chart}
                                            currentTime={time}
                                            maxTime={maxTime}
                                            pxPerMs={editorScrollSpeed}
                                            upscroll={settings.upscroll}
                                            sections={fieldSections}
                                            pings={
                                                collabSelf !== null
                                                    ? collabUi.pings
                                                    : undefined
                                            }
                                            skin={editorSkinCtx}
                                            player={player}
                                            playing={
                                                playing ||
                                                (sideMode === "playtest" &&
                                                    songLoaded)
                                            }
                                            invertScroll={settings.invertScroll}
                                            selectedIds={validSelectedIds}
                                            selectionColor={collabSelectionColor}
                                            seekVersion={seekVersion}
                                            preferredLaneWidth={editorLaneWidth}
                                            fieldAnchor={editorFieldAnchor}
                                            layout={editorMinimapLayout}
                                            ignorePointer={fieldDragging}
                                            onSeek={seek}
                                        />
                                    )}
                                </PlaybackTime>
                                {uiLayoutState.customizing && (
                                    <FieldAnchorHandle
                                        keyCount={chart.keyCount}
                                        upscroll={settings.upscroll}
                                        preferredLaneWidth={editorLaneWidth}
                                        anchor={editorFieldAnchor}
                                        onChange={(anchor) =>
                                            uiLayoutState.setFieldAnchorFor(
                                                editorFieldPane,
                                                anchor,
                                            )
                                        }
                                    />
                                )}
                                {uiLayoutState.customizing &&
                                    !editorMinimapLayout.hidden && (
                                        <MinimapHandle
                                            keyCount={chart.keyCount}
                                            preferredLaneWidth={editorLaneWidth}
                                            fieldAnchor={editorFieldAnchor}
                                            layout={editorMinimapLayout}
                                            onChange={(patch) =>
                                                uiLayoutState.setMinimapLayoutFor(
                                                    editorFieldPane,
                                                    patch,
                                                )
                                            }
                                        />
                                    )}

                                {(autosaveToast !== null ||
                                    externalChange !== null ||
                                    audioLoading ||
                                    rangeSelectArmed ||
                                    selectAnchor !== null) && (
                                    <div className="stage-notices">
                                        {audioLoading && (
                                            <div
                                                className="stage-toast"
                                                role="status"
                                            >
                                                <span className="stage-toast-dot" />
                                                <span>
                                                    Loading audio… Playback
                                                    starts when it is ready
                                                </span>
                                            </div>
                                        )}
                                        {(rangeSelectArmed ||
                                            selectAnchor !== null) && (
                                            <div
                                                className="stage-toast range-hint"
                                                role="status"
                                            >
                                                <span className="stage-toast-dot" />
                                                <span>
                                                    {selectAnchor === null &&
                                                    refSelectAnchor === null
                                                        ? "Range select: click the first point · Esc to cancel"
                                                        : "Range select: click the second point · Esc to cancel"}
                                                </span>
                                            </div>
                                        )}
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
                                                className={`stage-toast ${autosaveToast.kind}${autosaveToast.action ? " has-action" : ""}`}
                                                role="status"
                                            >
                                                <span className="stage-toast-dot" />
                                                <span>
                                                    {autosaveToast.text}
                                                </span>
                                                {autosaveToast.action && (
                                                    <button
                                                        className="btn-compact"
                                                        onClick={() => {
                                                            const action =
                                                                autosaveToast.action;
                                                            hideStageToast();
                                                            action?.run();
                                                        }}
                                                    >
                                                        {
                                                            autosaveToast
                                                                .action.label
                                                        }
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                            {sideMode === "playtest" && (
                                <PlaytestPane
                                    chart={chart}
                                    player={player}
                                    hasAudio={songLoaded}
                                    startTimeMs={playtestRun.startTimeMs}
                                    runId={playtestRun.runId}
                                    startPaused={playtestRun.startPaused}
                                    pauseRef={playtestPauseRef}
                                    onPausedChange={setPlaytestPaused}
                                    leadInSec={settings.playtestLeadInSec}
                                    maxTime={maxTime}
                                    skin={playtestSkinCtx}
                                    pxPerMs={settings.playtestPxPerMs}
                                    svOn={settings.playtestSvOn}
                                    judgmentMode={settings.playtestJudgmentMode}
                                    customWindows={
                                        settings.playtestCustomWindows
                                    }
                                    upscroll={settings.playtestUpscroll}
                                    playbackRate={settings.playbackRate}
                                    rateIndependent={
                                        settings.rateIndependentScroll
                                    }
                                    hitsoundsOn={settings.playtestHitsoundsOn}
                                    keybinds={keybinds}
                                    shortcuts={shortcuts}
                                    preferredLaneWidth={playtestLaneWidth}
                                    fieldAnchor={
                                        uiLayoutState.uiLayout.fieldAnchor
                                            .playtest
                                    }
                                    customizing={uiLayoutState.customizing}
                                    onFieldAnchorChange={(anchor) =>
                                        uiLayoutState.setFieldAnchorFor(
                                            "playtest",
                                            anchor,
                                        )
                                    }
                                    hitPosition={
                                        uiLayoutState.uiLayout
                                            .playtestHitPosition
                                    }
                                    onHitPositionChange={
                                        uiLayoutState.setPlaytestHitPositionInLayout
                                    }
                                    hud={uiLayoutState.uiLayout.playtestHud}
                                    onHudChange={
                                        uiLayoutState.setPlaytestHudElementInLayout
                                    }
                                    autoOn={playtestAuto}
                                    fieldOpacity={settings.fieldOpacity}
                                    judgementLine={playtestJudgementLine}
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
                                    onSyncEditorTime={(ms) =>
                                        clock.publish(ms)
                                    }
                                    onExit={(finalMs) => exitPlaytest(finalMs)}
                                />
                            )}
                            {sideMode === "reference" && (
                                <PlaybackTime>
                                    {(time) => (
                                        <ReferencePane
                                            refMap={refMap}
                                            currentTime={effectiveReferenceTime(
                                                refSync,
                                                time,
                                                refAutoOffset,
                                            )}
                                            pxPerMs={editorScrollSpeed}
                                            snapDivisor={divisor}
                                            upscroll={settings.upscroll}
                                            invertScroll={settings.invertScroll}
                                            synced={refSync.synced}
                                            skin={referenceSkinCtx}
                                            svOn={settings.referenceSvOn}
                                            opacity={settings.referenceOpacity}
                                            selectedIds={refSelectedIds}
                                            preferredLaneWidth={referenceLaneWidth}
                                            fieldAnchor={
                                                uiLayoutState.uiLayout.fieldAnchor
                                                    .reference
                                            }
                                            customizing={uiLayoutState.customizing}
                                            onFieldAnchorChange={(anchor) =>
                                                uiLayoutState.setFieldAnchorFor(
                                                    "reference",
                                                    anchor,
                                                )
                                            }
                                            minimapLayout={
                                                uiLayoutState.uiLayout.minimap
                                                    .reference
                                            }
                                            onMinimapLayoutChange={(patch) =>
                                                uiLayoutState.setMinimapLayoutFor(
                                                    "reference",
                                                    patch,
                                                )
                                            }
                                            seekVersion={
                                                refSync.synced
                                                    ? seekVersion
                                                    : refSeekVersion
                                            }
                                            player={player}
                                            playing={playing}
                                            offsetMs={refSync.offsetMs + refAutoOffset}
                                            rangeSelectArmed={
                                                rangeSelectArmed ||
                                                refSelectAnchor !== null
                                            }
                                            rangeSelectAnchor={refSelectAnchor}
                                            onRangeSelectPoint={
                                                referenceRangeSelectPoint
                                            }
                                            onPaneMouseDown={() => {
                                                activePaneRef.current = "reference";
                                            }}
                                            onSelect={selectReferenceNotes}
                                            onSeek={seekReference}
                                            onEditorScroll={wheelScroll}
                                            fieldOpacity={settings.fieldOpacity}
                                            onStepIndependent={stepReferenceIndependent}
                                            onZoom={zoomStep}
                                            onOpenPicker={() => setRefPickerOpen(true)}
                                        />
                                    )}
                                </PlaybackTime>
                            )}
                        </div>
                    )}
                </div>

                {renderDockZone("right")}
                {inspectorOpen && renderDockStrip("right", dockBadges)}

                <StablePluginsPanel
                    drawerOpen={pluginsOpen}
                    catalog={editorPlugins}
                    catalogReady={pluginsHydrated}
                    savedCatalog={settings.dockLayout.plugins}
                    savedWindows={settings.dockLayout.pluginWindows}
                    savedParams={settings.pluginParams}
                    onLayoutChange={(catalogPos, windows) =>
                        updateDockLayout((prev) => ({
                            ...prev,
                            plugins: catalogPos
                                ? { ...prev.plugins, ...catalogPos }
                                : prev.plugins,
                            pluginWindows: windows,
                        }))
                    }
                    onParamsChange={(store) =>
                        setSettings((prev) =>
                            JSON.stringify(prev.pluginParams) ===
                            JSON.stringify(store)
                                ? prev
                                : { ...prev, pluginParams: store },
                        )
                    }
                    keyCount={chart.keyCount}
                    selectedCount={validSelectedIds.size}
                    hasSession={session !== null}
                    actionsRef={pluginsPanelRef}
                    onRunPlugin={handleRunPlugin}
                    onApprovePlugin={handleApproveUserPlugin}
                    onOpenManager={() => setPluginsModalOpen(true)}
                    onSeek={seek}
                    onSelectNotes={(ids) => changeSelection(new Set(ids))}
                    onOpenCreatedDiff={(mapPath) => {
                        const lib = session
                            ? libraries.find((l) => l.id === session.libraryId)
                            : undefined;
                        if (!lib) return;
                        guardUnsaved(
                            () => void openMapByPath(lib, mapPath),
                            "opening another map",
                        );
                    }}
                    onLoadCreatedInReference={(mapPath) =>
                        void loadReferenceTarget({ mapPath })
                    }
                    onClose={() => setPluginsOpen(false)}
                />

                {inspectorOpen && (
                    <StableInspector
                        collab={collabPanel}
                        history={historyPanel}
                        docked={{
                            active: zoneActive,
                            hosts: zoneHosts,
                        }}
                        windows={{
                            open: dockWindows,
                            customizing: uiLayoutState.customizing,
                            onDock: (id, target) => {
                                if (id !== "plugins") {
                                    uiLayoutState.dockFloating(
                                        id,
                                        target.side,
                                        target.slot,
                                    );
                                }
                            },
                            previewDock: (x, y) =>
                                dockDropPreview(uiLayoutState.uiLayout, x, y, {
                                    width: window.innerWidth,
                                    height: window.innerHeight,
                                }),
                            onFocus: focusDockWindow,
                            onMove: (id, x, y) =>
                                setDockWindows((prev) =>
                                    patchDockWindow(prev, id, { x, y }),
                                ),
                            onToggleCollapse: (id) =>
                                setDockWindows((prev) => {
                                    const win = prev.find((w) => w.id === id);
                                    return win
                                        ? patchDockWindow(prev, id, {
                                              collapsed: !win.collapsed,
                                          })
                                        : prev;
                                }),
                            onClose: (id) =>
                                setDockWindows((prev) =>
                                    closeDockWindow(prev, id),
                                ),
                        }}
                        editor={{
                            chart,
                            chartFormat: activeFormat,
                            hasSession: session !== null,
                            maxTime,
                            currentDivisor: divisor,
                            selectedIds: validSelectedIds,
                            selectedCount: validSelectedIds.size,
                            onSeek: seek,
                            onSeekAndPause: seekAndPause,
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
                            fieldAnchor: editorFieldAnchor,
                            fieldAnchorSplit: editorFieldPane === "editorSplit",
                            onChangeFieldAnchor: (anchor) =>
                                uiLayoutState.setFieldAnchorFor(
                                    editorFieldPane,
                                    anchor,
                                ),
                            minimaps: [
                                {
                                    key: "editor",
                                    label:
                                        editorFieldPane === "editorSplit"
                                            ? "Editor minimap (split view)"
                                            : "Editor minimap",
                                    layout: editorMinimapLayout,
                                    onChange: (patch) =>
                                        uiLayoutState.setMinimapLayoutFor(
                                            editorFieldPane,
                                            patch,
                                        ),
                                },
                                ...(sideMode === "reference"
                                    ? [
                                          {
                                              key: "reference",
                                              label: "Reference minimap",
                                              layout: uiLayoutState.uiLayout
                                                  .minimap.reference,
                                              onChange: (
                                                  patch: Partial<MinimapLayout>,
                                              ) =>
                                                  uiLayoutState.setMinimapLayoutFor(
                                                      "reference",
                                                      patch,
                                                  ),
                                          },
                                      ]
                                    : []),
                            ],
                            onChangeSetting: setSetting,
                            onEnterShowcase: () => enterShowcase(),
                            onToggleHidePlayfield: () =>
                                setPlayfieldHidden((h) => {
                                    const next = !h;
                                    if (next) {
                                        clearHeldLanes();
                                        cancelRangeSelect();
                                    }
                                    return next;
                                }),
                            onPickBackground: () => void handlePickBackground(),
                            onRemoveBackground: handleRemoveBackground,
                            onApplyBackgroundToSiblings: () =>
                                void handleApplyBackgroundToSiblings(),
                            canEditVideo: Boolean(
                                session &&
                                    !session.readOnly &&
                                    activeFormat === "osu",
                            ),
                            onPickVideo: () => void handlePickVideo(),
                            onRemoveVideo: handleRemoveVideo,
                            onChangeVideoOffset: handleSetVideoOffset,
                            canEditPreview: Boolean(
                                session && !session.readOnly,
                            ),
                            canPlayPreview:
                                player.audioBuffer !== null &&
                                sideMode !== "playtest",
                            onChangePreviewTime: handleSetPreviewTime,
                            onSetPreviewHere: handleSetPreviewHere,
                            onRemovePreview: handleRemovePreview,
                            onChangePreviewLength: handleSetPreviewLength,
                            onGoToPreview: handleGoToPreview,
                            onPlayPreview: handlePlayPreview,
                            onApplyPreviewToSiblings: () =>
                                void handleApplyPreviewToSiblings(),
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
                            autoAudioOffsetMs:
                                session !== null &&
                                (session.format === "sm" ||
                                    session.format === "ssc")
                                    ? (session.autoAudioOffsetMs ?? 0)
                                    : null,
                            autoAudioOffsetInDecoder:
                                session?.audioAlignedByRust ?? false,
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
                                edit(updater, undefined, undefined, toast);
                                if (toast) showStageToast(toast, "ok");
                            },
                            onApplySmTiming: edit,
                            onConvertToSsc: canConvertToSsc
                                ? convertActiveToSsc
                                : undefined,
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
                            sectionsCollab,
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
                            canConvertFormat,
                            onConvertFormat: requestConvertFormat,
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
                            onOpenApplyMetadata: openApplyMetadata,
                            onAddBreakAtCursor: () =>
                                edit((c) => {
                                    const suggested = suggestBreakAt(
                                        c,
                                        clock.getNow(),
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
                                    clock.getNow(),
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
                                        riceOnLn,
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
                                        riceOnLn,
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
                                            riceOnLn,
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

            <StableTransportBar
                chart={chart}
                playing={playing}
                player={player}
                canPlay={session !== null && !audioLoading}
                maxTime={maxTime}
                divisor={divisor}
                playbackRate={settings.playbackRate}
                rateStep={settings.rateStep}
                densityColorMode={settings.densityColorMode}
                customSnaps={settings.customSnaps}
                sections={sections}
                shortcuts={shortcuts}
                playKey={
                    sideMode === "playtest"
                        ? playtestPauseKey
                        : formatShortcut(shortcuts.playPause)
                }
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
                onGoToTimestamp={(stamp: ParsedModTimestamp) => {
                    seek(
                        Math.min(Math.max(0, timestampSeekTime(stamp)), maxTime),
                    );
                    selectTimestampNotes(stamp.notes);
                }}
                onToggleBookmark={toggleBookmarkAt}
                onPrevBookmark={() => jumpBookmark(-1)}
                onNextBookmark={() => jumpBookmark(1)}
                onDivisorChange={requestSnap}
                onRateChange={(rate) => setSetting("playbackRate", rate)}
            />
            {selectionToolbar !== null && validSelectedIds.size > 0 && (
                <SelectionToolbar
                    x={selectionToolbar.x}
                    y={selectionToolbar.y}
                    selectedCount={validSelectedIds.size}
                    supportsRolls={allowedNoteTypes.includes("roll")}
                    hasSelectedHolds={selectedHasHold}
                    hasSelectedRices={selectedHasRice}
                    lanePair={selectedLanes}
                    shortcuts={shortcuts}
                    onToggleHoldType={toggleSelectedHoldType}
                    onToggleFake={toggleSelectedFake}
                    onMirror={mirrorSelected}
                    onSwap={swapSelectedLanes}
                    onDelete={deleteSelected}
                    onClose={closeSelectionToolbar}
                />
            )}
            {volumeOverlay}
            {updateNotice}
            {unsavedModal}
            {smSnapBpmModal}
            {importModal}
            {dropOverlay}
            {newChartModal}
            {referencePickerModal}
            {skinsModal}
            {versionHistoryModal}
            {convertEncodingModal}
            {collabOfferModal}
            {collabModals}
            {pluginsModal}
            {layoutPresetsModal}
            {missingAudioModal}
            {addLibraryModal}
            {exportModal}
            {copyToLibraryModal}
            {convertFormatModal}
            {lazerOpenModal}
            {optionsModal}
            {feedbackModal}
            {applyMetadataModal}
            {newDifficultyModal}
            {rateCreatorModal}
            {commandPaletteModal}
        </main>
    );
}
