import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type SetStateAction,
} from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
    changedLibraryMapPaths,
    computeLibraryDelta,
    mergeRescannedLibraries,
    canDeleteDifficultyAlone,
    createLibrarySource,
    ensureHiroLibrary,
    mapEntryKey,
    nextRandomSeed,
    recordRecentMap,
    removeRecentMaps,
    removeChartFromEntries,
    removeLibraryMapByPath,
    librarySetMaps,
    removeLibrarySetMaps,
    removeRecentMapsByPaths,
    upsertLibraryMap,
    type BeatmapSetGroup,
    type LibraryKind,
    type LibraryMapEntry,
    type LibrarySource,
    type RecentMapEntry,
} from "../core/library";
import {
    batchApplyMetadata,
    batchEditLibraryMetadata,
    listSiblingMaps,
    type BatchApplyOptions,
    type BatchApplySummary,
    type BatchLibraryProgress,
    type BatchLibrarySummary,
    type BatchLibraryTarget,
    type LibraryMetadataBatchPatch,
    type SharedMetadataField,
    type SiblingMapInfo,
} from "../core/mapMeta";
import {
    deleteChartsInTurn,
    planSmChartDeletion,
    removeSmChartOnDisk,
    twinsToDelete,
    type ChartCut,
    type ChartDeletePlan,
    type SmTwin,
    type SmTwinChart,
} from "../core/deleteChart";
import type { LibraryViewState } from "../core/libraryViewState";
import type { Chart } from "../core/model";
import {
    removePins,
    setPinKey,
    shiftPinsAfterChartRemoval,
    togglePinnedDiff,
    togglePinnedSet,
    type PinnedMaps,
} from "../core/pinnedMaps";
import { readTextStrict } from "../core/textEncoding";
import { dirName, relativePathInside } from "../core/openMap";
import { createScanQueue, type ScanQueue } from "../core/scanQueue";
import type { Settings } from "../core/settings";
import {
    forgetLibraryFolders,
    forgetSettledFolders,
    recordWrittenMaps,
    type WrittenFolders,
} from "../core/writtenFolders";
import {
    getLibraryFingerprint,
    getLibraryFingerprints,
    loadLibraryCacheState,
    saveLibraryCache,
    scanAllLibraries,
    scanLibrary,
    scheduleSaveLibraryCache,
    type ScanProgress,
} from "../platform/libraryScanner";
import {
    authorizeLibraryRoots,
    backupDirFor,
    deleteBeatmapsetFolder,
    deleteOsuFile,
    findSmTwins,
    hiroMapsDir,
    openInFileManager,
    tauriFs,
} from "../platform/tauriFs";
import {
    invalidateThumbnail,
    invalidateThumbnails,
} from "../platform/thumbnailCache";
import type { AddLibraryModal } from "../ui/AddLibraryModal";
import type { BatchMetadataModal } from "../ui/BatchMetadataModal";
import type { HomeView } from "../ui/HomeView";
import type { LibraryView } from "../ui/LibraryView";
import type { OptionsModal } from "../ui/OptionsModal";
import {
    loadDefaultTargetLibrary,
    loadSavedLibraries,
    loadSavedPinnedMaps,
    loadSavedRecents,
    loadSavedWrittenFolders,
    saveDefaultTargetLibrary,
    saveLibrariesToStorage,
    savePinnedMapsToStorage,
    saveRecentsToStorage,
    saveWrittenFoldersToStorage,
    type AppView,
    type Session,
} from "./storage";
import { alertDialog, confirmDialog } from "./confirmDialog";
import { notifyError, showToast } from "./toasts";

export interface UseLibraryOptions {
    settings: Settings;
    setSettings: Dispatch<SetStateAction<Settings>>;
    view: AppView;
    navigateTo: (next: AppView) => void;
    session: Session | null;
    dirty: boolean;
    chart: Chart;
    closeActiveMap: (returnToHub: boolean) => void;
    guardUnsaved: (action: () => void, reason?: string) => void;
    pruneMapAudioOffsets: (mapPaths: readonly string[]) => void;
    reloadCleanActiveMap: (active: Session) => Promise<void>;
    // Chart `chartIndex` was cut out of the .sm / .ssc file `mapPath`: the
    // per-chart data kept by index (sections, check prefs, work time) moves
    onChartRemoved: (mapPath: string, chartIndex: number) => void;
}

// How a difficulty is deleted, and its hidden copies in a .ssc (twinsToDelete)
interface DifficultyDeletion {
    plan: ChartDeletePlan;
    twins: SmTwinChart[];
}

function chartFileName(mapPath: string): string {
    return mapPath.split(/[\\/]/).pop() ?? mapPath;
}

type LibraryViewOwnedKey =
    | "libraries"
    | "maps"
    | "libraryLoaded"
    | "initialLibraryId"
    | "scanning"
    | "scanProgress"
    | "scansWaiting"
    | "scanError"
    | "focusSet"
    | "onFocusSetHandled"
    | "viewStateRef"
    | "autoPreviewDiff"
    | "refreshNotice"
    | "sortBy"
    | "randomSeed"
    | "onBatchEditSets"
    | "onChangeSortBy"
    | "onReshuffleRandom"
    | "onDismissRefreshNotice"
    | "onChangeLibraryFilter"
    | "onOpenFolder"
    | "onDeleteSet"
    | "onDeleteDifficulty"
    | "onDeleteDifficulties"
    | "onAddLibrary"
    | "onRescan"
    | "pinnedMaps"
    | "onTogglePinSet"
    | "onTogglePinDiff";

type HomeViewOwnedKey =
    | "libraries"
    | "libraryMaps"
    | "libraryLoaded"
    | "recentMaps"
    | "scanning"
    | "scanProgress"
    | "scansWaiting"
    | "scanError"
    | "onAddLibrary"
    | "onRescan"
    | "onOpenExplorer"
    | "onRemoveRecents";

type OptionsLibraryKey =
    | "libraries"
    | "libraryMaps"
    | "editableLibraries"
    | "defaultTargetLibraryId"
    | "scanning"
    | "scanProgress"
    | "scanError"
    | "refreshNotice"
    | "onToggleHideLazerStableLinks"
    | "onChangeDefaultTargetLibrary"
    | "onAddLibrary"
    | "onRescanLibraries"
    | "onRescanLibrary"
    | "onRemoveLibrary"
    | "onOpenLibraryFolder";

export interface UseLibraryResult {
    libraries: LibrarySource[];
    libraryMaps: LibraryMapEntry[];
    editableLibraries: LibrarySource[];
    scanning: boolean;
    defaultTargetLibraryId: string | null;
    setDefaultTargetLibraryId: Dispatch<SetStateAction<string | null>>;
    setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;

    addLibraryEntry: (entry: LibraryMapEntry) => void;
    upsertLibraryEntries: (
        entries: readonly LibraryMapEntry[],
        options?: { immediate?: boolean },
    ) => void;
    syncLibraryFingerprint: (library: LibrarySource) => void;
    recordRecent: (entry: RecentMapEntry) => void;
    // Hiro wrote (or deleted) these chart files: see core/writtenFolders.ts
    recordWritten: (libraryId: string, mapPaths: readonly string[]) => void;
    revealSetInExplorer: (libraryId: string, folderName: string | null) => void;
    reshuffleRandomSeed: () => void;

