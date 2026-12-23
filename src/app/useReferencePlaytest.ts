import {
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type RefObject,
    type SetStateAction,
} from "react";
import { message, open } from "@tauri-apps/plugin-dialog";
import {
    findLibraryForPath,
    folderBaseName,
    mapEntryKey,
} from "../core/library";
import type { Chart } from "../core/model";
import { dirName, joinPath } from "../core/openMap";
import {
    computeRedLineAlignOffset,
    createReferenceSyncState,
    listExternalFileCharts,
    listSiblingReferenceMaps,
    loadReferenceChart,
    loadReferenceChartFromText,
    referenceAutoOffsetMs,
    setIndependentReferenceTime,
    setReferenceOffset,
    stepIndependentReferenceTime,
    toggleReferenceSyncState,
    type LoadedReferenceMap,
    type ReferenceSiblingInfo,
    type ReferenceSyncState,
} from "../core/reference";
import type { ClickScheduler } from "../platform/clicks";
import type { MetronomeScheduler } from "../platform/metronome";
import type { Player } from "../platform/player";
import type { PlaybackClock } from "./playbackClock";
import {
    detectAudioPrimingMs,
    readExternalChartText,
    resolveLazerMapMedia,
    tauriFs,
} from "../platform/tauriFs";
import type {
    ExternalRefFileChoices,
    ReferenceLoadTarget,
    ReferencePickerModal,
} from "../ui/ReferencePane";
import type { EditorSideMode, Session } from "./storage";
import type { UseLibraryResult } from "./useLibrary";

// startPaused: the run is set up at startTimeMs without playing (seekAndPause)
type PlaytestRun = { startTimeMs: number; runId: number; startPaused?: boolean };

export interface ReferencePlaytestState {
    sideMode: EditorSideMode;
    setSideMode: Dispatch<SetStateAction<EditorSideMode>>;
    sideModeRef: RefObject<EditorSideMode>;
    playtestRun: PlaytestRun;
    setPlaytestRun: Dispatch<SetStateAction<PlaytestRun>>;
    playtestAuto: boolean;
    setPlaytestAuto: Dispatch<SetStateAction<boolean>>;
    refMap: LoadedReferenceMap | null;
    setRefMap: Dispatch<SetStateAction<LoadedReferenceMap | null>>;
    refMapRef: RefObject<LoadedReferenceMap | null>;
    refSync: ReferenceSyncState;
    setRefSync: Dispatch<SetStateAction<ReferenceSyncState>>;
    refSyncRef: RefObject<ReferenceSyncState>;
    refSelectedIds: ReadonlySet<number>;
    setRefSelectedIds: Dispatch<SetStateAction<ReadonlySet<number>>>;
    refSelectedIdsRef: RefObject<ReadonlySet<number>>;
    refLoading: boolean;
    setRefLoading: Dispatch<SetStateAction<boolean>>;
    refPickerOpen: boolean;
    setRefPickerOpen: Dispatch<SetStateAction<boolean>>;
    refPickerOpenRef: RefObject<boolean>;
    refSeekVersion: number;
    setRefSeekVersion: Dispatch<SetStateAction<number>>;
    pendingRefFile: ExternalRefFileChoices | null;
    setPendingRefFile: Dispatch<SetStateAction<ExternalRefFileChoices | null>>;
    // Leaves playtest / reference mode (shared by exit, view change, toggle)
    clearSideMode: () => void;
    // Editor-side resets the chart session triggers on open and close
    resetReferenceForOpen: (entryKey: string) => void;
    resetReferenceForClose: () => void;
}

export function useReferencePlaytestState(): ReferencePlaytestState {
    const [sideMode, setSideMode] = useState<EditorSideMode>("none");
    const sideModeRef = useRef<EditorSideMode>(sideMode);
    sideModeRef.current = sideMode;
    const [playtestRun, setPlaytestRun] = useState<PlaytestRun>({
        startTimeMs: 0,
        runId: 0,
    });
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

    function clearSideMode() {
        setPlaytestAuto(false);
        sideModeRef.current = "none";
        setSideMode("none");
    }

    function resetReferenceForOpen(entryKey: string) {
        setPlaytestAuto(false);
        setSideMode("none");
        setRefSelectedIds(new Set());
        if (refMapRef.current && refMapRef.current.entryKey === entryKey) {
            setRefMap(null);
            setRefSync(createReferenceSyncState(0));
        }
    }

    function resetReferenceForClose() {
        setSideMode("none");
        setRefMap(null);
        setPlaytestAuto(false);
        setRefPickerOpen(false);
        setPendingRefFile(null);
        setRefSelectedIds(new Set());
        setRefSync(createReferenceSyncState(0));
    }

    return {
        sideMode,
        setSideMode,
        sideModeRef,
        playtestRun,
        setPlaytestRun,
        playtestAuto,
        setPlaytestAuto,
        refMap,
        setRefMap,
        refMapRef,
        refSync,
        setRefSync,
        refSyncRef,
        refSelectedIds,
        setRefSelectedIds,
        refSelectedIdsRef,
        refLoading,
        setRefLoading,
        refPickerOpen,
        setRefPickerOpen,
        refPickerOpenRef,
        refSeekVersion,
        setRefSeekVersion,
        pendingRefFile,
        setPendingRefFile,
        clearSideMode,
        resetReferenceForOpen,
        resetReferenceForClose,
    };
}

