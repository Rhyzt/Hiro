import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type SetStateAction,
} from "react";
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import {
    changedLibraryMapPaths,
    computeLibraryDelta,
    createLibrarySource,
    ensureHiroLibrary,
    nextRandomSeed,
    recordRecentMap,
    removeRecentMaps,
    removeLibraryMapByPath,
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
import type { Chart } from "../core/model";
import { dirName, relativePathInside } from "../core/openMap";
import type { Settings } from "../core/settings";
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
    loadSavedRecents,
    saveDefaultTargetLibrary,
    saveLibrariesToStorage,
    saveRecentsToStorage,
    type AppView,
    type Session,
} from "./storage";

export interface UseLibraryOptions {
    settings: Settings;
    setSettings: Dispatch<SetStateAction<Settings>>;
    view: AppView;
    navigateTo: (next: AppView) => void;
    session: Session | null;
    dirty: boolean;
    chart: Chart;
    closeActiveMap: (returnToHub: boolean) => void;
    pruneMapAudioOffsets: (mapPaths: readonly string[]) => void;
    reloadCleanActiveMap: (active: Session) => Promise<void>;
}

type LibraryViewOwnedKey =
    | "libraries"
    | "maps"
    | "initialLibraryId"
    | "scanning"
    | "scanProgress"
    | "scanError"
    | "focusSet"
    | "hideLazerStableLinks"
    | "autoPreviewSet"
    | "autoPreviewDiff"
    | "refreshNotice"
    | "sortBy"
    | "randomSeed"
    | "onBatchEditSets"
    | "onChangeSortBy"
    | "onReshuffleRandom"
    | "onDismissRefreshNotice"
    | "onChangeAutoPreviewSet"
    | "onChangeAutoPreviewDiff"
    | "onToggleHideLazerStableLinks"
    | "onChangeLibraryFilter"
    | "onOpenFolder"
    | "onDeleteSet"
    | "onDeleteDifficulty"
    | "onAddLibrary"
    | "onRescan";