    rescanLibraries: () => void;
    addLibraryFolder: () => void;
    handleToggleHideLazerStableLinks: (hide: boolean) => Promise<void>;
    handleOpenFolder: (targetPath: string, isMapFile: boolean) => Promise<void>;

    loadSiblingMaps: () => Promise<SiblingMapInfo[]>;
    applyBatchMetadataToSet: (
        targetPaths: string[],
        fields: SharedMetadataField[],
        options?: BatchApplyOptions,
    ) => Promise<BatchApplySummary>;

    isAddLibraryOpen: () => boolean;
    isBatchMetadataOpen: () => boolean;

    addLibraryModalProps: ComponentProps<typeof AddLibraryModal> | null;
    batchMetadataModalProps: ComponentProps<typeof BatchMetadataModal> | null;
    libraryViewProps: Pick<
        ComponentProps<typeof LibraryView>,
        LibraryViewOwnedKey
    >;
    homeViewLibraryProps: Pick<
        ComponentProps<typeof HomeView>,
        HomeViewOwnedKey
    >;
    optionsLibraryProps: Pick<
        ComponentProps<typeof OptionsModal>,
        OptionsLibraryKey
    >;
}

function formatLibraryDeltaMessage(
    added: number,
    removed: number,
    totalCharts: number,
    options?: { automatic?: boolean; scopeLabel?: string },
): string | null {
    const prefix = options?.scopeLabel
        ? `${options.scopeLabel} updated`
        : "Libraries updated";
    if (added === 0 && removed === 0) {
        if (options?.automatic) return null;
        return options?.scopeLabel
            ? `${options.scopeLabel} is up to date (${totalCharts.toLocaleString()} ${totalCharts === 1 ? "chart" : "charts"} total)`
            : `Libraries are up to date (${totalCharts.toLocaleString()} ${totalCharts === 1 ? "chart" : "charts"})`;
    }
    const parts: string[] = [];
    if (added > 0) parts.push(`+${added.toLocaleString()} added`);
    if (removed > 0) parts.push(`-${removed.toLocaleString()} removed`);
    return `${prefix}: ${parts.join(", ")} (${totalCharts.toLocaleString()} ${totalCharts === 1 ? "chart" : "charts"} total)`;
}

