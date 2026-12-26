import {
    useEffect,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
    convertMapToUtf8,
    previewLegacyMetadata,
} from "../core/convertEncoding";
import {
    detectChartFormat,
    parseChartText,
    resolvedChartIndex,
    serializeChartText,
    type ChartParseOptions,
} from "../core/formats/chartFormat";
import {
    assetSpecsKey,
    autoDownloadIds,
    collectSessionAssets,
    formatBytes,
    guestMapFileName,
    type AssetEntry,
    type AssetEvent,
    type AssetOffer,
    type AssetSpec,
} from "../core/collab/assets";
import { GuestAssetTable, type TrackedAsset } from "../core/collab/guestAssets";
import type {
    CollabWelcome,
    HostSaveState,
    JoinRequest,
} from "../core/collab/protocol";
import { setChartBackground } from "../core/mapBackground";
import { buildSetFolderName } from "../core/newChart";
import {
    LEGACY_ENCODINGS,
    readTextStrict,
    type LegacyEncoding,
} from "../core/textEncoding";
import {
    keepEditsOnSsc,
    mergeChartIntoSsc,
    parseSmCharts,
    replaceSmExtensionWithSsc,
} from "../core/formats/sm";
import { osuWholeMsNotes, usesWholeMsNotes } from "../core/formats/osu";
import {
    breakMerge,
    commitChart,
    commitSelection,
    createEditorHistory,
    historySteps,
    jumpHistory,
    mapHistorySteps,
    redo,
    stepLabelAt,
    undo,
    type EditorSnapshot,
    type History,
} from "../core/history";
import {
    describeChartChange,
    type HistoryPanelView,
} from "../core/historyLabels";
import {
    chartToLibraryEntry,
    folderBaseName,
    HIRO_LIBRARY_ID,
    mapEntryKey,
    type LibraryMapEntry,
    type LibrarySource,
    type RecentMapEntry,
} from "../core/library";
import { siblingEntry } from "../core/importPackage";
import { estimateDecodeLagMs } from "../core/decodeParity";
import { removeFakeNotes } from "../core/edit";
import {
    countNotesPastSongEnd,
    keepNotesInSong,
    trimNotesPastSongEnd,
} from "../core/songEnd";
import {
    chartFormat,
    isHoldNote,
    type Chart,
    type ChartFormat,
} from "../core/model";
import {
    dirName,
    joinPath,
    MissingAudioError,
    openMap,
    relativePathInside,
} from "../core/openMap";
import {
    applyRelocatedAudio,
    listFolderAudioCandidates,
    listSiblingsWithSameMissingAudio,
    type MissingAudioSibling,
} from "../core/relocateAudio";
import {
    autosaveMap,
    countUnstorableFakes,
    ensureOriginal,
    saveMap,
} from "../core/saveMap";
import { normalizeMapSectionKey, type ChartSection } from "../core/sections";
import {
    copyChartKeys,
    shiftChartIndexKeys,
    type CopiedChartFile,
} from "../core/mapData";
import {
    MAX_COLLAB_WHITELIST,
    type CollabWhitelistEntry,
    type Settings,
} from "../core/settings";
import {
    checkExternalDiskChange,
    dismissedExternalState,
    isExternalStateDismissed,
    listBackupVersions,
    loadBackupVersion,
    type BackupVersionEntry,
    type DismissedExternalState,
} from "../core/versionHistory";
import {
    decodedAudioKey,
    waveformCacheKey,
    type DecodedAudioIdentity,
} from "../core/audioCache";
import type { WaveformData } from "../core/waveform";
import { isWaveformCompatible } from "../core/waveformCache";
import {
    createImagePreview,
    loadBackgroundImage,
    readAudioBytes,
    statAudioFile,
    type LoadedImage,
} from "../platform/media";
import type { Player } from "../platform/player";
import {
    backupDirFor,
    copyAudioIntoMapDir,
    copyBackgroundIntoMapDir,
    detectAudioPrimingMs,
    importMapHitsounds,
    indexedLibrary,
    resolveLazerMapMedia,
    tauriFs,
    type AudioDecodeProfile,
} from "../platform/tauriFs";
import {
    answerCollabOffer,
    downloadCollabAssets,
    fetchCollabOffer,
    newCollabInvite,
    offerCollabAsset,
    saveCollabSessionCopy,
    setCollabAdmission,
    shareCollabAssets,
    unblockCollabMember as unblockCollabMemberInRust,
    type CollabAdmission,
} from "../platform/collabTransport";
import type {
    CollabCopyResult,
    CollabEndedInfo,
    CollabSessionUi,
} from "./collabUi";
import {
    abortOpenTrace,
    beginOpenTrace,
    finishOpenTrace,
    markOpenStep,
    recordOpenWork,
    traceOpenWorkAsync,
} from "../platform/openTrace";
import {
    DecodeCancelToken,
    DecodeCancelledError,
    decodeAudioPcmStream,
} from "../platform/pcmStream";
import { flushLibraryCache } from "../platform/libraryScanner";
import { flushMapData } from "../platform/mapDataStore";
import { invalidateThumbnail } from "../platform/thumbnailCache";
import { loadWaveformFromDisk } from "../platform/waveformDiskCache";
import { setCachedWaveform } from "../platform/waveformBuilder";
import type {
    MissingAudioModal,
    RelocateAudioChoice,
} from "../ui/MissingAudioModal";
import type { UnsavedChangesModal } from "../ui/UnsavedChangesModal";
import type { ConvertEncodingModal } from "../ui/ConvertEncodingModal";
import type { CollabOfferModal } from "../ui/CollabOfferModal";
import type { VersionHistoryModal } from "../ui/VersionHistoryModal";
import {
    EMPTY_CHART,
    EMPTY_SECTIONS,
    flushSettingsSave,
    isCollabGuestSession,
    isMapStillShown,
    formatClockHHMM,
    loadSavedSectionStore,
    lookupSavedSections,
    mapSectionStoreKey,
    patchSmRawText,
    pruneSelectedIds,
    sameSections,
    saveSectionStoreToStorage,
    type AppView,
    type Session,
    type ShownMap,
    type StageToastAction,
} from "./storage";
import type { OpenMapByPath } from "./useWorkspaceFlows";
import {
    alertDialog,
    confirmDialog,
    confirmDialogAnswer,
    isConfirmOpen,
} from "./confirmDialog";
import { notifyError, showToast, type ToastKind } from "./toasts";
import { registerRecoverySource } from "./crashRecovery";
import { readClipboardText, writeClipboardText } from "../platform/clipboard";
import {
    CollabCancelledError,
    useCollabSession,
    type CollabLeft,
    type CollabMember,
    type CollabRole,
    type CollabSelf,
    type JoinResult,
} from "./useCollabSession";
import type { PresenceStore } from "../core/collab/presence";
import {
    cleanProfileName,
    COLLAB_INVITE_PREFIX,
    sanitizeProfile,
    type CollabCursor,
    type CollabProfile,
} from "../core/collab/protocol";

// Minimum gap between two "read-only map" toasts
const READ_ONLY_TOAST_INTERVAL_MS = 2500;
// Collab: minimum gap between two download progress toasts, and the pause
// before the host shares the files a changed chart uses
const COLLAB_PROGRESS_TOAST_INTERVAL_MS = 500;
const COLLAB_SHARE_DEBOUNCE_MS = 800;
// The host's save state reaches the guests once it settled this long
const COLLAB_SAVE_STATE_DEBOUNCE_MS = 500;
const COLLAB_HITSOUND_RELOAD_DEBOUNCE_MS = 400;

// What "Save a copy to Workspace" needs from a guest session that ended
interface GuestCopySource {
    chart: Chart;
    sessionDir: string;
    mapFileName: string;
    audioOffsetMs: number | null;
}

// The open guest session (see openCollabGuestMap)
interface GuestSessionInfo {
    sessionDir: string;
    mapFileName: string;
    audioOffsetMs: number | null;
    table: GuestAssetTable;
    // Hashes of files this guest uploaded (already in its cache)
    ownHashes: Set<string>;
    // Uploads waiting for the host's answer
    offers: Map<number, { fileName: string; kind: AssetOffer["kind"] }>;
    // Manifest ids of the song and video now in the editor
    loadedAudioId: number | null;
    shownVideoId: number | null;
    // The "the host shares a video" notice was shown
    videoOffered: boolean;
}

// Library id of a guest's session (not a real library: nothing is indexed)
const COLLAB_GUEST_LIBRARY_ID = "collab-guest";

// How a chart edit enters the history (see commitEdit)
interface ChartCommitOptions {
    mergeKey?: string;
    // Selection after the edit (undefined keeps the current one)
    selectedIds?: ReadonlySet<number>;
    // Drop selected ids the edited chart no longer has
    pruneSelection: boolean;
    // Do nothing when the edit leaves the chart unchanged
    skipUnchanged: boolean;
    breakMerge?: boolean;
    // Chart a precomputed edit was built from (used by collab sessions)
    base?: Chart;
    // Name of the step in the History panel (described from the change
    // when absent)
    label?: string;
}

// Opt-in (dev builds only): a second full Chromium decode after every Rust
// decode competes for CPU right after opening and skews map-open traces.
// Enable with localStorage "hiro.decoderParity" = "1".
function isDecoderParityEnabled(): boolean {
    if (!import.meta.env.DEV) return false;
    try {
        return localStorage.getItem("hiro.decoderParity") === "1";
    } catch {
        return false;
    }
}

// Compares the song decoded by Rust with Chromium's decodeAudioData to check
// that both decoders place it on the same timeline. The StepMania profile is expected
// to lag Chromium by the MP3 priming.
async function logDecoderParity(
    rustBuffer: AudioBuffer,
    player: Player,
    audioPath: string,
    profile: AudioDecodeProfile,
): Promise<void> {
    try {
        const chromiumBuffer = await player.ctx.decodeAudioData(
            await readAudioBytes(audioPath),
        );
        const lag = estimateDecodeLagMs(
            chromiumBuffer.getChannelData(0),
            rustBuffer.getChannelData(0),
            chromiumBuffer.sampleRate,
        );
        const expectedMs =
            profile === "stepmania" ? await detectAudioPrimingMs(audioPath) : 0;
        console.info(
            `[hiro] decoder parity (${profile}): Rust plays ${lag.lagMs.toFixed(2)} ms later than Chromium (score ${lag.score.toFixed(4)}), expected ~${expectedMs} ms`,
        );
    } catch (e) {
        console.warn("[hiro] decoder parity check failed", e);
    }
}

// Map-open trace detail: why the loaded song could not be reused
function audioReuseMissReason(
    fileInfo: { modifiedMs: number | null } | null,
    key: string | null,
    loadedKey: string | null,
    playerHasAudio: boolean,
): string {
    if (fileInfo === null) return "file info unavailable";
    if (key === null) return "no modification time";
    if (!playerHasAudio || loadedKey === null) return "no song loaded";
    return "different song or decoder";
}

interface PreparedSongAudio {
    buffer: AudioBuffer;
    // Identity for reuse on the next open; null when the file has no stat
    key: string | null;
    // Identity for caches of data derived from the samples (the waveform)
    waveformKey: string | null;
    alignedByRust: boolean;
    reused: boolean;
}

export interface LazerActionInfo {
    mapPath: string;
    title: string;
    diffName: string;
    keyCount: number;
}

// Editor-side state that a map open / reload / close has to reset. It lives in
// App (stage media, playtest, reference, hitsounds), so the session hook calls
// back into it at the exact points where the original code reset it.
export interface ChartSessionEditorBridge {
    // Runs right before the MP3 priming await in openMapByPath
    resetForOpen: (info: {
        loadedBg: LoadedImage | null;
        backgroundPath: string | undefined;
        videoPath: string | undefined;
        entryKey: string;
    }) => void;
    // Runs after the session, history and savedChart were replaced
    onMapOpened: (
        mapPath: string,
        chart: Chart,
        lazerFileMap?: Readonly<Record<string, string>>,
    ) => void;
    onMapReloaded: (mapPath: string, chart: Chart) => void;
    clearSelectAnchor: () => void;
    resetForClose: () => void;
    // The open chart's entryKey changed on save (.sm -> .ssc conversion)
    onEntryKeyChanged: (fromKey: string, toKey: string) => void;
    // The song finished decoding after the editor was already shown
    onAudioReady: () => void;
    // Collab: per-map audio offset override (null removes it)
    setMapAudioOffset: (mapPath: string, offsetMs: number | null) => void;
    // Collab guest: the video file arrived (or went away)
    setStageVideoPath: (path: string | null) => void;
    // Collab guest: new sample files are in the session folder
    reloadMapHitsounds: (mapPath: string, chart: Chart) => void;
    // Collab host: a guest's hitsound was copied into the map folder
    registerMapSampleFile: (relPath: string, fullPath: string) => void;
}

export interface UseChartSessionOptions {
    view: AppView;
    setView: Dispatch<SetStateAction<AppView>>;
    settings: Settings;
    player: Player;
    // Lazy accessors: the library hook is created after this one
    library: {
        getLibraries: () => readonly LibrarySource[];
        upsertLibraryEntries: (
            entries: readonly LibraryMapEntry[],
            options?: { immediate?: boolean },
        ) => void;
        recordRecent: (entry: RecentMapEntry) => void;
        recordWritten: (libraryId: string, mapPaths: readonly string[]) => void;
    };
    editor: ChartSessionEditorBridge;
    isAutosaveBlocked: () => boolean;
    showStageToast: (
        text: string,
        kind?: ToastKind,
        action?: StageToastAction,
    ) => void;
    onRequestLazerCopy: (library: LibrarySource, info: LazerActionInfo) => void;
    // Collab host: hitsound files of the map folder the chart plays
    referencedSampleFiles: (chart: Chart) => string[];
    // Saves the name other mappers see (asked on the first host / join)
    setCollabProfileName: (name: string) => void;
    // Collab host: changes the saved whitelist (collabWhitelist)
    updateCollabWhitelist: (
        update: (list: readonly CollabWhitelistEntry[]) => CollabWhitelistEntry[],
    ) => void;
}

export interface UseChartSessionResult {
    session: Session | null;
    history: History<EditorSnapshot<Chart>>;
    chart: Chart;
    selectedIds: ReadonlySet<number>;
    dirty: boolean;
    sections: readonly ChartSection[];
    openingPath: string | null;
    // The editor is shown but its song is still decoding (playback disabled)
    audioLoading: boolean;

    // `label`: name of the step in the History panel (described from the
    // change when absent)
    edit: (
        change: (c: Chart) => Chart,
        mergeKey?: string,
        nextSelectedIds?: ReadonlySet<number>,
        label?: string,
    ) => void;
    // `edit` for placing, resizing and moving notes: nothing new lands after
    // the end of the song
    editNotes: UseChartSessionResult["edit"];
    changeSelection: (nextIds: ReadonlySet<number>) => void;
    undoHistory: () => void;
    redoHistory: () => void;
    // History panel: the steps (read while the panel is shown) and a jump
    // to one of them
    historyView: () => HistoryPanelView;
    jumpToHistory: (index: number) => void;
    canUndo: boolean;
    canRedo: boolean;
    // Collaborative mapping (dev builds for now): the loopback test mode
    // runs edits through the op pipeline with an in-memory sequencer; host
    // and join start a network session
    collabRole: CollabRole | null;
    // Everyone in the session and this mapper's place in it
    collabMembers: readonly CollabMember[];
    collabSelf: CollabSelf | null;
    // Guests: whether the host's map is saved (null until the host says)
    collabHostSave: HostSaveState | null;
    // The other mappers' cursors and selections (read every frame)
    collabPresence: PresenceStore;
    // Where this mapper's mouse is on the playfield (null: outside it)
    reportCollabPointer: (cursor: CollabCursor | null) => void;
    reportCollabAfk: (afk: boolean) => void;
    toggleCollabLoopbackTest: () => void;
    // `sharedAudioOffsetMs`: the offset guests apply to this map (null:
    // they keep their own)
    startCollabHost: (sharedAudioOffsetMs: number | null) => Promise<void>;
    // Without an invite it is read from the clipboard (or asked for)
    requestJoinCollabSession: (invite?: string, name?: string) => void;
    leaveCollabSession: () => void;
    // Collab guest: map files and uploads
    collabMediaVersion: number;
    downloadCollabMapFiles: () => void;
    downloadCollabVideo: () => void;
    uploadCollabAsset: (
        kind: AssetOffer["kind"],
        sourcePath: string,
    ) => Promise<void>;
    // A guest session (open or just ended) can be saved to the Workspace
    canSaveCollabCopy: boolean;
    saveCollabGuestCopy: () => Promise<CollabCopyResult>;
    // The collab panel's view of the session (without `host`, see CollabUi)
    collabUi: CollabSessionUi;
    collabOfferModalProps: ComponentProps<typeof CollabOfferModal> | null;
    commitChartWithSelection: (
        nextChart: Chart,
        selectedIds: ReadonlySet<number>,
    ) => void;
    commitPluginChart: (
        nextChart: Chart,
        nextSelectedIds?: readonly number[],
        label?: string,
    ) => void;
    updateCurrentSections: (
        updater: (prev: readonly ChartSection[]) => ChartSection[],
        mergeKey?: string,
    ) => void;

