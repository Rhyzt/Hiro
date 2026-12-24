import {
    useEffect,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type SetStateAction,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message, open } from "@tauri-apps/plugin-dialog";
import {
    convertChart,
    convertTargetFor,
    type ConvertibleFormat,
} from "../core/convertChart";
import {
    copyDestinations,
    isChartFileName,
    isolateSmChart,
    type CopyScope,
} from "../core/copyToLibrary";
import {
    detectChartFormat,
    parseChartText,
    resolvedChartIndex,
    serializeChartText,
    type ChartParseOptions,
} from "../core/formats/chartFormat";
import { parseOsu, writeOsu } from "../core/formats/osu";
import { parseSmCharts } from "../core/formats/sm";
import {
    classifyImportPath,
    finalizeExtractedPackage,
    importedEntry,
    indexImportedChartSource,
    prepareNativeChartImport,
} from "../core/importPackage";
import {
    chartToLibraryEntry,
    findLibraryForPath,
    folderBaseName,
    HIRO_LIBRARY_ID,
    mapEntryKey,
    type BeatmapSetGroup,
    type LibraryMapEntry,
    type LibrarySource,
    type RecentMapEntry,
} from "../core/library";
import { chartFormat, type Chart } from "../core/model";
import {
    buildChartFileName,
    buildOsuFileName,
    buildSetFolderName,
    createNewChart,
    isAudioFilePath,
    isImageFilePath,
} from "../core/newChart";
import {
    appendSmOrSscDifficultyOnDisk,
    buildSiblingDifficultyChart,
} from "../core/newDifficulty";
import { dirName, joinPath } from "../core/openMap";
import {
    buildRateAudioFileName,
    isUnityRate,
    scaleOsuChartForRate,
} from "../core/rateChart";
import type { AssetToTrash, SetAssetScan } from "../core/unusedAssets";
import {
    cloneLazerBeatmapset,
    copyToLibrary,
    createConvertedSet,
    createNewOsuMap,
    createRateAudiosMp3,
    createSiblingOsuDifficulty,
    extractChartPackage,
    importChartSource,
    readExternalChartText,
    resolveSongDestination,
    scanUnusedAssets,
    tauriFs,
    trashUnusedAssets,
} from "../platform/tauriFs";
import type {
    ConvertFormatModal,
    ConvertFormatSubmission,
} from "../ui/ConvertFormatModal";
import type { CopyToLibraryModal } from "../ui/CopyToLibraryModal";
import type { ExportModalProps } from "../ui/ExportModal";
import type { HomeView } from "../ui/HomeView";
import { ImportTargetModal } from "../ui/ImportTargetModal";
import type { LibraryView } from "../ui/LibraryView";
import { LazerCopyModal } from "../ui/LazerCopyModal";
import {
    type DroppedMediaPayload,
    type NewChartModal,
    type NewChartSubmission,
} from "../ui/NewChartModal";
import type {
    NewDifficultyModal,
    NewDifficultySubmission,
} from "../ui/NewDifficultyModal";
import type {
    RateCreatorModal,
    RateGenerationProgress,
    RateGenerationSummary,
} from "../ui/RateCreatorModal";
import type { UnusedFilesModal } from "../ui/UnusedFilesModal";
import { confirmDialog, isConfirmOpen } from "./confirmDialog";
import { isCollabGuestSession, type AppView, type Session } from "./storage";
import type { UseLibraryResult } from "./useLibrary";

// Shown in the unsaved changes prompt: "Save changes before …?"
const OPEN_ANOTHER_MAP = "opening another map";

// One .osu chart the rate creator writes rates for
interface RateTarget {
    library: LibrarySource;
    mapPath: string;
    chart: Chart;
}

// A set to copy to another library, and the chart it was asked from
interface CopyTarget {
    mapPath: string;
    chartIndex?: number;
    title: string;
    artist: string;
    diffName: string;
    keyCount: number;
    // The open map: its name on screen may not be saved yet
    fromEditor?: boolean;
    // Every chart file of the folder
    chartFiles: string[];
}

function isSameFolder(mapPathA: string, mapPathB: string): boolean {
    const key = (p: string) => dirName(p).replace(/\\/g, "/").toLowerCase();
    return key(mapPathA) === key(mapPathB);
}

export type OpenMapByPath = (
    library: LibrarySource,
    mapPath: string,
    options?: ChartParseOptions & { entryKey?: string },
) => Promise<Chart | null>;

export interface UseWorkspaceFlowsOptions {
    view: AppView;
    setView: Dispatch<SetStateAction<AppView>>;
    navigateTo: (next: AppView) => void;
    session: Session | null;
    chart: Chart;
    // The open map has changes that are not on disk
    dirty: boolean;
    library: Pick<
        UseLibraryResult,
        | "libraries"
        | "editableLibraries"
        | "defaultTargetLibraryId"
        | "setDefaultTargetLibraryId"
        | "upsertLibraryEntries"
        | "syncLibraryFingerprint"
        | "revealSetInExplorer"
    >;
    onOpenMap: OpenMapByPath;
    guardUnsaved: (action: () => void, reason?: string) => void;
    onActiveSmTextChanged: (mapPath: string, updatedText: string) => void;
    withSaveLock: <T>(
        write: (active: Session | null) => Promise<T>,
    ) => Promise<T>;
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
    seedImportedMapOffsets: (
        mapPaths: readonly string[],
        sourceGameKind: string,
        targetLibraryKind: string,
    ) => void;
    // The open map was converted to a new file: copies what Hiro keeps about
    // it outside of the file (sections, offset…)
    onMapConverted: (
        source: Session,
        convertedPath: string,
        targetLibraryKind: string,
        sections: Chart["sections"],
    ) => void;
    // Other mappers are in the collab session
    collabHasOthers: boolean;
    missingAudioOpen: boolean;
    onMissingAudioDrop: (drop: { id: number; path: string }) => void;
    onEditorImageDrop: (imagePath: string) => void;
}

export interface UseWorkspaceFlowsResult {
    promptLazerAction: (
        mode: "open" | "clone-only",
        library: LibrarySource,
        info: {
            mapPath: string;
            title: string;
            diffName: string;
            keyCount: number;
        },
    ) => void;
    requestNewChart: () => void;
    openFromFileDialog: () => Promise<void>;
    requestNewDifficulty: () => void;
    openRateCreatorForActive: () => void;
    openExportForActiveSession: () => Promise<void>;
    openCopyForActiveSession: () => Promise<void>;
    requestConvertFormat: () => void;
    canCreateDifficulty: boolean;
    canCreateRates: boolean;
    canConvertFormat: boolean;

    isFlowModalOpen: () => boolean;

    dropOverlayMessage: string | null;

    homeViewFlowProps: Pick<
        ComponentProps<typeof HomeView>,
        "onNewChart" | "onImport" | "onOpenRecent"
    >;
    libraryViewFlowProps: Pick<
        ComponentProps<typeof LibraryView>,
        | "onNewChart"
        | "onImport"
        | "onCreateRatesForDiff"
        | "onCreateRatesForDiffs"
        | "onExportSet"
        | "onOpenMap"
        | "onCloneLazerSet"
        | "onCopyToLibrary"
        | "onFindUnusedFiles"
    >;
    importModalProps: ComponentProps<typeof ImportTargetModal> | null;
    newChartModalProps: ComponentProps<typeof NewChartModal> | null;
    newDifficultyModalProps: ComponentProps<typeof NewDifficultyModal> | null;
    rateCreatorModalProps: ComponentProps<typeof RateCreatorModal> | null;
    exportModalProps: ExportModalProps | null;
    lazerCopyModalProps: ComponentProps<typeof LazerCopyModal> | null;
    copyToLibraryModalProps: ComponentProps<typeof CopyToLibraryModal> | null;
    convertFormatModalProps: ComponentProps<typeof ConvertFormatModal> | null;
    unusedFilesModalProps: ComponentProps<typeof UnusedFilesModal> | null;
}