export function useLibrary(options: UseLibraryOptions): UseLibraryResult {
    const optionsRef = useRef(options);
    optionsRef.current = options;
    const {
        settings,
        setSettings,
        view,
        navigateTo,
        session,
        closeActiveMap,
        guardUnsaved,
        pruneMapAudioOffsets,
    } = options;

    const [explorerLibraryId, setExplorerLibraryId] = useState<string | "all">(
        "all",
    );
    const [libraryRandomSeed, setLibraryRandomSeed] = useState<number>(() =>
        nextRandomSeed(0),
    );
    const [libraries, setLibraries] =
        useState<LibrarySource[]>(loadSavedLibraries);
    const [libraryMaps, setLibraryMaps] = useState<LibraryMapEntry[]>([]);
    // False until the saved index (or the first scan) is in: no maps before
    // that does not mean the libraries are empty
    const [libraryLoaded, setLibraryLoaded] = useState(false);
    const [recentMaps, setRecentMaps] =
        useState<RecentMapEntry[]>(loadSavedRecents);
    // Library sidebar → Pinned
    const [pinnedMaps, setPinnedMaps] =
        useState<PinnedMaps>(loadSavedPinnedMaps);
    const [scanning, setScanning] = useState(false);
    const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
    const [scansWaiting, setScansWaiting] = useState(0);
    const [scanError, setScanError] = useState<string | null>(null);
    // Of every scan since the queue was last idle
    const scanErrorsRef = useRef<string[]>([]);
    const scanNoticesRef = useRef<string[]>([]);
    const scanQueueRef = useRef<ScanQueue | null>(null);
    scanQueueRef.current ??= createScanQueue({
        onStart: () => {
            scanErrorsRef.current = [];
            scanNoticesRef.current = [];
            setScanning(true);
            setScanError(null);
            setScanProgress(null);
        },
        onWaitingChange: setScansWaiting,
        onIdle: () => {
            setScanning(false);
            setScanProgress(null);
            if (scanNoticesRef.current.length > 0) {
                showLibraryRefreshNotice(scanNoticesRef.current.join(" · "));
            }
        },
    });
    const scanQueue = scanQueueRef.current;

    function addScanErrors(errors: readonly string[]) {
        if (errors.length === 0) return;
        scanErrorsRef.current.push(...errors);
        setScanError(scanErrorsRef.current.join(" | "));
    }

    function addScanNotice(notice: string | null) {
        if (notice) scanNoticesRef.current.push(notice);
    }

    const [libraryRefreshNotice, setLibraryRefreshNotice] = useState<
        string | null
    >(null);
    const libraryRefreshTimerRef = useRef<number | null>(null);
    const libraryFingerprintsRef = useRef<Record<string, string>>({});
    const lastLibraryCheckRef = useRef<number>(0);
    const librariesRef = useRef(libraries);
    librariesRef.current = libraries;
    const libraryMapsRef = useRef(libraryMaps);
    libraryMapsRef.current = libraryMaps;

    // Not shown anywhere, so it is no state
    const writtenFoldersRef = useRef<WrittenFolders | null>(null);
    writtenFoldersRef.current ??= loadSavedWrittenFolders();

    const [defaultTargetLibraryId, setDefaultTargetLibraryId] = useState<
        string | null
    >(loadDefaultTargetLibrary);
    const [explorerFocusSet, setExplorerFocusSet] = useState<{
        libraryId: string;
        folderName: string;
        nonce: number;
    } | null>(null);

    // Library Explorer position (filters, scroll, selection) of this session
    const libraryViewStateRef = useRef<LibraryViewState | null>(null);

    const [addLibraryOpen, setAddLibraryOpen] = useState(false);
    const addLibraryOpenRef = useRef(addLibraryOpen);
    addLibraryOpenRef.current = addLibraryOpen;
    const [newLibKind, setNewLibKind] =
        useState<Exclude<LibraryKind, "hiro">>("osu-stable");
    const [newLibPath, setNewLibPath] = useState("");
    const [newLibName, setNewLibName] = useState("");
    const [batchLibrarySets, setBatchLibrarySets] = useState<
        BeatmapSetGroup[] | null
    >(null);
    const batchLibraryOpenRef = useRef(false);
    batchLibraryOpenRef.current = batchLibrarySets !== null;

    const editableLibraries = useMemo(
        () => libraries.filter((l) => l.kind !== "osu-lazer"),
        [libraries],
    );

    function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
        setSettings((prev) =>
            prev[key] === value ? prev : { ...prev, [key]: value },
        );
    }

    // Persist libraries list whenever it changes
    useEffect(() => saveLibrariesToStorage(libraries), [libraries]);

    // Video files stream through the asset protocol, which only knows Hiro's
    // data folder after a restart: re-allow the registered library folders
    useEffect(() => {
        if (libraries.length === 0) return;
        void authorizeLibraryRoots(libraries.map((l) => l.rootPath));
    }, [libraries]);

    // Persist recent maps whenever they change
    useEffect(() => saveRecentsToStorage(recentMaps), [recentMaps]);
    useEffect(() => savePinnedMapsToStorage(pinnedMaps), [pinnedMaps]);

    useEffect(
        () => saveDefaultTargetLibrary(defaultTargetLibraryId),
        [defaultTargetLibraryId],
    );

    function showLibraryRefreshNotice(text: string | null) {
        if (libraryRefreshTimerRef.current !== null) {
            window.clearTimeout(libraryRefreshTimerRef.current);
            libraryRefreshTimerRef.current = null;
        }
        setLibraryRefreshNotice(text);
        if (text) {
            libraryRefreshTimerRef.current = window.setTimeout(() => {
                setLibraryRefreshNotice(null);
                libraryRefreshTimerRef.current = null;
            }, 6500);
        }
    }

    function writtenFolders(): WrittenFolders {
        return writtenFoldersRef.current ?? {};
    }

    function setWrittenFolders(next: WrittenFolders) {
        if (next === writtenFoldersRef.current) return;
        writtenFoldersRef.current = next;
        saveWrittenFoldersToStorage(next);
    }

    function recordWritten(libraryId: string, mapPaths: readonly string[]) {
        const lib = librariesRef.current.find((l) => l.id === libraryId);
        if (!lib) return;
        setWrittenFolders(
            recordWrittenMaps(writtenFolders(), lib, mapPaths, Date.now()),
        );
    }

    function syncLibraryFingerprint(lib: LibrarySource) {
        void getLibraryFingerprint(lib).then((fp) => {
            if (!fp) return;
            const nextFps = {
                ...libraryFingerprintsRef.current,
                [lib.id]: fp,
            };
            libraryFingerprintsRef.current = nextFps;
            scheduleSaveLibraryCache(libraryMapsRef.current, nextFps);
        });
    }

    function rescanLibraries(options?: { silent?: boolean }): Promise<void> {
        return scanQueue.run(() => scanEveryLibrary(options));
    }

    async function scanEveryLibrary(options?: { silent?: boolean }) {
        const targets = librariesRef.current;
        if (targets.length === 0) {
            setLibraryMaps([]);
            libraryFingerprintsRef.current = {};
            await saveLibraryCache([], {});
            return;
        }
        const prevMaps = libraryMapsRef.current;
        const startedMs = Date.now();
        setScanProgress(null);
        try {
            const [{ maps, errors, settledFolders }, fingerprints] = await Promise.all([
                scanAllLibraries(
                    targets,
                    (progress) => setScanProgress(progress),
                    {
                        hideLazerStableLinks: hideLazerStableLinksRef.current,
                        writtenFolders: writtenFolders(),
                    },
                ),
                getLibraryFingerprints(targets),
            ]);
            setWrittenFolders(
                forgetSettledFolders(writtenFolders(), settledFolders, startedMs),
            );
            // Imports and deletions made while scanning are kept (the list
            // may have changed since `prevMaps`); libraries not scanned are
            // dropped, as a full rescan always did
            const targetIds = new Set(targets.map((t) => t.id));
            const nextMaps = mergeRescannedLibraries(
                prevMaps,
                libraryMapsRef.current,
                maps,
                targetIds,
            ).filter((m) => targetIds.has(m.libraryId));
            const delta = computeLibraryDelta(prevMaps, nextMaps);
            libraryFingerprintsRef.current = fingerprints;
            libraryMapsRef.current = nextMaps;
            setLibraryMaps(nextMaps);
            invalidateThumbnails(changedLibraryMapPaths(prevMaps, nextMaps));
            addScanErrors(errors);
            await saveLibraryCache(nextMaps, fingerprints);
            if (!options?.silent) {
                addScanNotice(
                    formatLibraryDeltaMessage(
                        delta.added,
                        delta.removed,
                        nextMaps.length,
                        { automatic: false },
                    ),
                );
            }
        } catch (e) {
            addScanErrors([e instanceof Error ? e.message : String(e)]);
        }
    }

    function scanSingleLibraryAndMerge(
        target: LibrarySource,
        hideLazerLinks: boolean = settings.hideLazerStableLinks,
        scanOptions?: { manual?: boolean },
    ): Promise<void> {
        return scanQueue.run(() =>
            scanOneLibrary(target, hideLazerLinks, scanOptions),
        );
    }

    async function scanOneLibrary(
        target: LibrarySource,
        hideLazerLinks: boolean,
        scanOptions?: { manual?: boolean },
    ) {
        const prevMaps = libraryMapsRef.current;
        const startedMs = Date.now();
        setScanProgress({
            libraryId: target.id,
            libraryName: target.name,
            foldersScanned: 0,
            filesChecked: 0,
            maniaFound: 0,
        });
        try {
            const [{ entries, settledFolders }, fp] = await Promise.all([
                scanLibrary(
                    target,
                    (p) =>
                        setScanProgress({
                            libraryId: target.id,
                            libraryName: target.name,
                            foldersScanned: p.foldersScanned,
                            filesChecked: p.filesChecked,
                            maniaFound: p.maniaFound,
                        }),
                    {
                        hideLazerStableLinks: hideLazerLinks,
                        writtenFolders: writtenFolders(),
                    },
                ),
                getLibraryFingerprint(target),
            ]);
            setWrittenFolders(
                forgetSettledFolders(
                    writtenFolders(),
                    { [target.id]: settledFolders },
                    startedMs,
                ),
            );
            // Merged into the list as it is now, not as it was when the scan
            // started (imports / deletions meanwhile must survive)
            const nextMaps = mergeRescannedLibraries(
                prevMaps,
                libraryMapsRef.current,
                entries,
                new Set([target.id]),
            );
            libraryMapsRef.current = nextMaps;
            const delta = computeLibraryDelta(
                prevMaps,
                nextMaps,
                new Set([target.id]),
            );
            if (fp !== null) {
                libraryFingerprintsRef.current = {
                    ...libraryFingerprintsRef.current,
                    [target.id]: fp,
                };
            }
            setLibraryMaps(nextMaps);
            invalidateThumbnails(changedLibraryMapPaths(prevMaps, nextMaps));
            await saveLibraryCache(nextMaps, libraryFingerprintsRef.current);
            addScanNotice(
                formatLibraryDeltaMessage(
                    delta.added,
                    delta.removed,
                    nextMaps.length,
                    { automatic: !scanOptions?.manual, scopeLabel: target.name },
                ),
            );
        } catch (e) {
            addScanErrors([
                `${target.name}: ${e instanceof Error ? e.message : String(e)}`,
            ]);
        }
    }

    const hideLazerStableLinksRef = useRef(settings.hideLazerStableLinks);
    hideLazerStableLinksRef.current = settings.hideLazerStableLinks;

    async function checkAndRefreshStaleLibraries(
        targets: readonly LibrarySource[],
        force: boolean = false,
    ) {
        if (scanQueue.isBusy() || targets.length === 0) return;
        const now = Date.now();
        if (!force && now - lastLibraryCheckRef.current < 3000) return;
        lastLibraryCheckRef.current = now;

        // A failed check (e.g. an offline drive on window focus) just skips
        // this round instead of becoming an unhandled rejection
        let freshFps: Awaited<ReturnType<typeof getLibraryFingerprints>>;
        try {
            freshFps = await getLibraryFingerprints(targets);
        } catch {
            return;
        }
        // A scan was asked for meanwhile: it may cover these libraries, and
        // the next check finds the ones it does not
        if (scanQueue.isBusy()) return;
        const knownFps = libraryFingerprintsRef.current;
        const stale = targets.filter(
            (lib) =>
                freshFps[lib.id] !== undefined &&
                freshFps[lib.id] !== knownFps[lib.id],
        );
        if (stale.length === 0) return;
        await scanQueue.run(() => scanStaleLibraries(stale, freshFps));
    }

    async function scanStaleLibraries(
        stale: readonly LibrarySource[],
        freshFps: Record<string, string>,
    ) {
        const prevMaps = libraryMapsRef.current;
        const startedMs = Date.now();
        const staleIds = new Set(stale.map((l) => l.id));
        setScanProgress(null);
        try {
            const {
                maps: rescanned,
                errors,
                settledFolders,
            } = await scanAllLibraries(
                stale,
                (progress) => setScanProgress(progress),
                {
                    hideLazerStableLinks: hideLazerStableLinksRef.current,
                    writtenFolders: writtenFolders(),
                },
            );
            setWrittenFolders(
                forgetSettledFolders(writtenFolders(), settledFolders, startedMs),
            );
            // Merged into the list as it is now (imports / deletions made
            // during the scan must survive)
            const nextMaps = mergeRescannedLibraries(
                prevMaps,
                libraryMapsRef.current,
                rescanned,
                staleIds,
            );
            libraryMapsRef.current = nextMaps;
            const delta = computeLibraryDelta(prevMaps, nextMaps, staleIds);
            const mergedFps = {
                ...libraryFingerprintsRef.current,
                ...freshFps,
            };
            libraryFingerprintsRef.current = mergedFps;
            setLibraryMaps(nextMaps);
            invalidateThumbnails(changedLibraryMapPaths(prevMaps, nextMaps));
            addScanErrors(errors);
            await saveLibraryCache(nextMaps, mergedFps);

            const scopeLabel = stale.length === 1 ? stale[0].name : "Libraries";
            addScanNotice(
                formatLibraryDeltaMessage(
                    delta.added,
                    delta.removed,
                    nextMaps.length,
                    { automatic: true, scopeLabel },
                ),
            );
        } catch {
            // Keep cached maps intact if background check fails transiently
        }
    }

    const checkAndRefreshStaleLibrariesRef = useRef(
        checkAndRefreshStaleLibraries,
    );
    checkAndRefreshStaleLibrariesRef.current = checkAndRefreshStaleLibraries;

    async function handleToggleHideLazerStableLinks(hide: boolean) {
        setSetting("hideLazerStableLinks", hide);
        const lazerLibs = libraries.filter((l) => l.kind === "osu-lazer");
        await Promise.all(
            lazerLibs.map((lib) => scanSingleLibraryAndMerge(lib, hide)),
        );
    }

    // Ensure built-in Hiro Workspace exists, then load cached index and check for changes
    useEffect(() => {
        let cancelled = false;
        async function hydrateLibraryIndex() {
            const mapsDir = await hiroMapsDir();
            await tauriFs.makeDir(mapsDir);
            if (cancelled) return;

            const merged = ensureHiroLibrary(loadSavedLibraries(), mapsDir);
            librariesRef.current = merged;
            setLibraries(merged);

            const cached = await loadLibraryCacheState(merged);
            if (cancelled) return;
            if (cached && cached.maps.length > 0) {
                setLibraryMaps(cached.maps);
                setLibraryLoaded(true);
                libraryFingerprintsRef.current = cached.fingerprints;
                void checkAndRefreshStaleLibrariesRef.current(merged, true);
                return;
            }
            await rescanLibraries({ silent: true });
            setLibraryLoaded(true);
        }
        void hydrateLibraryIndex().catch(async (e: unknown) => {
            if (cancelled) return;
            setLibraryLoaded(true);
            console.error("[hiro] could not load the libraries", e);
            await alertDialog(
                `Hiro could not load your libraries: ${e instanceof Error ? e.message : String(e)}`,
                { title: "Libraries" },
            );
        });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Auto-check for external library changes when opening Library Explorer or regaining focus
    useEffect(() => {
        if (view !== "library") return;
        void checkAndRefreshStaleLibrariesRef.current(librariesRef.current);
        const onFocus = () => {
            void checkAndRefreshStaleLibrariesRef.current(librariesRef.current);
        };
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, [view]);

    useEffect(() => {
        return () => {
            if (libraryRefreshTimerRef.current !== null) {
                window.clearTimeout(libraryRefreshTimerRef.current);
            }
        };
    }, []);

    function upsertLibraryEntries(
        entries: readonly LibraryMapEntry[],
        upsertOptions?: { immediate?: boolean },
    ) {
        // The ref is updated right away so a library scan finishing before
        // the next render merges against a list that already has these
        let next = libraryMapsRef.current;
        for (const entry of entries) {
            next = upsertLibraryMap(next, entry);
        }
        libraryMapsRef.current = next;
        setLibraryMaps(next);
        // Entries only come in this way for files Hiro just wrote
        for (const libraryId of new Set(entries.map((e) => e.libraryId))) {
            recordWritten(
                libraryId,
                entries
                    .filter((e) => e.libraryId === libraryId)
                    .map((e) => e.mapPath),
            );
        }
        if (upsertOptions?.immediate) {
            void saveLibraryCache(next);
        } else {
            scheduleSaveLibraryCache(next);
        }
    }

    function addLibraryEntry(entry: LibraryMapEntry) {
        upsertLibraryEntries([entry], { immediate: true });
    }

    function recordRecent(entry: RecentMapEntry) {
        setRecentMaps((prev) => recordRecentMap(prev, entry));
    }

    function removeRecents(keys: readonly string[]) {
        setRecentMaps((prev) => removeRecentMaps(prev, keys));
    }

    function rescanAllLibraries() {
        if (!scanQueue.isBusy()) void rescanLibraries();
    }

    async function rescanSingleLibrary(id: string) {
        if (scanQueue.isBusy()) return;
        const target = librariesRef.current.find((l) => l.id === id);
        if (!target) return;
        await scanSingleLibraryAndMerge(target, undefined, { manual: true });
    }

    function revealSetInExplorer(libraryId: string, folderName: string | null) {
        setExplorerLibraryId(libraryId);
        if (folderName) {
            setExplorerFocusSet({
                libraryId,
                folderName,
                nonce: Date.now(),
            });
        } else {
            // Nothing to focus: a search kept from before could hide the maps
            // that were just added
            libraryViewStateRef.current = null;
        }
    }

    function reshuffleRandomSeed() {
        setLibraryRandomSeed((prev) => nextRandomSeed(prev));
    }

    // Adds an osu! Songs folder, remembers its Tauri FS scope, and scans it
    function addLibraryFolder() {
        setNewLibKind("osu-stable");
        setNewLibPath("");
        setNewLibName("");
        setAddLibraryOpen(true);
    }

    async function pickNewLibraryFolder() {
        const folder = await open({ directory: true, recursive: true });
        if (folder !== null) setNewLibPath(folder);
    }

    async function confirmAddLibrary() {
        if (!newLibPath.trim()) return;
        const created = createLibrarySource(
            libraries,
            newLibPath,
            newLibKind,
            newLibName.trim() || undefined,
        );
        if (!created) {
            showToast("That folder is already registered as a library.", "warn");
            return;
        }

        setAddLibraryOpen(false);
        const nextLibraries = [...libraries, created];
        setLibraries(nextLibraries);
        setExplorerLibraryId(created.id);
        navigateTo("library");
        await scanSingleLibraryAndMerge(created);
    }

    async function removeLibrary(id: string) {
        const target = libraries.find((l) => l.id === id);
        if (!target) return;
        if (target.kind === "hiro") {
            showToast(
                "Hiro Workspace is Hiro's built-in folder and cannot be removed.",
                "warn",
            );
            return;
        }
        const confirmed = await confirmDialog(
            `Remove "${target.name}" from Hiro? Your files on disk will not be touched.`,
            { title: "Remove Library", okLabel: "Remove" },
        );
        if (!confirmed) return;

        const nextLibraries = libraries.filter((l) => l.id !== id);
        setLibraries(nextLibraries);
        if (explorerLibraryId === id) setExplorerLibraryId("all");
        if (defaultTargetLibraryId === id) setDefaultTargetLibraryId(null);
        // A library added later can get the same id
        setWrittenFolders(forgetLibraryFolders(writtenFolders(), id));
        const remainingMaps = libraryMaps.filter((m) => m.libraryId !== id);
        setLibraryMaps(remainingMaps);
        await saveLibraryCache(remainingMaps);
    }

    async function handleOpenFolder(targetPath: string, isMapFile: boolean) {
        try {
            const pathToOpen = isMapFile ? dirName(targetPath) : targetPath;
            await openInFileManager(pathToOpen);
        } catch (e) {
            await notifyError(e, "Could not open the folder");
        }
    }

    // `onDeleting`: nothing can cancel it any more
    async function handleDeleteBeatmapSet(
        shownSet: BeatmapSetGroup,
        onDeleting: () => void,
    ) {
        const lib = libraries.find((l) => l.id === shownSet.libraryId);
        const firstMapPath = shownSet.difficulties[0]?.mapPath;
        if (!lib || !firstMapPath) return;
        // The whole folder goes, with the difficulties a filter hides
        const inFolder = librarySetMaps(
            libraryMapsRef.current,
            shownSet.libraryId,
            shownSet.folderName,
        );
        const set: BeatmapSetGroup =
            inFolder.length > 0
                ? { ...shownSet, difficulties: inFolder }
                : shownSet;

        const diffCount = set.difficulties.length;
        const confirmed = await confirmDialog(
            `Delete the entire beatmapset folder "${set.folderName}" from ${lib.name}?\n\n` +
                `The folder, with its ${diffCount} ${diffCount === 1 ? "difficulty" : "difficulties"}, audio, background, and hitsounds, will be moved to the Recycle Bin.`,
            { title: "Delete Beatmapset", okLabel: "Delete", danger: true },
        );
        if (!confirmed) return;

        const removedPaths = set.difficulties.map((d) => d.mapPath);
        const activeClosed =
            session !== null &&
            removedPaths.some(
                (p) => p.toLowerCase() === session.mapPath.toLowerCase(),
            );
        if (activeClosed) {
            // Closed before the delete, so an autosave cannot bring the file back
            guardUnsaved(() => {
                closeActiveMap(false);
                onDeleting();
                void performSetDeletion(lib, set, firstMapPath);
            }, "deleting the beatmapset");
            return;
        }
        onDeleting();
        await performSetDeletion(lib, set, firstMapPath);
    }

    // Deletes the set's folder and drops it from the library index (the caller
    // already confirmed and closed the open map when needed)
    async function performSetDeletion(
        lib: LibrarySource,
        set: BeatmapSetGroup,
        firstMapPath: string,
    ) {
        const removedPaths = set.difficulties.map((d) => d.mapPath);

        // Optimistic UI update so the deleted set disappears immediately
        const prevMaps = libraryMapsRef.current;
        const nextMaps = removeLibrarySetMaps(
            prevMaps,
            set.libraryId,
            set.folderName,
        );
        libraryMapsRef.current = nextMaps;
        setLibraryMaps(nextMaps);

        try {
            await deleteBeatmapsetFolder(lib.rootPath, firstMapPath);
        } catch (e) {
            libraryMapsRef.current = prevMaps;
            setLibraryMaps(prevMaps);
            await notifyError(e, "Could not delete the beatmapset");
            return;
        }

        recordWritten(lib.id, removedPaths);
        // Only once the folder is gone: a refused delete keeps all of this
        setRecentMaps((prev) => removeRecentMapsByPaths(prev, removedPaths));
        setPinnedMaps((prev) =>
            removePins(
                prev,
                [set.id],
                set.difficulties.map((d) => mapEntryKey(d)),
            ),
        );
        pruneMapAudioOffsets(removedPaths);
        // A re-import can reuse the same folder and file names
        invalidateThumbnails(removedPaths);
        scheduleSaveLibraryCache(libraryMapsRef.current);
        syncLibraryFingerprint(lib);
    }

    function isSessionFile(mapPath: string): boolean {
        return (
            session !== null &&
            session.mapPath.toLowerCase() === mapPath.toLowerCase()
        );
    }

    // How a difficulty would be deleted right now, or null (after telling the
    // user why) when it cannot be
    async function planDifficultyDeletion(
        diff: LibraryMapEntry,
    ): Promise<DifficultyDeletion | null> {
        const fileName = chartFileName(diff.mapPath);
        const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();

        // A .sm / .ssc file can hold several charts: only this one is cut out
        let plan: ChartDeletePlan = { kind: "file" };
        let twins: SmTwinChart[] = [];
        // Files that lose a chart but stay
        const cutFiles: string[] = [];
        if (ext === ".sm" || ext === ".ssc") {
            try {
                plan = planSmChartDeletion(
                    await readTextStrict(tauriFs, diff.mapPath),
                    diff,
                );
                if (plan.kind === "chart") cutFiles.push(diff.mapPath);
                if (ext === ".sm") {
                    twins = twinsToDelete(await findSmTwins([diff.mapPath]), plan);
                }
                for (const twin of twins) {
                    const twinPlan = planSmChartDeletion(
                        await readTextStrict(tauriFs, twin.mapPath),
                        twin,
                    );
                    if (twinPlan.kind === "chart") cutFiles.push(twin.mapPath);
                }
            } catch (e) {
                await notifyError(e, "Could not delete the difficulty");
                return null;
            }
        }

        // Another chart of the same file is open with edits: its in-memory
        // copy of the file would bring the removed chart back on save
        if (cutFiles.some(isSessionFile) && optionsRef.current.dirty) {
            showToast(
                `Save or close [${optionsRef.current.chart.metadata.diffName}] first: it is stored in the same file as [${diff.diffName}].`,
                "warn",
            );
            return null;
        }
        return { plan, twins };
    }

    // Deletes the difficulty from disk and from the library index (the
    // caller already confirmed and closed the open map when needed). The
    // copies in a .ssc go first: if one cannot be removed, the listed
    // difficulty stays and can be deleted again. Returns the charts it cut out
    // of a file that stays.
    async function performDifficultyDeletion(
        lib: LibrarySource,
        diff: LibraryMapEntry,
        { plan, twins }: DifficultyDeletion,
    ): Promise<ChartCut[]> {
        const cuts: ChartCut[] = [];
        for (const twin of twins) {
            let twinPlan: ChartDeletePlan;
            try {
                twinPlan = planSmChartDeletion(
                    await readTextStrict(tauriFs, twin.mapPath),
                    twin,
                );
            } catch (e) {
                await notifyError(e, "Could not delete the difficulty");
                return cuts;
            }
            if (!(await deleteChart(lib, twin, twinPlan))) return cuts;
            if (twinPlan.kind === "chart") {
                cuts.push({
                    mapPath: twin.mapPath,
                    chartIndex: twin.chartIndex,
                });
            }
        }
        if ((await deleteChart(lib, diff, plan)) && plan.kind === "chart") {
            cuts.push({
                mapPath: diff.mapPath,
                chartIndex: diff.chartIndex ?? plan.chartIndex,
            });
        }
        return cuts;
    }

    // Deletes one chart: its file, or its part of a .sm / .ssc. False (after
    // telling the user why) when it could not be deleted.
    async function deleteChart(
        lib: LibrarySource,
        diff: { mapPath: string; chartIndex?: number },
        plan: ChartDeletePlan,
    ): Promise<boolean> {
        if (plan.kind === "chart") {
            return removeChartFromSmFile(
                lib,
                diff.mapPath,
                plan.chartIndex,
                diff.chartIndex ?? plan.chartIndex,
            );
        }

        const prevMaps = libraryMapsRef.current;
        const nextMaps = removeLibraryMapByPath(prevMaps, diff.mapPath);
        libraryMapsRef.current = nextMaps;
        setLibraryMaps(nextMaps);

        try {
            await deleteOsuFile(lib.rootPath, diff.mapPath);
        } catch (e) {
            libraryMapsRef.current = prevMaps;
            setLibraryMaps(prevMaps);
            await notifyError(e, "Could not delete the difficulty");
            return false;
        }

        recordWritten(lib.id, [diff.mapPath]);
        setRecentMaps((prev) => removeRecentMapsByPaths(prev, [diff.mapPath]));
        setPinnedMaps((prev) => removePins(prev, [], [mapEntryKey(diff)]));
        invalidateThumbnail(diff.mapPath);
        scheduleSaveLibraryCache(libraryMapsRef.current);
        syncLibraryFingerprint(lib);
        return true;
    }

    async function handleDeleteDifficulty(
        diff: LibraryMapEntry,
        set: BeatmapSetGroup,
    ) {
        const lib = libraries.find((l) => l.id === set.libraryId);
        if (!lib) return;

        const fileName = chartFileName(diff.mapPath);
        const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();

        const deletion = await planDifficultyDeletion(diff);
        if (deletion === null) return;
        const { plan, twins } = deletion;
        const sameFileOpen = [diff, ...twins].some((d) =>
            isSessionFile(d.mapPath),
        );
        const twinFiles = [
            ...new Set(twins.map((t) => chartFileName(t.mapPath))),
        ].join(", ");
        const twinNote =
            twinFiles !== ""
                ? `\n\nThe same chart in ${twinFiles} is removed too.`
                : "";

        const confirmed = await confirmDialog(
            (plan.kind === "chart"
                ? `Remove the difficulty [${diff.diffName}] (${diff.keyCount}K) from "${set.title}"?\n\n` +
                      `It is cut out of ${fileName}; the other charts in that file and the media files are kept, and a backup of the file is saved.`
                : `Delete the difficulty [${diff.diffName}] (${diff.keyCount}K) from "${set.title}"?\n\n` +
                      `Only this ${ext} file will be moved to the Recycle Bin; other difficulties and media files will be kept.`) +
                twinNote,
            { title: "Delete Difficulty", okLabel: "Delete", danger: true },
        );
        if (!confirmed) return;

        if (sameFileOpen) {
            guardUnsaved(() => {
                closeActiveMap(false);
                void performDifficultyDeletion(lib, diff, deletion);
            }, "deleting the difficulty");
            return;
        }
        await performDifficultyDeletion(lib, diff, deletion);
    }

    // Library multi-selection: one confirmation, then every difficulty is
    // deleted in turn. Each set must keep at least one difficulty.
    async function handleDeleteDifficulties(
        items: readonly { diff: LibraryMapEntry; set: BeatmapSetGroup }[],
    ) {
        if (items.length === 0) return;
        if (items.length === 1) {
            await handleDeleteDifficulty(items[0].diff, items[0].set);
            return;
        }

        const selectedPerSet = new Map<string, number>();
        for (const { set } of items) {
            selectedPerSet.set(set.id, (selectedPerSet.get(set.id) ?? 0) + 1);
        }
        for (const { diff, set } of items) {
            if ((selectedPerSet.get(set.id) ?? 0) >= set.difficulties.length) {
                showToast(
                    `Every difficulty of "${set.title}" is selected. Delete the whole beatmapset instead (right-click the set).`,
                    "warn",
                );
                return;
            }
            if (!canDeleteDifficultyAlone(set, diff)) {
                showToast(
                    `[${diff.diffName}] from "${set.title}" cannot be deleted on its own.`,
                    "warn",
                );
                return;
            }
        }

        // Validate everything before asking (nothing is changed yet)
        const touchedPaths = items.map(({ diff }) => diff.mapPath);
        let withTwins = 0;
        for (const { diff } of items) {
            const deletion = await planDifficultyDeletion(diff);
            if (deletion === null) return;
            if (deletion.twins.length > 0) withTwins++;
            touchedPaths.push(...deletion.twins.map((t) => t.mapPath));
        }
        const twinNote =
            withTwins > 0
                ? `\n\n${withTwins} of them ${withTwins === 1 ? "is" : "are"} also in a .ssc of the same song, and ${withTwins === 1 ? "is" : "are"} removed from it too.`
                : "";

        const listed = items
            .slice(0, 10)
            .map(
                ({ diff, set }) =>
                    `• [${diff.diffName}] (${diff.keyCount}K) — ${set.title}`,
            )
            .join("\n");
        const more =
            items.length > 10 ? `\n…and ${items.length - 10} more` : "";
        const confirmed = await confirmDialog(
            `Delete ${items.length} difficulties?\n\n${listed}${more}\n\n` +
                `.osu / .qua files are moved to the Recycle Bin; charts inside .sm / .ssc files are cut out of their file (a backup is saved). Media files and other difficulties are kept.` +
                twinNote,
            { title: "Delete Difficulties", okLabel: "Delete", danger: true },
        );
        if (!confirmed) return;

        if (touchedPaths.some(isSessionFile)) {
            guardUnsaved(() => {
                closeActiveMap(false);
                void performDifficultiesDeletion(items);
            }, "deleting the difficulties");
            return;
        }
        await performDifficultiesDeletion(items);
    }

    async function performDifficultiesDeletion(
        items: readonly { diff: LibraryMapEntry; set: BeatmapSetGroup }[],
    ) {
        await deleteChartsInTurn(
            items.map(({ diff }) => diff),
            async (diff) => {
                const lib = libraries.find((l) => l.id === diff.libraryId);
                if (!lib) return [];
                // Re-planned: the file may have changed with the previous removal
                const deletion = await planDifficultyDeletion(diff);
                if (deletion === null) return [];
                return performDifficultyDeletion(lib, diff, deletion);
            },
        );
    }

    // `listedIndex`: position the library has it at. Only its index and the
    // pins go by it; what was open in the editor goes by the file.
    async function removeChartFromSmFile(
        lib: LibrarySource,
        mapPath: string,
        chartIndex: number,
        listedIndex: number,
    ): Promise<boolean> {
        const prevMaps = libraryMapsRef.current;
        const nextMaps = removeChartFromEntries(prevMaps, mapPath, listedIndex);
        libraryMapsRef.current = nextMaps;
        setLibraryMaps(nextMaps);
        invalidateThumbnail(mapPath);

        try {
            const rel = relativePathInside(lib.rootPath, mapPath);
            if (rel === null) {
                throw new Error("This chart is outside its library folder.");
            }
            await removeSmChartOnDisk(
                tauriFs,
                mapPath,
                await backupDirFor(lib.id, rel),
                chartIndex,
            );
        } catch (e) {
            libraryMapsRef.current = prevMaps;
            setLibraryMaps(prevMaps);
            await notifyError(e, "Could not delete the difficulty");
            return false;
        }

        recordWritten(lib.id, [mapPath]);
        // The later charts of the file moved down by one index
        setRecentMaps((prev) =>
            removeChartFromEntries(prev, mapPath, chartIndex),
        );
        setPinnedMaps((prev) =>
            shiftPinsAfterChartRemoval(prev, mapPath, listedIndex),
        );
        optionsRef.current.onChartRemoved(mapPath, chartIndex);
        scheduleSaveLibraryCache(libraryMapsRef.current);
        syncLibraryFingerprint(lib);
        return true;
    }

    async function loadSiblingMaps(): Promise<SiblingMapInfo[]> {
        if (!session || session.readOnly) return [];
        return listSiblingMaps(tauriFs, session.mapPath);
    }

    async function applyBatchMetadataToSet(
        targetPaths: string[],
        fields: SharedMetadataField[],
        batchOptions?: BatchApplyOptions,
    ): Promise<BatchApplySummary> {
        if (!session || session.readOnly) {
            return { updatedPaths: [], unchangedCount: 0, errors: [] };
        }
        const library = libraries.find((l) => l.id === session.libraryId);
        if (!library) {
            return {
                updatedPaths: [],
                unchangedCount: 0,
                errors: ["Active library not found."],
            };
        }

        const targets = [];
        for (const mapPath of targetPaths) {
            const rel = relativePathInside(library.rootPath, mapPath);
            if (rel === null) continue;
            const backupDir = await backupDirFor(library.id, rel);
            targets.push({ mapPath, backupDir });
        }

        const sourceMeta = optionsRef.current.chart.metadata;
        const summary = await batchApplyMetadata(
            tauriFs,
            targets,
            sourceMeta,
            fields,
            new Date(),
            batchOptions,
        );

        // Refresh matching cached Library Explorer entries in memory
        if (summary.updatedPaths.length > 0) {
            recordWritten(library.id, summary.updatedPaths);
            const updatedSet = new Set(
                summary.updatedPaths.map((p) => p.toLowerCase()),
            );
            const nextMaps = libraryMapsRef.current.map((entry) => {
                if (!updatedSet.has(entry.mapPath.toLowerCase())) return entry;
                return {
                    ...entry,
                    ...(fields.includes("title")
                        ? { title: sourceMeta.title }
                        : {}),
                    ...(fields.includes("artist")
                        ? { artist: sourceMeta.artist }
                        : {}),
                    ...(fields.includes("mapper")
                        ? { mapper: sourceMeta.mapper }
                        : {}),
                };
            });
            setLibraryMaps(nextMaps);
            scheduleSaveLibraryCache(nextMaps);
            syncLibraryFingerprint(library);
        }

        return summary;
    }

    async function handleBatchEditLibrarySets(
        editableSets: readonly BeatmapSetGroup[],
        patch: LibraryMetadataBatchPatch,
        onProgress: (p: BatchLibraryProgress) => void,
    ): Promise<BatchLibrarySummary> {
        const active = optionsRef.current.session;
        const activePathLower = active?.mapPath.toLowerCase() ?? null;
        const activeIsDirty = optionsRef.current.dirty;

        // The .ssc copies the Library hides get the same metadata: otherwise
        // the game, which reads the .ssc first, would keep showing the old one
        const twinPaths = new Map<string, Set<string>>();
        let twinError: string | null = null;
        try {
            const smPaths = editableSets
                .flatMap((set) => set.difficulties.map((d) => d.mapPath))
                .filter((p) => p.toLowerCase().endsWith(".sm"));
            const twins: SmTwin[] = await findSmTwins([...new Set(smPaths)]);
            for (const { smPath, twin } of twins) {
                const known = twinPaths.get(smPath);
                if (known) known.add(twin.mapPath);
                else twinPaths.set(smPath, new Set([twin.mapPath]));
            }
        } catch (e) {
            twinError = `Could not look for .ssc copies: ${e instanceof Error ? e.message : String(e)}`;
        }

        const targets: BatchLibraryTarget[] = [];
        const touchedLibraryIds = new Set<string>();

        for (const set of editableSets) {
            const lib = libraries.find((l) => l.id === set.libraryId);
            if (!lib) continue;
            const mapPaths = new Set<string>();
            for (const diff of set.difficulties) {
                mapPaths.add(diff.mapPath);
                for (const twin of twinPaths.get(diff.mapPath) ?? []) {
                    mapPaths.add(twin);
                }
            }
            for (const mapPath of mapPaths) {
                const isReadOnly = lib.kind === "osu-lazer";
                const isActive =
                    activePathLower !== null &&
                    mapPath.toLowerCase() === activePathLower;
                const rel = relativePathInside(lib.rootPath, mapPath);
                if (rel === null) continue;
                const backupDir = await backupDirFor(lib.id, rel);
                targets.push({
                    mapPath,
                    backupDir,
                    libraryId: lib.id,
                    readOnly: isReadOnly,
                    skipActiveDirty: isActive && activeIsDirty,
                });
            }
        }

        const summary = await batchEditLibraryMetadata(
            tauriFs,
            targets,
            patch,
            new Date(),
            async (prog) => {
                onProgress(prog);
                if (prog.processed % 4 === 0) {
                    await new Promise<void>((r) => window.setTimeout(r, 0));
                }
            },
        );

        if (summary.updatedFiles.length > 0) {
            const byPath = new Map(
                summary.updatedFiles.map((f) => [f.mapPath.toLowerCase(), f]),
            );
            for (const f of summary.updatedFiles) {
                touchedLibraryIds.add(f.libraryId);
            }
            for (const libId of touchedLibraryIds) {
                recordWritten(
                    libId,
                    summary.updatedFiles
                        .filter((f) => f.libraryId === libId)
                        .map((f) => f.mapPath),
                );
            }

            const nextMaps = libraryMapsRef.current.map((entry) => {
                const upd = byPath.get(entry.mapPath.toLowerCase());
                if (!upd) return entry;
                return {
                    ...entry,
                    ...(upd.artist !== undefined ? { artist: upd.artist } : {}),
                    ...(upd.mapper !== undefined ? { mapper: upd.mapper } : {}),
                };
            });
            setLibraryMaps(nextMaps);
            scheduleSaveLibraryCache(nextMaps);

            for (const libId of touchedLibraryIds) {
                const lib = libraries.find((l) => l.id === libId);
                if (lib) syncLibraryFingerprint(lib);
            }

            // If the open clean session was modified on disk, silently sync it in memory
            if (
                active &&
                !activeIsDirty &&
                activePathLower &&
                byPath.has(activePathLower)
            ) {
                try {
                    await optionsRef.current.reloadCleanActiveMap(active);
                } catch {
                    // External watcher will offer reload if silent sync fails
                }
            }
        }

        return twinError === null
            ? summary
            : { ...summary, errors: [...summary.errors, twinError] };
    }

    const addLibraryModalProps: ComponentProps<typeof AddLibraryModal> | null =
        addLibraryOpen
            ? {
                  kind: newLibKind,
                  path: newLibPath,
                  name: newLibName,
                  onChangeKind: setNewLibKind,
                  onChangeName: setNewLibName,
                  onPickFolder: () => void pickNewLibraryFolder(),
                  onConfirm: () => void confirmAddLibrary(),
                  onCancel: () => setAddLibraryOpen(false),
              }
            : null;

    const batchMetadataModalProps: ComponentProps<
        typeof BatchMetadataModal
    > | null =
        batchLibrarySets !== null
            ? {
                  sets: batchLibrarySets,
                  onApply: handleBatchEditLibrarySets,
                  onClose: () => setBatchLibrarySets(null),
              }
            : null;

    const libraryViewProps: UseLibraryResult["libraryViewProps"] = {
        libraries,
        maps: libraryMaps,
        libraryLoaded,
        initialLibraryId: explorerLibraryId,
        scanning,
        scanProgress,
        scansWaiting,
        scanError,
        focusSet: explorerFocusSet,
        // Once only: opening the Library again must not focus it again
        onFocusSetHandled: () => setExplorerFocusSet(null),
        viewStateRef: libraryViewStateRef,
        autoPreviewDiff: settings.libraryAutoPreviewDiff,
        refreshNotice: libraryRefreshNotice,
        sortBy: settings.librarySortBy,
        randomSeed: libraryRandomSeed,
        onBatchEditSets: (sets) => setBatchLibrarySets(sets),
        onChangeSortBy: (next) => setSetting("librarySortBy", next),
        onReshuffleRandom: () => reshuffleRandomSeed(),
        onDismissRefreshNotice: () => showLibraryRefreshNotice(null),
        onChangeLibraryFilter: setExplorerLibraryId,
        onOpenFolder: (mapPath) => void handleOpenFolder(mapPath, true),
        onDeleteSet: (set, onDeleting) =>
            void handleDeleteBeatmapSet(set, onDeleting),
        onDeleteDifficulty: (diff, set) =>
            void handleDeleteDifficulty(diff, set),
        onDeleteDifficulties: (items) => void handleDeleteDifficulties(items),
        onAddLibrary: () => void addLibraryFolder(),
        onRescan: () => rescanAllLibraries(),
        pinnedMaps,
        // Every difficulty of the set, not just the ones the view shows
        onTogglePinSet: (set) => {
            const all = libraryMapsRef.current.filter(
                (m) => setPinKey(m) === set.id,
            );
            setPinnedMaps((prev) => togglePinnedSet(prev, set.id, all));
        },
        onTogglePinDiff: (diff) => {
            const setId = setPinKey(diff);
            const all = libraryMapsRef.current.filter(
                (m) => setPinKey(m) === setId,
            );
            setPinnedMaps((prev) => togglePinnedDiff(prev, diff, all));
        },
    };

    const homeViewLibraryProps: UseLibraryResult["homeViewLibraryProps"] = {
        libraries,
        libraryMaps,
        libraryLoaded,
        recentMaps,
        scanning,
        scanProgress,
        scansWaiting,
        scanError,
        onAddLibrary: () => void addLibraryFolder(),
        onRescan: () => rescanAllLibraries(),
        // Without a library: the last one shown
        onOpenExplorer: (libId) => {
            if (libId !== undefined) setExplorerLibraryId(libId);
            navigateTo("library");
        },
        onRemoveRecents: removeRecents,
    };

    const optionsLibraryProps: UseLibraryResult["optionsLibraryProps"] = {
        libraries,
        libraryMaps,
        editableLibraries,
        defaultTargetLibraryId,
        scanning,
        scanProgress,
        scanError,
        refreshNotice: libraryRefreshNotice,
        onToggleHideLazerStableLinks: (hide) =>
            void handleToggleHideLazerStableLinks(hide),
        onChangeDefaultTargetLibrary: setDefaultTargetLibraryId,
        onAddLibrary: () => void addLibraryFolder(),
        onRescanLibraries: () => rescanAllLibraries(),
        onRescanLibrary: (id) => void rescanSingleLibrary(id),
        onRemoveLibrary: (id) => void removeLibrary(id),
        onOpenLibraryFolder: (rootPath) =>
            void handleOpenFolder(rootPath, false),
    };

    return {
        libraries,
        libraryMaps,
        editableLibraries,
        scanning,
        defaultTargetLibraryId,
        setDefaultTargetLibraryId,
        setSetting,
        addLibraryEntry,
        upsertLibraryEntries,
        syncLibraryFingerprint,
        recordRecent,
        recordWritten,
        revealSetInExplorer,
        reshuffleRandomSeed,
        rescanLibraries: () => rescanAllLibraries(),
        addLibraryFolder,
        handleToggleHideLazerStableLinks,
        handleOpenFolder,
        loadSiblingMaps,
        applyBatchMetadataToSet,
        isAddLibraryOpen: () => addLibraryOpenRef.current,
        isBatchMetadataOpen: () => batchLibraryOpenRef.current,
        addLibraryModalProps,
        batchMetadataModalProps,
        libraryViewProps,
        homeViewLibraryProps,
        optionsLibraryProps,
    };
}
