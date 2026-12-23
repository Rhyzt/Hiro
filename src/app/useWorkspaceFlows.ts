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
import {
    cloneLazerBeatmapset,
    createNewOsuMap,
    createRateAudiosMp3,
    createSiblingOsuDifficulty,
    extractChartPackage,
    importChartSource,
    readExternalChartText,
    tauriFs,
} from "../platform/tauriFs";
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
import { isConfirmOpen } from "./confirmDialog";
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
    canCreateDifficulty: boolean;
    canCreateRates: boolean;

    isFlowModalOpen: () => boolean;

    dropOverlayMessage: string | null;

    homeViewFlowProps: Pick<
        ComponentProps<typeof HomeView>,
        "onNewChart" | "onOpenRecent"
    >;
    libraryViewFlowProps: Pick<
        ComponentProps<typeof LibraryView>,
        | "onCreateRatesForDiff"
        | "onCreateRatesForDiffs"
        | "onExportSet"
        | "onOpenMap"
        | "onCloneLazerSet"
    >;
    importModalProps: ComponentProps<typeof ImportTargetModal> | null;
    newChartModalProps: ComponentProps<typeof NewChartModal> | null;
    newDifficultyModalProps: ComponentProps<typeof NewDifficultyModal> | null;
    rateCreatorModalProps: ComponentProps<typeof RateCreatorModal> | null;
    exportModalProps: ExportModalProps | null;
    lazerCopyModalProps: ComponentProps<typeof LazerCopyModal> | null;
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
        library,
        onOpenMap,
        guardUnsaved,
        onActiveSmTextChanged,
        withSaveLock,
        showStageToast,
        seedImportedMapOffsets,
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
            pendingLazerRef.current !== null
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

    async function importEntriesIntoLibrary(
        paths: readonly string[],
        targetLibrary: LibrarySource,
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
            for (const filePath of paths) {
                const kind = classifyImportPath(filePath);
                if (!kind) continue;

                try {
                    if (kind === "package") {
                        const extracted = await extractChartPackage(
                            filePath,
                            targetLibrary.rootPath,
                        );
                        const finalized = await finalizeExtractedPackage(
                            tauriFs,
                            targetLibrary,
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
                            targetLibraryRoot: targetLibrary.rootPath,
                            fallbackFolderName: prepared.folderBaseName,
                            referencedAssets: prepared.assetFiles,
                        });
                        if (copied.importedWholeFolder) {
                            importedWholeDirs.add(srcDirKey);
                            importedAnyWholeFolder = true;
                        }

                        const indexed = await indexImportedChartSource(
                            tauriFs,
                            targetLibrary,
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
        if (preferred) {
            void importEntriesIntoLibrary(supported, preferred);
            return;
        }

        const fallbackId =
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

            const created = await createNewOsuMap({
                targetLibraryRoot: targetLibrary.rootPath,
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
                    ...chartToLibraryEntry(
                        targetLibrary,
                        created.mapPath,
                        created.folderName,
                        opened,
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
                await onOpenMap(targetLibrary, cloned.openedMapPath);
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
                      void importEntriesIntoLibrary(paths, target);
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
                  libraries: editableLibraries,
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

    const homeViewFlowProps: UseWorkspaceFlowsResult["homeViewFlowProps"] = {
        onNewChart: requestNewChart,
        onOpenRecent: openFromRecent,
    };

    const libraryViewFlowProps: UseWorkspaceFlowsResult["libraryViewFlowProps"] =
        {
            onCreateRatesForDiff: (diff) =>
                void openRateCreatorForLibraryDiff(diff),
            onCreateRatesForDiffs: (diffs) =>
                void openRateCreatorForLibraryDiffs(diffs),
            onExportSet: (set) => void openExportForLibrarySet(set),
            onOpenMap: openFromExplorer,
            onCloneLazerSet: handleCloneLazerSet,
        };

    return {
        promptLazerAction,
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
        importModalProps,
        newChartModalProps,
        newDifficultyModalProps,
        rateCreatorModalProps,
        exportModalProps,
        lazerCopyModalProps,
    };
}
