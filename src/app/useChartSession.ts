import {
    useEffect,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type SetStateAction,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, message } from "@tauri-apps/plugin-dialog";
import {
    detectChartFormat,
    parseChartText,
    resolvedChartIndex,
    type ChartParseOptions,
} from "../core/formats/chartFormat";
import { parseSmCharts, replaceSmExtensionWithSsc } from "../core/formats/sm";
import {
    breakMerge,
    commitChart,
    commitSelection,
    createEditorHistory,
    redo,
    undo,
    type EditorSnapshot,
    type History,
} from "../core/history";
import {
    chartToLibraryEntry,
    folderBaseName,
    mapEntryKey,
    type LibraryMapEntry,
    type LibrarySource,
    type RecentMapEntry,
} from "../core/library";
import { estimateDecodeLagMs } from "../core/decodeParity";
import { chartFormat, isHoldNote, type Chart } from "../core/model";
import {
    dirName,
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
import { ensureOriginal, saveMap } from "../core/saveMap";
import { normalizeMapSectionKey, type ChartSection } from "../core/sections";
import type { Settings } from "../core/settings";
import {
    checkExternalDiskChange,
    listBackupVersions,
    loadBackupVersion,
    type BackupVersionEntry,
} from "../core/versionHistory";
import { decodedAudioKey } from "../core/audioCache";
import {
    loadBackgroundImage,
    readAudioBytes,
    readSongBytes,
    statAudioFile,
    type LoadedImage,
} from "../platform/media";
import type { Player } from "../platform/player";
import {
    backupDirFor,
    copyAudioIntoMapDir,
    decodeAudioPcm,
    detectAudioPrimingMs,
    resolveLazerMapMedia,
    tauriFs,
    type AudioDecodeProfile,
} from "../platform/tauriFs";
import {
    abortOpenTrace,
    beginOpenTrace,
    finishOpenTrace,
    markOpenStep,
    recordOpenWork,
    traceOpenWork,
    traceOpenWorkAsync,
} from "../platform/openTrace";
import type {
    MissingAudioModal,
    RelocateAudioChoice,
} from "../ui/MissingAudioModal";
import type { UnsavedChangesModal } from "../ui/UnsavedChangesModal";
import type { VersionHistoryModal } from "../ui/VersionHistoryModal";
import {
    EMPTY_CHART,
    EMPTY_SECTIONS,
    formatClockHHMM,
    loadSavedSectionStore,
    mapSectionStoreKey,
    patchSmRawText,
    pruneSelectedIds,
    sameSections,
    saveSectionStoreToStorage,
    type AppView,
    type Session,
} from "./storage";
import type { OpenMapByPath } from "./useWorkspaceFlows";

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
    };
    editor: ChartSessionEditorBridge;
    isAutosaveBlocked: () => boolean;
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
    onRequestLazerCopy: (library: LibrarySource, info: LazerActionInfo) => void;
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

    edit: (
        change: (c: Chart) => Chart,
        mergeKey?: string,
        nextSelectedIds?: ReadonlySet<number>,
    ) => void;
    changeSelection: (nextIds: ReadonlySet<number>) => void;
    undoHistory: () => void;
    redoHistory: () => void;
    commitChartWithSelection: (
        nextChart: Chart,
        selectedIds: ReadonlySet<number>,
    ) => void;
    commitPluginChart: (
        nextChart: Chart,
        nextSelectedIds?: readonly number[],
    ) => void;
    updateCurrentSections: (
        updater: (prev: readonly ChartSection[]) => ChartSection[],
        mergeKey?: string,
    ) => void;

    guardUnsaved: (action: () => void) => void;
    save: () => Promise<boolean>;
    saveAndExitMap: (returnToHub?: boolean) => Promise<void>;
    requestCloseMap: (returnToHub?: boolean) => void;
    closeActiveMap: (returnToHub?: boolean) => void;
    openMapByPath: OpenMapByPath;
    reloadCleanActiveMap: (active: Session) => Promise<void>;
    applyActiveSmTextUpdate: (mapPath: string, updatedText: string) => void;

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
    } = options;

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

    const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
    const versionHistoryOpenRef = useRef(versionHistoryOpen);
    versionHistoryOpenRef.current = versionHistoryOpen;

    const [externalChange, setExternalChange] = useState<
        "modified" | "missing" | null
    >(null);
    const externalChangeRef = useRef(externalChange);
    externalChangeRef.current = externalChange;
    const dismissedExternalTextRef = useRef<string | null>(null);
    const savingRef = useRef(false);

    const [history, setHistory] = useState(() =>
        createEditorHistory(EMPTY_CHART),
    );
    const [session, setSession] = useState<Session | null>(null);
    // The chart as it is on disk. Charts are immutable, so comparing
    // references tells us if anything changed (undo back to it = no changes).
    const [savedChart, setSavedChart] = useState<Chart>(EMPTY_CHART);
    // Action waiting for the user to decide what to do with unsaved changes
    const [pending, setPending] = useState<(() => void) | null>(null);

    const chart = history.present.chart;
    const selectedIds = history.present.selectedIds;
    const dirty = session !== null && !session.readOnly && chart !== savedChart;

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

    async function reloadCleanActiveMap(active: Session) {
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
        setSession((s) =>
            s && s.mapPath === active.mapPath ? { ...s, known: { text } } : s,
        );
        setHistory(createEditorHistory(reloaded));
        setSavedChart(reloaded);
    }

    // Keeps the open session, undo stack, and savedChart aligned with an .sm /
    // .ssc file that was rewritten on disk (e.g. a new difficulty was appended).
    function applyActiveSmTextUpdate(mapPath: string, updatedText: string) {
        const wasClean = chartRef.current === savedChartRef.current;
        const patchedPresent = patchSmRawText(chartRef.current, updatedText);
        const patchedSaved = wasClean
            ? patchedPresent
            : patchSmRawText(savedChartRef.current, updatedText);

        dismissedExternalTextRef.current = null;
        setExternalChange(null);
        setSession((s) =>
            s && s.mapPath === mapPath
                ? { ...s, known: { text: updatedText } }
                : s,
        );
        setSavedChart(patchedSaved);
        setHistory((h) => ({
            ...h,
            past: h.past.map((snap) => ({
                ...snap,
                chart: patchSmRawText(snap.chart, updatedText),
            })),
            present: {
                ...h.present,
                chart:
                    h.present.chart === chartRef.current
                        ? patchedPresent
                        : patchSmRawText(h.present.chart, updatedText),
            },
            future: h.future.map((snap) => ({
                ...snap,
                chart: patchSmRawText(snap.chart, updatedText),
            })),
        }));
    }

    function edit(
        change: (c: Chart) => Chart,
        mergeKey?: string,
        nextSelectedIds?: ReadonlySet<number>,
    ) {
        setHistory((h) => {
            const nextChart = change(h.present.chart);
            if (nextChart === h.present.chart) return h;
            const resolvedIds =
                nextSelectedIds !== undefined
                    ? pruneSelectedIds(nextChart, nextSelectedIds)
                    : pruneSelectedIds(nextChart, h.present.selectedIds);
            return commitChart(h, nextChart, {
                ...(mergeKey !== undefined ? { mergeKey } : {}),
                selectedIds: resolvedIds,
            });
        });
    }

    function changeSelection(nextIds: ReadonlySet<number>) {
        setHistory((h) =>
            commitSelection(h, pruneSelectedIds(h.present.chart, nextIds)),
        );
    }

    // Returns true if the map is safely on disk
    async function save(): Promise<boolean> {
        if (session === null) {
            await message("Open a map from your library first.", {
                title: "Hiro",
                kind: "info",
            });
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
            await message(
                "This .ssc chart is open in read-only mode to preserve unsupported gimmicks (#WARPS, #SCROLLS, split timing).",
                { title: "Hiro — Read-only", kind: "info" },
            );
            return false;
        }
        if (savingRef.current) return false;
        savingRef.current = true;
        const toSave = history.present.chart;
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
                const existsOnDisk = await tauriFs.exists(targetPath);
                if (existsOnDisk) {
                    const overwrite = await ask(
                        `"${folderBaseName(targetPath)}" already exists in this folder. Overwrite it with the converted .ssc chart? (A backup of the previous .ssc will be kept.)`,
                        { title: "Hiro — Convert to .ssc", kind: "warning" },
                    );
                    if (!overwrite) return false;
                }

                const targetBackupDir = await backupDirFor(
                    session.libraryId,
                    targetRel,
                );
                if (existsOnDisk) {
                    await ensureOriginal(
                        tauriFs,
                        targetPath,
                        targetBackupDir,
                        toSave,
                    );
                }

                const result = await saveMap(
                    tauriFs,
                    targetPath,
                    targetBackupDir,
                    toSave,
                    new Date(),
                    { text: undefined },
                    true,
                    true,
                );
                if (
                    result.status !== "saved" &&
                    result.status !== "unchanged"
                ) {
                    return false;
                }
                if (!existsOnDisk) {
                    await ensureOriginal(
                        tauriFs,
                        targetPath,
                        targetBackupDir,
                        toSave,
                    );
                }

                const committedChart: Chart =
                    toSave.original?.format === "ssc"
                        ? {
                              ...toSave,
                              original: {
                                  ...toSave.original,
                                  rawText: result.known.text,
                              },
                          }
                        : toSave;
                const nextEntryKey = mapEntryKey({
                    mapPath: targetPath,
                    chartIndex: session.chartIndex,
                });
                if (session.entryKey !== nextEntryKey) {
                    editor.onEntryKeyChanged(session.entryKey, nextEntryKey);
                }

                setSession((s) =>
                    s && s.mapPath === mapPath
                        ? {
                              ...s,
                              format: "ssc",
                              mapPath: targetPath,
                              backupDir: targetBackupDir,
                              known: result.known,
                              entryKey: nextEntryKey,
                          }
                        : s,
                );
                persistSectionsForMap(
                    mapSectionStoreKey(targetPath, session.chartIndex),
                    committedChart.sections,
                );
                dismissedExternalTextRef.current = null;
                setExternalChange(null);
                setSavedChart(committedChart);
                setHistory((h) =>
                    createEditorHistory(
                        committedChart,
                        pruneSelectedIds(committedChart, h.present.selectedIds),
                    ),
                );

                if (result.known.text) {
                    const parsedAll = parseSmCharts(result.known.text);
                    const setFolder = folderBaseName(dirName(targetPath));
                    libraryAccess.upsertLibraryEntries(
                        parsedAll.map((item): LibraryMapEntry => ({
                            ...chartToLibraryEntry(
                                targetLib,
                                targetPath,
                                setFolder,
                                item.chart,
                            ),
                            chartIndex: item.chartIndex,
                        })),
                        { immediate: true },
                    );
                }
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
                    chartIndex: session.chartIndex,
                });
                showStageToast(
                    `Saved as ${folderBaseName(targetPath)} (original .sm kept)`,
                    "ok",
                );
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
                const overwrite = await ask(
                    "This map was changed outside Hiro since you opened it. " +
                        "Overwrite it? The other version will be kept in your backups.",
                    { title: "Hiro", kind: "warning" },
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
            if (result.status === "saved" || result.status === "unchanged") {
                const nextKnown = result.known;
                setSession((s) =>
                    s && s.mapPath === mapPath ? { ...s, known: nextKnown } : s,
                );
                dismissedExternalTextRef.current = null;
                setExternalChange(null);
            }
            persistSectionsForMap(
                mapSectionStoreKey(mapPath, session.chartIndex),
                chartRef.current.sections,
            );
            setSavedChart(toSave);
            setHistory((h) => breakMerge(h));
            return true;
        } catch (e) {
            await message((e as Error).message, {
                title: "Hiro",
                kind: "error",
            });
            return false;
        } finally {
            savingRef.current = false;
        }
    }

    async function runAutosave(): Promise<void> {
        const activeSession = sessionRef.current;
        if (
            !activeSession ||
            savingRef.current ||
            activeSession.readOnly ||
            isAutosaveBlocked() ||
            pendingRef.current !== null ||
            externalChangeRef.current !== null
        ) {
            return;
        }
        const toSave = chartRef.current;
        if (toSave === savedChartRef.current) return;
        if (activeSession.format === "sm" && chartFormat(toSave) === "ssc") {
            return;
        }

        savingRef.current = true;
        const { mapPath, backupDir, known } = activeSession;
        const now = new Date();
        try {
            const result = await saveMap(
                tauriFs,
                mapPath,
                backupDir,
                toSave,
                now,
                known,
                false,
            );
            if (result.status === "conflict") {
                setExternalChange("modified");
                showStageToast(
                    "Autosave paused — file changed externally",
                    "warn",
                );
                return;
            }
            if (result.status === "saved" || result.status === "unchanged") {
                const nextKnown = result.known;
                setSession((s) =>
                    s && s.mapPath === mapPath ? { ...s, known: nextKnown } : s,
                );
                persistSectionsForMap(
                    mapSectionStoreKey(mapPath, activeSession.chartIndex),
                    chartRef.current.sections,
                );
                setSavedChart(toSave);
                setHistory((h) => breakMerge(h));
                showStageToast(`Autosaved · ${formatClockHHMM(now)}`, "ok");
            }
        } catch {
            showStageToast("Autosave failed — save manually (Ctrl+S)", "warn");
        } finally {
            savingRef.current = false;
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
        try {
            const res = await checkExternalDiskChange(
                tauriFs,
                activeSession.mapPath,
                activeSession.known,
            );
            if (res.status === "unchanged") {
                dismissedExternalTextRef.current = null;
                setExternalChange(null);
            } else if (res.status === "missing") {
                setExternalChange("missing");
            } else if (res.text !== dismissedExternalTextRef.current) {
                setExternalChange("modified");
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
        if (dirtyRef.current) {
            const ok = await ask(
                "Discard your unsaved changes in Hiro and reload the version from disk?",
                { title: "Hiro", kind: "warning" },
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
            setSession((s) =>
                s && s.mapPath === activeSession.mapPath
                    ? { ...s, known: { text } }
                    : s,
            );
            setHistory(createEditorHistory(reloaded));
            editor.onMapReloaded(activeSession.mapPath, reloaded);
            setSavedChart(reloaded);
            dismissedExternalTextRef.current = null;
            setExternalChange(null);
            showStageToast("Reloaded from disk", "ok");
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        }
    }

    async function dismissExternalNotice(): Promise<void> {
        const activeSession = sessionRef.current;
        if (activeSession) {
            try {
                if (await tauriFs.exists(activeSession.mapPath)) {
                    dismissedExternalTextRef.current = await tauriFs.readText(
                        activeSession.mapPath,
                    );
                }
            } catch {
                // Ignore read error
            }
        }
        setExternalChange(null);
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
        const currentSections = chartRef.current.sections;
        const nextChart: Chart =
            currentSections && currentSections.length > 0
                ? { ...restored, sections: currentSections }
                : restored;
        setHistory((h) =>
            breakMerge(commitChart(h, nextChart, { selectedIds: new Set() })),
        );
        editor.clearSelectAnchor();
        setVersionHistoryOpen(false);
        showStageToast("Backup restored — Ctrl+Z to undo", "ok");
    }

    function closeActiveMap(returnToHub: boolean = true) {
        shownMapTokenRef.current++;
        setAudioLoading(false);
        editor.resetForClose();
        setExternalChange(null);
        dismissedExternalTextRef.current = null;
        setVersionHistoryOpen(false);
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
        guardUnsaved(() => closeActiveMap(returnToHub));
    }

    // Runs `action` now, or after asking what to do with unsaved changes
    function guardUnsaved(action: () => void) {
        if (!dirty) action();
        else setPending(() => action);
    }

    // Background autosave timer (resets cleanly after every save)
    useEffect(() => {
        if (!settings.autosaveEnabled || session === null) return;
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

    // Continuous watcher for external modifications on disk
    useEffect(() => {
        if (session === null) return;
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

    // Closing the window with unsaved changes asks first
    useEffect(() => {
        const win = getCurrentWindow();
        const unlisten = win.onCloseRequested((event) => {
            if (dirtyRef.current) {
                event.preventDefault();
                setPending(() => () => {
                    void win.destroy();
                });
            }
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
    ): Promise<PreparedSongAudio> {
        const useRust = audioDecoderRef.current === "rust";
        const profile: AudioDecodeProfile = isStepMania
            ? "stepmania"
            : "chromium";
        // Captured before any await: the open may unload the player while
        // this song is still being prepared
        const loaded = loadedAudioRef.current;
        const current = player.audioBuffer;
        const fileInfo = await traceOpenWorkAsync("audio: stat file", () =>
            statAudioFile(audioPath),
        );
        const key = fileInfo
            ? decodedAudioKey({
                  audioPath,
                  sizeBytes: fileInfo.sizeBytes,
                  modifiedMs: fileInfo.modifiedMs,
                  decoder: useRust ? `rust:${profile}` : "chromium",
                  sampleRate: player.ctx.sampleRate,
              })
            : null;

        if (key !== null && loaded?.key === key && current !== null) {
            return {
                buffer: current,
                key,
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

        if (useRust) {
            try {
                const start = performance.now();
                const pcm = await decodeAudioPcm(
                    audioPath,
                    player.ctx.sampleRate,
                    profile,
                );
                recordOpenWork(
                    `audio: rust decode + PCM transfer (${(pcm.byteLength / 1048576).toFixed(0)} MB @ ${player.ctx.sampleRate} Hz)`,
                    start,
                );
                const buffer = traceOpenWork("audio: build buffer from PCM", () =>
                    player.bufferFromPcm(pcm),
                );
                if (isDecoderParityEnabled()) {
                    void logDecoderParity(buffer, player, audioPath, profile);
                }
                return {
                    buffer,
                    key,
                    alignedByRust: isStepMania,
                    reused: false,
                };
            } catch {
                // Fall back to Chromium below
            }
        }

        const readStart = performance.now();
        const { bytes, via } = await readSongBytes(audioPath);
        recordOpenWork(
            `audio: read file via ${via} (${(bytes.byteLength / 1048576).toFixed(1)} MB)`,
            readStart,
        );
        try {
            // Decodes the whole song
            const buffer = await traceOpenWorkAsync(
                `audio: chromium decode @ ${player.ctx.sampleRate} Hz`,
                () => player.decode(bytes),
            );
            return { buffer, key, alignedByRust: false, reused: false };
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
            closeActiveMap(true);
            const reason = outcome.reason;
            await message(
                reason instanceof Error ? reason.message : String(reason),
                { title: "Hiro", kind: "error" },
            );
            return;
        }
        const song = outcome.value;
        const installStart = performance.now();
        await player.loadBuffer(song.buffer);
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
            await message("That file is outside your library folder.", {
                title: "Hiro",
                kind: "error",
            });
            return null;
        }

        setOpeningPath(mapPath);
        beginOpenTrace(`${relative} (${audioDecoderRef.current} decoder)`);
        try {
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
                          },
                          videoPath: lazerMedia.videoPath ?? undefined,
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
            const audioTask = prepareSongAudio(opened.audioPath, isStepMania);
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
                await player.loadBuffer(readySong.buffer);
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
            setAudioLoading(readySong === null);

            // Everything worked: now replace what was open and switch to editor
            editor.resetForOpen({
                loadedBg,
                backgroundPath: opened.backgroundPath,
                videoPath: opened.videoPath,
                entryKey: effectiveEntryKey,
            });
            setExternalChange(null);
            dismissedExternalTextRef.current = null;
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
                chartIndex: resolvedIdx,
                entryKey: effectiveEntryKey,
                autoAudioOffsetMs,
                audioAlignedByRust,
            });
            const savedSections =
                sectionStoreRef.current[
                    mapSectionStoreKey(mapPath, resolvedIdx)
                ];
            const initialChart: Chart =
                savedSections && savedSections.length > 0
                    ? { ...opened.chart, sections: savedSections }
                    : opened.chart;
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
                    library.kind === "osu-lazer"
                        ? "Read-only (osu!lazer) — press Ctrl+S to copy to Workspace"
                        : "Read-only (.ssc) — saving disabled to preserve gimmicks",
                    "warn",
                );
            }
            return opened.chart;
        } catch (e) {
            abortOpenTrace();
            if (e instanceof MissingAudioError) {
                if (detectChartFormat(mapPath) !== "osu") {
                    await message(e.message, { title: "Hiro", kind: "error" });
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
            await message((e as Error).message, {
                title: "Hiro",
                kind: "error",
            });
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

    // Closes the dialog and runs the action that was waiting
    function continuePending() {
        const action = pending;
        setPending(null);
        if (action !== null) action();
    }

    function undoHistory() {
        setHistory((h) => undo(h));
    }

    function redoHistory() {
        setHistory((h) => redo(h));
    }

    function commitChartWithSelection(
        nextChart: Chart,
        nextSelectedIds: ReadonlySet<number>,
    ) {
        setHistory((h) =>
            commitChart(h, nextChart, { selectedIds: nextSelectedIds }),
        );
    }

    function commitPluginChart(
        nextChart: Chart,
        nextSelectedIds?: readonly number[],
    ) {
        setHistory((h) => {
            const resolvedIds = nextSelectedIds
                ? pruneSelectedIds(nextChart, new Set(nextSelectedIds))
                : pruneSelectedIds(nextChart, h.present.selectedIds);
            return breakMerge(
                commitChart(h, nextChart, { selectedIds: resolvedIds }),
            );
        });
    }

    const unsavedModalProps: UseChartSessionResult["unsavedModalProps"] =
        pending !== null
            ? {
                  onCancel: () => setPending(null),
                  onDiscard: continuePending,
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
        openVersionHistory: () => setVersionHistoryOpen(true),
        missingAudioOpen: missingAudio !== null,
        receiveMissingAudioDrop: setMissingAudioDrop,
        isUnsavedPromptOpen: () => pendingRef.current !== null,
        isVersionHistoryOpen: () => versionHistoryOpenRef.current,
        isMissingAudioOpen: () => missingAudioRef.current !== null,
        unsavedModalProps,
        versionHistoryModalProps,
        missingAudioModalProps,
    };
}