    // `reason` completes "Save changes before …?", e.g. "closing the map"
    guardUnsaved: (action: () => void, reason?: string) => void;
    save: () => Promise<boolean>;
    saveAndExitMap: (returnToHub?: boolean) => Promise<void>;
    requestCloseMap: (returnToHub?: boolean) => void;
    closeActiveMap: (returnToHub?: boolean) => void;
    openMapByPath: OpenMapByPath;
    reloadCleanActiveMap: (active: Session) => Promise<void>;
    // Stores the sections of a map (`mapPath` from mapSectionStoreKey)
    persistSectionsForMap: (
        mapPath: string,
        nextSections: readonly ChartSection[] | undefined,
    ) => void;
    shiftSectionsAfterChartRemoval: (
        mapPath: string,
        removedIndex: number,
    ) => void;
    // Charts copied to another library keep their sections
    copySectionsToCopies: (files: readonly CopiedChartFile[]) => void;
    applyActiveSmTextUpdate: (mapPath: string, updatedText: string) => void;
    // Runs a write to the open map file exclusively: waits for a save or
    // autosave in progress and keeps new ones out until it finishes
    withSaveLock: <T>(write: (active: Session | null) => Promise<T>) => Promise<T>;

    externalChange: "modified" | "missing" | null;
    reloadMapFromDisk: () => Promise<void>;
    dismissExternalNotice: () => Promise<void>;
    openVersionHistory: () => void;

    missingAudioOpen: boolean;
    receiveMissingAudioDrop: (drop: { id: number; path: string }) => void;

    isUnsavedPromptOpen: () => boolean;
    isVersionHistoryOpen: () => boolean;
    isMissingAudioOpen: () => boolean;

    unsavedModalProps: ComponentProps<typeof UnsavedChangesModal> | null;
    versionHistoryModalProps: ComponentProps<typeof VersionHistoryModal> | null;
    missingAudioModalProps: ComponentProps<typeof MissingAudioModal> | null;
    convertEncodingModalProps: ComponentProps<
        typeof ConvertEncodingModal
    > | null;
}