export interface UseReferencePlaytestOptions {
    state: ReferencePlaytestState;
    player: Player;
    clicker: ClickScheduler;
    metronome: MetronomeScheduler;
    session: Session | null;
    // The song is still decoding after the editor was shown
    audioLoading: boolean;
    chart: Chart;
    libraries: UseLibraryResult["libraries"];
    libraryMaps: UseLibraryResult["libraryMaps"];
    maxTime: number;
    divisor: number;
    invertScroll: boolean;
    clock: PlaybackClock;
    setPlaying: Dispatch<SetStateAction<boolean>>;
    setNotesHidden: Dispatch<SetStateAction<boolean>>;
    setPlayfieldHidden: Dispatch<SetStateAction<boolean>>;
    // Late-bound: both come from hooks created after this one
    seek: (ms: number) => void;
    clearHeldLanes: () => void;
}

export interface UseReferencePlaytestResult {
    startPlaytest: (fromMs: number) => void;
    exitPlaytest: (finalTimeMs?: number) => void;
    toggleReferenceMode: () => void;
    seekReference: (targetRefMs: number) => void;
    loadReferenceTarget: (target: ReferenceLoadTarget) => Promise<void>;
    toggleReferenceSync: () => void;
    alignReferenceRedLine: () => void;
    stepReferenceIndependent: (dir: 1 | -1) => void;
    referencePickerModalProps: ComponentProps<
        typeof ReferencePickerModal
    > | null;
}

export function useReferencePlaytest(
    options: UseReferencePlaytestOptions,
): UseReferencePlaytestResult {
    const {
        state,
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
        invertScroll,
        clock,
        setPlaying,
        setNotesHidden,
        setPlayfieldHidden,
        seek,
        clearHeldLanes,
    } = options;

    const {
        sideModeRef,
        setSideMode,
        playtestRun,
        setPlaytestRun,
        refMap,
        setRefMap,
        refMapRef,
        refSyncRef,
        setRefSync,
        setRefSelectedIds,
        refLoading,
        setRefLoading,
        refPickerOpen,
        setRefPickerOpen,
        setRefSeekVersion,
        pendingRefFile,
        setPendingRefFile,
        clearSideMode,
    } = state;

    // The reference is positioned by the difference between both charts' MP3 compensation
    function currentRefAutoOffset(): number {
        return referenceAutoOffsetMs(
            session?.autoAudioOffsetMs ?? 0,
            refMapRef.current,
        );
    }

    function startPlaytest(fromMs: number) {
        if (audioLoading) return;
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
        clearSideMode();
        if (finalTimeMs !== undefined && Number.isFinite(finalTimeMs)) {
            // Leaving during the lead-in goes back to where the run started
            const clamped = Math.min(
                Math.max(finalTimeMs, playtestRun.startTimeMs),
                maxTime,
            );
            seek(clamped);
        }
    }

    function toggleReferenceMode() {
        if (sideModeRef.current === "reference") {
            sideModeRef.current = "none";
            setSideMode("none");
            setRefSelectedIds(new Set());
            return;
        }
        if (sideModeRef.current === "playtest") {
            // As in exitPlaytest
            const stoppedAt = Math.max(
                clock.getNow(),
                playtestRun.startTimeMs,
            );
            player.pause();
            clicker.reset(0);
            metronome.reset();
            setPlaying(false);
            clock.publish(stoppedAt);
            clearSideMode();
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
                Math.max(
                    0,
                    targetRefMs -
                        refSyncRef.current.offsetMs -
                        currentRefAutoOffset(),
                ),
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

    // Same rule as the active chart: only .sm/.ssc with an MP3 get compensated
    async function detectReferenceAutoOffset(
        loaded: LoadedReferenceMap,
    ): Promise<number> {
        const audioFile = loaded.chart.audioFile;
        if (
            (loaded.format !== "sm" && loaded.format !== "ssc") ||
            !audioFile.toLowerCase().endsWith(".mp3")
        ) {
            return 0;
        }
        const primingMs = await detectAudioPrimingMs(
            joinPath(dirName(loaded.mapPath), audioFile),
        );
        return primingMs > 0 ? -primingMs : 0;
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
            const autoAudioOffsetMs = await detectReferenceAutoOffset(loaded);
            setRefMap({ ...loaded, autoAudioOffsetMs });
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
        const now = clock.getNow();
        const autoOffsetMs = currentRefAutoOffset();
        setRefSync((prev) => toggleReferenceSyncState(prev, now, autoOffsetMs));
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

    function alignReferenceRedLine() {
        if (!refMap) return;
        const offset =
            computeRedLineAlignOffset(chart, refMap.chart) -
            currentRefAutoOffset();
        setRefSync((prev) => setReferenceOffset(prev, offset));
    }

    function stepReferenceIndependent(dir: 1 | -1) {
        if (!refMap) return;
        const stepDir: 1 | -1 = invertScroll ? (dir === 1 ? -1 : 1) : dir;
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
    }

    const referencePickerModalProps: UseReferencePlaytestResult["referencePickerModalProps"] =
        refPickerOpen
            ? {
                  activeTitle: chart.metadata.title,
                  activeEntryKey: session?.entryKey ?? null,
                  currentRefEntryKey: refMap?.entryKey ?? null,
                  loading: refLoading,
                  libraryMaps,
                  externalFile: pendingRefFile,
                  onClearExternalFile: () => setPendingRefFile(null),
                  onLoadSiblings: loadReferenceSiblings,
                  onSelectTarget: (target) => void loadReferenceTarget(target),
                  onBrowseFile: () => void browseReferenceFile(),
                  onClose: () => {
                      setPendingRefFile(null);
                      setRefPickerOpen(false);
                  },
              }
            : null;

    return {
        startPlaytest,
        exitPlaytest,
        toggleReferenceMode,
        seekReference,
        loadReferenceTarget,
        toggleReferenceSync,
        alignReferenceRedLine,
        stepReferenceIndependent,
        referencePickerModalProps,
    };
}