export function useWorkspaceFlows(
    options: UseWorkspaceFlowsOptions,
): UseWorkspaceFlowsResult {
    const optionsRef = useRef(options);
    optionsRef.current = options;
    const {
        view,
        setView,
        navigateTo,
        session,
        chart,
        dirty,
        library,
        onOpenMap,
        guardUnsaved,
        onActiveSmTextChanged,
        withSaveLock,
        showStageToast,
        seedImportedMapOffsets,
        onMapConverted,
        collabHasOthers,
        missingAudioOpen,
    } = options;
    const {
        libraries,
        editableLibraries,
        defaultTargetLibraryId,
        setDefaultTargetLibraryId,
        upsertLibraryEntries,
        syncLibraryFingerprint,
        revealSetInExplorer,
    } = library;

    const [pendingImportPaths, setPendingImportPaths] = useState<string[]>([]);
    const pendingImportOpenRef = useRef(false);
    pendingImportOpenRef.current = pendingImportPaths.length > 0;
    const [importingPackage, setImportingPackage] = useState(false);
    const [importTargetId, setImportTargetId] =
        useState<string>(HIRO_LIBRARY_ID);
    const [rememberImportTarget, setRememberImportTarget] = useState(false);
    const [importPack, setImportPack] = useState<string | null>(null);
    const [dragOver, setDragOver] = useState(false);
    const dropSeqRef = useRef(0);

    const [newChartOpen, setNewChartOpen] = useState(false);
    const [creatingChart, setCreatingChart] = useState(false);
    const [newChartDrop, setNewChartDrop] =
        useState<DroppedMediaPayload | null>(null);
    const newChartOpenRef = useRef(newChartOpen);
    newChartOpenRef.current = newChartOpen;
    const [newDiffOpen, setNewDiffOpen] = useState(false);
    const [creatingDiff, setCreatingDiff] = useState(false);
    const newDiffOpenRef = useRef(newDiffOpen);
    newDiffOpenRef.current = newDiffOpen;
    // `batch`: every chart to rate when several were selected in the Library
    // (the target itself is batch[0])
    const [rateCreatorTarget, setRateCreatorTarget] = useState<
        | (RateTarget & {
              batch?: readonly RateTarget[];
          })
        | null
    >(null);
    const rateCreatorOpenRef = useRef(false);
    rateCreatorOpenRef.current = rateCreatorTarget !== null;

    const [exportState, setExportState] = useState<{
        setTitle: string;
        sourceDir: string;
        charts: Chart[];
        activeIndex: number;
        loading: boolean;
        loadError: string | null;
    } | null>(null);
    const exportOpenRef = useRef(false);
    exportOpenRef.current = exportState !== null;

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

    const [copyTarget, setCopyTarget] = useState<CopyTarget | null>(null);
    const copyTargetRef = useRef(copyTarget);
    copyTargetRef.current = copyTarget;
    const [copyScope, setCopyScope] = useState<CopyScope>("set");
    const [copyLibraryId, setCopyLibraryId] = useState<string>(HIRO_LIBRARY_ID);
    const [copyPack, setCopyPack] = useState<string | null>(null);
    const [keepOnlineIds, setKeepOnlineIds] = useState(false);
    const [copying, setCopying] = useState(false);

    const [convertOpen, setConvertOpen] = useState(false);
    const convertOpenRef = useRef(convertOpen);
    convertOpenRef.current = convertOpen;
    const [converting, setConverting] = useState(false);

    const [unusedFiles, setUnusedFiles] = useState<{
        library: LibrarySource;
        mapPath: string;
        title: string;
        scan: SetAssetScan | null;
        blocked: string | null;
    } | null>(null);
    const unusedFilesRef = useRef(unusedFiles);
    unusedFilesRef.current = unusedFiles;
    const [deletingUnused, setDeletingUnused] = useState(false);

    // Event handlers registered once would see old values; these refs keep
    // them pointing at the latest ones.
    const viewRef = useRef<AppView>(view);
    viewRef.current = view;
    const sessionRef = useRef(session);
    sessionRef.current = session;
    const chartRef = useRef(chart);
    chartRef.current = chart;
    const missingAudioOpenRef = useRef(missingAudioOpen);
    missingAudioOpenRef.current = missingAudioOpen;

    const activeFormat = chartFormat(chart);

    function isFlowModalOpen(): boolean {
        return (
            rateCreatorOpenRef.current ||
            newChartOpenRef.current ||
            pendingImportOpenRef.current ||
            newDiffOpenRef.current ||
            exportOpenRef.current ||
            pendingLazerRef.current !== null ||
            copyTargetRef.current !== null ||
            convertOpenRef.current ||
            unusedFilesRef.current !== null
        );
    }

    const handleImportPathsRef = useRef(handleImportFilePaths);
    handleImportPathsRef.current = handleImportFilePaths;

    // Allow dragging and dropping a .osu file onto any screen
    useEffect(() => {
        const win = getCurrentWindow();
        const unlisten = win.onDragDropEvent((event) => {
            const payload = event.payload;
            if (isConfirmOpen()) {
                setDragOver(false);
                return;
            }
            if (payload.type === "enter" || payload.type === "over") {
                setDragOver(true);
            } else if (payload.type === "leave") {
                setDragOver(false);
            } else if (payload.type === "drop") {
                setDragOver(false);
                const audioPath = payload.paths.find(isAudioFilePath);
                const bgPath = payload.paths.find(isImageFilePath);

                if (missingAudioOpenRef.current) {
                    if (audioPath) {
                        optionsRef.current.onMissingAudioDrop({
                            id: ++dropSeqRef.current,
                            path: audioPath,
                        });
                    } else {
                        void message(
                            "Drop an audio file (.mp3, .ogg, .wav, .flac, .m4a) to relocate the missing audio.",
                            { title: "Hiro", kind: "info" },
                        );
                    }
                    return;
                }

                // Inside the New Chart modal, attach dropped audio and/or background
                if (newChartOpenRef.current) {
                    if (audioPath || bgPath) {
                        openNewChartWithDropRef.current(audioPath, bgPath);
                    } else {
                        void message(
                            "Drop an audio file (.mp3, .ogg, .wav, .flac, .m4a) or background image (.jpg, .png, .webp) to attach it.",
                            { title: "Hiro", kind: "info" },
                        );
                    }
                    return;
                }

                // Outside modals: charts open/import; audio starts New Chart;
                // images dropped in the Editor set the open map's background.
                const chartPaths = payload.paths.filter(
                    (p) => classifyImportPath(p) !== null,
                );
                if (chartPaths.length > 0) {
                    handleImportPathsRef.current(chartPaths);
                } else if (audioPath) {
                    openNewChartWithDropRef.current(audioPath, bgPath);
                } else if (
                    bgPath &&
                    viewRef.current === "editor" &&
                    sessionRef.current !== null
                ) {
                    optionsRef.current.onEditorImageDrop(bgPath);
                } else {
                    void message(
                        "Drop a beatmap (.osu, .osz, .qp, .qua, .sm, .ssc, .zip), an audio file, or an image in the editor.",
                        { title: "Hiro", kind: "info" },
                    );
                }
            }
        });
        return () => {
            void unlisten.then((stop) => stop());
        };
    }, []);

    // A collab guest's map lives on the host's disk: file-level actions are
    // the host's (the guest can still Save a Copy to Workspace)
    function blockCollabGuest(active: Session): boolean {
        if (!isCollabGuestSession(active)) return false;
        showStageToast(
            "Only the host can do that — use Save a Copy to Workspace first",
            "warn",
        );
        return true;
    }

    async function openExportForActiveSession() {
        const active = sessionRef.current;
        if (!active || blockCollabGuest(active)) return;
        if (active.libraryKind === "osu-lazer") {
            await message(
                "Copy this osu!lazer beatmapset to an editable library first (e.g. Hiro Workspace) to export it with its media files.",
                { title: "Hiro — Export", kind: "info" },
            );
            return;
        }

        const liveChart = chartRef.current;
        const sourceDir = dirName(active.mapPath);
        setExportState({
            setTitle: liveChart.metadata.title || "Untitled",
            sourceDir,
            charts: [liveChart],
            activeIndex: 0,
            loading: true,
            loadError: null,
        });

        try {
            const loaded: Chart[] = [];
            let activeIdx = 0;

            if (active.format === "sm" || active.format === "ssc") {
                const rawText = await tauriFs.readText(active.mapPath);
                const parsedAll = parseSmCharts(rawText);
                for (const item of parsedAll) {
                    if (item.chartIndex === (active.chartIndex ?? 0)) {
                        activeIdx = loaded.length;
                        loaded.push(liveChart);
                    } else {
                        loaded.push(item.chart);
                    }
                }
                if (loaded.length === 0) loaded.push(liveChart);
            } else {
                const ext = `.${active.format}`;
                const files = (await tauriFs.list(sourceDir))
                    .filter((f) => f.toLowerCase().endsWith(ext))
                    .sort((a, b) =>
                        a.localeCompare(b, undefined, {
                            numeric: true,
                            sensitivity: "base",
                        }),
                    );
                const activeNorm = active.mapPath
                    .replace(/\\/g, "/")
                    .toLowerCase();
                let insertedActive = false;

                for (const name of files) {
                    const fullPath = joinPath(sourceDir, name);
                    if (
                        fullPath.replace(/\\/g, "/").toLowerCase() ===
                        activeNorm
                    ) {
                        activeIdx = loaded.length;
                        loaded.push(liveChart);
                        insertedActive = true;
                    } else {
                        try {
                            const text = await tauriFs.readText(fullPath);
                            loaded.push(parseChartText(active.format, text));
                        } catch {
                            // Skip non-mania or unreadable sibling charts
                        }
                    }
                }
                if (!insertedActive) {
                    activeIdx = loaded.length;
                    loaded.push(liveChart);
                }
            }

            setExportState((prev) =>
                prev
                    ? {
                          ...prev,
                          charts: loaded,
                          activeIndex: activeIdx,
                          loading: false,
                      }
                    : null,
            );
        } catch (e) {
            setExportState((prev) =>
                prev
                    ? {
                          ...prev,
                          loading: false,
                          loadError: e instanceof Error ? e.message : String(e),
                      }
                    : null,
            );
        }
    }

    async function openExportForLibrarySet(set: BeatmapSetGroup) {
        const firstDiff = set.difficulties[0];
        if (!firstDiff) return;
        const sourceDir = dirName(firstDiff.mapPath);
        setExportState({
            setTitle: set.title,
            sourceDir,
            charts: [],
            activeIndex: 0,
            loading: true,
            loadError: null,
        });

        try {
            const textCache = new Map<string, string>();
            const loaded: Chart[] = [];
            let activeIdx = 0;
            const active = sessionRef.current;

            for (const diff of set.difficulties) {
                const key = mapEntryKey(diff);
                if (active && active.entryKey === key) {
                    activeIdx = loaded.length;
                    loaded.push(chartRef.current);
                    continue;
                }
                try {
                    let text = textCache.get(diff.mapPath);
                    if (text === undefined) {
                        text = await tauriFs.readText(diff.mapPath);
                        textCache.set(diff.mapPath, text);
                    }
                    const fmt = detectChartFormat(diff.mapPath);
                    const parsed = parseChartText(fmt, text, {
                        chartIndex: diff.chartIndex,
                        keyCount: diff.keyCount,
                        diffName: diff.diffName,
                    });
                    loaded.push(parsed);
                } catch {
                    // Skip unreadable difficulty
                }
            }

            if (loaded.length === 0) {
                throw new Error(
                    "Could not read any playable difficulties from this beatmapset.",
                );
            }

            setExportState((prev) =>
                prev
                    ? {
                          ...prev,
                          charts: loaded,
                          activeIndex: activeIdx,
                          loading: false,
                      }
                    : null,
            );
        } catch (e) {
            setExportState((prev) =>
                prev
                    ? {
                          ...prev,
                          loading: false,
                          loadError: e instanceof Error ? e.message : String(e),
                      }
                    : null,
            );
        }
    }

    // Where new songs of a library go: its songs folder, as a library can be
    // the folder of the game. StepMania keeps them in packs inside it.
    // `indexed` is the library seen from the folder its scanner names them
    // from.
    async function songDestination(
        target: LibrarySource,
        pack: string | null,
    ): Promise<{ root: string; songRoot?: string; indexed: LibrarySource }> {
        const songs = await resolveSongDestination(target, null);
        const indexed = { ...target, rootPath: songs.folderBase };
        if (target.kind !== "stepmania") {
            return { root: songs.targetRoot, indexed };
        }
        const chosen = await resolveSongDestination(target, pack);
        return {
            root: songs.targetRoot,
            songRoot: chosen.targetRoot,
            indexed,
        };
    }

    async function importEntriesIntoLibrary(
        paths: readonly string[],
        targetLibrary: LibrarySource,
        pack: string | null = null,
    ) {
        if (paths.length === 0) return;

        setImportingPackage(true);
        const importedEntries: LibraryMapEntry[] = [];
        const errors: string[] = [];
        const importedWholeDirs = new Set<string>();
        let focusFolderName: string | null = null;
        let singleLooseEntry: LibraryMapEntry | null = null;
        let importedAnyWholeFolder = false;

        try {
            const destination = await songDestination(targetLibrary, pack);
            for (const filePath of paths) {
                const kind = classifyImportPath(filePath);
                if (!kind) continue;

                try {
                    if (kind === "package") {
                        const extracted = await extractChartPackage(
                            filePath,
                            destination.root,
                            destination.songRoot,
                        );
                        const finalized = await finalizeExtractedPackage(
                            tauriFs,
                            destination.indexed,
                            extracted,
                        );
                        seedImportedMapOffsets(
                            finalized.quaMapPaths,
                            "quaver",
                            targetLibrary.kind,
                        );
                        importedEntries.push(...finalized.entries);
                        focusFolderName ??= finalized.folderName;
                    } else {
                        const srcDirKey = dirName(filePath)
                            .replace(/\\/g, "/")
                            .toLowerCase();
                        if (importedWholeDirs.has(srcDirKey)) {
                            continue;
                        }

                        const text = await readExternalChartText(filePath);
                        const prepared = prepareNativeChartImport(
                            filePath,
                            text,
                        );
                        const copied = await importChartSource({
                            sourceChartPath: filePath,
                            targetLibraryRoot:
                                destination.songRoot ?? destination.root,
                            fallbackFolderName: prepared.folderBaseName,
                            referencedAssets: prepared.assetFiles,
                        });
                        if (copied.importedWholeFolder) {
                            importedWholeDirs.add(srcDirKey);
                            importedAnyWholeFolder = true;
                        }

                        const indexed = await indexImportedChartSource(
                            tauriFs,
                            destination.indexed,
                            copied,
                        );
                        seedImportedMapOffsets(
                            indexed.quaMapPaths,
                            "quaver",
                            targetLibrary.kind,
                        );
                        importedEntries.push(...indexed.entries);
                        focusFolderName ??= indexed.folderName;

                        if (
                            !indexed.importedWholeFolder &&
                            indexed.entries.length === 1
                        ) {
                            singleLooseEntry = indexed.entries[0];
                        }
                    }
                } catch (e) {
                    const msg = e instanceof Error ? e.message : String(e);
                    errors.push(`${folderBaseName(filePath)}: ${msg}`);
                }
            }

            if (importedEntries.length > 0) {
                upsertLibraryEntries(importedEntries);
                syncLibraryFingerprint(targetLibrary);

                const openDirectly =
                    paths.length === 1 &&
                    !importedAnyWholeFolder &&
                    importedEntries.length === 1 &&
                    singleLooseEntry !== null;

                if (openDirectly && singleLooseEntry) {
                    const entryToOpen = singleLooseEntry;
                    guardUnsaved(
                        () =>
                            void onOpenMap(targetLibrary, entryToOpen.mapPath, {
                                chartIndex: entryToOpen.chartIndex,
                                keyCount: entryToOpen.keyCount,
                                diffName: entryToOpen.diffName,
                            }),
                        OPEN_ANOTHER_MAP,
                    );
                } else {
                    revealSetInExplorer(targetLibrary.id, focusFolderName);
                    navigateTo("library");
                }
            }

            if (errors.length > 0) {
                await message(errors.join("\n\n"), {
                    title: "Hiro — Import",
                    kind: importedEntries.length > 0 ? "warning" : "error",
                });
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Import",
                kind: "error",
            });
        } finally {
            setImportingPackage(false);
        }
    }

    function handleImportFilePaths(filePaths: readonly string[]) {
        const supported = filePaths.filter(
            (p) => classifyImportPath(p) !== null,
        );

        if (supported.length === 0) return;
        const firstKind = classifyImportPath(supported[0]);
        if (
            supported.length === 1 &&
            firstKind !== null &&
            firstKind !== "package"
        ) {
            const match = findLibraryForPath(libraries, supported[0]);
            if (match) {
                guardUnsaved(
                    () => void onOpenMap(match.library, supported[0]),
                    OPEN_ANOTHER_MAP,
                );
                return;
            }
        }

        const preferred = defaultTargetLibraryId
            ? editableLibraries.find((l) => l.id === defaultTargetLibraryId)
            : undefined;
        // A StepMania library still has to be asked for the pack
        if (preferred && preferred.kind !== "stepmania") {
            void importEntriesIntoLibrary(supported, preferred);
            return;
        }

        const fallbackId =
            preferred?.id ??
            editableLibraries.find((l) => l.id === HIRO_LIBRARY_ID)?.id ??
            editableLibraries[0]?.id ??
            HIRO_LIBRARY_ID;
        setImportTargetId(fallbackId);
        setRememberImportTarget(false);
        setPendingImportPaths(supported);
    }

    async function openFromFileDialog() {
        const defaultRoot =
            libraries.find((l) => l.kind === "osu-stable")?.rootPath ??
            libraries[0]?.rootPath;
        const picked = await open({
            multiple: true,
            ...(defaultRoot ? { defaultPath: defaultRoot } : {}),
            filters: [
                {
                    name: "Charts & Packages",
                    extensions: ["osu", "osz", "qp", "qua", "sm", "ssc", "zip"],
                },
                { name: "osu! beatmap / package", extensions: ["osu", "osz"] },
                { name: "Quaver chart / package", extensions: ["qua", "qp"] },
                { name: "StepMania / Etterna", extensions: ["sm", "ssc"] },
                { name: "ZIP archive", extensions: ["zip"] },
            ],
        });
        if (picked === null) return;
        const paths = Array.isArray(picked) ? picked : [picked];
        handleImportFilePaths(paths);
    }

    function requestNewChart() {
        guardUnsaved(() => {
            setNewChartDrop(null);
            setNewChartOpen(true);
        }, "creating a new chart");
    }

    function openNewChartWithDrop(audioPath?: string, backgroundPath?: string) {
        const payload: DroppedMediaPayload = {
            id: ++dropSeqRef.current,
            ...(audioPath ? { audioPath } : {}),
            ...(backgroundPath ? { backgroundPath } : {}),
        };
        if (newChartOpenRef.current) {
            setNewChartDrop(payload);
            return;
        }
        guardUnsaved(() => {
            setNewChartDrop(payload);
            setNewChartOpen(true);
        }, "creating a new chart");
    }
    const openNewChartWithDropRef = useRef(openNewChartWithDrop);
    openNewChartWithDropRef.current = openNewChartWithDrop;

    async function handleCreateNewChart(sub: NewChartSubmission) {
        const targetLibrary = libraries.find(
            (l) => l.id === sub.targetLibraryId,
        );
        if (!targetLibrary) return;
        if (sub.setAsDefault) {
            setDefaultTargetLibraryId(targetLibrary.id);
        }

        setCreatingChart(true);
        try {
            const audioFile = folderBaseName(sub.audioPath);
            const backgroundFile = sub.backgroundPath
                ? folderBaseName(sub.backgroundPath)
                : undefined;

            const chartToCreate = createNewChart({
                format: sub.format,
                title: sub.title,
                artist: sub.artist,
                mapper: sub.mapper,
                diffName: sub.diffName,
                keyCount: sub.keyCount,
                bpm: sub.bpm,
                meter: sub.meter,
                hp: sub.hp,
                od: sub.od,
                smDifficultySlot: sub.smDifficultySlot,
                smMeter: sub.smMeter,
                audioFile,
                backgroundFile,
            });

            const chartContent = serializeChartText(sub.format, chartToCreate);
            const folderBaseNameStr = buildSetFolderName(
                chartToCreate.metadata.artist,
                chartToCreate.metadata.title,
            );
            const chartFileName = buildChartFileName(
                sub.format,
                chartToCreate.metadata.artist,
                chartToCreate.metadata.title,
                chartToCreate.metadata.mapper,
                chartToCreate.metadata.diffName,
            );

            const destination = await songDestination(
                targetLibrary,
                sub.pack,
            );
            const created = await createNewOsuMap({
                targetLibraryRoot: destination.songRoot ?? destination.root,
                folderBaseName: folderBaseNameStr,
                osuFileName: chartFileName,
                osuContent: chartContent,
                sourceAudioPath: sub.audioPath,
                sourceBgPath: sub.backgroundPath,
            });

            setNewChartOpen(false);

            const isSmFamily = sub.format === "sm" || sub.format === "ssc";
            const opened = await onOpenMap(targetLibrary, created.mapPath, {
                ...(isSmFamily ? { chartIndex: 0 } : {}),
                keyCount: chartToCreate.keyCount,
                diffName: chartToCreate.metadata.diffName,
            });
            if (opened) {
                const resolvedIdx = resolvedChartIndex(opened);
                const entry: LibraryMapEntry = {
                    ...importedEntry(
                        destination.indexed,
                        created.mapPath,
                        created.folderName,
                        opened,
                        Date.now(),
                    ),
                    ...(resolvedIdx !== undefined
                        ? { chartIndex: resolvedIdx }
                        : {}),
                };
                upsertLibraryEntries([entry]);
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setCreatingChart(false);
        }
    }

    function requestNewDifficulty() {
        const active = sessionRef.current;
        if (!active || active.readOnly || blockCollabGuest(active)) return;
        if (active.format === "sm" && chartFormat(chartRef.current) === "ssc") {
            void message(
                "Save your converted .ssc file first (Ctrl+S) before creating a new difficulty inside it.",
                { title: "Hiro — New Difficulty", kind: "info" },
            );
            return;
        }
        setNewDiffOpen(true);
    }

    async function handleCreateSiblingDifficulty(sub: NewDifficultySubmission) {
        const active = sessionRef.current;
        if (!active || active.readOnly) return;
        const targetLibrary = libraries.find((l) => l.id === active.libraryId);
        if (!targetLibrary) return;

        setCreatingDiff(true);
        try {
            const newChart = buildSiblingDifficultyChart(chartRef.current, sub);
            const fmt = active.format;

            if (fmt === "sm" || fmt === "ssc") {
                // Exclusive with saves / autosaves, and checked against the
                // text the session knows: an external edit is reported
                // instead of being silently accepted
                const res = await withSaveLock(async (current) => {
                    if (!current || current.mapPath !== active.mapPath) {
                        throw new Error("The map was closed before the difficulty was added.");
                    }
                    const latest = current;
                    const appended = await appendSmOrSscDifficultyOnDisk(
                        tauriFs,
                        latest.mapPath,
                        latest.backupDir,
                        chartRef.current,
                        newChart,
                        latest.known,
                        new Date(),
                    );
                    // Keep the open session, undo stack, and savedChart aligned
                    // with the updated file so saving later preserves the new diff
                    onActiveSmTextChanged(latest.mapPath, appended.updatedText);
                    return appended;
                });

                const setFolder = folderBaseName(dirName(active.mapPath));
                const entry: LibraryMapEntry = {
                    ...chartToLibraryEntry(
                        targetLibrary,
                        active.mapPath,
                        setFolder,
                        res.parsed.chart,
                    ),
                    chartIndex: res.chartIndex,
                };
                upsertLibraryEntries([entry]);
                syncLibraryFingerprint(targetLibrary);

                setNewDiffOpen(false);
                if (sub.openImmediately) {
                    guardUnsaved(
                        () =>
                            void onOpenMap(targetLibrary, active.mapPath, {
                                chartIndex: res.chartIndex,
                                keyCount: res.parsed.chart.keyCount,
                                diffName: res.parsed.chart.metadata.diffName,
                            }),
                        OPEN_ANOTHER_MAP,
                    );
                } else {
                    showStageToast(
                        `Added [${res.parsed.chart.metadata.diffName}]`,
                        "ok",
                    );
                }
                return;
            }

            // .osu or .qua: create a sibling file in the same beatmapset folder
            const fileName = buildChartFileName(
                fmt,
                newChart.metadata.artist,
                newChart.metadata.title,
                newChart.metadata.mapper,
                newChart.metadata.diffName,
            );
            const content = serializeChartText(fmt, newChart);
            const created = await createSiblingOsuDifficulty({
                currentMapPath: active.mapPath,
                osuFileName: fileName,
                osuContent: content,
            });

            const entry = chartToLibraryEntry(
                targetLibrary,
                created.mapPath,
                created.folderName,
                newChart,
            );
            upsertLibraryEntries([entry]);
            syncLibraryFingerprint(targetLibrary);

            setNewDiffOpen(false);
            if (sub.openImmediately) {
                guardUnsaved(
                    () =>
                        void onOpenMap(targetLibrary, created.mapPath, {
                            keyCount: newChart.keyCount,
                            diffName: newChart.metadata.diffName,
                        }),
                    OPEN_ANOTHER_MAP,
                );
            } else {
                showStageToast(`Created [${newChart.metadata.diffName}]`, "ok");
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — New Difficulty",
                kind: "error",
            });
        } finally {
            setCreatingDiff(false);
        }
    }

    function openRateCreatorForActive() {
        const active = sessionRef.current;
        if (!active || active.readOnly || blockCollabGuest(active)) return;
        if (active.format !== "osu") return;
        const lib = libraries.find((l) => l.id === active.libraryId);
        if (!lib) return;
        setRateCreatorTarget({
            library: lib,
            mapPath: active.mapPath,
            chart: chartRef.current,
        });
    }

    async function openRateCreatorForLibraryDiff(diff: LibraryMapEntry) {
        const lib = libraries.find((l) => l.id === diff.libraryId);
        if (!lib || lib.kind === "osu-lazer") return;
        if (!diff.mapPath.toLowerCase().endsWith(".osu")) return;

        const active = sessionRef.current;
        if (
            active &&
            active.mapPath.toLowerCase() === diff.mapPath.toLowerCase()
        ) {
            setRateCreatorTarget({
                library: lib,
                mapPath: active.mapPath,
                chart: chartRef.current,
            });
            return;
        }

        try {
            const text = await tauriFs.readText(diff.mapPath);
            const parsed = parseOsu(text);
            setRateCreatorTarget({
                library: lib,
                mapPath: diff.mapPath,
                chart: parsed,
            });
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Create Rates",
                kind: "error",
            });
        }
    }

    // Library multi-selection: one rate creator for several .osu charts
    async function openRateCreatorForLibraryDiffs(
        diffs: readonly LibraryMapEntry[],
    ) {
        if (diffs.length === 1) {
            await openRateCreatorForLibraryDiff(diffs[0]);
            return;
        }
        const targets: RateTarget[] = [];
        const errors: string[] = [];
        const active = sessionRef.current;
        for (const diff of diffs) {
            const lib = libraries.find((l) => l.id === diff.libraryId);
            if (!lib || lib.kind === "osu-lazer") continue;
            if (!diff.mapPath.toLowerCase().endsWith(".osu")) continue;
            if (
                active &&
                active.mapPath.toLowerCase() === diff.mapPath.toLowerCase()
            ) {
                targets.push({
                    library: lib,
                    mapPath: active.mapPath,
                    chart: chartRef.current,
                });
                continue;
            }
            try {
                const text = await tauriFs.readText(diff.mapPath);
                targets.push({
                    library: lib,
                    mapPath: diff.mapPath,
                    chart: parseOsu(text),
                });
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                errors.push(`[${diff.diffName}] ${msg}`);
            }
        }
        if (errors.length > 0) {
            await message(errors.join("\n"), {
                title: "Hiro — Create Rates",
                kind: "error",
            });
        }
        if (targets.length === 0) return;
        setRateCreatorTarget({ ...targets[0], batch: targets });
    }

    async function handleGenerateRates(
        rates: number[],
        keepPitch: boolean,
        onProgress: (p: RateGenerationProgress) => void,
    ): Promise<RateGenerationSummary> {
        const current = rateCreatorTarget;
        if (!current) {
            return { createdPaths: [], reusedAudioCount: 0, errors: [] };
        }
        const targets = current.batch ?? [current];
        if (targets.length === 1) {
            return generateRatesForTarget(
                targets[0],
                rates,
                keepPitch,
                onProgress,
            );
        }

        const total: RateGenerationSummary = {
            createdPaths: [],
            reusedAudioCount: 0,
            errors: [],
        };
        for (const target of targets) {
            const label = target.chart.metadata.diffName || "Difficulty";
            const res = await generateRatesForTarget(
                target,
                rates,
                keepPitch,
                (p) => onProgress({ ...p, label }),
            );
            total.createdPaths.push(...res.createdPaths);
            total.reusedAudioCount += res.reusedAudioCount;
            total.errors.push(...res.errors.map((err) => `[${label}] ${err}`));
        }
        return total;
    }

    async function generateRatesForTarget(
        target: RateTarget,
        rates: number[],
        keepPitch: boolean,
        onProgress: (p: RateGenerationProgress) => void,
    ): Promise<RateGenerationSummary> {
        const setDir = dirName(target.mapPath);
        const sourceAudioPath = joinPath(setDir, target.chart.audioFile);
        const createdPaths: string[] = [];
        const createdEntries: LibraryMapEntry[] = [];
        const errors: string[] = [];
        let reusedAudioCount = 0;

        // 1. Decode once & encode all non-1.0x MP3s in parallel in Rust
        const audioByRate = new Map<number, string>();
        const audioErrors = new Map<number, string>();
        const audioJobs = rates
            .filter((r) => !isUnityRate(r))
            .map((r) => ({
                outputFileName: buildRateAudioFileName(
                    target.chart.audioFile,
                    r,
                    keepPitch,
                ),
                rate: r,
                keepPitch,
            }));

        if (audioJobs.length > 0) {
            onProgress({
                current: 1,
                total: rates.length,
                rate: audioJobs[0].rate,
                stage: "audio",
            });
            try {
                const results = await createRateAudiosMp3({
                    sourceAudioPath,
                    destDir: setDir,
                    jobs: audioJobs,
                });
                for (const item of results) {
                    if (item.error) {
                        audioErrors.set(item.rate, item.error);
                    } else {
                        audioByRate.set(item.rate, item.fileName);
                        if (item.reused) reusedAudioCount++;
                    }
                }
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                return {
                    createdPaths: [],
                    reusedAudioCount: 0,
                    errors: [msg],
                };
            }
        }

        // 2. Write each scaled .osu chart
        for (let i = 0; i < rates.length; i++) {
            const rate = rates[i];
            const audioErr = audioErrors.get(rate);
            if (audioErr) {
                errors.push(`${rate.toFixed(2)}x: ${audioErr}`);
                continue;
            }
            // A rate without its own MP3 is reported, never written with the
            // 1.0x audio
            const audioFileName = isUnityRate(rate)
                ? target.chart.audioFile
                : audioByRate.get(rate);
            if (audioFileName === undefined) {
                errors.push(
                    `${rate.toFixed(2)}x: The MP3 for this rate was not created.`,
                );
                continue;
            }
            try {

                onProgress({
                    current: i + 1,
                    total: rates.length,
                    rate,
                    stage: "chart",
                });

                const scaledChart = scaleOsuChartForRate(
                    target.chart,
                    rate,
                    audioFileName,
                    { keepPitch },
                );
                const osuFileName = buildOsuFileName(
                    scaledChart.metadata.artist,
                    scaledChart.metadata.title,
                    scaledChart.metadata.mapper,
                    scaledChart.metadata.diffName,
                );
                const created = await createSiblingOsuDifficulty({
                    currentMapPath: target.mapPath,
                    osuFileName,
                    osuContent: writeOsu(scaledChart),
                });

                createdPaths.push(created.mapPath);
                createdEntries.push(
                    chartToLibraryEntry(
                        target.library,
                        created.mapPath,
                        created.folderName,
                        scaledChart,
                    ),
                );
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                errors.push(`${rate.toFixed(2)}x: ${msg}`);
            }
        }

        if (createdEntries.length > 0) {
            upsertLibraryEntries(createdEntries);
            syncLibraryFingerprint(target.library);
            if (viewRef.current === "editor") {
                showStageToast(
                    `Created ${createdEntries.length} ${createdEntries.length === 1 ? "rate" : "rates"}`,
                    "ok",
                );
            }
        }

        return { createdPaths, reusedAudioCount, errors };
    }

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

    // osu!lazer sets are .osu files
    const lazerDestinations = copyDestinations(editableLibraries, ["set.osu"]);

    // The default destination when it is one of these, else the first
    function preferredLibraryId(among: readonly LibrarySource[]): string {
        const preferred = defaultEditableLibraryId();
        return among.some((l) => l.id === preferred)
            ? preferred
            : (among[0]?.id ?? HIRO_LIBRARY_ID);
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
        setLazerTargetLibId(preferredLibraryId(lazerDestinations));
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
            const destination = await songDestination(targetLibrary, null);
            const cloned = await cloneLazerBeatmapset(
                action.mapPath,
                destination.root,
            );
            const addedEntries: LibraryMapEntry[] = [];
            for (const osuPath of cloned.osuPaths) {
                try {
                    const text = await tauriFs.readText(osuPath);
                    const parsed = parseOsu(text);
                    addedEntries.push(
                        importedEntry(
                            destination.indexed,
                            osuPath,
                            cloned.folderName,
                            parsed,
                            Date.now(),
                        ),
                    );
                } catch {
                    // Skip non-mania diffs
                }
            }
            if (addedEntries.length > 0) {
                upsertLibraryEntries(addedEntries);
                syncLibraryFingerprint(targetLibrary);
            }

            setPendingLazerAction(null);

            if (openAfterClone) {
                await onOpenMap(targetLibrary, cloned.openedMapPath);
                showStageToast(
                    `Copied to ${targetLibrary.name} — ready to edit`,
                    "ok",
                );
            } else {
                revealSetInExplorer(
                    targetLibrary.id,
                    addedEntries[0]?.folderName ?? cloned.folderName,
                );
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

    function destinationsFor(
        target: CopyTarget,
        scope: CopyScope,
    ): LibrarySource[] {
        return copyDestinations(
            editableLibraries,
            scope === "set" ? target.chartFiles : [target.mapPath],
        );
    }

    async function requestCopy(
        source: Omit<CopyTarget, "chartFiles">,
        scope: CopyScope,
    ) {
        const files = await tauriFs
            .list(dirName(source.mapPath))
            .catch((): string[] => []);
        const chartFiles = files.filter(isChartFileName);
        const target: CopyTarget = {
            ...source,
            chartFiles: chartFiles.length > 0 ? chartFiles : [source.mapPath],
        };
        setCopyScope(scope);
        setCopyLibraryId(preferredLibraryId(destinationsFor(target, scope)));
        setCopyPack(null);
        setKeepOnlineIds(false);
        setCopyTarget(target);
    }

    async function openCopyForActiveSession() {
        const active = sessionRef.current;
        if (!active || blockCollabGuest(active)) return;
        const { metadata, keyCount } = chartRef.current;
        if (active.libraryKind === "osu-lazer") {
            const lib = libraries.find((l) => l.id === active.libraryId);
            if (!lib) return;
            promptLazerAction("clone-only", lib, {
                mapPath: active.mapPath,
                title: metadata.title,
                diffName: metadata.diffName,
                keyCount,
            });
            return;
        }
        await requestCopy(
            {
                mapPath: active.mapPath,
                chartIndex: active.chartIndex,
                title: metadata.title || "Untitled",
                artist: metadata.artist,
                diffName: metadata.diffName,
                keyCount,
                fromEditor: true,
            },
            "set",
        );
    }

    async function handleCopyToLibrary() {
        const source = copyTargetRef.current;
        const target = libraries.find((l) => l.id === copyLibraryId);
        if (!source || !target) return;

        setCopying(true);
        try {
            const oneChart = copyScope === "chart";
            const smBytes =
                oneChart && /\.(sm|ssc)$/i.test(source.mapPath)
                    ? await tauriFs.readBytes?.(source.mapPath)
                    : undefined;
            const chartBytes =
                smBytes !== undefined
                    ? isolateSmChart(smBytes, {
                          chartIndex: source.chartIndex,
                          keyCount: source.keyCount,
                          diffName: source.fromEditor
                              ? undefined
                              : source.diffName,
                      })
                    : null;
            const copied = await copyToLibrary({
                sourceMapPath: source.mapPath,
                libraryRoot: target.rootPath,
                libraryKind: target.kind,
                pack: target.kind === "stepmania" ? copyPack : null,
                chartFolderName: oneChart
                    ? buildSetFolderName(source.artist, source.title)
                    : null,
                chartBytes,
                keepOnlineIds,
            });
            const indexed = await indexImportedChartSource(
                tauriFs,
                { ...target, rootPath: copied.folderBase },
                copied,
            ).catch((e: unknown) => {
                throw new Error(
                    `The copy was made in "${copied.folderPath}", but Hiro could not list it: ${e instanceof Error ? e.message : String(e)}`,
                );
            });
            seedImportedMapOffsets(indexed.quaMapPaths, "quaver", target.kind);
            upsertLibraryEntries(indexed.entries);
            syncLibraryFingerprint(target);
            setCopyTarget(null);
            revealSetInExplorer(target.id, indexed.folderName);
            navigateTo("library");

            const notes = [
                ...(copied.missingAssets.length > 0
                    ? [
                          `The chart names files its folder does not have: ${copied.missingAssets.join(", ")}`,
                      ]
                    : []),
                ...(copied.skippedLinks.length > 0
                    ? [
                          `Links to other folders were left out: ${copied.skippedLinks.join(", ")}`,
                      ]
                    : []),
            ];
            if (notes.length > 0) {
                await message(`The copy is ready.\n\n${notes.join("\n\n")}`, {
                    title: "Hiro — Copy to library",
                    kind: "warning",
                });
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Copy to library",
                kind: "error",
            });
        } finally {
            setCopying(false);
        }
    }

    function convertDestinations(target: ConvertibleFormat): LibrarySource[] {
        return copyDestinations(editableLibraries, [`set.${target}`]);
    }

    function requestConvertFormat() {
        const active = sessionRef.current;
        if (!active || active.readOnly || blockCollabGuest(active)) return;
        if (convertTargetFor(chartFormat(chartRef.current)) === null) return;
        setConvertOpen(true);
    }

    async function handleConvertFormat(sub: ConvertFormatSubmission) {
        const active = sessionRef.current;
        const target = convertTargetFor(chartFormat(chartRef.current));
        if (!active || active.readOnly || target === null) return;
        const targetLibrary = convertDestinations(target).find(
            (l) => l.id === sub.libraryId,
        );
        if (!targetLibrary) return;

        setConverting(true);
        try {
            const converted = convertChart(
                chartRef.current,
                target,
                sub.difficulty,
            );
            const { artist, title, diffName } = converted.chart.metadata;
            let mapPath: string;
            let entry: LibraryMapEntry;
            let missingAssets: string[] = [];
            if (targetLibrary.id === active.libraryId) {
                const created = await createSiblingOsuDifficulty({
                    currentMapPath: active.mapPath,
                    osuFileName: converted.fileName,
                    osuContent: converted.content,
                });
                mapPath = created.mapPath;
                entry = chartToLibraryEntry(
                    targetLibrary,
                    created.mapPath,
                    created.folderName,
                    converted.chart,
                );
            } else {
                const created = await createConvertedSet({
                    sourceMapPath: active.mapPath,
                    libraryRoot: targetLibrary.rootPath,
                    libraryKind: targetLibrary.kind,
                    folderName: buildSetFolderName(artist, title),
                    chartFileName: converted.fileName,
                    chartContent: converted.content,
                    assetFiles: converted.assetFiles,
                });
                mapPath = created.mapPath;
                missingAssets = created.missingAssets;
                entry = importedEntry(
                    { ...targetLibrary, rootPath: created.folderBase },
                    created.mapPath,
                    created.folderName,
                    converted.chart,
                    Date.now(),
                );
            }
            // Before opening it, which reads what this copies
            onMapConverted(
                active,
                mapPath,
                targetLibrary.kind,
                converted.chart.sections,
            );
            upsertLibraryEntries([entry]);
            syncLibraryFingerprint(targetLibrary);
            setConvertOpen(false);

            if (missingAssets.length > 0) {
                await message(
                    `The .${target} is ready.\n\nThe map names files its folder does not have: ${missingAssets.join(", ")}`,
                    { title: "Hiro — Convert format", kind: "warning" },
                );
            }
            if (sub.openAfter) {
                guardUnsaved(
                    () =>
                        void onOpenMap(targetLibrary, mapPath, {
                            keyCount: converted.chart.keyCount,
                            diffName,
                        }),
                    OPEN_ANOTHER_MAP,
                );
            } else {
                showStageToast(
                    `Created "${folderBaseName(mapPath)}" in ${targetLibrary.name}`,
                    "ok",
                );
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Convert format",
                kind: "error",
            });
        } finally {
            setConverting(false);
        }
    }

    async function findUnusedFiles(set: BeatmapSetGroup) {
        const lib = libraries.find((l) => l.id === set.libraryId);
        const mapPath = set.difficulties[0]?.mapPath;
        if (!lib || !mapPath) return;
        const request = {
            library: lib,
            mapPath,
            title: set.title,
            scan: null,
            blocked: null,
        };
        const active = sessionRef.current;
        if (active && isSameFolder(active.mapPath, mapPath)) {
            setUnusedFiles({
                ...request,
                blocked:
                    "It is open in the Editor, where an Undo may still need one of its files. Close the map first.",
            });
            return;
        }

        setUnusedFiles(request);
        let scan: SetAssetScan | null = null;
        let blocked: string | null = null;
        try {
            scan = await scanUnusedAssets(lib.rootPath, mapPath);
        } catch (e) {
            blocked = e instanceof Error ? e.message : String(e);
        }
        // Unless it was closed, or opened for another set, in the meantime
        setUnusedFiles((prev) =>
            prev === request ? { ...request, scan, blocked } : prev,
        );
    }

    async function handleTrashUnusedFiles(files: AssetToTrash[]) {
        const current = unusedFilesRef.current;
        if (!current || files.length === 0) return;
        const doubtful = files.filter((f) => f.doubtful).length;
        const confirmed = await confirmDialog(
            `Move ${files.length} ${files.length === 1 ? "file" : "files"} of "${current.title}" to the Recycle Bin?` +
                (doubtful > 0
                    ? `\n\n${doubtful} of them may still be needed by the set.`
                    : ""),
            { title: "Remove unused files", okLabel: "Remove", danger: true },
        );
        if (!confirmed) return;

        setDeletingUnused(true);
        try {
            const { removed, kept } = await trashUnusedAssets(
                current.library.rootPath,
                current.mapPath,
                files,
            );
            if (removed.length > 0) syncLibraryFingerprint(current.library);
            setUnusedFiles(null);
            if (kept.length > 0) {
                const shown = kept
                    .slice(0, 12)
                    .map((k) => `${k.relPath}: ${k.reason}`);
                if (kept.length > shown.length) {
                    shown.push(`…and ${kept.length - shown.length} more`);
                }
                await message(
                    `${removed.length} moved to the Recycle Bin, ${kept.length} left in place:\n\n${shown.join("\n")}`,
                    { title: "Hiro — Remove unused files", kind: "warning" },
                );
            }
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Remove unused files",
                kind: "error",
            });
        } finally {
            setDeletingUnused(false);
        }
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
            guardUnsaved(
                () =>
                    promptLazerAction("open", library, {
                        mapPath: entry.mapPath,
                        title: entry.title,
                        diffName: entry.diffName,
                        keyCount: entry.keyCount,
                    }),
                OPEN_ANOTHER_MAP,
            );
            return;
        }

        guardUnsaved(
            () =>
                void onOpenMap(library, entry.mapPath, {
                    chartIndex: entry.chartIndex,
                    keyCount: entry.keyCount,
                    diffName: entry.diffName,
                    entryKey: targetKey,
                }),
            OPEN_ANOTHER_MAP,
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
                void onOpenMap(library, entry.mapPath, {
                    chartIndex: entry.chartIndex,
                    keyCount: entry.keyCount,
                    diffName: entry.diffName,
                    entryKey: targetKey,
                }),
            OPEN_ANOTHER_MAP,
        );
    }

    const canCreateDifficulty = session !== null && !session.readOnly;
    const canCreateRates =
        session !== null && !session.readOnly && activeFormat === "osu";
    const convertTarget = convertTargetFor(activeFormat);
    const canConvertFormat =
        session !== null && !session.readOnly && convertTarget !== null;

    const dropOverlayMessage = !dragOver
        ? null
        : missingAudioOpen
          ? "Drop an audio file to relocate the missing audio"
          : newChartOpen
            ? "Drop an audio file or background image to attach"
            : view === "editor" && session !== null && !session.readOnly
              ? "Drop an image (.jpg, .png, .webp, .bmp) to set as map background, or drop a chart/audio file"
              : "Drop a chart/package (.osz, .qp, .osu, .qua, .sm, .ssc) or audio file";

    const importModalProps: UseWorkspaceFlowsResult["importModalProps"] =
        pendingImportPaths.length > 0
            ? {
                  pendingPaths: pendingImportPaths,
                  libraries: editableLibraries,
                  targetId: importTargetId,
                  remember: rememberImportTarget,
                  pack: importPack,
                  onChangePack: setImportPack,
                  importing: importingPackage,
                  onChangeTargetId: setImportTargetId,
                  onChangeRemember: setRememberImportTarget,
                  onCancel: () => setPendingImportPaths([]),
                  onConfirm: () => {
                      const paths = pendingImportPaths;
                      const target = libraries.find(
                          (l) => l.id === importTargetId,
                      );
                      if (!target) return;
                      if (rememberImportTarget) {
                          setDefaultTargetLibraryId(target.id);
                      }
                      setPendingImportPaths([]);
                      void importEntriesIntoLibrary(paths, target, importPack);
                  },
              }
            : null;

    const newChartModalProps: UseWorkspaceFlowsResult["newChartModalProps"] =
        newChartOpen
            ? {
                  libraries: editableLibraries,
                  defaultTargetLibraryId,
                  creating: creatingChart,
                  droppedFiles: newChartDrop,
                  onCancel: () => {
                      setNewChartOpen(false);
                      setNewChartDrop(null);
                  },
                  onCreate: (sub) => void handleCreateNewChart(sub),
              }
            : null;

    const newDifficultyModalProps: UseWorkspaceFlowsResult["newDifficultyModalProps"] =
        newDiffOpen && session !== null
            ? {
                  chart,
                  format: activeFormat,
                  creating: creatingDiff,
                  onCancel: () => setNewDiffOpen(false),
                  onCreate: (sub) => void handleCreateSiblingDifficulty(sub),
              }
            : null;

    const rateCreatorModalProps: UseWorkspaceFlowsResult["rateCreatorModalProps"] =
        rateCreatorTarget !== null
            ? {
                  chart: rateCreatorTarget.chart,
                  batchCharts: rateCreatorTarget.batch?.map((t) => t.chart),
                  onGenerate: handleGenerateRates,
                  onOpenCreatedMap: (mapPath) => {
                      const lib = rateCreatorTarget.library;
                      setRateCreatorTarget(null);
                      guardUnsaved(
                          () => void onOpenMap(lib, mapPath),
                          OPEN_ANOTHER_MAP,
                      );
                  },
                  onClose: () => setRateCreatorTarget(null),
              }
            : null;

    const exportModalProps: UseWorkspaceFlowsResult["exportModalProps"] =
        exportState !== null
            ? {
                  setTitle: exportState.setTitle,
                  sourceDir: exportState.sourceDir,
                  charts: exportState.charts,
                  activeIndex: exportState.activeIndex,
                  loading: exportState.loading,
                  loadError: exportState.loadError,
                  onClose: () => setExportState(null),
                  onExported: (summary) => showStageToast(summary, "ok"),
              }
            : null;

    const lazerCopyModalProps: UseWorkspaceFlowsResult["lazerCopyModalProps"] =
        pendingLazerAction !== null
            ? {
                  mode: pendingLazerAction.mode,
                  title: pendingLazerAction.title,
                  diffName: pendingLazerAction.diffName,
                  keyCount: pendingLazerAction.keyCount,
                  libraries: lazerDestinations,
                  targetLibraryId: lazerTargetLibId,
                  cloning: cloningLazer,
                  onChangeTargetLibraryId: setLazerTargetLibId,
                  onCancel: () => setPendingLazerAction(null),
                  onOpenReadOnly: () => {
                      const act = pendingLazerAction;
                      setPendingLazerAction(null);
                      void onOpenMap(act.library, act.mapPath);
                  },
                  onCopy: () =>
                      void handleCloneLazerAndMaybeOpen(
                          pendingLazerAction.mode === "open",
                      ),
              }
            : null;

    const copyLibraries =
        copyTarget !== null ? destinationsFor(copyTarget, copyScope) : [];
    const copyToLibraryModalProps: UseWorkspaceFlowsResult["copyToLibraryModalProps"] =
        copyTarget !== null
            ? {
                  title: copyTarget.title,
                  diffName: copyTarget.diffName,
                  keyCount: copyTarget.keyCount,
                  scope: copyScope,
                  libraries: copyLibraries,
                  targetLibraryId: copyLibraryId,
                  pack: copyPack,
                  keepOnlineIds,
                  hasOnlineIds: (copyScope === "set"
                      ? copyTarget.chartFiles
                      : [copyTarget.mapPath]
                  ).some((f) => /\.(osu|qua)$/i.test(f)),
                  unsavedChanges:
                      dirty &&
                      session !== null &&
                      (copyScope === "set"
                          ? isSameFolder(session.mapPath, copyTarget.mapPath)
                          : session.mapPath.toLowerCase() ===
                            copyTarget.mapPath.toLowerCase()),
                  copying,
                  onChangeScope: (scope) => {
                      setCopyScope(scope);
                      const next = destinationsFor(copyTarget, scope);
                      if (!next.some((l) => l.id === copyLibraryId)) {
                          setCopyLibraryId(preferredLibraryId(next));
                      }
                  },
                  onChangeTargetLibraryId: setCopyLibraryId,
                  onChangePack: setCopyPack,
                  onChangeKeepOnlineIds: setKeepOnlineIds,
                  onCancel: () => setCopyTarget(null),
                  onCopy: () => void handleCopyToLibrary(),
              }
            : null;

    const convertLibraries =
        convertOpen && convertTarget !== null
            ? convertDestinations(convertTarget)
            : [];
    const convertFormatModalProps: UseWorkspaceFlowsResult["convertFormatModalProps"] =
        convertOpen && session !== null && convertTarget !== null
            ? {
                  chart,
                  target: convertTarget,
                  libraries: convertLibraries,
                  // Next to the original when its library reads the new format
                  initialLibraryId: convertLibraries.some(
                      (l) => l.id === session.libraryId,
                  )
                      ? session.libraryId
                      : preferredLibraryId(convertLibraries),
                  currentLibraryId: session.libraryId,
                  unsavedChanges: dirty,
                  endsCollab: collabHasOthers,
                  converting,
                  onCancel: () => setConvertOpen(false),
                  onConvert: (sub) => void handleConvertFormat(sub),
              }
            : null;

    const unusedFilesModalProps: UseWorkspaceFlowsResult["unusedFilesModalProps"] =
        unusedFiles !== null
            ? {
                  title: unusedFiles.title,
                  scan: unusedFiles.scan,
                  blocked: unusedFiles.blocked,
                  deleting: deletingUnused,
                  onDelete: (files) => void handleTrashUnusedFiles(files),
                  onClose: () => setUnusedFiles(null),
              }
            : null;

    const homeViewFlowProps: UseWorkspaceFlowsResult["homeViewFlowProps"] = {
        onNewChart: requestNewChart,
        onImport: () => void openFromFileDialog(),
        onOpenRecent: openFromRecent,
    };

    const libraryViewFlowProps: UseWorkspaceFlowsResult["libraryViewFlowProps"] =
        {
            onNewChart: requestNewChart,
            onImport: () => void openFromFileDialog(),
            onCreateRatesForDiff: (diff) =>
                void openRateCreatorForLibraryDiff(diff),
            onCreateRatesForDiffs: (diffs) =>
                void openRateCreatorForLibraryDiffs(diffs),
            onExportSet: (set) => void openExportForLibrarySet(set),
            onOpenMap: openFromExplorer,
            onCloneLazerSet: handleCloneLazerSet,
            onCopyToLibrary: (diff, scope) =>
                void requestCopy(
                    {
                        mapPath: diff.mapPath,
                        chartIndex: diff.chartIndex,
                        title: diff.title,
                        artist: diff.artist,
                        diffName: diff.diffName,
                        keyCount: diff.keyCount,
                    },
                    scope,
                ),
            onFindUnusedFiles: (set) => void findUnusedFiles(set),
        };

    return {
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
        isFlowModalOpen,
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
    };
}