export function useChartSession(
    options: UseChartSessionOptions,
): UseChartSessionResult {
    const {
        view,
        setView,
        settings,
        player,
        library: libraryAccess,
        editor,
        isAutosaveBlocked,
        showStageToast,
        onRequestLazerCopy,
        referencedSampleFiles,
        setCollabProfileName,
        updateCollabWhitelist,
    } = options;

    // What other mappers see of this one (a name typed at the first host /
    // join is used at once, before the settings come back)
    const collabProfileRef = useRef<CollabProfile>(
        sanitizeProfile({
            name: settings.collabProfileName,
            avatar: settings.collabProfileAvatar,
            color: settings.collabProfileColor,
        }),
    );
    collabProfileRef.current = sanitizeProfile({
        name: settings.collabProfileName || collabProfileRef.current.name,
        avatar: settings.collabProfileAvatar,
        color: settings.collabProfileColor,
    });
    const typedCollabNameRef = useRef("");

    // The in-app "choose your name" dialog (CollabNameModal); its answer
    // resolves the promise askCollabName returned
    const [collabNamePrompt, setCollabNamePrompt] = useState(false);
    const nameAnswerRef = useRef<((name: string | null) => void) | null>(null);

    function askCollabName(): Promise<string | null> {
        nameAnswerRef.current?.(null);
        setCollabNamePrompt(true);
        return new Promise((resolve) => {
            nameAnswerRef.current = resolve;
        });
    }

    function answerCollabNamePrompt(name: string | null) {
        const answer = nameAnswerRef.current;
        nameAnswerRef.current = null;
        setCollabNamePrompt(false);
        answer?.(name);
    }

    // Keeps a name typed at the first host / join; false when it is empty
    function adoptCollabName(name: string): boolean {
        const typed = cleanProfileName(name);
        if (typed === "") return false;
        typedCollabNameRef.current = typed;
        setCollabProfileName(typed);
        collabProfileRef.current = sanitizeProfile({
            name: typed,
            avatar: settings.collabProfileAvatar,
            color: settings.collabProfileColor,
        });
        return true;
    }

    // The profile for a session, asking for a name the first time; null
    // when the mapper cancels
    async function ensureCollabProfile(): Promise<CollabProfile | null> {
        if (settings.collabProfileName === "" && typedCollabNameRef.current === "") {
            const typed = await askCollabName();
            if (typed === null || !adoptCollabName(typed)) return null;
        }
        return collabProfileRef.current;
    }

    const [openingPath, setOpeningPath] = useState<string | null>(null);
    const audioDecoderRef = useRef(settings.audioDecoder);
    audioDecoderRef.current = settings.audioDecoder;
    // Identity of the song currently decoded in the player, so opening another
    // chart that uses the same file reuses its AudioBuffer. Only the key is
    // kept: once the player unloads, the buffer is released as before.
    const loadedAudioRef = useRef<{
        key: string;
        alignedByRust: boolean;
    } | null>(null);
    // True while the editor is already shown and its song is still decoding
    const [audioLoading, setAudioLoading] = useState(false);
    // Bumped whenever a map is shown or closed; a song that finishes decoding
    // for an older token is dropped instead of being installed
    const shownMapTokenRef = useRef(0);
    // Cancels the Rust decode of the shown map while its song is still loading
    const pendingAudioCancelRef = useRef<DecodeCancelToken | null>(null);

    const [missingAudio, setMissingAudio] = useState<{
        library: LibrarySource;
        mapPath: string;
        title: string;
        diffName: string;
        missingFileName: string;
        folderCandidates: string[];
        siblings: MissingAudioSibling[];
    } | null>(null);
    const missingAudioRef = useRef(missingAudio);
    missingAudioRef.current = missingAudio;
    const [missingAudioDrop, setMissingAudioDrop] = useState<{
        id: number;
        path: string;
    } | null>(null);
    const [relocatingAudio, setRelocatingAudio] = useState(false);
    const [relocateAudioError, setRelocateAudioError] = useState<string | null>(
        null,
    );

    const [sectionStore, setSectionStore] = useState<
        Record<string, ChartSection[]>
    >(loadSavedSectionStore);

    // "Convert to UTF-8 and edit" dialog for maps opened read-only
    const [convertEncodingOpen, setConvertEncodingOpen] = useState(false);
    const [convertingEncoding, setConvertingEncoding] = useState(false);
    const [convertEncodingError, setConvertEncodingError] = useState<
        string | null
    >(null);

    const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
    const versionHistoryOpenRef = useRef(versionHistoryOpen);
    versionHistoryOpenRef.current = versionHistoryOpen;

    const [externalChange, setExternalChange] = useState<
        "modified" | "missing" | null
    >(null);
    const externalChangeRef = useRef(externalChange);
    externalChangeRef.current = externalChange;
    // The disk state the notice was dismissed for: autosave is paused while
    // it stands
    const dismissedExternalRef = useRef<DismissedExternalState | null>(null);
    const savingRef = useRef(false);
    // Settles when the save or autosave in progress finishes
    const savingDoneRef = useRef<Promise<void> | null>(null);
    // Entry key of the map whose pending .sm -> .ssc conversion already got
    // the "autosave paused" notice (shown once per pending conversion)
    const sscAutosaveNoticeRef = useRef<string | null>(null);

    // Mirrors the new disk state into sessionRef right away: a save that was
    // waiting for this one must not compare against the previous text
    function commitKnown(mapPath: string, known: Session["known"]) {
        const current = sessionRef.current;
        if (current && current.mapPath === mapPath) {
            sessionRef.current = { ...current, known };
        }
        setSession((s) => (s && s.mapPath === mapPath ? { ...s, known } : s));
    }

    // StepMania cannot hold two notes on one row of a lane, so the writer
    // moved some notes to the next free row: tell the mapper instead of
    // letting the file drift silently from what the editor shows
    function warnMovedNotes(movedNotes: number): boolean {
        if (movedNotes <= 0) return false;
        showStageToast(
            `Saved, but ${movedNotes} overlapping ${movedNotes === 1 ? "note was" : "notes were"} moved to the next free row (.sm/.ssc)`,
            "warn",
        );
        return true;
    }

    // .osu / .qua cannot mark a note as fake, so the writer stored fakes as
    // normal notes: say so and offer to delete them from the open map
    function warnStoredFakes(saved: Chart, format: ChartFormat): boolean {
        const count = countUnstorableFakes(saved, format);
        if (count === 0) return false;
        showStageToast(
            `Saved, but ${count} fake ${count === 1 ? "note was" : "notes were"} stored as normal ${count === 1 ? "note" : "notes"} (.${format} has no fake notes)`,
            "warn",
            { label: "Remove fakes", run: removeFakesFromOpenMap },
        );
        return true;
    }

    function removeFakesFromOpenMap() {
        const active = sessionRef.current;
        if (!active || active.readOnly) return;
        const current = chartRef.current;
        const { removed, locked } = removeFakeNotes(current, current.sections);
        if (removed === 0) {
            if (locked > 0) {
                showStageToast(
                    `${locked} fake ${locked === 1 ? "note is" : "notes are"} in locked sections and ${locked === 1 ? "was" : "were"} kept`,
                    "warn",
                );
            }
            return;
        }
        edit((c) => removeFakeNotes(c, c.sections).chart);
        showStageToast(
            locked > 0
                ? `Removed ${removed} fake ${removed === 1 ? "note" : "notes"} (${locked} in locked sections kept) — Ctrl+Z to undo`
                : `Removed ${removed} fake ${removed === 1 ? "note" : "notes"} — Ctrl+Z to undo`,
            "ok",
        );
    }

    // Notes after the end of the song can never be played: say so once the
    // song is loaded and offer to remove them (nothing changes until then)
    function warnNotesPastSongEnd(opened: Chart) {
        const count = countNotesPastSongEnd(opened, player.durationMs);
        if (count === 0) return;
        const token = shownMapTokenRef.current;
        showStageToast(
            `${count} ${count === 1 ? "note is" : "notes are"} after the end of the song`,
            "warn",
            {
                label: "Remove",
                run: () => {
                    // The toast can outlive its map for a moment
                    if (token === shownMapTokenRef.current) {
                        removeNotesPastSongEnd();
                    }
                },
            },
        );
    }

    function removeNotesPastSongEnd() {
        const active = sessionRef.current;
        if (!active || active.readOnly) return;
        const songEndMs = player.durationMs;
        const current = chartRef.current;
        const { removed, shortened, locked } = trimNotesPastSongEnd(
            current,
            songEndMs,
            current.sections,
        );
        const kept =
            locked > 0
                ? `${locked} ${locked === 1 ? "note" : "notes"} in locked sections kept`
                : "";
        if (removed + shortened === 0) {
            if (kept !== "") showStageToast(kept, "warn");
            return;
        }
        edit((c) => trimNotesPastSongEnd(c, songEndMs, c.sections).chart);
        const done = [
            ...(removed > 0
                ? [`removed ${removed} ${removed === 1 ? "note" : "notes"}`]
                : []),
            ...(shortened > 0
                ? [`shortened ${shortened} long ${shortened === 1 ? "note" : "notes"}`]
                : []),
        ].join(", ");
        showStageToast(
            `${done[0].toUpperCase()}${done.slice(1)}${kept !== "" ? ` (${kept})` : ""} — Ctrl+Z to undo`,
            "ok",
        );
    }

    function beginSaving(): () => void {
        savingRef.current = true;
        let done: () => void = () => {};
        savingDoneRef.current = new Promise<void>((resolve) => {
            done = resolve;
        });
        return () => {
            savingRef.current = false;
            savingDoneRef.current = null;
            done();
        };
    }

    // `write` gets the session as it is right now (its disk text already
    // updated by the save that was waited for)
    async function withSaveLock<T>(
        write: (active: Session | null) => Promise<T>,
    ): Promise<T> {
        while (savingRef.current) await savingDoneRef.current;
        const endSaving = beginSaving();
        try {
            return await write(sessionRef.current);
        } finally {
            endSaving();
        }
    }

    const [history, setHistory] = useState(() =>
        createEditorHistory(EMPTY_CHART),
    );
    const [session, setSession] = useState<Session | null>(null);
    // The chart as it is on disk. Charts are immutable, so comparing
    // references tells us if anything changed (undo back to it = no changes).
    const [savedChart, setSavedChart] = useState<Chart>(EMPTY_CHART);
    // When a map was last saved (ms since the epoch) and which one. A collab
    // host shows it to its guests.
    const [lastSave, setLastSave] = useState<{
        entryKey: string;
        at: number;
    } | null>(null);
    // Action waiting for the user to decide what to do with unsaved changes
    const [pending, setPending] = useState<(() => void) | null>(null);
    const [pendingReason, setPendingReason] = useState("continuing");

    // While a collab session is active, edits, selection and Undo / Redo go
    // through it and the solo history only holds the chart it shows
    const collab = useCollabSession({
        publish: (nextChart, nextSelectedIds) =>
            setHistory({
                past: [],
                present: { chart: nextChart, selectedIds: nextSelectedIds },
                future: [],
            }),
        showStageToast,
        onSessionEnded: (left) => {
            returnToSolo(left, `Collab session ended — ${left.reason}`, "warn", {
                left: false,
                reason: left.reason,
            });
        },
        onAssetsChanged: (entries) => handleGuestAssetsChanged(entries),
        onAssetEvent: (event) => handleGuestAssetEvent(event),
        onAssetOffer: (offer) => receiveCollabOffer(offer),
        onOfferAnswered: (answer) => handleOfferAnswered(answer),
        onReconnected: (welcome) => handleGuestReconnected(welcome),
        getProfile: () => collabProfileRef.current,
        onRoleChanged: (role) =>
            showStageToast(
                role === "viewer"
                    ? "The host made you a viewer — you can watch, chat and ping, but not edit"
                    : "The host made you an editor — you can edit again",
                role === "viewer" ? "warn" : "ok",
            ),
    });

    // A profile changed in Options (or from the session chip) reaches the
    // other mappers at once
    useEffect(() => {
        collab.setProfile(collabProfileRef.current);
    }, [
        settings.collabProfileName,
        settings.collabProfileAvatar,
        settings.collabProfileColor,
    ]);

    // --- Collab host: who may join ---
    // The invite to share, whether new mappers may join (this session
    // only), the mappers removed for the session, and a start in progress
    const [collabInvite, setCollabInvite] = useState<string | null>(null);
    const [collabRoomLocked, setCollabRoomLocked] = useState(false);
    const [collabBlocked, setCollabBlocked] = useState<CollabWhitelistEntry[]>([]);
    const [collabConnecting, setCollabConnecting] = useState(false);
    // What is connecting (the cancel toast tells a host from a join)
    const collabStartingAsRef = useRef<"host" | "guest">("guest");
    // The Join Session dialog and why the last join failed
    const [collabJoinDialogOpen, setCollabJoinDialogOpen] = useState(false);
    const [collabJoinError, setCollabJoinError] = useState<string | null>(null);
    // A guest session that ended (shown in a dialog, see returnToSolo)
    const [collabEnded, setCollabEnded] = useState<CollabEndedInfo | null>(null);

    // Joined: the dialog is done
    useEffect(() => {
        if (collab.role === null) return;
        setCollabJoinDialogOpen(false);
        setCollabJoinError(null);
        setCollabEnded(null);
    }, [collab.role]);

    function collabAdmission(locked: boolean): CollabAdmission {
        return {
            policy: settings.collabJoinPolicy,
            whitelist: settings.collabWhitelist.map((e) => e.uid),
            locked,
            defaultRole: settings.collabDefaultRole,
        };
    }

    // The host's rules follow the settings while the session runs
    useEffect(() => {
        if (collab.role !== "host") return;
        setCollabAdmission(collabAdmission(collabRoomLocked)).catch((e: unknown) =>
            console.warn("[collab] could not update who may join", e),
        );
    }, [
        collab.role,
        settings.collabJoinPolicy,
        settings.collabWhitelist,
        settings.collabDefaultRole,
        collabRoomLocked,
    ]);

    // The invite and the session's own rules end with the session
    useEffect(() => {
        if (collab.role === "host") return;
        setCollabInvite(null);
        setCollabRoomLocked(false);
        setCollabBlocked([]);
    }, [collab.role]);

    // --- Collab map files state ---
    // Guest: the open guest session; the last one that ended (Save a copy)
    const guestInfoRef = useRef<GuestSessionInfo | null>(null);
    const lastGuestCopyRef = useRef<GuestCopySource | null>(null);
    const [hasLastGuestCopy, setHasLastGuestCopy] = useState(false);
    // Bumped when a background file arrives, so the stage reloads it
    const [collabMediaVersion, setCollabMediaVersion] = useState(0);
    const progressToastAtRef = useRef(0);
    const hitsoundReloadTimerRef = useRef<number | null>(null);
    // Host: uploads waiting for an answer, files taken from guests and the
    // file list last shared
    const [collabOffers, setCollabOffers] = useState<AssetOffer[]>([]);
    const acceptedUploadsRef = useRef<Map<string, AssetSpec>>(new Map());
    const collabReconnectingRef = useRef(false);
    collabReconnectingRef.current = collab.reconnecting;
    const hostSharedKeyRef = useRef<string | null>(null);
    const autoAcceptRef = useRef(settings.collabAutoAcceptUploads);
    autoAcceptRef.current = settings.collabAutoAcceptUploads;
    const autoDownloadRef = useRef(settings.collabAutoDownloadFiles);
    autoDownloadRef.current = settings.collabAutoDownloadFiles;

    const chart = history.present.chart;
    const selectedIds = history.present.selectedIds;
    // A guest never saves (the host owns the file), so its edits are never
    // "unsaved changes"
    const dirty =
        session !== null &&
        !session.readOnly &&
        chart !== savedChart &&
        collab.role !== "guest";
    // When the open map was last saved (null: not since it was opened)
    const savedAtMs =
        session !== null && lastSave?.entryKey === session.entryKey
            ? lastSave.at
            : null;

    const sectionStoreRef = useRef(sectionStore);
    sectionStoreRef.current = sectionStore;
    const sections = chart.sections ?? EMPTY_SECTIONS;

    // Event handlers registered once would see old values; these refs keep
    // them pointing at the latest ones.
    const viewRef = useRef<AppView>(view);
    viewRef.current = view;
    const lastHubViewRef = useRef<"home" | "library">("home");
    if (view !== "editor") {
        lastHubViewRef.current = view;
    }
    const dirtyRef = useRef(false);
    dirtyRef.current = dirty;
    const sessionRef = useRef(session);
    sessionRef.current = session;
    const savedChartRef = useRef(savedChart);
    savedChartRef.current = savedChart;
    const pendingRef = useRef(pending);
    pendingRef.current = pending;
    const chartRef = useRef(chart);
    chartRef.current = chart;
    // The chart "Discard" was answered for. It stays open while the next map
    // loads: autosave leaves it alone, until it is edited again.
    const discardedChartRef = useRef<Chart | null>(null);

    // Leaves a collab session before the open chart is replaced (map closed,
    // switched, reloaded or rewritten on disk)
    function endCollabForReset(reason: string) {
        const left = collab.stop();
        if (left !== null) {
            if (left.role === "guest") rememberGuestCopy(left.chart);
            clearCollabHostState();
            showStageToast(`Collab session ended — ${reason}`, "warn");
        }
    }

    // A guest session is over: keep what "Save a copy" needs (its folder
    // stays until the next join or start) and drop its map offset
    function rememberGuestCopy(lastChart: Chart) {
        const active = sessionRef.current;
        const info = guestInfoRef.current;
        guestInfoRef.current = null;
        if (hitsoundReloadTimerRef.current !== null) {
            window.clearTimeout(hitsoundReloadTimerRef.current);
            hitsoundReloadTimerRef.current = null;
        }
        if (info === null || active?.collabGuest === undefined) return;
        lastGuestCopyRef.current = {
            chart: lastChart,
            sessionDir: info.sessionDir,
            mapFileName: info.mapFileName,
            audioOffsetMs: info.audioOffsetMs,
        };
        setHasLastGuestCopy(true);
        editor.setMapAudioOffset(active.mapPath, null);
    }

    function clearCollabHostState() {
        setCollabOffers([]);
        acceptedUploadsRef.current = new Map();
        hostSharedKeyRef.current = null;
    }

    // After a session: the host and the loopback test keep the chart as
    // edited (Undo history starts over). A guest's editor closes, since the
    // map lives on the host's disk; a dialog says why (`ended`, or `text`)
    // and offers to save a copy.
    function returnToSolo(
        left: CollabLeft,
        text: string,
        kind: "ok" | "warn",
        ended?: CollabEndedInfo,
    ) {
        clearCollabHostState();
        if (left.role === "guest") {
            rememberGuestCopy(left.chart);
            closeActiveMap(true);
            setCollabEnded(ended ?? { left: false, reason: text });
            return;
        }
        setHistory(createEditorHistory(left.chart, left.selectedIds));
        showStageToast(text, kind);
    }

    function leaveCollabSession() {
        const left = collab.stop();
        if (left === null) return;
        returnToSolo(
            left,
            left.role === "guest"
                ? "Left the collab session"
                : "Collab session ended — Undo history was reset",
            "ok",
            { left: true, reason: "You left the collab session." },
        );
    }

    function errorText(e: unknown): string {
        return e instanceof Error ? e.message : String(e);
    }

    async function startCollabHost(sharedAudioOffsetMs: number | null) {
        if (collab.isActive() || collab.isStarting()) {
            showStageToast("A collab session is already active", "warn");
            return;
        }
        const active = sessionRef.current;
        if (
            active === null ||
            active.readOnly ||
            isCollabGuestSession(active)
        ) {
            showStageToast("Open an editable map to host a collab session", "warn");
            return;
        }
        const profile = await ensureCollabProfile();
        if (profile === null) return;
        // The map or the session may have changed while the name was asked
        if (collab.isActive() || collab.isStarting() || sessionRef.current !== active) {
            return;
        }
        showStageToast("Starting collab session…", "ok");
        collabStartingAsRef.current = "host";
        setCollabConnecting(true);
        try {
            acceptedUploadsRef.current = new Map();
            const specs = hostAssetSpecs();
            const started = await collab.startHost(
                chartRef.current,
                history.present.selectedIds,
                () => chartRef.current,
                {
                    mapDir: dirName(active.mapPath),
                    mapFileName: folderBaseName(active.mapPath),
                    audioOffsetMs: sharedAudioOffsetMs,
                    assets: specs,
                    profile,
                    admission: collabAdmission(false),
                },
            );
            hostSharedKeyRef.current = assetSpecsKey(specs);
            const invite = started.invite;
            setCollabInvite(invite);
            console.info("[collab] invite:", invite);
            if (started.skipped.length > 0) {
                console.warn("[collab] files not shared:", started.skipped);
            }
            const copyInvite = {
                label: "Copy invite",
                run: () => void writeClipboardText(invite),
            };
            const copied = await writeClipboardText(invite);
            const skippedNote =
                started.skipped.length > 0
                    ? ` — not shared: ${started.skipped.join(", ")}`
                    : "";
            showStageToast(
                (copied
                    ? "Collab session started — invite copied to the clipboard"
                    : "Collab session started — copy the invite to share it") +
                    skippedNote,
                copied && skippedNote === "" ? "ok" : "warn",
                copyInvite,
            );
        } catch (e) {
            if (e instanceof CollabCancelledError) return;
            showStageToast(`Could not start the collab session — ${errorText(e)}`, "warn");
        } finally {
            setCollabConnecting(false);
        }
    }

    function openCollabJoinDialog() {
        setCollabJoinDialogOpen(true);
    }

    function closeCollabJoinDialog() {
        setCollabJoinDialogOpen(false);
        setCollabJoinError(null);
    }

    // A join that failed: outside the editor the Join dialog shows why
    function failCollabJoin(text: string) {
        setCollabJoinError(text);
        if (viewRef.current === "editor") showStageToast(text, "warn");
        else setCollabJoinDialogOpen(true);
    }

    // Unsaved changes are offered a save first: the host's map replaces
    // what the editor shows. Without `invite` it is read from the clipboard
    // (or the Join dialog asks for it). `name`: typed in the Join dialog.
    function requestJoinCollabSession(invite?: string, name?: string) {
        if (collab.isActive() || collab.isStarting()) {
            showStageToast("A collab session is already active", "warn");
            return;
        }
        if (invite === undefined) {
            void readClipboardText().then((text) => {
                const found = text?.trim() ?? "";
                if (found.startsWith(COLLAB_INVITE_PREFIX)) {
                    requestJoinCollabSession(found);
                } else {
                    openCollabJoinDialog();
                }
            });
            return;
        }
        setCollabJoinError(null);
        guardUnsaved(
            () => void joinCollab(invite.trim(), name),
            "joining a collab session",
        );
    }

    async function joinCollab(invite: string, name?: string) {
        if (collab.isActive() || collab.isStarting()) {
            showStageToast("A collab session is already active", "warn");
            return;
        }
        if (!invite.startsWith(COLLAB_INVITE_PREFIX)) {
            failCollabJoin("That is not a Hiro collab invite");
            return;
        }
        if (name !== undefined) adoptCollabName(name);
        if ((await ensureCollabProfile()) === null) return;
        if (collab.isActive() || collab.isStarting()) return;
        // Joining replaces the files of the last guest session
        lastGuestCopyRef.current = null;
        setHasLastGuestCopy(false);
        setCollabEnded(null);
        setCollabJoinError(null);
        showStageToast("Joining collab session…", "ok");
        // Outside the editor the dialog shows the progress (and Cancel)
        if (viewRef.current !== "editor") setCollabJoinDialogOpen(true);
        collabStartingAsRef.current = "guest";
        setCollabConnecting(true);
        try {
            const joined = await collab.join(invite);
            openCollabGuestMap(joined);
        } catch (e) {
            if (e instanceof CollabCancelledError) return;
            failCollabJoin(`Could not join the collab session — ${errorText(e)}`);
        } finally {
            setCollabConnecting(false);
        }
    }

    // The panel's Leave / End session: a host with guests confirms first
    async function endOrLeaveCollab() {
        if (collab.isHost()) {
            const others = collab.members.filter((m) => !m.isSelf).length;
            if (others > 0) {
                const whom =
                    others === 1 ? "the other mapper" : `the ${others} other mappers`;
                const ok = await confirmDialog(
                    `End the collab session for ${whom}?`,
                    {
                        title: "Collab session",
                        okLabel: "End session",
                        danger: true,
                    },
                );
                if (!ok) return;
            }
        }
        leaveCollabSession();
    }

    // Gives up a join still connecting or waiting for the host
    function cancelCollabJoin() {
        if (!collab.isStarting() || collab.role !== null) return;
        collab.stop();
        setCollabConnecting(false);
        showStageToast(
            collabStartingAsRef.current === "host"
                ? "Stopped starting the collab session"
                : "Stopped joining the collab session",
            "ok",
        );
    }

    // --- Collab host: invite, members and join requests ---

    function copyCollabInvite() {
        if (collabInvite === null) return;
        void writeClipboardText(collabInvite).then((ok) =>
            showStageToast(
                ok ? "Invite copied to the clipboard" : "Could not copy the invite",
                ok ? "ok" : "warn",
            ),
        );
    }

    async function renewCollabInvite() {
        if (!collab.isHost()) return;
        try {
            const invite = await newCollabInvite();
            setCollabInvite(invite);
            const copied = await writeClipboardText(invite);
            showStageToast(
                copied
                    ? "New invite copied — the old one no longer lets new mappers in"
                    : "New invite ready — the old one no longer lets new mappers in",
                "ok",
            );
        } catch (e) {
            showStageToast(`Could not make a new invite — ${errorText(e)}`, "warn");
        }
    }

    function addToCollabWhitelist(entry: CollabWhitelistEntry) {
        updateCollabWhitelist((list) =>
            list.some((e) => e.uid === entry.uid) ||
            list.length >= MAX_COLLAB_WHITELIST
                ? [...list]
                : [...list, entry],
        );
    }

    function answerCollabJoinRequest(
        request: JoinRequest,
        accept: boolean,
        always: boolean,
    ) {
        if (accept && always) {
            addToCollabWhitelist({ uid: request.uid, name: request.name });
        }
        collab.answerJoinRequest(request, accept, always).catch((e: unknown) =>
            showStageToast(`Could not answer ${request.name} — ${errorText(e)}`, "warn"),
        );
    }

    function kickCollabMember(member: CollabMember, block: boolean) {
        if (block) {
            setCollabBlocked((prev) =>
                prev.some((b) => b.uid === member.uid)
                    ? prev
                    : [...prev, { uid: member.uid, name: member.name }],
            );
        }
        collab
            .kick(member.clientId, block)
            .then(() =>
                showStageToast(
                    block
                        ? `${member.label} was removed and blocked for this session`
                        : `${member.label} was removed from the session`,
                    "ok",
                ),
            )
            .catch((e: unknown) =>
                showStageToast(`Could not remove ${member.label} — ${errorText(e)}`, "warn"),
            );
    }

    function unblockCollabMember(uid: string) {
        setCollabBlocked((prev) => prev.filter((b) => b.uid !== uid));
        unblockCollabMemberInRust(uid).catch((e: unknown) =>
            console.warn("[collab] could not unblock", e),
        );
    }

    // Shows the host's map as this guest's open map. Its files are
    // downloaded into the session folder; the editor is usable at once and
    // each file is picked up when it arrives.
    function openCollabGuestMap({ welcome, sessionDir }: JoinResult) {
        const hostChart = welcome.snapshot;
        const format = chartFormat(hostChart);
        const mapFileName = guestMapFileName(welcome.mapFileName, hostChart);
        const mapPath = joinPath(sessionDir, mapFileName);
        const entryKey = `collab:${mapPath}`;
        // Replaces whatever map was open, like opening a map does
        shownMapTokenRef.current++;
        pendingAudioCancelRef.current?.cancel();
        pendingAudioCancelRef.current = null;
        player.unload();
        loadedAudioRef.current = null;
        editor.resetForOpen({
            loadedBg: null,
            backgroundPath: undefined,
            videoPath: undefined,
            entryKey,
        });
        setExternalChange(null);
        dismissedExternalRef.current = null;
        setVersionHistoryOpen(false);
        const original = hostChart.original;
        const nextSession: Session = {
            libraryId: COLLAB_GUEST_LIBRARY_ID,
            libraryName: "Collab session",
            // Guests use their Hiro Workspace offset unless the host shares one
            libraryKind: "hiro",
            format,
            readOnly: false,
            ...(original && (original.format === "sm" || original.format === "ssc")
                ? { chartIndex: original.chartIndex }
                : {}),
            entryKey,
            autoAudioOffsetMs: 0,
            audioAlignedByRust: false,
            mapPath,
            backupDir: "",
            known: { text: undefined },
            collabGuest: { sessionDir },
        };
        sessionRef.current = nextSession;
        setSession(nextSession);
        setSavedChart(hostChart);
        const table = new GuestAssetTable();
        table.add(welcome.assets);
        guestInfoRef.current = {
            sessionDir,
            mapFileName,
            audioOffsetMs: welcome.audioOffsetMs,
            table,
            ownHashes: new Set(),
            offers: new Map(),
            loadedAudioId: null,
            shownVideoId: null,
            videoOffered: false,
        };
        editor.setMapAudioOffset(mapPath, welcome.audioOffsetMs);
        editor.onMapOpened(mapPath, hostChart);
        setView("editor");
        const hasSong = table.forPath(hostChart.audioFile) !== undefined;
        setAudioLoading(hasSong);
        showStageToast(
            hasSong
                ? "Joined the collab session — downloading the map files…"
                : "Joined the collab session — the host could not share the song, playback is off",
            hasSong ? "ok" : "warn",
        );
        // The video only comes down on demand
        requestGuestDownloads(table.missingIds(["audio", "background", "sample"]));
        if (!table.isDownloading()) offerGuestVideo();
    }

    // --- Collab guest: map files ---

    function requestGuestDownloads(ids: readonly number[]) {
        const info = guestInfoRef.current;
        if (info === null) return;
        const fresh = info.table.request(ids);
        if (fresh.length === 0) return;
        downloadCollabAssets(fresh).catch((e: unknown) => {
            for (const id of fresh) {
                info.table.apply({ type: "failed", assetId: id, reason: errorText(e) });
            }
            showStageToast(`Could not download the map files — ${errorText(e)}`, "warn", {
                label: "Retry",
                run: downloadCollabMapFiles,
            });
        });
        showGuestProgress(true);
    }

    function showGuestProgress(force: boolean) {
        const info = guestInfoRef.current;
        if (info === null) return;
        const p = info.table.progress();
        if (p.total === 0) return;
        if (p.active) {
            const now = performance.now();
            if (!force && now - progressToastAtRef.current < COLLAB_PROGRESS_TOAST_INTERVAL_MS) {
                return;
            }
            progressToastAtRef.current = now;
            showStageToast(
                `Downloading map files… ${p.done}/${p.total} (${formatBytes(p.receivedBytes)} / ${formatBytes(p.totalBytes)})`,
                "ok",
            );
            return;
        }
        // Failures already got their own toast
        if (p.failed > 0) return;
        if (offerGuestVideo()) return;
        showStageToast(
            p.total === 1 ? "Map file ready" : `Map files ready (${p.total})`,
            "ok",
        );
    }

    // Offers the host's video once (it is only downloaded on demand)
    function offerGuestVideo(): boolean {
        const info = guestInfoRef.current;
        if (info === null || info.videoOffered) return false;
        const missing = info.table.missingIds(["video"]);
        const video = missing.length > 0 ? info.table.get(missing[0]) : undefined;
        if (video === undefined) return false;
        info.videoOffered = true;
        showStageToast(
            `Map files ready — the host also shares a video (${formatBytes(video.entry.size)})`,
            "ok",
            { label: "Download video", run: downloadCollabVideo },
        );
        return true;
    }

    function downloadCollabMapFiles() {
        const info = guestInfoRef.current;
        if (info === null) {
            showStageToast("Join a collab session first", "warn");
            return;
        }
        const ids = info.table.missingIds(["audio", "background", "sample"]);
        if (ids.length === 0) {
            showStageToast(
                info.table.isDownloading()
                    ? "Map files are already downloading"
                    : "All map files are downloaded",
                "ok",
            );
            return;
        }
        requestGuestDownloads(ids);
    }

    function downloadCollabVideo() {
        const info = guestInfoRef.current;
        if (info === null) {
            showStageToast("Join a collab session first", "warn");
            return;
        }
        const ids = info.table.missingIds(["video"]);
        if (ids.length === 0) {
            const shared = info.table.forPath(chartRef.current.videoFile);
            showStageToast(
                shared === undefined
                    ? "The host does not share a video"
                    : shared.status === "done"
                      ? "The video is already downloaded"
                      : "The video is downloading",
                "ok",
            );
            return;
        }
        requestGuestDownloads(ids);
    }

    function handleGuestAssetsChanged(entries: AssetEntry[]) {
        const info = guestInfoRef.current;
        if (info === null) return;
        const added = info.table.add(entries);
        if (added.length === 0) return;
        const auto = autoDownloadIds(added, {
            autoDownload: autoDownloadRef.current,
            ownHashes: info.ownHashes,
        });
        requestGuestDownloads(auto);
        const waiting = added.filter(
            (e) => e.kind !== "video" && !auto.includes(e.id),
        );
        if (waiting.length > 0) {
            showStageToast(
                `${waiting.length} new map ${waiting.length === 1 ? "file is" : "files are"} available`,
                "ok",
                { label: "Download", run: downloadCollabMapFiles },
            );
        }
        if (added.some((e) => e.kind === "video")) {
            info.videoOffered = false;
            if (!info.table.isDownloading()) offerGuestVideo();
        }
    }

    function handleGuestAssetEvent(event: AssetEvent) {
        const info = guestInfoRef.current;
        if (info === null) return;
        const tracked = info.table.apply(event);
        if (tracked === null) return;
        if (event.type === "failed") {
            // A rejoin asks again for what the lost connection left unfinished
            if (collabReconnectingRef.current) return;
            showStageToast(
                `Could not download ${tracked.entry.path} — ${event.reason}`,
                "warn",
                {
                    label: "Retry",
                    run: () => requestGuestDownloads([tracked.entry.id]),
                },
            );
            return;
        }
        if (event.type === "done") onGuestFileReady(tracked);
        showGuestProgress(event.type === "done");
    }

    function onGuestFileReady(tracked: TrackedAsset) {
        switch (tracked.entry.kind) {
            case "background":
                setCollabMediaVersion((v) => v + 1);
                return;
            case "sample":
                scheduleGuestHitsoundReload();
                return;
            default:
                syncGuestMedia();
        }
    }

    // Puts the downloaded song and video the chart references now in the
    // editor (the host may change them during the session)
    function syncGuestMedia() {
        const info = guestInfoRef.current;
        const active = sessionRef.current;
        if (info === null || active?.collabGuest === undefined) return;
        const current = chartRef.current;
        const audio = info.table.forPath(current.audioFile);
        if (
            audio?.status === "done" &&
            audio.path !== undefined &&
            audio.entry.id !== info.loadedAudioId
        ) {
            info.loadedAudioId = audio.entry.id;
            void loadGuestAudio(audio.path);
        }
        const video = info.table.forPath(current.videoFile);
        const videoId = video?.status === "done" ? video.entry.id : null;
        if (videoId !== info.shownVideoId) {
            info.shownVideoId = videoId;
            editor.setStageVideoPath(videoId !== null ? (video?.path ?? null) : null);
        }
    }

    async function loadGuestAudio(path: string) {
        const active = sessionRef.current;
        if (active?.collabGuest === undefined) return;
        const token = shownMapTokenRef.current;
        const entryKey = active.entryKey;
        const isStepMania = active.format === "sm" || active.format === "ssc";
        pendingAudioCancelRef.current?.cancel();
        const cancel = new DecodeCancelToken();
        pendingAudioCancelRef.current = cancel;
        setAudioLoading(true);
        const primingMs =
            isStepMania && path.toLowerCase().endsWith(".mp3")
                ? await detectAudioPrimingMs(path).catch(() => 0)
                : 0;
        if (token !== shownMapTokenRef.current || cancel.cancelled) return;
        setSession((s) =>
            s && s.entryKey === entryKey
                ? { ...s, autoAudioOffsetMs: primingMs > 0 ? -primingMs : 0 }
                : s,
        );
        let outcome: PromiseSettledResult<PreparedSongAudio>;
        try {
            outcome = {
                status: "fulfilled",
                value: await prepareSongAudio(path, isStepMania, cancel),
            };
        } catch (reason) {
            if (reason instanceof DecodeCancelledError) return;
            outcome = { status: "rejected", reason };
        }
        if (pendingAudioCancelRef.current === cancel) {
            pendingAudioCancelRef.current = null;
        }
        await finishPendingAudio(token, entryKey, outcome);
    }

    function scheduleGuestHitsoundReload() {
        if (hitsoundReloadTimerRef.current !== null) {
            window.clearTimeout(hitsoundReloadTimerRef.current);
        }
        hitsoundReloadTimerRef.current = window.setTimeout(() => {
            hitsoundReloadTimerRef.current = null;
            const active = sessionRef.current;
            if (active?.collabGuest !== undefined) {
                editor.reloadMapHitsounds(active.mapPath, chartRef.current);
            }
        }, COLLAB_HITSOUND_RELOAD_DEBOUNCE_MS);
    }

    function handleGuestReconnected(welcome: CollabWelcome) {
        const info = guestInfoRef.current;
        if (info === null) return;
        // Files already in the session folder keep working; what the lost
        // connection left unfinished is asked for again
        info.table.resetInFlight();
        info.table.add(welcome.assets);
        requestGuestDownloads(info.table.missingIds(["audio", "background", "sample"]));
        syncGuestMedia();
    }

    // --- Collab guest: uploads ---

    async function uploadCollabAsset(kind: AssetOffer["kind"], sourcePath: string) {
        const info = guestInfoRef.current;
        if (info === null || !collab.isGuest()) {
            showStageToast("Join a collab session first", "warn");
            return;
        }
        showStageToast(`Sending ${folderBaseName(sourcePath)} to the host…`, "ok");
        try {
            const preview =
                kind === "background"
                    ? await createImagePreview(sourcePath).catch(() => null)
                    : null;
            const sent = await offerCollabAsset(sourcePath, kind, preview);
            // Once the host takes it, it comes back from the cache, not the network
            info.ownHashes.add(sent.hash);
            info.offers.set(sent.offerId, { fileName: sent.fileName, kind });
            showStageToast(
                `Sent ${sent.fileName} (${formatBytes(sent.size)}) — waiting for the host`,
                "ok",
            );
        } catch (e) {
            showStageToast(`Could not send the file — ${errorText(e)}`, "warn");
        }
    }

    function handleOfferAnswered(answer: {
        offerId: number;
        accepted: boolean;
        fileName?: string;
        reason?: string;
    }) {
        const info = guestInfoRef.current;
        if (info === null) return;
        const sent = info.offers.get(answer.offerId);
        info.offers.delete(answer.offerId);
        const name = answer.fileName ?? sent?.fileName ?? "your file";
        if (answer.accepted) {
            showStageToast(
                sent?.kind === "sample"
                    ? `The host accepted ${name} — it is now in the sample list`
                    : `The host accepted ${name}`,
                "ok",
            );
            return;
        }
        showStageToast(
            `The host declined ${sent?.fileName ?? "your file"}${answer.reason ? ` — ${answer.reason}` : ""}`,
            "warn",
        );
    }

    // --- Collab host: shared files and uploads ---

    // The files the chart uses now, plus every upload taken this session
    function hostAssetSpecs(): AssetSpec[] {
        const current = chartRef.current;
        const specs = collectSessionAssets(current, referencedSampleFiles(current));
        const seen = new Set(specs.map((s) => s.path.toLowerCase()));
        for (const spec of acceptedUploadsRef.current.values()) {
            if (!seen.has(spec.path.toLowerCase())) specs.push(spec);
        }
        return specs;
    }

    async function shareHostAssetsNow(): Promise<void> {
        if (!collab.isHost()) return;
        const specs = hostAssetSpecs();
        const key = assetSpecsKey(specs);
        if (key === hostSharedKeyRef.current) return;
        hostSharedKeyRef.current = key;
        try {
            const skipped = await shareCollabAssets(specs);
            if (skipped.length > 0) {
                console.warn("[collab] files not shared:", skipped);
                showStageToast(`Not shared with guests: ${skipped.join(", ")}`, "warn");
            }
        } catch (e) {
            hostSharedKeyRef.current = null;
            console.warn("[collab] could not share the map files", e);
        }
    }

    function receiveCollabOffer(offer: AssetOffer) {
        if (!collab.isHost()) return;
        if (autoAcceptRef.current) {
            void acceptCollabOffer(offer);
            return;
        }
        setCollabOffers((prev) => [...prev, offer]);
    }

    function dropCollabOffer(offer: AssetOffer) {
        setCollabOffers((prev) =>
            prev.filter(
                (o) => !(o.clientId === offer.clientId && o.offerId === offer.offerId),
            ),
        );
    }

    async function acceptCollabOffer(offer: AssetOffer) {
        dropCollabOffer(offer);
        const who = `Mapper #${offer.clientId}`;
        showStageToast(`Downloading ${offer.fileName} from ${who}…`, "ok");
        try {
            const downloaded = await fetchCollabOffer(offer.clientId, offer.offerId);
            const active = sessionRef.current;
            if (!collab.isHost() || active === null || active.readOnly) {
                throw new Error("the session ended");
            }
            let fileName: string;
            if (offer.kind === "background") {
                const copied = await copyBackgroundIntoMapDir(active.mapPath, downloaded);
                fileName = copied.fileName;
            } else {
                const [imported] = await importMapHitsounds(active.mapPath, [downloaded]);
                if (imported === undefined) {
                    throw new Error("the hitsound could not be imported");
                }
                fileName = imported.relPath;
                editor.registerMapSampleFile(imported.relPath, imported.fullPath);
            }
            // Shared before the chart points at it, so guests can fetch it
            acceptedUploadsRef.current.set(fileName.toLowerCase(), {
                path: fileName,
                kind: offer.kind,
            });
            await shareHostAssetsNow();
            if (offer.kind === "background") {
                edit((c) => setChartBackground(c, fileName));
            }
            await answerCollabOffer(offer.clientId, offer.offerId, {
                accepted: true,
                fileName,
            });
            showStageToast(
                offer.kind === "background"
                    ? `Background from ${who} applied — Ctrl+Z to undo`
                    : `Hitsound ${fileName} from ${who} added`,
                "ok",
            );
        } catch (e) {
            showStageToast(`Could not take ${offer.fileName} — ${errorText(e)}`, "warn");
            void answerCollabOffer(offer.clientId, offer.offerId, {
                accepted: false,
                reason: "The host could not take the file",
            }).catch(() => {});
        }
    }

    function rejectCollabOffer(offer: AssetOffer) {
        dropCollabOffer(offer);
        void answerCollabOffer(offer.clientId, offer.offerId, {
            accepted: false,
            reason: "The host declined it",
        }).catch(() => {});
    }

    // --- Save a copy (guest) ---

    // Toasts what happened; the result is for the ended dialog, shown
    // where toasts are not
    async function saveCollabGuestCopy(): Promise<CollabCopyResult> {
        const active = sessionRef.current;
        const info = guestInfoRef.current;
        const source: GuestCopySource | null =
            active?.collabGuest !== undefined && info !== null
                ? {
                      chart: chartRef.current,
                      sessionDir: info.sessionDir,
                      mapFileName: info.mapFileName,
                      audioOffsetMs: info.audioOffsetMs,
                  }
                : lastGuestCopyRef.current;
        if (source === null) {
            const error = "There is no collab session to save a copy of";
            showStageToast(error, "warn");
            return { ok: false, error };
        }
        const library = libraryAccess
            .getLibraries()
            .find((l) => l.id === HIRO_LIBRARY_ID);
        if (!library) {
            const error = "The Hiro Workspace library is not available";
            showStageToast(error, "warn");
            return { ok: false, error };
        }
        try {
            const format = chartFormat(source.chart);
            const text = serializeChartText(format, source.chart);
            const m = source.chart.metadata;
            const saved = await saveCollabSessionCopy({
                sessionDir: source.sessionDir,
                targetRoot: library.rootPath,
                folderName: buildSetFolderName(m.artist, m.title),
                // The host may have converted the chart (.sm -> .ssc) since
                // this guest joined: the name follows the chart's format
                mapFileName: guestMapFileName(source.mapFileName, source.chart),
                chartText: text,
            });
            const entries: LibraryMapEntry[] =
                format === "sm" || format === "ssc"
                    ? parseSmCharts(text).map((item) => ({
                          ...chartToLibraryEntry(
                              library,
                              saved.mapPath,
                              saved.folderName,
                              item.chart,
                          ),
                          chartIndex: item.chartIndex,
                      }))
                    : [
                          chartToLibraryEntry(
                              library,
                              saved.mapPath,
                              saved.folderName,
                              source.chart,
                          ),
                      ];
            libraryAccess.upsertLibraryEntries(entries, { immediate: true });
            if (source.audioOffsetMs !== null) {
                editor.setMapAudioOffset(saved.mapPath, source.audioOffsetMs);
            }
            const original = source.chart.original;
            const chartIndex =
                original && (original.format === "sm" || original.format === "ssc")
                    ? original.chartIndex
                    : undefined;
            const open = () =>
                guardUnsaved(
                    () =>
                        void openMapByPath(
                            library,
                            saved.mapPath,
                            chartIndex !== undefined ? { chartIndex } : undefined,
                        ),
                    "opening the copy",
                );
            showStageToast(`Saved a copy to Hiro Workspace — ${saved.folderName}`, "ok", {
                label: "Open",
                run: open,
            });
            return { ok: true, folderName: saved.folderName, open };
        } catch (e) {
            const error = `Could not save a copy — ${errorText(e)}`;
            showStageToast(error, "warn");
            return { ok: false, error };
        }
    }

    function toggleCollabLoopbackTest() {
        if (collab.isActive()) {
            if (collab.role !== "loopback") {
                showStageToast("Leave the collab session first", "warn");
                return;
            }
            const left = collab.stop();
            if (left !== null) {
                returnToSolo(
                    left,
                    "Collab test mode OFF — Undo history was reset",
                    "ok",
                );
            }
            return;
        }
        if (collab.isStarting()) {
            showStageToast("A collab session is starting", "warn");
            return;
        }
        const active = sessionRef.current;
        if (active === null || active.readOnly || isCollabGuestSession(active)) {
            showStageToast("Open an editable map to start the collab test mode", "warn");
            return;
        }
        collab.startLoopbackTest(chartRef.current, history.present.selectedIds);
        showStageToast(
            "Collab test mode ON — edits run through the collab pipeline (Undo history was reset)",
            "ok",
        );
    }

    function updateCurrentSections(
        updater: (prev: readonly ChartSection[]) => ChartSection[],
        mergeKey?: string,
    ) {
        edit((c) => {
            const prev = c.sections ?? EMPTY_SECTIONS;
            const next = updater(prev);
            if (sameSections(prev, next)) return c;
            if (next.length === 0) {
                if (c.sections === undefined) return c;
                const { sections: _removed, ...rest } = c;
                return rest;
            }
            return { ...c, sections: next };
        }, mergeKey);
    }

    function persistSectionsForMap(
        mapPath: string,
        nextSections: readonly ChartSection[] | undefined,
    ) {
        const key = normalizeMapSectionKey(mapPath);
        const nextStore = { ...sectionStoreRef.current };
        if (!nextSections || nextSections.length === 0) {
            delete nextStore[key];
        } else {
            nextStore[key] = [...nextSections];
        }
        sectionStoreRef.current = nextStore;
        setSectionStore(nextStore);
        saveSectionStoreToStorage(nextStore);
    }

    // Chart `removedIndex` was cut out of the multi-chart file `mapPath`
    function shiftSectionsAfterChartRemoval(
        mapPath: string,
        removedIndex: number,
    ) {
        const nextStore = shiftChartIndexKeys(
            sectionStoreRef.current,
            mapPath,
            removedIndex,
        );
        if (nextStore === sectionStoreRef.current) return;
        sectionStoreRef.current = nextStore;
        setSectionStore(nextStore);
        saveSectionStoreToStorage(nextStore);
    }

    function copySectionsToCopies(files: readonly CopiedChartFile[]) {
        const nextStore = copyChartKeys(sectionStoreRef.current, files);
        sectionStoreRef.current = nextStore;
        setSectionStore(nextStore);
        saveSectionStoreToStorage(nextStore);
    }

    async function reloadCleanActiveMap(active: Session) {
        // A reload would end the collab session: show the usual "changed on
        // disk" notice instead, and let the mapper decide
        if (collab.isActive()) {
            void checkExternalNowRef.current();
            return;
        }
        const text = await tauriFs.readText(active.mapPath);
        const parsed = parseChartText(active.format, text, {
            chartIndex: active.chartIndex,
            keyCount: chartRef.current.keyCount,
            diffName: chartRef.current.metadata.diffName,
        });
        const currentSections = chartRef.current.sections;
        const reloaded: Chart =
            currentSections && currentSections.length > 0
                ? { ...parsed, sections: currentSections }
                : parsed;
        commitKnown(active.mapPath, { text });
        endCollabForReset("the map was reloaded");
        setHistory(createEditorHistory(reloaded));
        setSavedChart(reloaded);
    }

    // Keeps the open session, undo stack, and savedChart aligned with an .sm /
    // .ssc file that was rewritten on disk (e.g. a new difficulty was appended).
    function applyActiveSmTextUpdate(mapPath: string, updatedText: string) {
        if (collab.isActive()) {
            applySmTextUpdateInSession(mapPath, updatedText);
            return;
        }
        const wasClean = chartRef.current === savedChartRef.current;
        const patchedPresent = patchSmRawText(chartRef.current, updatedText);
        const patchedSaved = wasClean
            ? patchedPresent
            : patchSmRawText(savedChartRef.current, updatedText);

        dismissedExternalRef.current = null;
        setExternalChange(null);
        commitKnown(mapPath, { text: updatedText });
        setSavedChart(patchedSaved);
        // Every version gets the new file text; steps keep their names and
        // memory costs
        setHistory((h) =>
            mapHistorySteps(h, (snap) => ({
                ...snap,
                chart:
                    snap === h.present && snap.chart === chartRef.current
                        ? patchedPresent
                        : patchSmRawText(snap.chart, updatedText),
            })),
        );
    }

    // The same during a collab session: the new file text reaches every
    // mapper as an edit (not an Undo step) and the session goes on
    function applySmTextUpdateInSession(mapPath: string, updatedText: string) {
        const wasClean = chartRef.current === savedChartRef.current;
        collab.commit((c) => patchSmRawText(c, updatedText), {
            skipUnchanged: true,
            skipUndo: true,
        });
        const view = collab.getView();
        dismissedExternalRef.current = null;
        setExternalChange(null);
        commitKnown(mapPath, { text: updatedText });
        setSavedChart(
            wasClean && view !== null
                ? view
                : patchSmRawText(savedChartRef.current, updatedText),
        );
    }

    // .osu and .qua charts keep every note on the whole ms the game uses, so
    // notes placed, moved or pasted in Hiro line up exactly with the map's own
    // notes
    function wholeMsForOsu(c: Chart): Chart {
        return usesWholeMsNotes(c) ? osuWholeMsNotes(c) : c;
    }

    // Read-only maps (osu!lazer, non-UTF-8 files) can't be saved, so edits are
    // refused instead of being silently discarded later. The toast is
    // throttled so a drag or a held key doesn't spam it.
    const readOnlyToastAtRef = useRef(0);
    function blockReadOnlyEdit(): boolean {
        // A collab viewer watches: the sequencer would refuse its edits
        if (collab.isViewer()) {
            const now = performance.now();
            if (now - readOnlyToastAtRef.current > READ_ONLY_TOAST_INTERVAL_MS) {
                readOnlyToastAtRef.current = now;
                showStageToast("View only — the host made you a viewer", "warn");
            }
            return true;
        }
        if (!sessionRef.current?.readOnly) return false;
        const now = performance.now();
        if (now - readOnlyToastAtRef.current > READ_ONLY_TOAST_INTERVAL_MS) {
            readOnlyToastAtRef.current = now;
            showStageToast("This map is read-only — edits are disabled", "warn", {
                label: "Make editable",
                run: () => void save(),
            });
        }
        return true;
    }

    // Every chart edit enters the history here: alone it becomes a snapshot
    // step, in a collab session it becomes ops (useCollabSession)
    function commitEdit(change: (c: Chart) => Chart, opts: ChartCommitOptions) {
        if (collab.isActive()) {
            collab.commit(change, {
                skipUnchanged: opts.skipUnchanged,
                ...(opts.mergeKey !== undefined ? { mergeKey: opts.mergeKey } : {}),
                ...(opts.selectedIds !== undefined
                    ? { selectedIds: opts.selectedIds }
                    : {}),
                ...(opts.breakMerge ? { breakMerge: true } : {}),
                ...(opts.base !== undefined ? { base: opts.base } : {}),
                ...(opts.label !== undefined ? { label: opts.label } : {}),
            });
            return;
        }
        setHistory((h) => {
            const prevChart = h.present.chart;
            const nextChart = change(prevChart);
            if (opts.skipUnchanged && nextChart === prevChart) return h;
            const resolvedIds = opts.pruneSelection
                ? pruneSelectedIds(
                      nextChart,
                      opts.selectedIds ?? h.present.selectedIds,
                  )
                : opts.selectedIds;
            const next = commitChart(h, nextChart, {
                ...(opts.mergeKey !== undefined ? { mergeKey: opts.mergeKey } : {}),
                ...(resolvedIds !== undefined ? { selectedIds: resolvedIds } : {}),
                ...(opts.label !== undefined ? { label: opts.label } : {}),
                // Without a label: described from the step before it, only
                // when the History panel shows it
                describeChart: describeChartChange,
            });
            return opts.breakMerge ? breakMerge(next) : next;
        });
    }

    function edit(
        change: (c: Chart) => Chart,
        mergeKey?: string,
        nextSelectedIds?: ReadonlySet<number>,
        label?: string,
    ) {
        if (blockReadOnlyEdit()) return;
        commitEdit((c) => wholeMsForOsu(change(c)), {
            ...(mergeKey !== undefined ? { mergeKey } : {}),
            ...(nextSelectedIds !== undefined
                ? { selectedIds: nextSelectedIds }
                : {}),
            ...(label !== undefined ? { label } : {}),
            pruneSelection: true,
            skipUnchanged: true,
        });
    }

    function editNotes(
        change: (c: Chart) => Chart,
        mergeKey?: string,
        nextSelectedIds?: ReadonlySet<number>,
        label?: string,
    ) {
        const songEndMs = player.durationMs;
        edit(
            (c) => keepNotesInSong(c, wholeMsForOsu(change(c)), songEndMs),
            mergeKey,
            nextSelectedIds,
            label,
        );
    }

    function changeSelection(nextIds: ReadonlySet<number>) {
        if (collab.isActive()) {
            collab.setSelection(nextIds);
            return;
        }
        setHistory((h) =>
            commitSelection(h, pruneSelectedIds(h.present.chart, nextIds)),
        );
    }

    // Change BG / Remove BG only reach the disk when the map is saved: drop the
    // Library thumbnail then, so it is rebuilt from the new background
    function invalidateThumbnailIfBackgroundChanged(
        mapPath: string,
        saved: Chart,
        savedBefore: Chart,
    ) {
        if (saved.backgroundFile !== savedBefore.backgroundFile) {
            invalidateThumbnail(mapPath);
        }
    }

    // Asked again when a save finishes (see isMapStillShown)
    function shownMapOf(active: Session): ShownMap {
        return { token: shownMapTokenRef.current, entryKey: active.entryKey };
    }

    function isStillShown(shown: ShownMap): boolean {
        return isMapStillShown(
            shown,
            shownMapTokenRef.current,
            sessionRef.current,
        );
    }

    // Returns true if the map is safely on disk
    async function save(): Promise<boolean> {
        // Ctrl+S during a save or autosave waits for it instead of being
        // dropped, then saves what changed since. The refs (not the render
        // closure) hold what that save committed.
        if (savingRef.current) await savingDoneRef.current;
        const session = sessionRef.current;
        if (session === null) {
            showToast("Open a map from your library first.", "warn");
            return false;
        }
        if (collab.isGuest() || isCollabGuestSession(session)) {
            showStageToast(
                "Guests can't save — the host saves the map (use Save a Copy to Workspace)",
                "warn",
            );
            return false;
        }
        if (session.readOnly) {
            if (session.libraryKind === "osu-lazer") {
                const lib = libraryAccess
                    .getLibraries()
                    .find((l) => l.id === session.libraryId);
                if (lib) {
                    onRequestLazerCopy(lib, {
                        mapPath: session.mapPath,
                        title: chartRef.current.metadata.title,
                        diffName: chartRef.current.metadata.diffName,
                        keyCount: chartRef.current.keyCount,
                    });
                }
                return false;
            }
            if (session.nonUtf8) {
                setConvertEncodingError(null);
                setConvertEncodingOpen(true);
                return false;
            }
            showToast(
                "This map is open in read-only mode and cannot be saved.",
                "warn",
            );
            return false;
        }
        if (savingRef.current) return false;
        const endSaving = beginSaving();
        const toSave = chartRef.current;
        const savedBefore = savedChartRef.current;
        const shown = shownMapOf(session);
        const { mapPath, backupDir, known } = session;
        const upgradingSmToSsc =
            session.format === "sm" && chartFormat(toSave) === "ssc";
        try {
            if (upgradingSmToSsc) {
                const targetLib = libraryAccess
                    .getLibraries()
                    .find((l) => l.id === session.libraryId);
                if (!targetLib) {
                    throw new Error("Active library not found.");
                }
                const targetPath = replaceSmExtensionWithSsc(mapPath);
                const targetRel = relativePathInside(
                    targetLib.rootPath,
                    targetPath,
                );
                if (targetRel === null) {
                    throw new Error(
                        "Converted .ssc path is outside the active library.",
                    );
                }
                // An existing .ssc is patched, not replaced: it may hold
                // difficulties and timing the .sm does not have
                const existingText = (await tauriFs.exists(targetPath))
                    ? await readTextStrict(tauriFs, targetPath)
                    : undefined;
                const merged =
                    existingText !== undefined
                        ? mergeChartIntoSsc(existingText, toSave)
                        : null;
                if (merged !== null) {
                    const diffName = merged.chart.metadata.diffName;
                    const proceed = await confirmDialog(
                        `"${folderBaseName(targetPath)}" already exists in this folder. ${
                            merged.updated
                                ? `Update its [${diffName}] difficulty with the converted chart?`
                                : `Add [${diffName}] to it as a new difficulty?`
                        } Its other difficulties are kept, and so is a backup of the previous .ssc.`,
                        {
                            title: "Convert to .ssc",
                            okLabel: merged.updated ? "Update" : "Add",
                        },
                    );
                    if (!proceed) return false;
                }
                const converted = merged?.chart ?? toSave;
                const chartIndex = merged?.chartIndex ?? session.chartIndex;

                const targetBackupDir = await backupDirFor(
                    session.libraryId,
                    targetRel,
                );
                if (merged !== null) {
                    await ensureOriginal(
                        tauriFs,
                        targetPath,
                        targetBackupDir,
                        converted,
                    );
                }

                const result = await saveMap(
                    tauriFs,
                    targetPath,
                    targetBackupDir,
                    converted,
                    new Date(),
                    { text: existingText },
                    false,
                    true,
                );
                if (result.status === "conflict") {
                    throw new Error(
                        `"${folderBaseName(targetPath)}" changed while it was being saved. Nothing was saved — try again.`,
                    );
                }
                if (merged === null) {
                    await ensureOriginal(
                        tauriFs,
                        targetPath,
                        targetBackupDir,
                        converted,
                    );
                }

                const committedChart: Chart =
                    converted.original?.format === "ssc"
                        ? {
                              ...converted,
                              original: {
                                  ...converted.original,
                                  rawText: result.known.text,
                              },
                          }
                        : converted;
                persistSectionsForMap(
                    mapSectionStoreKey(targetPath, chartIndex),
                    committedChart.sections,
                );
                if (merged !== null) invalidateThumbnail(targetPath);
                if (result.known.text) {
                    const parsedAll = parseSmCharts(result.known.text);
                    const indexed = await indexedLibrary(targetLib);
                    libraryAccess.upsertLibraryEntries(
                        parsedAll.map((item) =>
                            siblingEntry(
                                indexed,
                                targetPath,
                                item.chart,
                                item.chartIndex,
                            ),
                        ),
                        { immediate: true },
                    );
                }
                if (!isStillShown(shown)) return true;

                const nextEntryKey = mapEntryKey({
                    mapPath: targetPath,
                    chartIndex,
                });
                if (session.entryKey !== nextEntryKey) {
                    editor.onEntryKeyChanged(session.entryKey, nextEntryKey);
                }

                // Rendered before the save lock is released: a Ctrl+S waiting
                // for it reads these from the refs, and would convert again
                flushSync(() => {
                    setSession((s) =>
                        s && s.mapPath === mapPath
                            ? {
                                  ...s,
                                  format: "ssc",
                                  mapPath: targetPath,
                                  backupDir: targetBackupDir,
                                  known: result.known,
                                  chartIndex,
                                  entryKey: nextEntryKey,
                              }
                            : s,
                    );
                    dismissedExternalRef.current = null;
                    setExternalChange(null);
                    if (collab.isActive()) {
                        // The session goes on: the new file text reaches every
                        // mapper as an edit (not an Undo step). Edits that came
                        // in during the save are kept, and stay unsaved.
                        const unchangedMeanwhile = chartRef.current === toSave;
                        collab.commit(() => committedChart, {
                            base: toSave,
                            skipUnchanged: true,
                            skipUndo: true,
                        });
                        const view = collab.getView();
                        setSavedChart(
                            unchangedMeanwhile && view !== null ? view : committedChart,
                        );
                        collab.breakMerge();
                    } else {
                        setSavedChart(committedChart);
                        // Edits that came in during the save are one step, unsaved
                        setHistory((h) => {
                            const next = keepEditsOnSsc(
                                committedChart,
                                toSave,
                                h.present.chart,
                            );
                            const ids = pruneSelectedIds(next, h.present.selectedIds);
                            return commitChart(
                                createEditorHistory(
                                    committedChart,
                                    pruneSelectedIds(committedChart, ids),
                                ),
                                next,
                                {
                                    selectedIds: ids,
                                    describeChart: describeChartChange,
                                },
                            );
                        });
                    }
                    setLastSave({ entryKey: nextEntryKey, at: Date.now() });
                });

                libraryAccess.recordRecent({
                    mapPath: targetPath,
                    libraryId: targetLib.id,
                    libraryName: targetLib.name,
                    libraryKind: targetLib.kind,
                    title: committedChart.metadata.title,
                    artist: committedChart.metadata.artist,
                    mapper: committedChart.metadata.mapper,
                    diffName: committedChart.metadata.diffName,
                    keyCount: committedChart.keyCount,
                    openedAt: Date.now(),
                    chartIndex,
                });
                if (!warnMovedNotes(result.movedNotes)) {
                    showStageToast(
                        `Saved as ${folderBaseName(targetPath)} (original .sm kept)`,
                        "ok",
                    );
                }
                return true;
            }

            let result = await saveMap(
                tauriFs,
                mapPath,
                backupDir,
                toSave,
                new Date(),
                known,
            );
            if (result.status === "conflict") {
                const overwrite = await confirmDialog(
                    "This map was changed outside Hiro since you opened it. " +
                        "Overwrite it? The other version will be kept in your backups.",
                    {
                        title: "Map changed outside Hiro",
                        okLabel: "Overwrite",
                        danger: true,
                    },
                );
                if (!overwrite) return false;
                result = await saveMap(
                    tauriFs,
                    mapPath,
                    backupDir,
                    toSave,
                    new Date(),
                    known,
                    true,
                );
            }
            if (result.status === "saved") {
                libraryAccess.recordWritten(session.libraryId, [mapPath]);
            }
            if (!isStillShown(shown)) {
                // Another map took its place: only what belongs to the saved
                // one is kept
                invalidateThumbnailIfBackgroundChanged(
                    mapPath,
                    toSave,
                    savedBefore,
                );
                persistSectionsForMap(
                    mapSectionStoreKey(mapPath, session.chartIndex),
                    toSave.sections,
                );
                return true;
            }
            if (result.status === "saved" || result.status === "unchanged") {
                commitKnown(mapPath, result.known);
                invalidateThumbnailIfBackgroundChanged(
                    mapPath,
                    toSave,
                    savedBefore,
                );
                dismissedExternalRef.current = null;
                setExternalChange(null);
                if (!warnMovedNotes(result.movedNotes)) {
                    warnStoredFakes(toSave, session.format);
                }
            }
            persistSectionsForMap(
                mapSectionStoreKey(mapPath, session.chartIndex),
                chartRef.current.sections,
            );
            setSavedChart(toSave);
            setLastSave({ entryKey: session.entryKey, at: Date.now() });
            setHistory((h) => breakMerge(h));
            collab.breakMerge();
            return true;
        } catch (e) {
            await alertDialog(errorText(e), { title: "Could not save the map" });
            return false;
        } finally {
            endSaving();
        }
    }

    async function runAutosave(): Promise<void> {
        const activeSession = sessionRef.current;
        if (
            !activeSession ||
            savingRef.current ||
            activeSession.readOnly ||
            collab.isGuest() ||
            isAutosaveBlocked() ||
            pendingRef.current !== null ||
            externalChangeRef.current !== null ||
            // Paused until the mapper saves or reloads
            dismissedExternalRef.current !== null
        ) {
            return;
        }
        const toSave = chartRef.current;
        if (toSave === savedChartRef.current) return;
        if (toSave === discardedChartRef.current) return;
        if (activeSession.format === "sm" && chartFormat(toSave) === "ssc") {
            // The conversion writes a new .ssc file, so only a manual save does it
            if (sscAutosaveNoticeRef.current !== activeSession.entryKey) {
                sscAutosaveNoticeRef.current = activeSession.entryKey;
                showStageToast(
                    "Autosave paused — save manually (Ctrl+S) to write the .ssc conversion",
                    "warn",
                );
            }
            return;
        }
        sscAutosaveNoticeRef.current = null;

        const endSaving = beginSaving();
        const savedBefore = savedChartRef.current;
        const shown = shownMapOf(activeSession);
        const { mapPath, backupDir, known } = activeSession;
        const now = new Date();
        try {
            const result = await autosaveMap(
                tauriFs,
                mapPath,
                backupDir,
                toSave,
                now,
                known,
            );
            if (result.status === "saved") {
                libraryAccess.recordWritten(activeSession.libraryId, [mapPath]);
            }
            if (!isStillShown(shown)) {
                if (result.status === "saved" || result.status === "unchanged") {
                    invalidateThumbnailIfBackgroundChanged(
                        mapPath,
                        toSave,
                        savedBefore,
                    );
                    persistSectionsForMap(
                        mapSectionStoreKey(mapPath, activeSession.chartIndex),
                        toSave.sections,
                    );
                }
                return;
            }
            if (result.status === "missing") {
                setExternalChange("missing");
                return;
            }
            if (result.status === "conflict") {
                setExternalChange("modified");
                showStageToast(
                    "Autosave paused — file changed externally",
                    "warn",
                );
                return;
            }
            if (result.status === "saved" || result.status === "unchanged") {
                commitKnown(mapPath, result.known);
                invalidateThumbnailIfBackgroundChanged(
                    mapPath,
                    toSave,
                    savedBefore,
                );
                persistSectionsForMap(
                    mapSectionStoreKey(mapPath, activeSession.chartIndex),
                    chartRef.current.sections,
                );
                setSavedChart(toSave);
                setLastSave({
                    entryKey: activeSession.entryKey,
                    at: now.getTime(),
                });
                setHistory((h) => breakMerge(h));
                collab.breakMerge();
                if (
                    !warnMovedNotes(result.movedNotes) &&
                    !warnStoredFakes(toSave, activeSession.format)
                ) {
                    showStageToast(`Autosaved · ${formatClockHHMM(now)}`, "ok");
                }
            }
        } catch (e) {
            console.error("Autosave failed:", e);
            if (!isStillShown(shown)) return;
            showStageToast("Autosave failed — save manually (Ctrl+S)", "error");
        } finally {
            endSaving();
        }
    }
    const runAutosaveRef = useRef(runAutosave);
    runAutosaveRef.current = runAutosave;

    async function checkExternalNow(): Promise<void> {
        const activeSession = sessionRef.current;
        if (
            !activeSession ||
            savingRef.current ||
            pendingRef.current !== null
        ) {
            return;
        }
        const startedPath = activeSession.mapPath;
        const startedKnown = activeSession.known;
        try {
            const res = await checkExternalDiskChange(
                tauriFs,
                startedPath,
                startedKnown,
            );
            // A save, reload or map switch while we were reading makes this
            // result stale: it compared the disk against an outdated text
            const current = sessionRef.current;
            if (
                savingRef.current ||
                !current ||
                current.mapPath !== startedPath ||
                current.known !== startedKnown
            ) {
                return;
            }
            if (res.status === "unchanged") {
                if (res.stamp) {
                    commitKnown(startedPath, {
                        ...startedKnown,
                        stamp: res.stamp,
                    });
                }
                dismissedExternalRef.current = null;
                setExternalChange(null);
            } else if (
                !isExternalStateDismissed(dismissedExternalRef.current, res)
            ) {
                dismissedExternalRef.current = null;
                setExternalChange(res.status);
            }
        } catch {
            // Ignore transient read glitches while an external editor writes
        }
    }
    const checkExternalNowRef = useRef(checkExternalNow);
    checkExternalNowRef.current = checkExternalNow;

    async function reloadMapFromDisk(): Promise<void> {
        const activeSession = sessionRef.current;
        if (!activeSession || savingRef.current) return;
        if (!(await confirmLeaveCollab("reloading the map from disk"))) return;
        if (dirtyRef.current) {
            const ok = await confirmDialog(
                "Discard your unsaved changes in Hiro and reload the version from disk?",
                {
                    title: "Reload from disk",
                    okLabel: "Discard and reload",
                    danger: true,
                },
            );
            if (!ok) return;
        }
        try {
            const text = await tauriFs.readText(activeSession.mapPath);
            const parsed = parseChartText(activeSession.format, text, {
                chartIndex: activeSession.chartIndex,
                keyCount: chartRef.current.keyCount,
                diffName: chartRef.current.metadata.diffName,
            });
            const currentSections = chartRef.current.sections;
            const reloaded: Chart =
                currentSections && currentSections.length > 0
                    ? { ...parsed, sections: currentSections }
                    : parsed;
            commitKnown(activeSession.mapPath, { text });
            endCollabForReset("the map was reloaded from disk");
            setHistory(createEditorHistory(reloaded));
            editor.onMapReloaded(activeSession.mapPath, reloaded);
            setSavedChart(reloaded);
            dismissedExternalRef.current = null;
            setExternalChange(null);
            showStageToast("Reloaded from disk", "ok");
        } catch (e) {
            await notifyError(e, "Could not reload the map");
        }
    }

    async function dismissExternalNotice(): Promise<void> {
        const activeSession = sessionRef.current;
        if (!activeSession) {
            setExternalChange(null);
            return;
        }
        let dismissed: DismissedExternalState | null;
        try {
            dismissed = dismissedExternalState(
                await checkExternalDiskChange(
                    tauriFs,
                    activeSession.mapPath,
                    activeSession.known,
                ),
            );
        } catch {
            // Unknown what would be dismissed: the notice stays
            return;
        }
        // Settled meanwhile by a save, a reload or another map
        const current = sessionRef.current;
        if (
            savingRef.current ||
            !current ||
            current.mapPath !== activeSession.mapPath ||
            current.known !== activeSession.known
        ) {
            return;
        }
        dismissedExternalRef.current = dismissed;
        setExternalChange(null);
        if (dismissed !== null && settings.autosaveEnabled && !current.readOnly) {
            showStageToast("Autosave paused until you save (Ctrl+S)", "warn");
        }
    }

    async function loadVersionHistory(): Promise<BackupVersionEntry[]> {
        const activeSession = sessionRef.current;
        if (!activeSession) return [];
        return listBackupVersions(tauriFs, activeSession.backupDir, {
            chartIndex: activeSession.chartIndex,
            keyCount: chartRef.current.keyCount,
            diffName: chartRef.current.metadata.diffName,
        });
    }

    async function restoreBackupVersion(
        entry: BackupVersionEntry,
    ): Promise<void> {
        const activeSession = sessionRef.current;
        if (!activeSession) return;
        if (blockReadOnlyEdit()) return;
        const restored = await loadBackupVersion(
            tauriFs,
            activeSession.backupDir,
            entry.fileName,
            {
                chartIndex: activeSession.chartIndex,
                keyCount: chartRef.current.keyCount,
                diffName: chartRef.current.metadata.diffName,
            },
        );
        // A backup of a .sm / .ssc carries the chart index and raw text of
        // that old file. Saving must patch the file as it is now, so point
        // both at the open session (the writer re-finds the block by its
        // step type, slot and description).
        const orig = restored.original;
        const rebased: Chart =
            orig && (orig.format === "sm" || orig.format === "ssc")
                ? {
                      ...restored,
                      original: {
                          ...orig,
                          chartIndex: activeSession.chartIndex ?? orig.chartIndex,
                          ...(activeSession.known.text !== undefined
                              ? { rawText: activeSession.known.text }
                              : {}),
                      },
                  }
                : restored;
        const currentSections = chartRef.current.sections;
        const nextChart: Chart =
            currentSections && currentSections.length > 0
                ? { ...rebased, sections: currentSections }
                : rebased;
        commitEdit(() => nextChart, {
            selectedIds: new Set(),
            pruneSelection: false,
            skipUnchanged: false,
            breakMerge: true,
        });
        editor.clearSelectAnchor();
        setVersionHistoryOpen(false);
        showStageToast("Backup restored — Ctrl+Z to undo", "ok");
    }

    function closeActiveMap(returnToHub: boolean = true) {
        shownMapTokenRef.current++;
        // Stop a song that is still decoding for the map being closed
        pendingAudioCancelRef.current?.cancel();
        pendingAudioCancelRef.current = null;
        setAudioLoading(false);
        editor.resetForClose();
        setExternalChange(null);
        dismissedExternalRef.current = null;
        setVersionHistoryOpen(false);
        // Closing ends the session silently (the toast would outlive the map)
        const left = collab.stop();
        if (guestInfoRef.current !== null) {
            rememberGuestCopy(left?.chart ?? chartRef.current);
        }
        clearCollabHostState();
        setSession(null);
        setHistory(createEditorHistory(EMPTY_CHART));
        setSavedChart(EMPTY_CHART);
        if (returnToHub) {
            setView(lastHubViewRef.current);
        }
    }

    async function saveAndExitMap(returnToHub: boolean = true) {
        if (session !== null && dirty) {
            const ok = await save();
            if (!ok) return;
        }
        closeActiveMap(returnToHub);
    }

    function requestCloseMap(returnToHub: boolean = true) {
        guardUnsaved(() => closeActiveMap(returnToHub), "closing the map");
    }

    // What to ask before an action that replaces the open map ends a
    // collab session (null: nothing to ask). `doing` reads like "opening
    // another map". A host alone in its session is not asked.
    function collabLeaveQuestion(doing: string): string | null {
        if (!collab.isActive() || collab.role === "loopback") return null;
        const what = doing.charAt(0).toUpperCase() + doing.slice(1);
        if (collab.isGuest()) {
            return `${what} leaves the collab session. Continue?`;
        }
        const others = collab.members.filter((m) => !m.isSelf).length;
        if (others === 0) return null;
        const whom =
            others === 1 ? "the other mapper" : `the ${others} other mappers`;
        return `${what} ends the collab session for ${whom}. Continue?`;
    }
    const collabLeaveQuestionRef = useRef(collabLeaveQuestion);
    collabLeaveQuestionRef.current = collabLeaveQuestion;

    async function confirmLeaveCollab(doing: string): Promise<boolean> {
        const question = collabLeaveQuestion(doing);
        if (question === null) return true;
        return askLeaveCollab(question);
    }

    function askLeaveCollab(question: string): Promise<boolean> {
        return confirmDialog(question, {
            title: "Collab session",
            okLabel: collab.isGuest() ? "Leave session" : "End session",
            danger: true,
        });
    }
    const askLeaveCollabRef = useRef(askLeaveCollab);
    askLeaveCollabRef.current = askLeaveCollab;

    // Runs `action` now, or after confirming that it ends the collab session
    function guardCollab(action: () => void, reason: string) {
        if (collabLeaveQuestion(reason) === null) {
            action();
            return;
        }
        void confirmLeaveCollab(reason).then((ok) => {
            if (ok) action();
        });
    }

    // Runs `action` now, or after asking what to do with unsaved changes
    // (and, first, whether to end the collab session)
    function guardUnsaved(action: () => void, reason: string = "continuing") {
        guardCollab(() => {
            if (!dirtyRef.current) {
                action();
                return;
            }
            setPendingReason(reason);
            setPending(() => action);
        }, reason);
    }

    // Background autosave timer (resets cleanly after every save)
    useEffect(() => {
        if (
            !settings.autosaveEnabled ||
            session === null ||
            isCollabGuestSession(session)
        ) {
            return;
        }
        const intervalMs = settings.autosaveIntervalSec * 1000;
        const id = window.setInterval(() => {
            void runAutosaveRef.current();
        }, intervalMs);
        return () => window.clearInterval(id);
    }, [
        settings.autosaveEnabled,
        settings.autosaveIntervalSec,
        session?.mapPath,
        savedChart,
    ]);

    // Continuous watcher for external modifications on disk (a collab
    // guest's map is not a file on its disk)
    useEffect(() => {
        if (session === null || isCollabGuestSession(session)) return;
        const id = window.setInterval(() => {
            if (viewRef.current === "editor") {
                void checkExternalNowRef.current();
            }
        }, 4000);
        const onFocus = () => {
            if (viewRef.current === "editor") {
                void checkExternalNowRef.current();
            }
        };
        window.addEventListener("focus", onFocus);
        return () => {
            window.clearInterval(id);
            window.removeEventListener("focus", onFocus);
        };
    }, [session?.mapPath]);

    // Collab host: shares the files a changed chart uses (new background,
    // hitsounds assigned, audio relocated) a moment after the edits settle
    useEffect(() => {
        if (collab.role !== "host") return;
        const id = window.setTimeout(
            () => void shareHostAssetsNow(),
            COLLAB_SHARE_DEBOUNCE_MS,
        );
        return () => window.clearTimeout(id);
    }, [collab.role, chart]);

    // Collab host: tells the guests whether the map is saved (a moment
    // after it settles, so typing does not send one message per edit)
    useEffect(() => {
        if (collab.role !== "host") return;
        const id = window.setTimeout(
            () => collab.setHostSaveState({ dirty, savedAt: savedAtMs }),
            COLLAB_SAVE_STATE_DEBOUNCE_MS,
        );
        return () => window.clearTimeout(id);
    }, [collab.role, dirty, savedAtMs]);

    // Collab guest: the host may point the chart at another song or video
    useEffect(() => {
        syncGuestMedia();
    }, [session?.collabGuest, chart.audioFile, chart.videoFile]);

    // Lets the crash screen save the open chart even after React unmounted.
    // Deliberately not unregistered on unmount: a crash unmounts this hook
    // before the error boundary runs, and the refs still hold the last state.
    useEffect(() => {
        registerRecoverySource(() => {
            const active = sessionRef.current;
            // A collab guest's map belongs to the host
            if (!active || isCollabGuestSession(active)) return null;
            const current = chartRef.current;
            const format = chartFormat(current);
            // A deferred .sm -> .ssc conversion: the disk text is the old
            // format, so let the writer use the chart's own base
            const sameFormat = detectChartFormat(active.mapPath) === format;
            return {
                chart: current,
                format,
                baseText: sameFormat ? active.known.text : undefined,
                backupDir: active.backupDir,
                dirty: dirtyRef.current,
                readOnly: active.readOnly,
            };
        });
    }, []);

    // Closing the window with unsaved changes asks first. Per-map data and the
    // library cache are written asynchronously, so pending changes are flushed before closing
    // (bounded by a timeout so a stuck disk never blocks the close).
    useEffect(() => {
        const win = getCurrentWindow();
        const unlisten = win.onCloseRequested(async (event) => {
            flushSettingsSave();
            // The open question is answered first
            if (isConfirmOpen()) {
                event.preventDefault();
                return;
            }
            // Leaving a collab session (or ending it for the guests) asks
            // first; the unsaved-changes question comes after
            const question = collabLeaveQuestionRef.current("closing Hiro");
            if (question !== null) {
                event.preventDefault();
                const ok = await askLeaveCollabRef.current(question);
                if (!ok) return;
                const close = () => {
                    void Promise.all([
                        flushMapData(),
                        flushLibraryCache(),
                    ]).finally(() => win.destroy());
                };
                if (dirtyRef.current) {
                    setPendingReason("exiting Hiro");
                    setPending(() => close);
                } else {
                    close();
                }
                return;
            }
            if (dirtyRef.current) {
                event.preventDefault();
                setPendingReason("exiting Hiro");
                setPending(() => () => {
                    void Promise.all([
                        flushMapData(),
                        flushLibraryCache(),
                    ]).finally(() => win.destroy());
                });
                return;
            }
            await Promise.all([flushMapData(), flushLibraryCache()]);
        });
        return () => {
            void unlisten.then((stop) => stop());
        };
    }, []);

    // Decodes the chart's song without touching what is playing, so a failure
    // elsewhere in the open keeps the current map intact. Reuses the decoded
    // buffer when the same file is already loaded; otherwise decodes with Rust
    // (optional, aligns .sm/.ssc MP3s with StepMania) or Chromium, which is
    // also the fallback if Rust fails for any reason.
    async function prepareSongAudio(
        audioPath: string,
        isStepMania: boolean,
        cancel: DecodeCancelToken,
    ): Promise<PreparedSongAudio> {
        const useRust = audioDecoderRef.current === "rust";
        const profile: AudioDecodeProfile = isStepMania
            ? "stepmania"
            : "chromium";
        // Captured before any await: the open may unload the player while
        // this song is still being prepared
        const loaded = loadedAudioRef.current;
        let current: AudioBuffer | null = player.audioBuffer;
        const fileInfo = await traceOpenWorkAsync("audio: stat file", () =>
            statAudioFile(audioPath),
        );
        const identity: DecodedAudioIdentity | null = fileInfo
            ? {
                  audioPath,
                  sizeBytes: fileInfo.sizeBytes,
                  modifiedMs: fileInfo.modifiedMs,
                  decoder: useRust ? `rust:${profile}` : "chromium",
                  sampleRate: player.ctx.sampleRate,
              }
            : null;
        // The audio key tells decoders apart; the waveform key is shared by
        // the decoders that put the song on the same timeline
        const key = identity ? decodedAudioKey(identity) : null;
        const waveformKey = identity ? waveformCacheKey(identity) : null;

        if (key !== null && loaded?.key === key && current !== null) {
            return {
                buffer: current,
                key,
                waveformKey,
                alignedByRust: loaded.alignedByRust,
                reused: true,
            };
        }
        recordOpenWork(
            `audio: not reused (${audioReuseMissReason(
                fileInfo,
                key,
                loaded?.key ?? null,
                current !== null,
            )})`,
            performance.now(),
        );
        // Not reused: this function must not keep the previous song alive
        // while the new one decodes (the open releases it from the player)
        current = null;

        // Looked up while the song decodes, so a cached waveform is ready
        // together with the audio
        const diskWaveform: Promise<WaveformData | null> =
            waveformKey === null
                ? Promise.resolve(null)
                : traceOpenWorkAsync("waveform: disk cache lookup", () =>
                      loadWaveformFromDisk(waveformKey),
                  );
        const attachCachedWaveform = async (buffer: AudioBuffer) => {
            const data = await diskWaveform;
            if (
                data &&
                isWaveformCompatible(data, buffer.length, buffer.sampleRate)
            ) {
                setCachedWaveform(buffer, data);
            }
        };

        if (useRust) {
            try {
                const start = performance.now();
                const streamed = await decodeAudioPcmStream(
                    audioPath,
                    player.ctx.sampleRate,
                    profile,
                    cancel,
                );
                recordOpenWork(
                    `audio: rust streamed decode (${((streamed.frames * 4) / 1048576).toFixed(0)} MB i16 @ ${streamed.sampleRate} Hz, ${streamed.left.length} chunks)`,
                    start,
                );
                const buffer = await traceOpenWorkAsync(
                    "audio: build buffer from chunks",
                    () =>
                        player.bufferFromChunks(
                            streamed.left,
                            streamed.right,
                            streamed.frames,
                            streamed.sampleRate,
                            () => cancel.cancelled,
                        ),
                );
                if (buffer === null) throw new DecodeCancelledError();
                await attachCachedWaveform(buffer);
                if (isDecoderParityEnabled()) {
                    void logDecoderParity(buffer, player, audioPath, profile);
                }
                return {
                    buffer,
                    key,
                    waveformKey,
                    alignedByRust: isStepMania,
                    reused: false,
                };
            } catch (e) {
                // A cancelled decode must not fall back to decoding again
                if (e instanceof DecodeCancelledError) throw e;
                // Otherwise fall back to Chromium below
            }
        }

        const readStart = performance.now();
        const bytes = await readAudioBytes(audioPath);
        recordOpenWork(
            `audio: read file (${(bytes.byteLength / 1048576).toFixed(1)} MB)`,
            readStart,
        );
        try {
            // Decodes the whole song
            const buffer = await traceOpenWorkAsync(
                `audio: chromium decode @ ${player.ctx.sampleRate} Hz`,
                () => player.decode(bytes),
            );
            await attachCachedWaveform(buffer);
            return {
                buffer,
                key,
                waveformKey,
                alignedByRust: false,
                reused: false,
            };
        } catch {
            throw new Error(
                "The audio could not be decoded. The format may not be supported.",
            );
        }
    }

    // Installs a song that finished decoding after its editor was shown.
    // On failure the map is closed with the same error as before.
    async function finishPendingAudio(
        token: number,
        entryKey: string,
        outcome: PromiseSettledResult<PreparedSongAudio>,
    ) {
        if (token !== shownMapTokenRef.current) return;
        if (outcome.status === "rejected") {
            setAudioLoading(false);
            const reason = outcome.reason;
            const text =
                reason instanceof Error ? reason.message : String(reason);
            if (dirtyRef.current) {
                // The editor was usable while the song decoded: offer to keep
                // those edits before the map closes
                const answer = await confirmDialogAnswer(
                    `${text}\n\nThe map will be closed. Save your changes first?\n\nPress Esc to keep it open without audio.`,
                    {
                        title: "Audio could not be loaded",
                        okLabel: "Save",
                        cancelLabel: "Discard",
                    },
                );
                if (token !== shownMapTokenRef.current) return;
                // Esc must not throw the edits away
                if (answer === "dismiss") return;
                // A failed save keeps the map open (without audio) so the
                // edits are not lost; the save error was already shown
                if (answer === "ok" && !(await save())) return;
                if (token !== shownMapTokenRef.current) return;
                closeActiveMap(true);
                return;
            }
            closeActiveMap(true);
            await alertDialog(text, { title: "Audio could not be loaded" });
            return;
        }
        const song = outcome.value;
        const installStart = performance.now();
        await player.loadBuffer(song.buffer, song.waveformKey);
        if (token !== shownMapTokenRef.current) return;
        recordOpenWork("audio: install into player (editor shown)", installStart);
        loadedAudioRef.current =
            song.key === null
                ? null
                : { key: song.key, alignedByRust: song.alignedByRust };
        setSession((s) =>
            s && s.entryKey === entryKey && s.audioAlignedByRust !== song.alignedByRust
                ? { ...s, audioAlignedByRust: song.alignedByRust }
                : s,
        );
        setAudioLoading(false);
        editor.onAudioReady();
        if (!sessionRef.current?.readOnly && !collab.isGuest()) {
            warnNotesPastSongEnd(chartRef.current);
        }
    }

    async function openMapByPath(
        library: LibrarySource,
        mapPath: string,
        options?: ChartParseOptions & { entryKey?: string },
    ): Promise<Chart | null> {
        const requestedKey =
            options?.entryKey ??
            mapEntryKey({ mapPath, chartIndex: options?.chartIndex });
        if (session && session.entryKey === requestedKey) {
            setView("editor");
            return chart;
        }

        const relative = relativePathInside(library.rootPath, mapPath);
        if (relative === null) {
            await notifyError(
                "That file is outside your library folder.",
                "Could not open the map",
            );
            return null;
        }

        setOpeningPath(mapPath);
        beginOpenTrace(`${relative} (${audioDecoderRef.current} decoder)`);
        // Stops this map's Rust decode if the open fails or is superseded
        const audioCancel = new DecodeCancelToken();
        try {
            // A save in progress may be writing this same file (another
            // difficulty of a .sm / .ssc): read it once it is done
            while (savingRef.current) await savingDoneRef.current;
            const lazerMedia =
                library.kind === "osu-lazer"
                    ? await resolveLazerMapMedia(mapPath)
                    : null;
            if (lazerMedia) markOpenStep("resolve lazer media (realm)");
            const opened = await openMap(tauriFs, mapPath, {
                ...options,
                ...(lazerMedia
                    ? {
                          forceReadOnly: true,
                          mediaOverride: {
                              audioPath: lazerMedia.audioPath ?? undefined,
                              backgroundPath:
                                  lazerMedia.backgroundPath ?? undefined,
                              videoPath: lazerMedia.videoPath ?? undefined,
                          },
                      }
                    : {}),
            });
            markOpenStep("read + parse chart, resolve media files");
            const resolvedIdx = resolvedChartIndex(opened.chart);
            const effectiveEntryKey =
                options?.entryKey ??
                mapEntryKey({ mapPath, chartIndex: resolvedIdx });
            const isStepMania =
                opened.format === "sm" || opened.format === "ssc";

            // Backup, audio, background and MP3 priming do not depend on each
            // other, so they run in parallel instead of one after another.
            const backupTask = traceOpenWorkAsync(
                "backup dir + [original] copy",
                async () => {
                    const dir = await backupDirFor(library.id, relative);
                    if (!opened.readOnly) {
                        await ensureOriginal(tauriFs, mapPath, dir, opened.chart);
                    }
                    return dir;
                },
            );
            const audioTask = prepareSongAudio(
                opened.audioPath,
                isStepMania,
                audioCancel,
            );
            // A missing or unreadable image just falls back to black
            const backgroundTask: Promise<LoadedImage | null> =
                opened.backgroundPath
                    ? traceOpenWorkAsync("load background image", () =>
                          loadBackgroundImage(opened.backgroundPath!),
                      ).catch(() => null)
                    : Promise.resolve(null);
            const primingTask: Promise<number> =
                isStepMania &&
                opened.audioPath.toLowerCase().endsWith(".mp3")
                    ? traceOpenWorkAsync("MP3 priming detection", () =>
                          detectAudioPrimingMs(opened.audioPath),
                      )
                    : Promise.resolve(0);

            // The editor does not wait for the song: it is shown as soon as
            // the fast tasks finish, and the audio is installed when ready
            let audioOutcome: PromiseSettledResult<PreparedSongAudio> | null =
                null;
            const audioSettled = audioTask.then(
                (value): PromiseSettledResult<PreparedSongAudio> =>
                    (audioOutcome = { status: "fulfilled", value }),
                (reason: unknown): PromiseSettledResult<PreparedSongAudio> =>
                    (audioOutcome = { status: "rejected", reason }),
            );

            const [backupResult, bgResult, primingResult] =
                await Promise.allSettled([
                    backupTask,
                    backgroundTask,
                    primingTask,
                ]);
            const loadedBg =
                bgResult.status === "fulfilled" ? bgResult.value : null;
            if (backupResult.status === "rejected") {
                loadedBg?.dispose();
                audioCancel.cancel();
                throw backupResult.reason;
            }
            const backupDir = backupResult.value;
            markOpenStep("parallel: backup + background + priming");

            // A song that is already decoded (e.g. reused) still installs
            // before the editor appears, exactly as before
            const readyAudio = audioOutcome as PromiseSettledResult<PreparedSongAudio> | null;
            if (readyAudio?.status === "rejected") {
                loadedBg?.dispose();
                throw readyAudio.reason;
            }
            const readySong =
                readyAudio?.status === "fulfilled" ? readyAudio.value : null;
            if (readySong) {
                await player.loadBuffer(readySong.buffer, readySong.waveformKey);
                loadedAudioRef.current =
                    readySong.key === null
                        ? null
                        : {
                              key: readySong.key,
                              alignedByRust: readySong.alignedByRust,
                          };
                markOpenStep(
                    readySong.reused
                        ? "audio: reuse decoded song (same file)"
                        : "audio: install into player",
                );
            } else {
                // Silence and release the previous song while this one decodes
                player.unload();
            }
            const audioAlignedByRust = readySong?.alignedByRust ?? false;
            const shownToken = ++shownMapTokenRef.current;
            // The previously shown map no longer needs its song
            pendingAudioCancelRef.current?.cancel();
            pendingAudioCancelRef.current =
                readySong === null ? audioCancel : null;
            setAudioLoading(readySong === null);

            // Everything worked: now replace what was open and switch to editor
            editor.resetForOpen({
                loadedBg,
                backgroundPath: opened.backgroundPath,
                videoPath: opened.videoPath,
                entryKey: effectiveEntryKey,
            });
            setExternalChange(null);
            dismissedExternalRef.current = null;
            setVersionHistoryOpen(false);
            const primingMs =
                primingResult.status === "fulfilled" ? primingResult.value : 0;
            const autoAudioOffsetMs = primingMs > 0 ? -primingMs : 0;
            setSession({
                libraryId: library.id,
                libraryName: library.name,
                libraryKind: library.kind,
                mapPath,
                backupDir,
                known: opened.known,
                format: opened.format,
                readOnly: opened.readOnly,
                nonUtf8: opened.nonUtf8,
                chartIndex: resolvedIdx,
                entryKey: effectiveEntryKey,
                autoAudioOffsetMs,
                audioAlignedByRust,
            });
            const savedSections = lookupSavedSections(
                sectionStoreRef.current,
                mapPath,
                resolvedIdx,
            );
            const initialChart: Chart =
                savedSections && savedSections.length > 0
                    ? { ...opened.chart, sections: savedSections }
                    : opened.chart;
            endCollabForReset("another map was opened");
            setHistory(createEditorHistory(initialChart));
            editor.onMapOpened(mapPath, initialChart, lazerMedia?.fileMap);
            setSavedChart(initialChart);
            libraryAccess.recordRecent({
                mapPath,
                libraryId: library.id,
                libraryName: library.name,
                libraryKind: library.kind,
                title: opened.chart.metadata.title,
                artist: opened.chart.metadata.artist,
                mapper: opened.chart.metadata.mapper,
                diffName: opened.chart.metadata.diffName,
                keyCount: opened.chart.keyCount,
                openedAt: Date.now(),
                chartIndex: resolvedIdx,
            });
            setView("editor");
            markOpenStep("session state updates");
            finishOpenTrace();
            if (readySong === null) {
                void audioSettled.then((outcome) =>
                    finishPendingAudio(shownToken, effectiveEntryKey, outcome),
                );
            }
            if (opened.readOnly) {
                showStageToast(
                    opened.nonUtf8 && library.kind !== "osu-lazer"
                        ? "Read-only — file is not UTF-8 (older encoding). Press Ctrl+S to convert"
                        : library.kind === "osu-lazer"
                          ? "Read-only (osu!lazer) — press Ctrl+S to copy to Workspace"
                          : "Read-only (.ssc) — saving disabled to preserve gimmicks",
                    "warn",
                );
            } else if (readySong !== null) {
                warnNotesPastSongEnd(initialChart);
            }
            return opened.chart;
        } catch (e) {
            abortOpenTrace();
            audioCancel.cancel();
            if (e instanceof MissingAudioError) {
                if (detectChartFormat(mapPath) !== "osu") {
                    await notifyError(e, "Could not open the map");
                    return null;
                }
                const [folderCandidates, siblings] = await Promise.all([
                    listFolderAudioCandidates(tauriFs, mapPath).catch(() => []),
                    listSiblingsWithSameMissingAudio(
                        tauriFs,
                        mapPath,
                        e.fileName,
                    ).catch(() => []),
                ]);
                setRelocateAudioError(null);
                setMissingAudioDrop(null);
                setMissingAudio({
                    library,
                    mapPath,
                    title: e.title,
                    diffName: e.diffName,
                    missingFileName: e.fileName,
                    folderCandidates,
                    siblings,
                });
                return null;
            }
            await notifyError(e, "Could not open the map");
            return null;
        } finally {
            setOpeningPath(null);
        }
    }

    async function handleRelocateMissingAudio(
        choice: RelocateAudioChoice,
        updateSiblings: boolean,
    ) {
        const pendingMissing = missingAudioRef.current;
        if (!pendingMissing) return;

        setRelocatingAudio(true);
        setRelocateAudioError(null);

        try {
            let finalAudioFileName: string;
            if (choice.kind === "existing") {
                finalAudioFileName = choice.fileName;
            } else {
                const copied = await copyAudioIntoMapDir(
                    pendingMissing.mapPath,
                    choice.sourcePath,
                );
                finalAudioFileName = copied.fileName;
            }

            const mapPaths = [
                pendingMissing.mapPath,
                ...(updateSiblings
                    ? pendingMissing.siblings.map((s) => s.mapPath)
                    : []),
            ];

            const targets = [];
            for (const p of mapPaths) {
                const rel = relativePathInside(
                    pendingMissing.library.rootPath,
                    p,
                );
                if (rel === null) continue;
                const backupDir = await backupDirFor(
                    pendingMissing.library.id,
                    rel,
                );
                targets.push({ mapPath: p, backupDir });
            }

            const summary = await applyRelocatedAudio(
                tauriFs,
                targets,
                finalAudioFileName,
                new Date(),
            );
            if (summary.errors.length > 0) {
                setRelocateAudioError(summary.errors.join(" | "));
                return;
            }

            const { library, mapPath } = pendingMissing;
            setMissingAudio(null);
            setMissingAudioDrop(null);
            await openMapByPath(library, mapPath);
        } catch (e) {
            setRelocateAudioError(e instanceof Error ? e.message : String(e));
        } finally {
            setRelocatingAudio(false);
        }
    }

    async function loadEncodingPreviews() {
        const active = sessionRef.current;
        if (!active || !tauriFs.readBytes) return [];
        const bytes = await tauriFs.readBytes(active.mapPath);
        return LEGACY_ENCODINGS.map((enc) => ({
            encoding: enc.id,
            label: enc.label,
            preview: previewLegacyMetadata(bytes, active.mapPath, enc.id),
        }));
    }

    // Rewrites the open non-UTF-8 file as UTF-8 and reloads it editable
    async function handleConvertEncoding(encoding: LegacyEncoding) {
        const active = sessionRef.current;
        if (!active || !active.nonUtf8 || savingRef.current) return;
        setConvertingEncoding(true);
        setConvertEncodingError(null);
        const endSaving = beginSaving();
        try {
            const text = await convertMapToUtf8(
                tauriFs,
                active.mapPath,
                active.backupDir,
                savedChartRef.current,
                encoding,
                new Date(),
            );
            const parsed = parseChartText(active.format, text, {
                chartIndex: active.chartIndex,
                keyCount: chartRef.current.keyCount,
                diffName: chartRef.current.metadata.diffName,
            });
            const currentSections = chartRef.current.sections;
            const reloaded: Chart =
                currentSections && currentSections.length > 0
                    ? { ...parsed, sections: currentSections }
                    : parsed;
            const nextSession: Session = {
                ...active,
                nonUtf8: false,
                readOnly: false,
                known: { text },
            };
            sessionRef.current = nextSession;
            setSession((s) =>
                s && s.mapPath === active.mapPath ? nextSession : s,
            );
            dismissedExternalRef.current = null;
            setExternalChange(null);
            endCollabForReset("the map was converted to UTF-8");
            setHistory(createEditorHistory(reloaded));
            setSavedChart(reloaded);

            // Library rows still show the mis-decoded title and artist
            const lib = libraryAccess
                .getLibraries()
                .find((l) => l.id === active.libraryId);
            if (lib) {
                const indexed = await indexedLibrary(lib);
                const entries: LibraryMapEntry[] =
                    active.format === "sm" || active.format === "ssc"
                        ? parseSmCharts(text).map((item) =>
                              siblingEntry(
                                  indexed,
                                  active.mapPath,
                                  item.chart,
                                  item.chartIndex,
                              ),
                          )
                        : [siblingEntry(indexed, active.mapPath, parsed)];
                libraryAccess.upsertLibraryEntries(entries, {
                    immediate: true,
                });
            }

            setConvertEncodingOpen(false);
            showStageToast(
                "Converted to UTF-8 — original kept in backups",
                "ok",
            );
        } catch (e) {
            setConvertEncodingError(e instanceof Error ? e.message : String(e));
        } finally {
            endSaving();
            setConvertingEncoding(false);
        }
    }

    // Closes the dialog and runs the action that was waiting
    function continuePending() {
        const action = pending;
        setPending(null);
        if (action !== null) action();
    }

    function undoHistory() {
        if (collab.isActive()) {
            if (!blockReadOnlyEdit()) collab.undo();
            return;
        }
        setHistory((h) => undo(h));
    }

    function redoHistory() {
        if (collab.isActive()) {
            if (!blockReadOnlyEdit()) collab.redo();
            return;
        }
        setHistory((h) => redo(h));
    }

    // Steps for the History panel: oldest first, `current` = the present
    function historyView(): HistoryPanelView {
        const stack = collab.isActive() ? collab.undoStack() : null;
        if (stack !== null) {
            // Session start, the Undo entries oldest first, then the Redo
            // entries next-to-redo first
            const entries = [
                null,
                ...stack.undo,
                ...[...stack.redo].reverse(),
            ];
            return {
                count: entries.length,
                current: stack.undo.length,
                entry: (i) => {
                    const e = entries[i];
                    if (!e) return { label: "Session start" };
                    return {
                        label: e.label ?? "Edit",
                        skipped: e.skipped.size > 0,
                    };
                },
            };
        }
        const steps = historySteps(history);
        return {
            count: steps.length,
            current: history.past.length,
            entry: (i) => ({
                label:
                    stepLabelAt(steps, i, (older, newer) =>
                        describeChartChange(older.chart, newer.chart),
                    ) ?? (i === 0 ? "Opened map" : "Edit"),
            }),
        };
    }

    // Undoes / redoes until step `index` of historyView() is the present
    function jumpToHistory(index: number) {
        if (collab.isActive()) {
            const stack = collab.undoStack();
            if (stack === null || blockReadOnlyEdit()) return;
            const cur = stack.undo.length;
            const steps = Math.abs(index - cur);
            for (let i = 0; i < steps; i++) {
                if (index < cur) collab.undo();
                else collab.redo();
            }
            return;
        }
        setHistory((h) => jumpHistory(h, index));
    }

    function commitChartWithSelection(
        rawChart: Chart,
        nextSelectedIds: ReadonlySet<number>,
    ) {
        if (blockReadOnlyEdit()) return;
        const nextChart = keepNotesInSong(
            chartRef.current,
            wholeMsForOsu(rawChart),
            player.durationMs,
        );
        const left = rawChart.notes.length - nextChart.notes.length;
        if (left > 0) {
            showStageToast(
                `${left} ${left === 1 ? "note" : "notes"} after the end of the song ${left === 1 ? "was" : "were"} left out`,
                "warn",
            );
        }
        if (nextChart === chartRef.current) return;
        commitEdit(() => nextChart, {
            selectedIds: pruneSelectedIds(nextChart, nextSelectedIds),
            pruneSelection: false,
            skipUnchanged: false,
            base: chartRef.current,
        });
    }

    function commitPluginChart(
        rawChart: Chart,
        nextSelectedIds?: readonly number[],
        label?: string,
    ) {
        if (blockReadOnlyEdit()) return;
        const nextChart = wholeMsForOsu(rawChart);
        commitEdit(() => nextChart, {
            ...(nextSelectedIds
                ? { selectedIds: new Set(nextSelectedIds) }
                : {}),
            ...(label !== undefined ? { label } : {}),
            pruneSelection: true,
            skipUnchanged: false,
            breakMerge: true,
            base: chartRef.current,
        });
    }

    const unsavedModalProps: UseChartSessionResult["unsavedModalProps"] =
        pending !== null
            ? {
                  mapName: `${chart.metadata.artist} - ${chart.metadata.title} [${chart.metadata.diffName}]`,
                  reason: pendingReason,
                  onCancel: () => setPending(null),
                  onDiscard: () => {
                      discardedChartRef.current = chartRef.current;
                      continuePending();
                  },
                  onSave: async () => {
                      if (await save()) continuePending();
                  },
              }
            : null;

    const versionHistoryModalProps: UseChartSessionResult["versionHistoryModalProps"] =
        versionHistoryOpen && session !== null
            ? {
                  mapTitle: chart.metadata.title,
                  diffName: chart.metadata.diffName,
                  currentNoteCount: chart.notes.length,
                  currentLnCount: chart.notes.filter((n) => isHoldNote(n))
                      .length,
                  dirty,
                  onLoadVersions: loadVersionHistory,
                  onRestore: restoreBackupVersion,
                  onClose: () => setVersionHistoryOpen(false),
              }
            : null;

    const missingAudioModalProps: UseChartSessionResult["missingAudioModalProps"] =
        missingAudio !== null
            ? {
                  mapTitle: missingAudio.title,
                  diffName: missingAudio.diffName,
                  missingFileName: missingAudio.missingFileName,
                  folderCandidates: missingAudio.folderCandidates,
                  siblings: missingAudio.siblings,
                  droppedAudio: missingAudioDrop,
                  busy: relocatingAudio,
                  error: relocateAudioError,
                  onCancel: () => {
                      setMissingAudio(null);
                      setMissingAudioDrop(null);
                      setRelocateAudioError(null);
                  },
                  onConfirm: (choice, updateSiblings) =>
                      void handleRelocateMissingAudio(choice, updateSiblings),
              }
            : null;

    const firstOffer = collabOffers[0];
    const collabOfferModalProps: UseChartSessionResult["collabOfferModalProps"] =
        firstOffer !== undefined && collab.role === "host"
            ? {
                  offer: firstOffer,
                  queued: collabOffers.length - 1,
                  onAccept: () => void acceptCollabOffer(firstOffer),
                  onReject: () => rejectCollabOffer(firstOffer),
              }
            : null;

    const convertEncodingModalProps: UseChartSessionResult["convertEncodingModalProps"] =
        convertEncodingOpen && session !== null && session.nonUtf8
            ? {
                  fileName: folderBaseName(session.mapPath),
                  hasUnsavedEdits: chart !== savedChart,
                  busy: convertingEncoding,
                  error: convertEncodingError,
                  onLoadPreviews: loadEncodingPreviews,
                  onCancel: () => setConvertEncodingOpen(false),
                  onConvert: (encoding) => void handleConvertEncoding(encoding),
              }
            : null;

    const canSaveCollabCopy =
        hasLastGuestCopy ||
        (collab.role === "guest" && isCollabGuestSession(session));
    const collabUi: CollabSessionUi = {
        role: collab.role,
        self: collab.self,
        members: collab.members,
        connecting: collabConnecting,
        waitingForHost: collab.waitingForHost,
        waitingForOldConnection: collab.waitingForOldConnection,
        reconnecting: collab.reconnecting,
        invite: collab.role === "host" ? collabInvite : null,
        joinRequests: collab.joinRequests,
        roomLocked: collabRoomLocked,
        blocked: collabBlocked,
        hostSave: collab.role === "guest" ? collab.hostSave : null,
        chat: collab.chat,
        pings: collab.pings,
        canHost:
            collab.role === null &&
            !collabConnecting &&
            session !== null &&
            !session.readOnly &&
            !isCollabGuestSession(session),
        canSaveCopy: canSaveCollabCopy,
        joinDialogOpen: collabJoinDialogOpen,
        joinError: collabJoinError,
        openJoinDialog: openCollabJoinDialog,
        closeJoinDialog: closeCollabJoinDialog,
        namePrompt: collabNamePrompt,
        answerNamePrompt: answerCollabNamePrompt,
        ended: collabEnded,
        dismissEnded: () => setCollabEnded(null),
        saveEndedCopy: saveCollabGuestCopy,
        join: (invite, name) => requestJoinCollabSession(invite, name),
        cancelJoin: cancelCollabJoin,
        leave: () => void endOrLeaveCollab(),
        copyInvite: copyCollabInvite,
        newInvite: () => void renewCollabInvite(),
        setRoomLocked: setCollabRoomLocked,
        setRole: collab.setRole,
        kick: kickCollabMember,
        unblock: unblockCollabMember,
        answerJoin: answerCollabJoinRequest,
        addToWhitelist: addToCollabWhitelist,
        sendChat: collab.sendChat,
        sendPing: collab.sendPing,
        downloadFiles: downloadCollabMapFiles,
        downloadVideo: downloadCollabVideo,
        saveCopy: () => void saveCollabGuestCopy(),
    };

    return {
        session,
        history,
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
        canUndo: collab.active ? collab.canUndo : history.past.length > 0,
        canRedo: collab.active ? collab.canRedo : history.future.length > 0,
        collabRole: collab.role,
        collabMembers: collab.members,
        collabSelf: collab.self,
        collabHostSave: collab.role === "guest" ? collab.hostSave : null,
        collabPresence: collab.presence,
        reportCollabPointer: collab.setPointer,
        reportCollabAfk: collab.setAfk,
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
        copySectionsToCopies,
        applyActiveSmTextUpdate,
        withSaveLock,
        externalChange,
        reloadMapFromDisk,
        dismissExternalNotice,
        openVersionHistory: () => {
            if (isCollabGuestSession(sessionRef.current)) {
                showStageToast(
                    "Version history belongs to the host's map",
                    "warn",
                );
                return;
            }
            setVersionHistoryOpen(true);
        },
        missingAudioOpen: missingAudio !== null,
        receiveMissingAudioDrop: setMissingAudioDrop,
        isUnsavedPromptOpen: () => pendingRef.current !== null,
        isVersionHistoryOpen: () => versionHistoryOpenRef.current,
        isMissingAudioOpen: () => missingAudioRef.current !== null,
        unsavedModalProps,
        versionHistoryModalProps,
        missingAudioModalProps,
        convertEncodingModalProps,
    };
}