type HomeViewOwnedKey =
    | "libraries"
    | "libraryMaps"
    | "recentMaps"
    | "scanning"
    | "scanProgress"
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
    const [recentMaps, setRecentMaps] =
        useState<RecentMapEntry[]>(loadSavedRecents);
    const [scanning, setScanning] = useState(false);
    const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
    const [scanError, setScanError] = useState<string | null>(null);

    const [libraryRefreshNotice, setLibraryRefreshNotice] = useState<
        string | null
    >(null);
    const libraryRefreshTimerRef = useRef<number | null>(null);
    const libraryFingerprintsRef = useRef<Record<string, string>>({});
    const lastLibraryCheckRef = useRef<number>(0);
    const scanningRef = useRef(scanning);
    scanningRef.current = scanning;
    const librariesRef = useRef(libraries);
    librariesRef.current = libraries;
    const libraryMapsRef = useRef(libraryMaps);
    libraryMapsRef.current = libraryMaps;

    const [defaultTargetLibraryId, setDefaultTargetLibraryId] = useState<
        string | null
    >(loadDefaultTargetLibrary);
    const [explorerFocusSet, setExplorerFocusSet] = useState<{
        libraryId: string;
        folderName: string;
        nonce: number;
    } | null>(null);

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

    async function rescanLibraries(
        targets: readonly LibrarySource[],
        hideLazerLinks: boolean = settings.hideLazerStableLinks,
        options?: { silent?: boolean },
    ) {
        if (targets.length === 0) {
            setLibraryMaps([]);
            setScanError(null);
            setScanProgress(null);
            libraryFingerprintsRef.current = {};
            await saveLibraryCache([], {});
            return;
        }
        const prevMaps = libraryMapsRef.current;
        setScanning(true);
        setScanError(null);
        setScanProgress(null);
        try {
            const [{ maps, errors }, fingerprints] = await Promise.all([
                scanAllLibraries(
                    targets,
                    (progress) => setScanProgress(progress),
                    { hideLazerStableLinks: hideLazerLinks },
                ),
                getLibraryFingerprints(targets),
            ]);
            const delta = computeLibraryDelta(prevMaps, maps);
            libraryFingerprintsRef.current = fingerprints;
            setLibraryMaps(maps);
            invalidateThumbnails(changedLibraryMapPaths(prevMaps, maps));
            setScanError(errors.length > 0 ? errors.join(" | ") : null);
            await saveLibraryCache(maps, fingerprints);
            if (!options?.silent) {
                const notice = formatLibraryDeltaMessage(
                    delta.added,
                    delta.removed,
                    maps.length,
                    { automatic: false },
                );
                if (notice) showLibraryRefreshNotice(notice);
            }
        } catch (e) {
            setScanError(e instanceof Error ? e.message : String(e));
        } finally {
            setScanning(false);
            setScanProgress(null);
        }
    }

    async function scanSingleLibraryAndMerge(
        target: LibrarySource,
        hideLazerLinks: boolean = settings.hideLazerStableLinks,
        scanOptions?: { manual?: boolean },
    ) {
        const prevMaps = libraryMapsRef.current;
        setScanning(true);
        setScanError(null);
        setScanProgress({
            libraryId: target.id,
            libraryName: target.name,
            foldersScanned: 0,
            filesChecked: 0,
            maniaFound: 0,
        });
        try {
            const [{ entries }, fp] = await Promise.all([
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
                    { hideLazerStableLinks: hideLazerLinks },
                ),
                getLibraryFingerprint(target),
            ]);
            const nextMaps = [
                ...prevMaps.filter((m) => m.libraryId !== target.id),
                ...entries,
            ];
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
            const notice = formatLibraryDeltaMessage(
                delta.added,
                delta.removed,
                nextMaps.length,
                { automatic: !scanOptions?.manual, scopeLabel: target.name },
            );
            if (notice) showLibraryRefreshNotice(notice);
        } catch (e) {
            setScanError(
                `${target.name}: ${e instanceof Error ? e.message : String(e)}`,
            );
        } finally {
            setScanning(false);
            setScanProgress(null);
        }
    }

    const hideLazerStableLinksRef = useRef(settings.hideLazerStableLinks);
    hideLazerStableLinksRef.current = settings.hideLazerStableLinks;

    async function checkAndRefreshStaleLibraries(
        targets: readonly LibrarySource[],
        force: boolean = false,
    ) {
        if (scanningRef.current || targets.length === 0) return;
        const now = Date.now();
        if (!force && now - lastLibraryCheckRef.current < 3000) return;
        lastLibraryCheckRef.current = now;

        const freshFps = await getLibraryFingerprints(targets);
        const knownFps = libraryFingerprintsRef.current;
        const stale = targets.filter(
            (lib) =>
                freshFps[lib.id] !== undefined &&
                freshFps[lib.id] !== knownFps[lib.id],
        );
        if (stale.length === 0) return;

        const prevMaps = libraryMapsRef.current;
        const staleIds = new Set(stale.map((l) => l.id));
        setScanning(true);
        setScanError(null);
        setScanProgress(null);
        try {
            const { maps: rescanned, errors } = await scanAllLibraries(
                stale,
                (progress) => setScanProgress(progress),
                { hideLazerStableLinks: hideLazerStableLinksRef.current },
            );
            const nextMaps = [
                ...prevMaps.filter((m) => !staleIds.has(m.libraryId)),
                ...rescanned,
            ];
            const delta = computeLibraryDelta(prevMaps, nextMaps, staleIds);
            const mergedFps = {
                ...libraryFingerprintsRef.current,
                ...freshFps,
            };
            libraryFingerprintsRef.current = mergedFps;
            setLibraryMaps(nextMaps);
            invalidateThumbnails(changedLibraryMapPaths(prevMaps, nextMaps));
            if (errors.length > 0) setScanError(errors.join(" | "));
            await saveLibraryCache(nextMaps, mergedFps);

            const scopeLabel = stale.length === 1 ? stale[0].name : "Libraries";
            const notice = formatLibraryDeltaMessage(
                delta.added,
                delta.removed,
                nextMaps.length,
                { automatic: true, scopeLabel },
            );
            if (notice) showLibraryRefreshNotice(notice);
        } catch {
            // Keep cached maps intact if background check fails transiently
        } finally {
            setScanning(false);
            setScanProgress(null);
        }
    }

    const checkAndRefreshStaleLibrariesRef = useRef(
        checkAndRefreshStaleLibraries,
    );
    checkAndRefreshStaleLibrariesRef.current = checkAndRefreshStaleLibraries;

    async function handleToggleHideLazerStableLinks(hide: boolean) {
        setSetting("hideLazerStableLinks", hide);
        const lazerLibs = libraries.filter((l) => l.kind === "osu-lazer");
        for (const lib of lazerLibs) {
            await scanSingleLibraryAndMerge(lib, hide);
        }
    }

    // Ensure built-in Hiro Workspace exists, then load cached index and check for changes
    useEffect(() => {
        let cancelled = false;
        async function hydrateLibraryIndex() {
            const mapsDir = await hiroMapsDir();
            await tauriFs.makeDir(mapsDir);
            if (cancelled) return;

            const merged = ensureHiroLibrary(loadSavedLibraries(), mapsDir);
            setLibraries(merged);

            const cached = await loadLibraryCacheState(merged);
            if (cancelled) return;
            if (cached && cached.maps.length > 0) {
                setLibraryMaps(cached.maps);
                libraryFingerprintsRef.current = cached.fingerprints;
                void checkAndRefreshStaleLibrariesRef.current(merged, true);
                return;
            }
            await rescanLibraries(merged, hideLazerStableLinksRef.current, {
                silent: true,
            });
        }
        void hydrateLibraryIndex();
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
        setLibraryMaps((prev) => {
            let next = prev;
            for (const entry of entries) {
                next = upsertLibraryMap(next, entry);
            }
            if (upsertOptions?.immediate) {
                void saveLibraryCache(next);
            } else {
                scheduleSaveLibraryCache(next);
            }
            return next;
        });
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

    async function rescanSingleLibrary(id: string) {
        if (scanningRef.current) return;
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
            await message("That folder is already registered as a library.", {
                title: "Hiro",
                kind: "info",
            });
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
            await message(
                "Hiro Workspace is Hiro's built-in folder and cannot be removed.",
                { title: "Hiro", kind: "info" },
            );
            return;
        }
        const confirmed = await ask(
            `Remove "${target.name}" from Hiro? Your files on disk will not be touched.`,
            { title: "Hiro", kind: "warning" },
        );
        if (!confirmed) return;

        const nextLibraries = libraries.filter((l) => l.id !== id);
        setLibraries(nextLibraries);
        if (explorerLibraryId === id) setExplorerLibraryId("all");
        if (defaultTargetLibraryId === id) setDefaultTargetLibraryId(null);
        const remainingMaps = libraryMaps.filter((m) => m.libraryId !== id);
        setLibraryMaps(remainingMaps);
        await saveLibraryCache(remainingMaps);
    }

    async function handleOpenFolder(targetPath: string, isMapFile: boolean) {
        try {
            const pathToOpen = isMapFile ? dirName(targetPath) : targetPath;
            await openInFileManager(pathToOpen);
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        }
    }

    async function handleDeleteBeatmapSet(set: BeatmapSetGroup) {
        const lib = libraries.find((l) => l.id === set.libraryId);
        const firstMapPath = set.difficulties[0]?.mapPath;
        if (!lib || !firstMapPath) return;

        const diffCount = set.difficulties.length;
        const confirmed = await ask(
            `Permanently delete the entire beatmapset folder "${set.folderName}" from ${lib.name}?\n\n` +
                `This will delete ${diffCount} ${diffCount === 1 ? "difficulty" : "difficulties"} along with its audio, background, and hitsounds. This cannot be undone.`,
            { title: "Hiro — Delete Beatmapset", kind: "warning" },
        );
        if (!confirmed) return;

        const removedPaths = set.difficulties.map((d) => d.mapPath);
        const activeClosed =
            session !== null &&
            removedPaths.some(
                (p) => p.toLowerCase() === session.mapPath.toLowerCase(),
            );
        if (activeClosed) {
            closeActiveMap(false);
        }

        // Optimistic UI update so the deleted set disappears immediately
        const prevMaps = libraryMapsRef.current;
        const nextMaps = removeLibrarySetMaps(
            prevMaps,
            set.libraryId,
            set.folderName,
        );
        libraryMapsRef.current = nextMaps;
        setLibraryMaps(nextMaps);
        setRecentMaps((prev) => removeRecentMapsByPaths(prev, removedPaths));
        pruneMapAudioOffsets(removedPaths);
        // A re-import can reuse the same folder and file names
        invalidateThumbnails(removedPaths);

        try {
            await deleteBeatmapsetFolder(lib.rootPath, firstMapPath);
            scheduleSaveLibraryCache(libraryMapsRef.current);
            syncLibraryFingerprint(lib);
        } catch (e) {
            libraryMapsRef.current = prevMaps;
            setLibraryMaps(prevMaps);
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        }
    }

    async function handleDeleteDifficulty(
        diff: LibraryMapEntry,
        set: BeatmapSetGroup,
    ) {
        const lib = libraries.find((l) => l.id === set.libraryId);
        if (!lib) return;

        const confirmed = await ask(
            `Permanently delete the difficulty [${diff.diffName}] (${diff.keyCount}K) from "${set.title}"?\n\n` +
                "Only this .osu file will be removed; other difficulties and media files will be kept.",
            { title: "Hiro — Delete Difficulty", kind: "warning" },
        );
        if (!confirmed) return;

        if (
            session !== null &&
            session.mapPath.toLowerCase() === diff.mapPath.toLowerCase()
        ) {
            closeActiveMap(false);
        }

        const prevMaps = libraryMapsRef.current;
        const nextMaps = removeLibraryMapByPath(prevMaps, diff.mapPath);
        libraryMapsRef.current = nextMaps;
        setLibraryMaps(nextMaps);
        setRecentMaps((prev) => removeRecentMapsByPaths(prev, [diff.mapPath]));
        invalidateThumbnail(diff.mapPath);

        try {
            await deleteOsuFile(lib.rootPath, diff.mapPath);
            scheduleSaveLibraryCache(libraryMapsRef.current);
            syncLibraryFingerprint(lib);
        } catch (e) {
            libraryMapsRef.current = prevMaps;
            setLibraryMaps(prevMaps);
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        }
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

        const targets: BatchLibraryTarget[] = [];
        const touchedLibraryIds = new Set<string>();

        for (const set of editableSets) {
            const lib = libraries.find((l) => l.id === set.libraryId);
            if (!lib) continue;
            for (const diff of set.difficulties) {
                const isReadOnly = lib.kind === "osu-lazer";
                const isActive =
                    activePathLower !== null &&
                    diff.mapPath.toLowerCase() === activePathLower;
                const rel = relativePathInside(lib.rootPath, diff.mapPath);
                if (rel === null) continue;
                const backupDir = await backupDirFor(lib.id, rel);
                targets.push({
                    mapPath: diff.mapPath,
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

        return summary;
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
        initialLibraryId: explorerLibraryId,
        scanning,
        scanProgress,
        scanError,
        focusSet: explorerFocusSet,
        hideLazerStableLinks: settings.hideLazerStableLinks,
        autoPreviewSet: settings.libraryAutoPreviewSet,
        autoPreviewDiff: settings.libraryAutoPreviewDiff,
        refreshNotice: libraryRefreshNotice,
        sortBy: settings.librarySortBy,
        randomSeed: libraryRandomSeed,
        onBatchEditSets: (sets) => setBatchLibrarySets(sets),
        onChangeSortBy: (next) => setSetting("librarySortBy", next),
        onReshuffleRandom: () => reshuffleRandomSeed(),
        onDismissRefreshNotice: () => showLibraryRefreshNotice(null),
        onChangeAutoPreviewSet: (enabled) =>
            setSetting("libraryAutoPreviewSet", enabled),
        onChangeAutoPreviewDiff: (enabled) =>
            setSetting("libraryAutoPreviewDiff", enabled),
        onToggleHideLazerStableLinks: (hide) =>
            void handleToggleHideLazerStableLinks(hide),
        onChangeLibraryFilter: setExplorerLibraryId,
        onOpenFolder: (mapPath) => void handleOpenFolder(mapPath, true),
        onDeleteSet: (set) => void handleDeleteBeatmapSet(set),
        onDeleteDifficulty: (diff, set) =>
            void handleDeleteDifficulty(diff, set),
        onAddLibrary: () => void addLibraryFolder(),
        onRescan: () => void rescanLibraries(libraries),
    };

    const homeViewLibraryProps: UseLibraryResult["homeViewLibraryProps"] = {
        libraries,
        libraryMaps,
        recentMaps,
        scanning,
        scanProgress,
        onOpenExplorer: (libId = "all") => {
            setExplorerLibraryId(libId);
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
        onRescanLibraries: () => void rescanLibraries(libraries),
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
        revealSetInExplorer,
        reshuffleRandomSeed,
        rescanLibraries: () => void rescanLibraries(libraries),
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
