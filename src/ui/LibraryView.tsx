import {
    buildExplorerRows,
    canDeleteDifficultyAlone,
    DEFAULT_LIBRARY_FILTER,
    defaultDifficulty,
    DIFF_FILTER_MIN_DIFFS,
    filterBeatmapSets,
    filteredDifficultyKeys,
    formatBpmRange,
    formatChartLength,
    groupBeatmapSets,
    libraryKindLabel,
    mapEntryKey,
    matchesFirst,
    matchingDifficultyKeys,
    nextRandomSeed,
    packGroupId,
    sortBeatmapSets,
    type BeatmapSetGroup,
    type KeymodeFilter,
    type LibraryFilter,
    type LibraryMapEntry,
    type LibrarySortBy,
    type LibrarySource,
    type PackGroup,
} from "../core/library";
import { libraryEmptyState } from "../core/libraryEmptyState";
import {
    captureLibraryScroll,
    restoreLibraryScroll,
    type ExplorerRowPosition,
    type LibraryScroll,
    type LibraryViewState,
    type SetDiffFilter,
} from "../core/libraryViewState";
import {
    isDiffPinned,
    isSetPinned,
    PINNED_LIBRARY_ID,
    pinnedEntries,
    type PinnedMaps,
} from "../core/pinnedMaps";
import type { CopyScope } from "../core/copyToLibrary";
import { formatShortcut, matchesShortcut } from "../core/keybinds";
import { isModalLayerOpen } from "../app/modalLayer";
import { AudioPreviewPlayer } from "../platform/audioPreview";
import {
    getCachedThumbnail,
    loadBannerThumbnail,
    subscribeThumbnailInvalidation,
} from "../platform/thumbnailCache";
import { useCardThumbnail, useRetainedThumbnail } from "./useCardThumbnail";
import type { ScanProgress } from "../platform/libraryScanner";
import {
    useDeferredValue,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type RefObject,
} from "react";
import { ChartPreviewPane, type ChartPreviewSettings } from "./ChartPreviewPane";
import { LibraryEmptyPanel } from "./LibraryEmptyPanel";
import { LibrarySidebar } from "./LibrarySidebar";
import {
    ChevronDownIcon,
    ChevronRightIcon,
    CloseIcon,
    FolderIcon,
    PlayIcon,
    ShuffleIcon,
    StopIcon,
} from "./commonIcons";
import { OptionsIcon } from "./homeIcons";
import { HiroMark } from "./HiroMark";
import { usePopupPlacement } from "./usePopupPlacement";
import "./LibraryView.css";

const SET_ROW_HEIGHT = 62;
const PACK_ROW_HEIGHT = 50;
const ROW_GAP = 6;
const LIST_OVERSCAN = 4;
// Length of the closing slide of the map preview (LibraryView.css)
const CHART_PREVIEW_SLIDE_MS = 200;
// Moving quickly through difficulties only plays the one it stops at
const DIFF_AUDIO_DELAY_MS = 150;

const IDLE_PREVIEW = {
    status: "idle",
    mapPath: null,
    previewTimeMs: null,
    audioPath: null,
} as const;

type RowLayout = ExplorerRowPosition;

interface StickyPackInfo {
    pack: PackGroup;
    headerTop: number;
}

type ContextMenuState =
    | {
          kind: "set";
          x: number;
          y: number;
          set: BeatmapSetGroup;
      }
    | {
          kind: "pack";
          x: number;
          y: number;
          pack: PackGroup;
      }
    | {
          kind: "diff";
          x: number;
          y: number;
          set: BeatmapSetGroup;
          diff: LibraryMapEntry;
      };

function formatPreviewTime(ms: number): string {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function findFirstRowIndexAtY(
    layouts: readonly RowLayout[],
    y: number,
): number {
    let lo = 0;
    let hi = layouts.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (layouts[mid].top + layouts[mid].height < y) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}

function useBannerThumbnail(mapPath: string | null): string | null {
    const [url, setUrl] = useState<string | null>(() =>
        mapPath
            ? (getCachedThumbnail(mapPath, "banner") ??
              getCachedThumbnail(mapPath, "card") ??
              null)
            : null,
    );
    // Bumped when this map's thumbnail is invalidated (BG changed on disk)
    const [version, setVersion] = useState(0);

    useEffect(() => {
        if (!mapPath) return;
        return subscribeThumbnailInvalidation(mapPath, () =>
            setVersion((v) => v + 1),
        );
    }, [mapPath]);

    useEffect(() => {
        if (!mapPath) {
            setUrl(null);
            return;
        }
        const cachedBanner = getCachedThumbnail(mapPath, "banner");
        if (cachedBanner !== undefined) {
            setUrl(cachedBanner);
            return;
        }
        setUrl(getCachedThumbnail(mapPath, "card") ?? null);

        const controller = new AbortController();
        void loadBannerThumbnail(mapPath, controller.signal).then((loaded) => {
            if (!controller.signal.aborted && loaded !== null) {
                setUrl(loaded);
            }
        });

        return () => controller.abort();
    }, [mapPath, version]);

    useRetainedThumbnail(url);
    return url;
}

interface PackRowProps {
    pack: PackGroup;
    libraryRoot: string | undefined;
    expanded: boolean;
    top?: number;
    sticky?: boolean;
    onToggle: () => void;
    onContextMenu?: (e: React.MouseEvent) => void;
}

function PackRow({
    pack,
    libraryRoot,
    expanded,
    top,
    sticky = false,
    onToggle,
    onContextMenu,
}: PackRowProps) {
    const iconUrl = useCardThumbnail(pack.coverMapPath, libraryRoot, undefined);

    return (
        <button
            className={`pack-row${expanded ? " expanded" : ""}${sticky ? " sticky" : ""}`}
            style={
                sticky
                    ? undefined
                    : {
                          position: "absolute",
                          top,
                          left: 0,
                          right: 0,
                          height: PACK_ROW_HEIGHT,
                      }
            }
            title={
                sticky
                    ? `Collapse pack "${pack.packName}"`
                    : expanded
                      ? `Collapse pack "${pack.packName}"`
                      : `Expand pack "${pack.packName}"`
            }
            onClick={(e) => {
                e.currentTarget.blur();
                onToggle();
            }}
            onContextMenu={onContextMenu}
        >
            <div className="pack-row-left">
                <span className="pack-chevron" aria-hidden="true">
                    {expanded ? (
                        <ChevronDownIcon size={12} className="icon-inline" />
                    ) : (
                        <ChevronRightIcon size={12} className="icon-inline" />
                    )}
                </span>
                <div
                    className="pack-icon"
                    style={
                        iconUrl
                            ? { backgroundImage: `url("${iconUrl}")` }
                            : undefined
                    }
                >
                    {!iconUrl && <FolderIcon size={18} />}
                </div>
                <div className="pack-info">
                    <span className="pack-name">{pack.packName}</span>
                    <span className="pack-sub">
                        {pack.sets.length}{" "}
                        {pack.sets.length === 1 ? "song" : "songs"} ·{" "}
                        {pack.chartCount}{" "}
                        {pack.chartCount === 1 ? "chart" : "charts"}
                    </span>
                </div>
            </div>
            <div className="pack-row-right">
                <span className="lib-badge">{pack.libraryName}</span>
                {pack.keyCounts.slice(0, 4).map((k) => (
                    <span key={k} className="lib-badge key">
                        {k}K
                    </span>
                ))}
                {sticky && (
                    <span className="pack-close-hint">
                        Collapse <CloseIcon size={12} className="icon-inline" />
                    </span>
                )}
            </div>
        </button>
    );
}

interface SetRowProps {
    set: BeatmapSetGroup;
    libraryRoot: string | undefined;
    top: number;
    indented: boolean;
    selected: boolean;
    batchSelected: boolean;
    showCheckbox: boolean;
    onSelect: (e: React.MouseEvent) => void;
    onToggleBatch: () => void;
    onOpenFirst: () => void;
    onContextMenu: (e: React.MouseEvent) => void;
}

function SetRow({
    set,
    libraryRoot,
    top,
    indented,
    selected,
    batchSelected,
    showCheckbox,
    onSelect,
    onToggleBatch,
    onOpenFirst,
    onContextMenu,
}: SetRowProps) {
    const thumbUrl = useCardThumbnail(
        set.difficulties[0]?.mapPath ?? null,
        libraryRoot,
        set.beatmapsetId,
    );

    return (
        <div
            className={`set-row-slot${indented ? " indented" : ""}`}
            style={{
                position: "absolute",
                top,
                left: 0,
                right: 0,
                height: SET_ROW_HEIGHT,
            }}
        >
            <button
                className={`set-card${selected ? " selected" : ""}${batchSelected ? " batch-selected" : ""}`}
                onClick={(e) => {
                    e.currentTarget.blur();
                    onSelect(e);
                }}
                onDoubleClick={onOpenFirst}
                onContextMenu={onContextMenu}
            >
                {thumbUrl && (
                    <>
                        <div
                            className="set-card-bg"
                            style={{ backgroundImage: `url("${thumbUrl}")` }}
                        />
                        <div className="set-card-scrim" />
                    </>
                )}

                {(showCheckbox || batchSelected) && (
                    <span
                        className="set-batch-check"
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggleBatch();
                        }}
                    >
                        <input
                            type="checkbox"
                            checked={batchSelected}
                            disabled={set.libraryKind === "osu-lazer"}
                            onChange={() => {}}
                            tabIndex={-1}
                        />
                    </span>
                )}

                <div className="set-info">
                    <span className="set-title">
                        {set.title}
                        {set.subtitle && (
                            <span className="set-subtitle"> {set.subtitle}</span>
                        )}
                    </span>
                    <span className="set-sub">
                        {set.artist} · {set.mapper || "Unknown"}
                        {!indented && set.packName ? ` · ${set.packName}` : ""}
                    </span>
                </div>

                <div className="set-right">
                    <div className="set-keys">
                        {!indented && (
                            <span className="lib-badge">{set.libraryName}</span>
                        )}
                        {set.keyCounts.map((k) => (
                            <span key={k} className="lib-badge key">
                                {k}K
                            </span>
                        ))}
                    </div>
                    <span className="set-meta-line">
                        {formatBpmRange(set.minBpm, set.maxBpm)} ·{" "}
                        {set.difficulties.length}{" "}
                        {set.difficulties.length === 1 ? "diff" : "diffs"}
                    </span>
                </div>
            </button>
        </div>
    );
}

interface OpenSessionSummary {
    mapPath: string;
    title: string;
    diffName: string;
    keyCount: number;
    dirty: boolean;
    chartIndex?: number;
}

interface LibraryViewProps {
    libraries: readonly LibrarySource[];
    maps: readonly LibraryMapEntry[];
    // The saved index was read (before that, no maps means nothing)
    libraryLoaded: boolean;
    initialLibraryId: string | "all";
    scanning: boolean;
    scanProgress: ScanProgress | null;
    // Scans queued behind the running one
    scansWaiting: number;
    scanError: string | null;
    openingPath: string | null;
    activeSession: OpenSessionSummary | null;
    focusSet?: {
        libraryId: string;
        folderName: string;
        nonce: number;
    } | null;
    // The set in focusSet was found and selected
    onFocusSetHandled?: () => void;
    // Where the view was when it closed; written when it unmounts
    viewStateRef: RefObject<LibraryViewState | null>;
    // Audio preview (Off / Diff), set in Options
    autoPreviewDiff?: boolean;
    refreshNotice?: string | null;
    optionsShortcut?: string;
    previewVolume: number;
    chartPreview: ChartPreviewSettings;
    // Shows / hides the map preview (null while no difficulty is selected)
    toggleChartPreviewRef: RefObject<(() => void) | null>;
    sortBy?: LibrarySortBy;
    randomSeed?: number;
    onCreateRatesForDiff: (diff: LibraryMapEntry) => void;
    // Multi-selection: rates for every selected .osu chart at once
    onCreateRatesForDiffs: (diffs: LibraryMapEntry[]) => void;
    onBatchEditSets: (sets: BeatmapSetGroup[]) => void;
    onChangeSortBy?: (sortBy: LibrarySortBy) => void;
    onReshuffleRandom?: () => void;
    onOpenOptions?: () => void;
    onDismissRefreshNotice?: () => void;
    onExportSet: (set: BeatmapSetGroup) => void;
    onCloneLazerSet: (set: BeatmapSetGroup) => void;
    // Asks where to copy the set of this chart, or only the chart
    onCopyToLibrary: (diff: LibraryMapEntry, scope: CopyScope) => void;
    // Lists the files no chart of the set uses, to delete them
    onFindUnusedFiles: (set: BeatmapSetGroup) => void;
    onChangeLibraryFilter?: (libraryId: string | "all") => void;
    onOpenFolder: (mapPath: string) => void;
    // Asks first; `onDeleting` runs once the set really goes
    onDeleteSet: (set: BeatmapSetGroup, onDeleting: () => void) => void;
    onDeleteDifficulty: (diff: LibraryMapEntry, set: BeatmapSetGroup) => void;
    // Multi-selection: deletes several difficulties after one confirmation
    onDeleteDifficulties: (
        items: { diff: LibraryMapEntry; set: BeatmapSetGroup }[],
    ) => void;
    onSaveAndCloseSession: () => void;
    onGoHome: () => void;
    onResumeEditor: () => void;
    onAddLibrary: () => void;
    onRescan: () => void;
    onImport: () => void;
    onNewChart: () => void;
    onOpenMap: (entry: LibraryMapEntry) => void;
    // Sidebar → Pinned: whole sets or single difficulties
    pinnedMaps: PinnedMaps;
    onTogglePinSet: (set: BeatmapSetGroup) => void;
    onTogglePinDiff: (diff: LibraryMapEntry) => void;
}

// Copy of `set` keeping only the difficulties whose keys are in `keys`
function setWithDifficulties(
    set: BeatmapSetGroup,
    keys: ReadonlySet<string>,
): BeatmapSetGroup {
    return {
        ...set,
        difficulties: set.difficulties.filter((d) => keys.has(mapEntryKey(d))),
    };
}

export function LibraryView({
    libraries,
    maps,
    libraryLoaded,
    initialLibraryId,
    scanning,
    scanProgress,
    scansWaiting,
    scanError,
    openingPath,
    activeSession,
    focusSet,
    onFocusSetHandled,
    viewStateRef,
    autoPreviewDiff,
    refreshNotice,
    optionsShortcut,
    previewVolume,
    chartPreview,
    toggleChartPreviewRef,
    sortBy,
    randomSeed,
    onCreateRatesForDiff,
    onCreateRatesForDiffs,
    onBatchEditSets,
    onChangeSortBy,
    onReshuffleRandom,
    onOpenOptions,
    onDismissRefreshNotice,
    onCloneLazerSet,
    onCopyToLibrary,
    onFindUnusedFiles,
    onExportSet,
    onChangeLibraryFilter,
    onOpenFolder,
    onDeleteSet,
    onDeleteDifficulty,
    onDeleteDifficulties,
    onSaveAndCloseSession,
    onGoHome,
    onResumeEditor,
    onAddLibrary,
    onRescan,
    onImport,
    onNewChart,
    onOpenMap,
    pinnedMaps,
    onTogglePinSet,
    onTogglePinDiff,
}: LibraryViewProps) {
    const [savedView] = useState(() => viewStateRef.current);
    const [filter, setFilter] = useState<LibraryFilter>(() => ({
        ...(savedView?.filter ?? DEFAULT_LIBRARY_FILTER),
        libraryId: initialLibraryId,
        sortBy: sortBy ?? DEFAULT_LIBRARY_FILTER.sortBy,
    }));
    const [localRandomSeed, setLocalRandomSeed] = useState<number>(() =>
        nextRandomSeed(0),
    );
    const effectiveRandomSeed = randomSeed ?? localRandomSeed;

    function reshuffleRandom() {
        if (onReshuffleRandom) onReshuffleRandom();
        else setLocalRandomSeed((prev) => nextRandomSeed(prev));
    }

    function selectLibraryFilter(libraryId: string | "all") {
        setFilter((prev) => ({
            ...prev,
            libraryId,
        }));
        onChangeLibraryFilter?.(libraryId);
    }

    function selectKeymodeFilter(keymode: KeymodeFilter) {
        setFilter((prev) => ({
            ...prev,
            keymode,
        }));
    }
    const [expandedPackIds, setExpandedPackIds] = useState<Set<string>>(
        () => new Set(savedView?.expandedPackIds),
    );
    const [collapsedWhileSearching, setCollapsedWhileSearching] = useState<
        Set<string>
    >(() => new Set(savedView?.collapsedWhileSearching));
    const [selectedSetId, setSelectedSetId] = useState<string | null>(
        savedView?.selectedSetId ?? null,
    );
    const [selectedDiffKey, setSelectedDiffKey] = useState<string | null>(
        savedView?.selectedDiffKey ?? null,
    );
    const [diffFilter, setDiffFilter] = useState<SetDiffFilter | null>(
        savedView?.diffFilter ?? null,
    );
    const diffFilterInputRef = useRef<HTMLInputElement>(null);
    const selectedDiffRowRef = useRef<HTMLDivElement>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(
        null,
    );
    const contextMenuRef = useRef<HTMLDivElement>(null);
    const contextMenuPos = usePopupPlacement(contextMenuRef, contextMenu, false);
    // Multi-selection (Ctrl / Shift + Click): whole sets and single charts
    const [batchSelectedIds, setBatchSelectedIds] = useState<Set<string>>(
        () => new Set(),
    );
    const [batchSelectedDiffKeys, setBatchSelectedDiffKeys] = useState<
        Set<string>
    >(() => new Set());
    // Last clicked difficulty: start of a Shift+Click range
    const diffAnchorKeyRef = useRef<string | null>(null);

    const effectiveAutoPreviewDiff = autoPreviewDiff ?? true;

    const listRef = useRef<HTMLDivElement>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(600);
    const searchInputRef = useRef<HTMLInputElement>(null);
    // Saved scroll position, until the list has rows to apply it to
    const pendingScrollRef = useRef<LibraryScroll | null>(
        savedView && savedView.filter.libraryId === initialLibraryId
            ? savedView.scroll
            : null,
    );

    const pendingFocusRef = useRef<{
        libraryId: string;
        folderName: string;
    } | null>(null);
    // The filter reset of that focus is not applied yet
    const focusFilterPendingRef = useRef(false);

    useEffect(() => {
        if (!focusSet) return;
        pendingScrollRef.current = null;
        pendingFocusRef.current = {
            libraryId: focusSet.libraryId,
            folderName: focusSet.folderName,
        };
        focusFilterPendingRef.current = true;
        setFilter((prev) => ({
            ...DEFAULT_LIBRARY_FILTER,
            libraryId: focusSet.libraryId,
            sortBy: prev.sortBy,
        }));
    }, [focusSet]);

    useEffect(() => {
        setFilter((prev) =>
            prev.libraryId === initialLibraryId
                ? prev
                : { ...prev, libraryId: initialLibraryId },
        );
    }, [initialLibraryId]);

    useEffect(() => {
        if (!sortBy) return;
        setFilter((prev) =>
            prev.sortBy === sortBy ? prev : { ...prev, sortBy },
        );
    }, [sortBy]);

    useEffect(() => {
        searchInputRef.current?.focus();
    }, []);

    const deferredQuery = useDeferredValue(filter.query);
    const hasSearchQuery = deferredQuery.trim().length > 0;

    // Reset temporary search collapses whenever the search query changes
    const collapsedQueryRef = useRef(deferredQuery);
    useEffect(() => {
        if (collapsedQueryRef.current === deferredQuery) return;
        collapsedQueryRef.current = deferredQuery;
        setCollapsedWhileSearching(new Set());
    }, [deferredQuery]);

    const libraryRootById = useMemo(
        () => new Map(libraries.map((l) => [l.id, l.rootPath])),
        [libraries],
    );

    // Sidebar → Pinned lists only the pinned sets / difficulties (a set with
    // pinned difficulties shows just those), from every library
    const pinnedView = filter.libraryId === PINNED_LIBRARY_ID;
    const shownMaps = useMemo(
        () => (pinnedView ? pinnedEntries(maps, pinnedMaps) : maps),
        [pinnedView, maps, pinnedMaps],
    );
    const pinnedCount = useMemo(
        () => pinnedEntries(maps, pinnedMaps).length,
        [maps, pinnedMaps],
    );
    const allSets = useMemo(() => groupBeatmapSets(shownMaps), [shownMaps]);
    const sortedSets = useMemo(
        () => sortBeatmapSets(allSets, filter.sortBy, effectiveRandomSeed),
        [allSets, filter.sortBy, effectiveRandomSeed],
    );
    const filteredSets = useMemo(
        () =>
            filterBeatmapSets(sortedSets, {
                query: deferredQuery,
                libraryId: pinnedView ? "all" : filter.libraryId,
                keymode: filter.keymode,
            }),
        [sortedSets, deferredQuery, filter.libraryId, filter.keymode, pinnedView],
    );

    const hasPackSets = useMemo(
        () => filteredSets.some((s) => Boolean(s.packName?.trim())),
        [filteredSets],
    );

    const explorerRows = useMemo(
        () =>
            buildExplorerRows(filteredSets, {
                groupByPack: hasPackSets,
                expandedPackIds,
                autoExpandAll: hasSearchQuery,
                collapsedWhileSearching,
                sortBy: filter.sortBy,
                randomSeed: effectiveRandomSeed,
            }),
        [
            filteredSets,
            hasPackSets,
            expandedPackIds,
            hasSearchQuery,
            collapsedWhileSearching,
            filter.sortBy,
            effectiveRandomSeed,
        ],
    );

    const { rowLayouts, totalHeight } = useMemo(() => {
        const layouts: RowLayout[] = [];
        let y = 0;
        for (const row of explorerRows) {
            const height =
                row.kind === "pack" ? PACK_ROW_HEIGHT : SET_ROW_HEIGHT;
            layouts.push({ row, top: y, height });
            y += height + ROW_GAP;
        }
        return {
            rowLayouts: layouts,
            totalHeight: layouts.length > 0 ? y - ROW_GAP : 0,
        };
    }, [explorerRows]);

    const visibleSetLayouts = useMemo(
        () => rowLayouts.filter((l) => l.row.kind === "set"),
        [rowLayouts],
    );

    const setById = useMemo(
        () => new Map(allSets.map((s) => [s.id, s])),
        [allSets],
    );

    const batchSelectedSets = useMemo(() => {
        const list: BeatmapSetGroup[] = [];
        for (const id of batchSelectedIds) {
            const found = setById.get(id);
            if (found) list.push(found);
        }
        return list;
    }, [batchSelectedIds, setById]);

    const editableBatchCount = useMemo(
        () =>
            batchSelectedSets.filter((s) => s.libraryKind !== "osu-lazer")
                .length,
        [batchSelectedSets],
    );

    // Selected charts that still exist, with the set each one belongs to
    const batchSelectedDiffs = useMemo(() => {
        const list: { diff: LibraryMapEntry; set: BeatmapSetGroup }[] = [];
        if (batchSelectedDiffKeys.size === 0) return list;
        for (const set of allSets) {
            for (const diff of set.difficulties) {
                if (batchSelectedDiffKeys.has(mapEntryKey(diff))) {
                    list.push({ diff, set });
                }
            }
        }
        return list;
    }, [batchSelectedDiffKeys, allSets]);

    // Selected charts grouped into sets that keep only those charts
    const batchSelectedChartSets = useMemo(() => {
        const keysBySet = new Map<string, Set<string>>();
        const setById = new Map<string, BeatmapSetGroup>();
        for (const { diff, set } of batchSelectedDiffs) {
            const keys = keysBySet.get(set.id) ?? new Set<string>();
            keys.add(mapEntryKey(diff));
            keysBySet.set(set.id, keys);
            setById.set(set.id, set);
        }
        return [...keysBySet].map(([id, keys]) =>
            setWithDifficulties(setById.get(id)!, keys),
        );
    }, [batchSelectedDiffs]);

    // Batch metadata targets: whole selected sets plus the selected charts
    // of the other sets
    const batchEditTargets = useMemo(() => {
        const wholeIds = new Set(batchSelectedSets.map((s) => s.id));
        return [
            ...batchSelectedSets,
            ...batchSelectedChartSets.filter((s) => !wholeIds.has(s.id)),
        ];
    }, [batchSelectedSets, batchSelectedChartSets]);

    const hasBatchSelection =
        batchSelectedIds.size > 0 || batchSelectedDiffs.length > 0;

    function toggleBatchSetId(setId: string) {
        setBatchSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(setId)) next.delete(setId);
            else next.add(setId);
            return next;
        });
    }

    function toggleBatchDiffKey(key: string) {
        setBatchSelectedDiffKeys((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }

    function clearBatchSelection() {
        setBatchSelectedIds(new Set());
        setBatchSelectedDiffKeys(new Set());
        diffAnchorKeyRef.current = null;
    }

    function selectAllVisibleEditableSets() {
        setBatchSelectedIds((prev) => {
            const next = new Set(prev);
            for (const s of filteredSets) {
                if (s.libraryKind !== "osu-lazer") next.add(s.id);
            }
            return next;
        });
    }

    function selectPackSets(pack: PackGroup) {
        setBatchSelectedIds((prev) => {
            const next = new Set(prev);
            for (const s of pack.sets) {
                if (s.libraryKind !== "osu-lazer") next.add(s.id);
            }
            return next;
        });
    }

    // Measure visible list height for virtualization
    useEffect(() => {
        const el = listRef.current;
        if (!el) return;
        const update = () => {
            const h = el.clientHeight;
            if (h > 0) setViewportHeight(h);
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(el);
        return () => observer.disconnect();
    }, [filteredSets.length === 0]);

    // Back to where the list was when the Library was closed
    useLayoutEffect(() => {
        const saved = pendingScrollRef.current;
        const el = listRef.current;
        if (!saved || !el || rowLayouts.length === 0) return;
        pendingScrollRef.current = null;
        el.scrollTop = restoreLibraryScroll(rowLayouts, saved);
        setScrollTop(el.scrollTop);
    }, [rowLayouts]);

    // Reset scroll position when search/filter/sort criteria change
    const scrollCriteriaRef = useRef({ filter, seed: effectiveRandomSeed });
    useEffect(() => {
        const last = scrollCriteriaRef.current;
        if (last.filter === filter && last.seed === effectiveRandomSeed) return;
        scrollCriteriaRef.current = { filter, seed: effectiveRandomSeed };
        pendingScrollRef.current = null;
        focusFilterPendingRef.current = false;
        if (pendingFocusRef.current !== null) return;
        if (listRef.current) listRef.current.scrollTop = 0;
        setScrollTop(0);
    }, [filter, effectiveRandomSeed]);

    const selectedSet = useMemo(() => {
        if (visibleSetLayouts.length === 0) return null;
        if (selectedSetId) {
            const found = visibleSetLayouts.find(
                (l) => l.row.kind === "set" && l.row.set.id === selectedSetId,
            );
            if (found && found.row.kind === "set") return found.row.set;
        }
        const first = visibleSetLayouts[0];
        return first && first.row.kind === "set" ? first.row.set : null;
    }, [visibleSetLayouts, selectedSetId]);

    const selectedDiff = useMemo(() => {
        if (!selectedSet || selectedSet.difficulties.length === 0) return null;
        if (selectedDiffKey) {
            const found = selectedSet.difficulties.find(
                (d) => mapEntryKey(d) === selectedDiffKey,
            );
            if (found) return found;
        }
        return defaultDifficulty(selectedSet, deferredQuery);
    }, [selectedSet, selectedDiffKey, deferredQuery]);

    const selectedDiffKeyResolved = selectedDiff
        ? mapEntryKey(selectedDiff)
        : null;

    // Difficulties the library search is about (null: none in particular)
    const searchedDiffKeys = useMemo(
        () =>
            selectedSet
                ? matchingDifficultyKeys(selectedSet, deferredQuery)
                : null,
        [selectedSet, deferredQuery],
    );
    const diffFilterShown =
        selectedSet !== null &&
        selectedSet.difficulties.length > DIFF_FILTER_MIN_DIFFS;
    const diffQuery =
        diffFilterShown && diffFilter?.setId === selectedSet.id
            ? diffFilter.query
            : "";
    const filteredDiffKeys = useMemo(
        () =>
            selectedSet ? filteredDifficultyKeys(selectedSet, diffQuery) : null,
        [selectedSet, diffQuery],
    );
    // Highlighted, and listed above the other difficulties. The set's own
    // filter goes before the library search.
    const matchedDiffKeys = filteredDiffKeys ?? searchedDiffKeys;
    const shownDiffs = useMemo(
        () =>
            matchesFirst(
                matchesFirst(selectedSet?.difficulties ?? [], searchedDiffKeys),
                filteredDiffKeys,
            ),
        [selectedSet, searchedDiffKeys, filteredDiffKeys],
    );

    function changeDiffQuery(query: string) {
        if (selectedSet) setDiffFilter({ setId: selectedSet.id, query });
    }

    const detailBannerUrl = useBannerThumbnail(
        selectedDiff?.mapPath ?? selectedSet?.difficulties[0]?.mapPath ?? null,
    );

    // Select, expand pack if needed, and center a newly imported beatmapset
    useEffect(() => {
        const pending = pendingFocusRef.current;
        if (!pending) return;
        // The list still shows the previous filter or search
        if (focusFilterPendingRef.current || deferredQuery !== filter.query) {
            return;
        }
        const targetFolder = pending.folderName.toLowerCase();
        const targetSet = filteredSets.find(
            (s) =>
                s.libraryId === pending.libraryId &&
                s.folderName.toLowerCase() === targetFolder,
        );
        if (!targetSet) return;

        if (targetSet.packName?.trim()) {
            const pid = packGroupId(targetSet.libraryId, targetSet.packName);
            if (!expandedPackIds.has(pid)) {
                setExpandedPackIds((prev) => {
                    const next = new Set(prev);
                    next.add(pid);
                    return next;
                });
                return;
            }
        }

        const layout = rowLayouts.find(
            (l) => l.row.kind === "set" && l.row.set.id === targetSet.id,
        );
        if (!layout) return;

        pendingFocusRef.current = null;
        setSelectedSetId(targetSet.id);
        setSelectedDiffKey(
            targetSet.difficulties[0]
                ? mapEntryKey(targetSet.difficulties[0])
                : null,
        );

        const el = listRef.current;
        if (el) {
            const targetTop = Math.max(
                0,
                layout.top -
                    Math.floor(el.clientHeight / 2) +
                    Math.floor(layout.height / 2),
            );
            el.scrollTop = targetTop;
            setScrollTop(targetTop);
        }
        onFocusSetHandled?.();
    }, [
        filteredSets,
        rowLayouts,
        focusSet,
        expandedPackIds,
        filter,
        deferredQuery,
    ]);

    const captureViewRef = useRef<() => LibraryViewState>(null);
    captureViewRef.current = () => ({
        filter,
        expandedPackIds,
        collapsedWhileSearching,
        selectedSetId: selectedSet?.id ?? null,
        selectedDiffKey: selectedDiffKeyResolved,
        diffFilter,
        scroll:
            pendingScrollRef.current ??
            captureLibraryScroll(rowLayouts, scrollTop),
    });
    useEffect(
        () => () => {
            viewStateRef.current = captureViewRef.current?.() ?? null;
        },
        [viewStateRef],
    );

    const stickyPack = useMemo<StickyPackInfo | null>(() => {
        if (scrollTop <= 0 || rowLayouts.length === 0) return null;
        let active: StickyPackInfo | null = null;
        for (let i = 0; i < rowLayouts.length; i++) {
            const item = rowLayouts[i];
            if (item.top >= scrollTop) break;
            if (item.row.kind === "pack") {
                active = item.row.expanded
                    ? { pack: item.row.pack, headerTop: item.top }
                    : null;
            } else if (item.row.kind === "set" && !item.row.indented) {
                active = null;
            }
        }
        return active;
    }, [rowLayouts, scrollTop]);

    function togglePack(pack: PackGroup, scrollToHeaderOnCollapse?: number) {
        const isCurrentlyExpanded = hasSearchQuery
            ? !collapsedWhileSearching.has(pack.id)
            : expandedPackIds.has(pack.id);

        if (hasSearchQuery) {
            setCollapsedWhileSearching((prev) => {
                const next = new Set(prev);
                if (isCurrentlyExpanded) next.add(pack.id);
                else next.delete(pack.id);
                return next;
            });
        } else {
            setExpandedPackIds((prev) => {
                const next = new Set(prev);
                if (isCurrentlyExpanded) next.delete(pack.id);
                else next.add(pack.id);
                return next;
            });
        }

        if (isCurrentlyExpanded && scrollToHeaderOnCollapse !== undefined) {
            const el = listRef.current;
            if (el) {
                el.scrollTop = scrollToHeaderOnCollapse;
                setScrollTop(scrollToHeaderOnCollapse);
            }
        } else if (!isCurrentlyExpanded && pack.sets[0]) {
            setSelectedSetId(pack.sets[0].id);
            setSelectedDiffKey(defaultDiffKey(pack.sets[0]));
        }
    }

    function defaultDiffKey(set: BeatmapSetGroup): string | null {
        const diff = defaultDifficulty(set, deferredQuery);
        return diff ? mapEntryKey(diff) : null;
    }

    const [previewPlayer] = useState(() => new AudioPreviewPlayer());
    const [previewState, setPreviewState] = useState<{
        status: "idle" | "loading" | "playing" | "unavailable";
        mapPath: string | null;
        previewTimeMs: number | null;
        // File that sounds
        audioPath: string | null;
    }>(IDLE_PREVIEW);

    const selectedPreviewPath =
        selectedDiff?.mapPath ?? selectedSet?.difficulties[0]?.mapPath ?? null;

    useEffect(() => {
        previewPlayer.setVolume(previewVolume);
    }, [previewPlayer, previewVolume]);
    // Stop preview cleanly when leaving the Library Explorer
    useEffect(() => {
        return () => previewPlayer.stop();
    }, [previewPlayer]);

    function stopPreview() {
        previewPlayer.stop();
        setPreviewState(IDLE_PREVIEW);
    }

    async function startPreview(
        mapPath: string,
        options?: { keepIfSameAudio?: boolean },
    ) {
        setPreviewState((prev) => {
            const keeps =
                options?.keepIfSameAudio && prev.status === "playing";
            return {
                status: keeps ? "playing" : "loading",
                mapPath,
                previewTimeMs: keeps ? prev.previewTimeMs : null,
                audioPath: keeps ? prev.audioPath : null,
            };
        });
        const res = await previewPlayer.play(mapPath, options);
        if (res.status === "cancelled") return;
        if (res.status === "playing") {
            setPreviewState({
                status: "playing",
                mapPath,
                previewTimeMs: res.previewTimeMs,
                audioPath: res.audioPath,
            });
        } else {
            setPreviewState({
                status: "unavailable",
                mapPath,
                previewTimeMs: null,
                audioPath: null,
            });
        }
    }

    function togglePreviewForSelected() {
        if (!selectedPreviewPath) return;
        if (
            previewState.mapPath === selectedPreviewPath &&
            (previewState.status === "playing" ||
                previewState.status === "loading")
        ) {
            stopPreview();
        } else {
            void startPreview(selectedPreviewPath);
        }
    }

    const selectedSetFirstPath = selectedSet?.difficulties[0]?.mapPath ?? null;
    const selectedPreviewPathRef = useRef(selectedPreviewPath);
    selectedPreviewPathRef.current = selectedPreviewPath;
    const selectedSetKey = selectedSet?.id ?? null;
    const togglePreviewRef = useRef(togglePreviewForSelected);
    togglePreviewRef.current = togglePreviewForSelected;

    // Map preview (Tab): covers the detail panel with the selected chart
    // playing by itself, along the audio preview
    const [chartPreviewOpen, setChartPreviewOpen] = useState(false);
    const chartPreviewOpenRef = useRef(chartPreviewOpen);
    // Stays drawn while it slides out
    const [chartPreviewMounted, setChartPreviewMounted] = useState(false);
    // The map preview started the audio while audio preview is off
    const chartPreviewAudioRef = useRef(false);
    // Search box to go back to when the map preview closes
    const chartPreviewFocusRef = useRef<HTMLInputElement | null>(null);
    const chartPreviewShown = chartPreviewOpen && selectedDiff !== null;
    const previewStateRef = useRef(previewState);
    previewStateRef.current = previewState;

    useEffect(() => {
        if (chartPreviewOpen) {
            setChartPreviewMounted(true);
            return;
        }
        // Now that the detail panel takes the focus again
        if (document.activeElement === document.body) {
            chartPreviewFocusRef.current?.focus();
        }
        chartPreviewFocusRef.current = null;
        const timer = window.setTimeout(
            () => setChartPreviewMounted(false),
            CHART_PREVIEW_SLIDE_MS,
        );
        return () => window.clearTimeout(timer);
    }, [chartPreviewOpen]);

    function previewIsOn(mapPath: string): boolean {
        const { status, mapPath: current } = previewStateRef.current;
        return (
            current === mapPath && (status === "playing" || status === "loading")
        );
    }

    function openChartPreview() {
        if (!selectedDiff) return;
        chartPreviewOpenRef.current = true;
        setChartPreviewOpen(true);
        // Space controls the preview instead of typing in the search box
        const active = document.activeElement;
        chartPreviewFocusRef.current =
            [searchInputRef.current, diffFilterInputRef.current].find(
                (box) => box !== null && box === active,
            ) ?? null;
        if (active instanceof HTMLInputElement) active.blur();
        if (previewIsOn(selectedDiff.mapPath)) return;
        chartPreviewAudioRef.current = !effectiveAutoPreviewDiff;
        void startPreview(selectedDiff.mapPath, { keepIfSameAudio: true });
    }

    function closeChartPreview() {
        chartPreviewOpenRef.current = false;
        setChartPreviewOpen(false);
        if (chartPreviewAudioRef.current) stopPreview();
        chartPreviewAudioRef.current = false;
    }

    function toggleChartPreview() {
        if (chartPreviewOpen) closeChartPreview();
        else openChartPreview();
    }
    toggleChartPreviewRef.current = selectedDiff ? toggleChartPreview : null;
    useEffect(
        () => () => {
            toggleChartPreviewRef.current = null;
        },
        [toggleChartPreviewRef],
    );

    // Tab keeps moving the focus while it is on a control; from the search
    // boxes (or nothing) the key opens and closes the preview
    function isChartPreviewKey(e: KeyboardEvent, target: HTMLElement): boolean {
        const combo = chartPreview.shortcut;
        if (!combo || e.defaultPrevented || !matchesShortcut(e, combo)) {
            return false;
        }
        if (combo.ctrl || combo.alt || /^F\d+$/.test(combo.code)) return true;
        if (
            target === searchInputRef.current ||
            target === diffFilterInputRef.current
        ) {
            return combo.code === "Tab";
        }
        return !["BUTTON", "SELECT", "INPUT", "TEXTAREA", "A"].includes(
            target.tagName,
        );
    }

    // Switching sets stops the previous preview; with audio preview on (Diff),
    // or the map preview open, the set's selected difficulty starts playing
    useEffect(() => {
        if (!selectedSetKey || !selectedSetFirstPath) {
            stopPreview();
            return;
        }
        if (!effectiveAutoPreviewDiff && !chartPreviewOpenRef.current) {
            if (previewState.mapPath) {
                stopPreview();
            }
            return;
        }

        const timer = window.setTimeout(() => {
            const path =
                selectedPreviewPathRef.current ?? selectedSetFirstPath;
            if (chartPreviewOpenRef.current) {
                // Opening the map preview already started it
                if (previewIsOn(path)) return;
                chartPreviewAudioRef.current = !effectiveAutoPreviewDiff;
            }
            void startPreview(path);
        }, 160);
        return () => window.clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedSetKey, selectedSetFirstPath, effectiveAutoPreviewDiff]);

    // Whatever changes the selected difficulty inside a set, a preview that is
    // on follows it: rates have their own audio file and preview point
    const followedSetKeyRef = useRef(selectedSetKey);
    useEffect(() => {
        const sameSet = followedSetKeyRef.current === selectedSetKey;
        followedSetKeyRef.current = selectedSetKey;
        if (!sameSet || !selectedPreviewPath) return;
        const timer = window.setTimeout(() => {
            if (previewIsOn(selectedPreviewPath)) return;
            const { mapPath } = previewStateRef.current;
            if (chartPreviewOpenRef.current) {
                chartPreviewAudioRef.current = !effectiveAutoPreviewDiff;
            } else if (mapPath === null || !previewIsOn(mapPath)) {
                return;
            }
            void startPreview(selectedPreviewPath, { keepIfSameAudio: true });
        }, DIFF_AUDIO_DELAY_MS);
        return () => window.clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedSetKey, selectedPreviewPath]);

    function handleSelectSet(set: BeatmapSetGroup, e?: React.MouseEvent) {
        setContextMenu(null);

        if (e && e.shiftKey && selectedSet) {
            const a = visibleSetLayouts.findIndex(
                (l) => l.row.kind === "set" && l.row.set.id === selectedSet.id,
            );
            const b = visibleSetLayouts.findIndex(
                (l) => l.row.kind === "set" && l.row.set.id === set.id,
            );
            if (a !== -1 && b !== -1) {
                const lo = Math.min(a, b);
                const hi = Math.max(a, b);
                setBatchSelectedIds((prev) => {
                    const next = new Set(prev);
                    for (let i = lo; i <= hi; i++) {
                        const row = visibleSetLayouts[i].row;
                        if (
                            row.kind === "set" &&
                            row.set.libraryKind !== "osu-lazer"
                        ) {
                            next.add(row.set.id);
                        }
                    }
                    return next;
                });
            }
        } else if (e && (e.ctrlKey || e.metaKey)) {
            if (set.libraryKind !== "osu-lazer") {
                toggleBatchSetId(set.id);
            }
        }

        if (selectedSet?.id !== set.id) diffAnchorKeyRef.current = null;
        setSelectedSetId(set.id);
        setSelectedDiffKey(defaultDiffKey(set));
    }

    // Searching (or filtering the set's difficulties) selects the first match,
    // unless the selected difficulty already is one
    const selectionQueriesRef = useRef({ deferredQuery, diffQuery });
    useEffect(() => {
        const last = selectionQueriesRef.current;
        if (
            last.deferredQuery === deferredQuery &&
            last.diffQuery === diffQuery
        ) {
            return;
        }
        selectionQueriesRef.current = { deferredQuery, diffQuery };
        if (!selectedDiff || !matchedDiffKeys?.size) return;
        if (matchedDiffKeys.has(mapEntryKey(selectedDiff))) return;
        diffAnchorKeyRef.current = null;
        setSelectedDiffKey(mapEntryKey(shownDiffs[0]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deferredQuery, diffQuery]);

    function handleSelectDifficulty(
        diff: LibraryMapEntry,
        e?: React.MouseEvent,
    ) {
        setContextMenu(null);
        const key = mapEntryKey(diff);
        const canBatch = selectedSet?.libraryKind !== "osu-lazer";

        if (e && e.shiftKey && selectedSet && canBatch) {
            // Range from the last clicked difficulty of this set, in the
            // order they are listed
            const list = shownDiffs;
            const anchorKey = diffAnchorKeyRef.current ?? selectedDiffKeyResolved;
            const a = list.findIndex((d) => mapEntryKey(d) === anchorKey);
            const b = list.findIndex((d) => mapEntryKey(d) === key);
            if (b !== -1) {
                const lo = a === -1 ? b : Math.min(a, b);
                const hi = a === -1 ? b : Math.max(a, b);
                setBatchSelectedDiffKeys((prev) => {
                    const next = new Set(prev);
                    for (let i = lo; i <= hi; i++) {
                        next.add(mapEntryKey(list[i]));
                    }
                    return next;
                });
            }
        } else if (e && (e.ctrlKey || e.metaKey) && canBatch) {
            toggleBatchDiffKey(key);
            diffAnchorKeyRef.current = key;
        } else {
            diffAnchorKeyRef.current = key;
        }

        setSelectedDiffKey(key);
        if (effectiveAutoPreviewDiff) {
            void startPreview(diff.mapPath, { keepIfSameAudio: true });
        }
    }

    function deleteSetKeepingPlace(targetSet: BeatmapSetGroup) {
        const idx = visibleSetLayouts.findIndex(
            (l) => l.row.kind === "set" && l.row.set.id === targetSet.id,
        );
        onDeleteSet(targetSet, () => {
            stopPreview();
            if (idx === -1) return;
            const neighbor =
                visibleSetLayouts[idx + 1] ?? visibleSetLayouts[idx - 1];
            if (neighbor && neighbor.row.kind === "set") {
                setSelectedSetId(neighbor.row.set.id);
                setSelectedDiffKey(defaultDiffKey(neighbor.row.set));
            } else {
                setSelectedSetId(null);
                setSelectedDiffKey(null);
            }
        });
    }

    function openContextMenu(e: React.MouseEvent, menu: ContextMenuState) {
        e.preventDefault();
        e.stopPropagation();
        // Kept inside the viewport with its measured size when drawn
        setContextMenu({ ...menu, x: e.clientX, y: e.clientY });
    }

    // Dismiss context menu on click outside, Escape, or scroll
    useEffect(() => {
        if (!contextMenu) return;
        const close = () => setContextMenu(null);
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            // Handled: the same key must not also clear the selection
            e.preventDefault();
            close();
        };
        window.addEventListener("mousedown", close);
        window.addEventListener("keydown", onKey);
        window.addEventListener("resize", close);
        return () => {
            window.removeEventListener("mousedown", close);
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", close);
        };
    }, [contextMenu]);

    // One step per press: a held key (such as the Esc that left the editor)
    // does not go on to Home
    function handleEscape(e: KeyboardEvent, target: HTMLElement) {
        if (e.defaultPrevented) return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        e.preventDefault();
        if (e.repeat || contextMenu) return;
        if (target.tagName === "SELECT") {
            // May have just closed its dropdown
            target.blur();
        } else if (chartPreviewShown) {
            closeChartPreview();
        } else if (target === searchInputRef.current && filter.query !== "") {
            setFilter((prev) => ({ ...prev, query: "" }));
        } else if (target === diffFilterInputRef.current && diffQuery !== "") {
            changeDiffQuery("");
        } else if (hasBatchSelection) {
            clearBatchSelection();
        } else {
            onGoHome();
        }
    }

    // Difficulties changed from the map preview, which covers their list
    useEffect(() => {
        if (!chartPreviewOpenRef.current) return;
        selectedDiffRowRef.current?.scrollIntoView({ block: "nearest" });
    }, [selectedDiffKeyResolved]);

    // Keyboard navigation: Up/Down through visible sets (with the map preview
    // open, through the set's difficulties: Shift for sets), Enter opens selected diff,
    // Space toggles preview, Ctrl+F focuses the search box, Delete removes the
    // selected difficulty and Shift+Delete the whole set (both ask first), Esc
    // steps back one thing at a time until Home
    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (isModalLayerOpen()) return;
            const target = e.target as HTMLElement;

            if (
                e.code === "KeyF" &&
                (e.ctrlKey || e.metaKey) &&
                !e.shiftKey &&
                !e.altKey
            ) {
                e.preventDefault();
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
                return;
            }

            if (e.key === "Escape") {
                handleEscape(e, target);
                return;
            }

            if (selectedDiff && isChartPreviewKey(e, target)) {
                e.preventDefault();
                if (e.repeat) return;
                toggleChartPreview();
                return;
            }

            if (visibleSetLayouts.length === 0) return;
            if (target.tagName === "SELECT") return;

            if (
                e.code === "Delete" &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                target.tagName !== "INPUT" &&
                target.tagName !== "TEXTAREA" &&
                openingPath === null &&
                selectedSet &&
                selectedSet.libraryKind !== "osu-lazer"
            ) {
                e.preventDefault();
                if (e.shiftKey) {
                    deleteSetKeepingPlace(selectedSet);
                } else if (
                    selectedDiff &&
                    canDeleteDifficultyAlone(selectedSet, selectedDiff)
                ) {
                    stopPreview();
                    onDeleteDifficulty(selectedDiff, selectedSet);
                }
                return;
            }

            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (chartPreviewShown && !e.shiftKey) {
                    const idx = shownDiffs.findIndex(
                        (d) => mapEntryKey(d) === selectedDiffKeyResolved,
                    );
                    const next =
                        shownDiffs[e.key === "ArrowDown" ? idx + 1 : idx - 1];
                    if (!next) return;
                    diffAnchorKeyRef.current = null;
                    setSelectedDiffKey(mapEntryKey(next));
                    return;
                }
                const currentIdx = visibleSetLayouts.findIndex(
                    (l) =>
                        l.row.kind === "set" &&
                        l.row.set.id === selectedSet?.id,
                );
                const delta = e.key === "ArrowDown" ? 1 : -1;
                const nextIdx = Math.min(
                    visibleSetLayouts.length - 1,
                    Math.max(0, (currentIdx === -1 ? 0 : currentIdx) + delta),
                );
                if (nextIdx === currentIdx) return;
                const nextLayout = visibleSetLayouts[nextIdx];
                if (nextLayout.row.kind !== "set") return;
                handleSelectSet(nextLayout.row.set);

                const el = listRef.current;
                if (el) {
                    const topPad = nextLayout.row.indented
                        ? PACK_ROW_HEIGHT + ROW_GAP
                        : 0;
                    const rowTop = nextLayout.top - topPad;
                    const rowBottom = nextLayout.top + nextLayout.height;
                    if (rowTop < el.scrollTop) {
                        el.scrollTop = Math.max(0, rowTop);
                    } else if (
                        rowBottom + 20 >
                        el.scrollTop + el.clientHeight
                    ) {
                        el.scrollTop = rowBottom + 20 - el.clientHeight;
                    }
                }
            } else if (
                e.key === "Enter" &&
                // The command palette closes with the Enter that runs a command
                !e.defaultPrevented &&
                target.tagName !== "BUTTON" &&
                openingPath === null
            ) {
                const targetDiff = selectedDiff ?? selectedSet?.difficulties[0];
                if (targetDiff) {
                    e.preventDefault();
                    stopPreview();
                    onOpenMap(targetDiff);
                }
            } else if (
                e.code === "Space" &&
                !e.repeat &&
                !e.defaultPrevented &&
                target.tagName !== "INPUT" &&
                target.tagName !== "TEXTAREA" &&
                target.tagName !== "BUTTON"
            ) {
                e.preventDefault();
                togglePreviewRef.current();
            }
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        visibleSetLayouts,
        selectedSet,
        selectedDiff,
        openingPath,
        onOpenMap,
        onDeleteDifficulty,
        contextMenu,
        filter.query,
        diffQuery,
        shownDiffs,
        deferredQuery,
        hasBatchSelection,
        onGoHome,
        chartPreviewOpen,
        chartPreview.shortcut,
        effectiveAutoPreviewDiff,
    ]);

    const startIndex = Math.max(
        0,
        findFirstRowIndexAtY(rowLayouts, scrollTop) - LIST_OVERSCAN,
    );
    const endIndex = Math.min(
        rowLayouts.length,
        findFirstRowIndexAtY(rowLayouts, scrollTop + viewportHeight) +
            1 +
            LIST_OVERSCAN,
    );
    const visibleLayouts = rowLayouts.slice(startIndex, endIndex);

    const totalFilteredCharts = useMemo(
        () => filteredSets.reduce((sum, s) => sum + s.difficulties.length, 0),
        [filteredSets],
    );

    // Right-click on one of several selected charts: actions on all of them
    // Pin / unpin one difficulty (a pinned set's difficulty unpins only it)
    function renderPinDiffButton(diff: LibraryMapEntry) {
        const pinned = isDiffPinned(pinnedMaps, diff);
        return (
            <>
                <button
                    title="Pinned maps are listed under Pinned in the library sidebar"
                    onClick={() => {
                        setContextMenu(null);
                        onTogglePinDiff(diff);
                    }}
                >
                    {pinned ? "Unpin Difficulty" : "Pin Difficulty"}
                </button>
                <div className="menu-sep" />
            </>
        );
    }

    function renderMultiChartMenu(menuSet: BeatmapSetGroup) {
        const keysInSet = new Set(
            batchSelectedDiffs
                .filter((item) => item.set.id === menuSet.id)
                .map((item) => mapEntryKey(item.diff)),
        );
        const osuDiffs = batchSelectedDiffs
            .map((item) => item.diff)
            .filter((d) => d.mapPath.toLowerCase().endsWith(".osu"));
        const count = batchSelectedDiffs.length;
        const busy = openingPath !== null;
        return (
            <>
                <button
                    disabled={busy || keysInSet.size === 0}
                    title="Export this beatmapset with only the selected charts"
                    onClick={() => {
                        const target = setWithDifficulties(menuSet, keysInSet);
                        setContextMenu(null);
                        stopPreview();
                        onExportSet(target);
                    }}
                >
                    Export Set ({keysInSet.size}{" "}
                    {keysInSet.size === 1 ? "chart" : "charts"})…
                </button>
                <button
                    disabled={busy || osuDiffs.length === 0}
                    title={
                        osuDiffs.length === 0
                            ? "Rates can only be created for .osu charts"
                            : "Create the same rates for every selected .osu chart"
                    }
                    onClick={() => {
                        setContextMenu(null);
                        stopPreview();
                        onCreateRatesForDiffs(osuDiffs);
                    }}
                >
                    Create Rates ({osuDiffs.length}{" "}
                    {osuDiffs.length === 1 ? "chart" : "charts"})…
                </button>
                <button
                    onClick={() => {
                        setContextMenu(null);
                        stopPreview();
                        onBatchEditSets(batchSelectedChartSets);
                    }}
                >
                    Batch Edit Metadata ({count} charts)…
                </button>
                <div className="menu-sep" />
                <button
                    className="danger"
                    disabled={busy}
                    onClick={() => {
                        const items = batchSelectedDiffs;
                        setContextMenu(null);
                        stopPreview();
                        // Chart indexes inside .sm / .ssc files shift after a
                        // removal, so the selection is not kept
                        setBatchSelectedDiffKeys(new Set());
                        diffAnchorKeyRef.current = null;
                        onDeleteDifficulties(items);
                    }}
                >
                    Delete Difficulties ({count})…
                </button>
            </>
        );
    }

    const chartCountsByLibrary = useMemo(() => {
        const counts = new Map<string, number>();
        for (const m of maps) {
            counts.set(m.libraryId, (counts.get(m.libraryId) ?? 0) + 1);
        }
        return counts;
    }, [maps]);

    const emptyState = libraryEmptyState({
        libraries,
        chartCount: maps.length,
        loaded: libraryLoaded,
        scanning,
    });

    return (
        <main className="hub-page">
            <header className="hub-topbar">
                <div className="hub-topbar-left">
                    <button
                        className="brand-btn"
                        title="Back to Home"
                        aria-label="Back to Home"
                        onClick={onGoHome}
                    >
                        <HiroMark size={24} />
                    </button>
                    <span className="hub-title">Library Explorer</span>
                </div>

                <div className="hub-topbar-right">
                    {activeSession && (
                        <>
                            <button
                                className="hub-resume-btn"
                                onClick={onResumeEditor}
                            >
                                {activeSession.dirty && (
                                    <span
                                        className="dirty-dot"
                                        title="Unsaved changes"
                                    />
                                )}
                                <span>
                                    Resume: {activeSession.title} [
                                    {activeSession.diffName}]
                                </span>
                            </button>

                            <button
                                className="btn"
                                title={
                                    activeSession.dirty
                                        ? "Save changes and close the active map"
                                        : "Close the active map session"
                                }
                                onClick={onSaveAndCloseSession}
                            >
                                {activeSession.dirty
                                    ? "Save & Exit"
                                    : "Close map"}
                            </button>
                        </>
                    )}

                    <button className="btn" onClick={onAddLibrary}>
                        + Add Library
                    </button>

                    <button
                        className="btn"
                        disabled={scanning || libraries.length === 0}
                        onClick={onRescan}
                    >
                        {scanning ? "Scanning…" : "Rescan"}
                    </button>

                    {onOpenOptions && (
                        <button
                            className="btn btn-with-icon"
                            title={
                                optionsShortcut
                                    ? `Options (${optionsShortcut})`
                                    : "Options"
                            }
                            onClick={onOpenOptions}
                        >
                            <OptionsIcon size={14} />
                            Options
                        </button>
                    )}
                </div>
            </header>

            <section className="explorer-toolbar">
                <div className="explorer-search-row">
                    <div className="explorer-search-wrap">
                        <input
                            ref={searchInputRef}
                            type="text"
                            aria-label="Search maps"
                            className="explorer-search"
                            placeholder="Search title, artist, mapper, pack, difficulty, or 4k / 7k…"
                            value={filter.query}
                            onChange={(e) =>
                                setFilter((prev) => ({
                                    ...prev,
                                    query: e.target.value,
                                }))
                            }
                        />
                        {filter.query && (
                            <button
                                className="explorer-search-clear"
                                title="Clear search"
                                aria-label="Clear search"
                                onClick={() =>
                                    setFilter((prev) => ({
                                        ...prev,
                                        query: "",
                                    }))
                                }
                            >
                                <CloseIcon size={12} className="icon-inline" />
                            </button>
                        )}
                    </div>

                    <div className="explorer-sort-group">
                        <select
                            aria-label="Sort maps"
                            className="explorer-select"
                            value={filter.sortBy}
                            onChange={(e) => {
                                const nextSort = e.target
                                    .value as LibrarySortBy;
                                if (nextSort === "random") {
                                    reshuffleRandom();
                                }
                                setFilter((prev) => ({
                                    ...prev,
                                    sortBy: nextSort,
                                }));
                                onChangeSortBy?.(nextSort);
                            }}
                        >
                            <option value="title">Sort: Title (A–Z)</option>
                            <option value="artist">Sort: Artist (A–Z)</option>
                            <option value="mapper">Sort: Mapper (A–Z)</option>
                            <option value="recent">
                                Sort: Recently Modified
                            </option>
                            <option value="bpm">Sort: BPM (High–Low)</option>
                            <option value="random">Sort: Random</option>
                        </select>
                        {filter.sortBy === "random" && (
                            <button
                                className="btn explorer-reshuffle-btn"
                                title="Shuffle order again"
                                aria-label="Shuffle order again"
                                onClick={reshuffleRandom}
                            >
                                <ShuffleIcon size={14} className="icon-inline" />
                            </button>
                        )}
                    </div>

                    <span className="explorer-stats">
                        {scanning
                            ? scanProgress
                                ? `Scanning… ${scanProgress.maniaFound.toLocaleString()} charts / ${scanProgress.filesChecked.toLocaleString()} files checked`
                                : "Scanning library folders…"
                            : `${filteredSets.length.toLocaleString()} ${filteredSets.length === 1 ? "set" : "sets"} · ${totalFilteredCharts.toLocaleString()} ${totalFilteredCharts === 1 ? "chart" : "charts"}`}
                    </span>
                </div>
            </section>

            {scanning && (
                <div className="scan-banner">
                    <div className="scan-banner-left">
                        <span className="scan-dot" />
                        <span>
                            Scanning {scanProgress?.libraryName ?? "libraries"}…
                            {scansWaiting > 0 &&
                                ` · ${scansWaiting} more waiting`}
                        </span>
                    </div>
                    <div className="scan-counts">
                        <span>
                            <strong>
                                {(
                                    scanProgress?.maniaFound ?? 0
                                ).toLocaleString()}
                            </strong>{" "}
                            charts
                        </span>
                        <span>
                            <strong>
                                {(
                                    scanProgress?.filesChecked ?? 0
                                ).toLocaleString()}
                            </strong>{" "}
                            files checked
                        </span>
                        <span>
                            <strong>
                                {(
                                    scanProgress?.foldersScanned ?? 0
                                ).toLocaleString()}
                            </strong>{" "}
                            folders
                        </span>
                    </div>
                </div>
            )}

            {scanError && <div className="explorer-error">{scanError}</div>}

            {!scanning && refreshNotice && (
                <div className="refresh-notice" role="status">
                    <span>{refreshNotice}</span>
                    {onDismissRefreshNotice && (
                        <button
                            className="refresh-notice-close"
                            title="Dismiss"
                            aria-label="Dismiss"
                            onClick={onDismissRefreshNotice}
                        >
                            <CloseIcon size={12} className="icon-inline" />
                        </button>
                    )}
                </div>
            )}

            <div className="explorer-main">
                {libraries.length > 0 && (
                    <LibrarySidebar
                        libraries={libraries}
                        libraryId={filter.libraryId}
                        keymode={filter.keymode}
                        chartCounts={chartCountsByLibrary}
                        pinnedCount={pinnedCount}
                        onSelectLibrary={selectLibraryFilter}
                        onSelectKeymode={selectKeymodeFilter}
                    />
                )}

                <div className="explorer-content">
                    {emptyState ? (
                        <div className="home-content">
                            <LibraryEmptyPanel
                                state={emptyState}
                                onAddLibrary={onAddLibrary}
                                onImport={onImport}
                                onNewChart={onNewChart}
                                onRescan={onRescan}
                            />
                        </div>
                    ) : filteredSets.length === 0 ? (
                        <div className="home-content">
                            <div className="hub-empty">
                                {scanning
                                    ? "Scanning your library for VSRG charts…"
                                    : maps.length === 0
                                      ? "Loading your libraries…"
                                      : pinnedView && pinnedCount === 0
                                        ? "Nothing pinned yet. Right-click a beatmapset or a difficulty and choose Pin."
                                        : "No beatmapsets match your current search or filter."}
                            </div>
                        </div>
                    ) : (
                        <div className="explorer-body">
                            <div className="explorer-sets-pane">
                                {hasBatchSelection && (
                                    <div className="batch-selection-bar">
                                        <span className="batch-selection-info">
                                            <strong>
                                                {editableBatchCount}
                                            </strong>{" "}
                                            {editableBatchCount === 1
                                                ? "set"
                                                : "sets"}{" "}
                                            ·{" "}
                                            <strong>
                                                {batchSelectedDiffs.length}
                                            </strong>{" "}
                                            {batchSelectedDiffs.length === 1
                                                ? "chart"
                                                : "charts"}{" "}
                                            selected
                                            <span className="batch-selection-hint">
                                                {" "}
                                                · Ctrl/Shift+Click to select
                                            </span>
                                        </span>
                                        <div className="batch-selection-actions">
                                            <button
                                                className="btn"
                                                onClick={
                                                    selectAllVisibleEditableSets
                                                }
                                            >
                                                Select visible (
                                                {filteredSets.length})
                                            </button>
                                            <button
                                                className="btn"
                                                onClick={clearBatchSelection}
                                            >
                                                Clear
                                            </button>
                                            <button
                                                className="btn btn-primary"
                                                disabled={
                                                    batchEditTargets.every(
                                                        (s) =>
                                                            s.libraryKind ===
                                                            "osu-lazer",
                                                    )
                                                }
                                                onClick={() => {
                                                    stopPreview();
                                                    onBatchEditSets(
                                                        batchEditTargets,
                                                    );
                                                }}
                                            >
                                                Batch Edit Metadata…
                                            </button>
                                        </div>
                                    </div>
                                )}
                                <div
                                    style={{
                                        position: "relative",
                                        flex: 1,
                                        minHeight: 0,
                                        display: "flex",
                                        flexDirection: "column",
                                    }}
                                >
                                    {stickyPack && (
                                        <div className="pack-sticky-wrap">
                                            <PackRow
                                                pack={stickyPack.pack}
                                                libraryRoot={libraryRootById.get(
                                                    stickyPack.pack.libraryId,
                                                )}
                                                expanded={true}
                                                sticky={true}
                                                onToggle={() =>
                                                    togglePack(
                                                        stickyPack.pack,
                                                        stickyPack.headerTop,
                                                    )
                                                }
                                                onContextMenu={(e) =>
                                                    openContextMenu(e, {
                                                        kind: "pack",
                                                        x: e.clientX,
                                                        y: e.clientY,
                                                        pack: stickyPack.pack,
                                                    })
                                                }
                                            />
                                        </div>
                                    )}

                                    <div
                                        ref={listRef}
                                        className="explorer-sets"
                                        onScroll={(e) => {
                                            setScrollTop(
                                                e.currentTarget.scrollTop,
                                            );
                                            if (contextMenu)
                                                setContextMenu(null);
                                        }}
                                    >
                                        <div
                                            className="explorer-sets-inner"
                                            style={{ height: totalHeight }}
                                        >
                                            {visibleLayouts.map((item) => {
                                                if (item.row.kind === "pack") {
                                                    const { pack, expanded } =
                                                        item.row;
                                                    return (
                                                        <PackRow
                                                            key={pack.id}
                                                            pack={pack}
                                                            libraryRoot={libraryRootById.get(
                                                                pack.libraryId,
                                                            )}
                                                            expanded={expanded}
                                                            top={item.top}
                                                            onToggle={() =>
                                                                togglePack(pack)
                                                            }
                                                            onContextMenu={(
                                                                e,
                                                            ) =>
                                                                openContextMenu(
                                                                    e,
                                                                    {
                                                                        kind: "pack",
                                                                        x: e.clientX,
                                                                        y: e.clientY,
                                                                        pack,
                                                                    },
                                                                )
                                                            }
                                                        />
                                                    );
                                                }

                                                const { set, indented } =
                                                    item.row;
                                                return (
                                                    <SetRow
                                                        key={set.id}
                                                        set={set}
                                                        libraryRoot={libraryRootById.get(
                                                            set.libraryId,
                                                        )}
                                                        top={item.top}
                                                        indented={indented}
                                                        selected={
                                                            selectedSet?.id ===
                                                            set.id
                                                        }
                                                        batchSelected={batchSelectedIds.has(
                                                            set.id,
                                                        )}
                                                        showCheckbox={
                                                            batchSelectedIds.size >
                                                            0
                                                        }
                                                        onSelect={(e) =>
                                                            handleSelectSet(
                                                                set,
                                                                e,
                                                            )
                                                        }
                                                        onToggleBatch={() => {
                                                            if (
                                                                set.libraryKind !==
                                                                "osu-lazer"
                                                            ) {
                                                                toggleBatchSetId(
                                                                    set.id,
                                                                );
                                                            }
                                                        }}
                                                        onOpenFirst={() => {
                                                            const first =
                                                                defaultDifficulty(
                                                                    set,
                                                                    deferredQuery,
                                                                );
                                                            if (
                                                                openingPath ===
                                                                    null &&
                                                                first
                                                            ) {
                                                                stopPreview();
                                                                onOpenMap(
                                                                    first,
                                                                );
                                                            }
                                                        }}
                                                        onContextMenu={(e) => {
                                                            handleSelectSet(
                                                                set,
                                                            );
                                                            openContextMenu(e, {
                                                                kind: "set",
                                                                x: e.clientX,
                                                                y: e.clientY,
                                                                set,
                                                            });
                                                        }}
                                                    />
                                                );
                                            })}
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <aside
                                className="explorer-detail"
                                inert={chartPreviewShown}
                            >
                                {!selectedSet ? (
                                    <div className="hub-empty">
                                        Select a song or expand a pack on the
                                        left to inspect its difficulties and
                                        preview audio.
                                    </div>
                                ) : (
                                    <>
                                        <div className="detail-banner">
                                            {detailBannerUrl && (
                                                <>
                                                    <div
                                                        className="detail-banner-bg"
                                                        style={{
                                                            backgroundImage: `url("${detailBannerUrl}")`,
                                                        }}
                                                    />
                                                    <div className="detail-banner-scrim" />
                                                </>
                                            )}
                                            <div className="detail-banner-content">
                                                <h2 className="detail-title">
                                                    {selectedSet.title}
                                                </h2>
                                                <span className="detail-artist">
                                                    {selectedSet.artist}
                                                </span>
                                                <div className="detail-meta">
                                                    <span className="lib-badge">
                                                        {
                                                            selectedSet.libraryName
                                                        }{" "}
                                                        (
                                                        {libraryKindLabel(
                                                            selectedSet.libraryKind,
                                                        )}
                                                        )
                                                    </span>
                                                    {selectedSet.packName && (
                                                        <span className="lib-badge">
                                                            {
                                                                selectedSet.packName
                                                            }
                                                        </span>
                                                    )}
                                                    <span>
                                                        Mapped by{" "}
                                                        {selectedDiff?.mapper ||
                                                            selectedSet.mapper}
                                                    </span>
                                                    <span>
                                                        {selectedDiff
                                                            ? formatBpmRange(
                                                                  selectedDiff.minBpm,
                                                                  selectedDiff.maxBpm,
                                                              )
                                                            : formatBpmRange(
                                                                  selectedSet.minBpm,
                                                                  selectedSet.maxBpm,
                                                              )}
                                                    </span>
                                                </div>
                                                <span className="detail-folder">
                                                    {selectedSet.folderName}
                                                </span>
                                            </div>
                                        </div>

                                        <div className="preview-bar">
                                            <div className="preview-bar-left">
                                                <button
                                                    className={`preview-btn btn-with-icon${
                                                        previewState.mapPath ===
                                                            selectedPreviewPath &&
                                                        previewState.status ===
                                                            "playing"
                                                            ? " playing"
                                                            : ""
                                                    }`}
                                                    disabled={
                                                        !selectedPreviewPath
                                                    }
                                                    title="Toggle audio preview (Space)"
                                                    onClick={(e) => {
                                                        e.currentTarget.blur();
                                                        togglePreviewForSelected();
                                                    }}
                                                >
                                                    {previewState.mapPath ===
                                                        selectedPreviewPath &&
                                                    previewState.status ===
                                                        "playing" ? (
                                                        <>
                                                            <StopIcon size={12} />
                                                            Stop
                                                        </>
                                                    ) : previewState.mapPath ===
                                                          selectedPreviewPath &&
                                                      previewState.status ===
                                                          "loading" ? (
                                                        "Loading…"
                                                    ) : (
                                                        <>
                                                            <PlayIcon size={12} />
                                                            Preview
                                                        </>
                                                    )}
                                                </button>
                                                <span className="preview-status">
                                                    {previewState.mapPath ===
                                                        selectedPreviewPath &&
                                                    previewState.status ===
                                                        "playing" &&
                                                    previewState.previewTimeMs !==
                                                        null
                                                        ? `Playing from ${formatPreviewTime(previewState.previewTimeMs)}`
                                                        : previewState.mapPath ===
                                                                selectedPreviewPath &&
                                                            previewState.status ===
                                                                "unavailable"
                                                          ? "Audio preview unavailable"
                                                          : "Audio preview"}
                                                </span>
                                            </div>
                                        </div>

                                        <div className="detail-actions">
                                            {selectedSet.libraryKind ===
                                            "osu-lazer" ? (
                                                <button
                                                    className="btn"
                                                    disabled={
                                                        !selectedPreviewPath ||
                                                        openingPath !== null
                                                    }
                                                    title="Copy this beatmapset with real filenames into an editable library so you can edit or export it"
                                                    onClick={() => {
                                                        stopPreview();
                                                        onCloneLazerSet(
                                                            selectedSet,
                                                        );
                                                    }}
                                                >
                                                    Copy to Workspace…
                                                </button>
                                            ) : (
                                                <>
                                                    <button
                                                        className="btn"
                                                        disabled={
                                                            !selectedPreviewPath
                                                        }
                                                        title="Open this beatmapset folder in your file manager"
                                                        onClick={() => {
                                                            if (
                                                                selectedPreviewPath
                                                            ) {
                                                                onOpenFolder(
                                                                    selectedPreviewPath,
                                                                );
                                                            }
                                                        }}
                                                    >
                                                        Open folder
                                                    </button>

                                                    <button
                                                        className="btn"
                                                        disabled={
                                                            !selectedPreviewPath ||
                                                            openingPath !== null
                                                        }
                                                        title="Export this beatmapset as .osz, .qp, .zip, or chart file"
                                                        onClick={() => {
                                                            stopPreview();
                                                            onExportSet(
                                                                selectedSet,
                                                            );
                                                        }}
                                                    >
                                                        Export…
                                                    </button>

                                                    <button
                                                        className="btn"
                                                        disabled={
                                                            openingPath !== null
                                                        }
                                                        title="Copy this beatmapset, or one difficulty with its files, into a library"
                                                        onClick={() => {
                                                            const d =
                                                                selectedDiff ??
                                                                selectedSet
                                                                    .difficulties[0];
                                                            if (!d) return;
                                                            stopPreview();
                                                            onCopyToLibrary(
                                                                d,
                                                                "set",
                                                            );
                                                        }}
                                                    >
                                                        Copy to…
                                                    </button>

                                                    <button
                                                        className="btn"
                                                        disabled={
                                                            openingPath !== null
                                                        }
                                                        title="Find files no chart of this beatmapset uses and move them to the Recycle Bin"
                                                        onClick={() => {
                                                            stopPreview();
                                                            onFindUnusedFiles(
                                                                selectedSet,
                                                            );
                                                        }}
                                                    >
                                                        Unused files…
                                                    </button>

                                                    {selectedDiff?.mapPath
                                                        .toLowerCase()
                                                        .endsWith(".osu") && (
                                                        <button
                                                            className="btn"
                                                            disabled={
                                                                openingPath !==
                                                                null
                                                            }
                                                            title="Create sped-up / slowed-down rate difficulties (.osu + .mp3)"
                                                            onClick={() => {
                                                                stopPreview();
                                                                onCreateRatesForDiff(
                                                                    selectedDiff,
                                                                );
                                                            }}
                                                        >
                                                            Rates…
                                                        </button>
                                                    )}

                                                    <button
                                                        className="btn danger-text"
                                                        disabled={
                                                            openingPath !== null
                                                        }
                                                        title="Move this beatmapset folder to the Recycle Bin"
                                                        onClick={() => {
                                                            deleteSetKeepingPlace(
                                                                selectedSet,
                                                            );
                                                        }}
                                                    >
                                                        Delete set
                                                    </button>
                                                </>
                                            )}
                                        </div>

                                        <div className="diff-list-hint">
                                            Click to select &amp; preview ·
                                            Double-click or Enter to open ·
                                            Ctrl/Shift+Click to multi-select ·
                                            Right-click for options
                                            {chartPreview.shortcut &&
                                                ` · ${formatShortcut(chartPreview.shortcut)} to preview the map`}
                                        </div>

                                        {diffFilterShown && (
                                            <div className="diff-filter-row">
                                                <div className="explorer-search-wrap">
                                                    <input
                                                        ref={diffFilterInputRef}
                                                        type="text"
                                                        className="explorer-search"
                                                        placeholder="Filter difficulties by name or 4k / 7k…"
                                                        value={diffQuery}
                                                        onChange={(e) =>
                                                            changeDiffQuery(
                                                                e.target.value,
                                                            )
                                                        }
                                                    />
                                                    {diffQuery && (
                                                        <button
                                                            className="explorer-search-clear"
                                                            title="Clear filter"
                                                            aria-label="Clear filter"
                                                            onClick={() =>
                                                                changeDiffQuery(
                                                                    "",
                                                                )
                                                            }
                                                        >
                                                            <CloseIcon size={12} className="icon-inline" />
                                                        </button>
                                                    )}
                                                </div>
                                                <span className="diff-filter-count">
                                                    {filteredDiffKeys?.size ??
                                                        shownDiffs.length}{" "}
                                                    of{" "}
                                                    {
                                                        selectedSet.difficulties
                                                            .length
                                                    }
                                                </span>
                                            </div>
                                        )}

                                        <div className="diff-list">
                                            {filteredDiffKeys?.size === 0 && (
                                                <div className="diff-list-hint">
                                                    No difficulties match this
                                                    filter.
                                                </div>
                                            )}
                                            {shownDiffs.map(
                                                (diff) => {
                                                    const diffKey =
                                                        mapEntryKey(diff);
                                                    const isSelectedDiff =
                                                        selectedDiffKeyResolved ===
                                                        diffKey;
                                                    const isOpening =
                                                        openingPath ===
                                                        diff.mapPath;
                                                    const isActive =
                                                        activeSession?.mapPath ===
                                                            diff.mapPath &&
                                                        activeSession?.chartIndex ===
                                                            diff.chartIndex;
                                                    const isSsc = diff.mapPath
                                                        .toLowerCase()
                                                        .endsWith(".ssc");
                                                    const isBatchSelected =
                                                        batchSelectedDiffKeys.has(
                                                            diffKey,
                                                        );
                                                    const searchClass =
                                                        !matchedDiffKeys?.size
                                                            ? ""
                                                            : matchedDiffKeys.has(
                                                                    diffKey,
                                                                )
                                                              ? " search-match"
                                                              : " search-dimmed";

                                                    return (
                                                        <div
                                                            key={diffKey}
                                                            ref={
                                                                isSelectedDiff
                                                                    ? selectedDiffRowRef
                                                                    : undefined
                                                            }
                                                            className="diff-row-wrap"
                                                        >
                                                            <button
                                                                className={`diff-row${isSelectedDiff ? " selected" : ""}${isBatchSelected ? " batch-selected" : ""}${searchClass}`}
                                                                disabled={
                                                                    openingPath !==
                                                                    null
                                                                }
                                                                onClick={(
                                                                    e,
                                                                ) => {
                                                                    e.currentTarget.blur();
                                                                    handleSelectDifficulty(
                                                                        diff,
                                                                        e,
                                                                    );
                                                                }}
                                                                onDoubleClick={() => {
                                                                    stopPreview();
                                                                    onOpenMap(
                                                                        diff,
                                                                    );
                                                                }}
                                                                onContextMenu={(
                                                                    e,
                                                                ) => {
                                                                    handleSelectDifficulty(
                                                                        diff,
                                                                    );
                                                                    openContextMenu(
                                                                        e,
                                                                        {
                                                                            kind: "diff",
                                                                            x: e.clientX,
                                                                            y: e.clientY,
                                                                            set: selectedSet,
                                                                            diff,
                                                                        },
                                                                    );
                                                                }}
                                                            >
                                                                <div className="diff-row-left">
                                                                    <span className="lib-badge key">
                                                                        {
                                                                            diff.keyCount
                                                                        }
                                                                        K
                                                                    </span>

                                                                    <span className="diff-name">
                                                                        [
                                                                        {
                                                                            diff.diffName
                                                                        }
                                                                        ]
                                                                    </span>

                                                                    {isSsc && (
                                                                        <span className="lib-badge">
                                                                            .ssc
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className="diff-row-right">
                                                                    <span
                                                                        className={`diff-length${diff.lengthMs ? "" : " unknown"}`}
                                                                        title={
                                                                            diff.lengthMs
                                                                                ? "Chart length"
                                                                                : "Length not available for this chart"
                                                                        }
                                                                    >
                                                                        {formatChartLength(
                                                                            diff.lengthMs,
                                                                        )}
                                                                    </span>
                                                                    <span>
                                                                        {formatBpmRange(
                                                                            diff.minBpm,
                                                                            diff.maxBpm,
                                                                        )}
                                                                    </span>

                                                                    {isActive && (
                                                                        <span className="lib-badge active-map">
                                                                            Open
                                                                        </span>
                                                                    )}

                                                                    {isOpening && (
                                                                        <span>
                                                                            Opening…
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </button>
                                                        </div>
                                                    );
                                                },
                                            )}
                                        </div>
                                    </>
                                )}
                            </aside>
                            {selectedSet &&
                                selectedDiff &&
                                (chartPreviewOpen || chartPreviewMounted) && (
                                    <ChartPreviewPane
                                        title={selectedSet.title}
                                        diff={selectedDiff}
                                        settings={chartPreview}
                                        audio={previewPlayer}
                                        audioStatus={
                                            previewState.mapPath ===
                                            selectedDiff.mapPath
                                                ? previewState.status
                                                : "idle"
                                        }
                                        audioPath={previewState.audioPath}
                                        closing={!chartPreviewOpen}
                                        onClose={closeChartPreview}
                                    />
                                )}
                        </div>
                    )}
                </div>
            </div>

            {contextMenu && contextMenuPos && (
                <div
                    ref={contextMenuRef}
                    className="menu explorer-context-menu"
                    style={{ left: contextMenuPos.x, top: contextMenuPos.y }}
                    onMouseDown={(e) => e.stopPropagation()}
                >
                    {contextMenu.kind === "pack" ? (
                        <>
                            <button
                                onClick={() => {
                                    const p = contextMenu.pack;
                                    setContextMenu(null);
                                    togglePack(p);
                                }}
                            >
                                Toggle Pack
                            </button>
                            <div className="menu-sep" />
                            <button
                                onClick={() => {
                                    const p = contextMenu.pack;
                                    setContextMenu(null);
                                    selectPackSets(p);
                                }}
                            >
                                Select All Sets in Pack (
                                {contextMenu.pack.sets.length})
                            </button>
                            <button
                                disabled={contextMenu.pack.sets.every(
                                    (s) => s.libraryKind === "osu-lazer",
                                )}
                                onClick={() => {
                                    const setsInPack = contextMenu.pack.sets;
                                    setContextMenu(null);
                                    stopPreview();
                                    onBatchEditSets(setsInPack);
                                }}
                            >
                                Batch Edit Pack Metadata…
                            </button>
                        </>
                    ) : contextMenu.kind === "diff" &&
                      contextMenu.set.libraryKind === "osu-lazer" ? (
                        // osu!lazer sets are read-only: mirror the set menu
                        <>
                            {renderPinDiffButton(contextMenu.diff)}
                            <button
                                disabled={openingPath !== null}
                                onClick={() => {
                                    const s = contextMenu.set;
                                    setContextMenu(null);
                                    stopPreview();
                                    onCloneLazerSet(s);
                                }}
                            >
                                Copy Set to Workspace…
                            </button>
                        </>
                    ) : contextMenu.kind === "diff" &&
                      batchSelectedDiffs.length > 1 &&
                      batchSelectedDiffKeys.has(
                          mapEntryKey(contextMenu.diff),
                      ) ? (
                        renderMultiChartMenu(contextMenu.set)
                    ) : contextMenu.kind === "diff" ? (
                        <>
                            {renderPinDiffButton(contextMenu.diff)}
                            <button
                                onClick={() => {
                                    const path = contextMenu.diff.mapPath;
                                    setContextMenu(null);
                                    onOpenFolder(path);
                                }}
                            >
                                Open Folder
                            </button>

                            <button
                                disabled={openingPath !== null}
                                onClick={() => {
                                    const targetSet = contextMenu.set;
                                    setContextMenu(null);
                                    stopPreview();
                                    onExportSet(targetSet);
                                }}
                            >
                                Export Set…
                            </button>

                            <button
                                disabled={openingPath !== null}
                                onClick={() => {
                                    const d = contextMenu.diff;
                                    setContextMenu(null);
                                    stopPreview();
                                    onCopyToLibrary(d, "chart");
                                }}
                            >
                                Copy to Library…
                            </button>

                            {contextMenu.diff.mapPath
                                .toLowerCase()
                                .endsWith(".osu") && (
                                <button
                                    disabled={openingPath !== null}
                                    onClick={() => {
                                        const d = contextMenu.diff;
                                        setContextMenu(null);
                                        stopPreview();
                                        onCreateRatesForDiff(d);
                                    }}
                                >
                                    Create Rates…
                                </button>
                            )}

                            <button
                                onClick={() => {
                                    const s = contextMenu.set;
                                    setContextMenu(null);
                                    stopPreview();
                                    const targets =
                                        batchSelectedIds.has(s.id) &&
                                        batchSelectedSets.length > 1
                                            ? batchSelectedSets
                                            : [s];
                                    onBatchEditSets(targets);
                                }}
                            >
                                {batchSelectedIds.has(contextMenu.set.id) &&
                                batchSelectedSets.length > 1
                                    ? `Batch Edit Metadata (${batchSelectedSets.length} sets)…`
                                    : "Batch Edit Metadata…"}
                            </button>
                            {canDeleteDifficultyAlone(
                                contextMenu.set,
                                contextMenu.diff,
                            ) && (
                                <>
                                    <div className="menu-sep" />
                                    <button
                                        className="danger"
                                        disabled={openingPath !== null}
                                        onClick={() => {
                                            const d = contextMenu.diff;
                                            const s = contextMenu.set;
                                            setContextMenu(null);
                                            stopPreview();
                                            onDeleteDifficulty(d, s);
                                        }}
                                    >
                                        Delete Difficulty…
                                    </button>
                                </>
                            )}
                            <button
                                className="danger"
                                disabled={openingPath !== null}
                                onClick={() => {
                                    const s = contextMenu.set;
                                    setContextMenu(null);
                                    deleteSetKeepingPlace(s);
                                }}
                            >
                                Delete Beatmapset…
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                disabled={
                                    openingPath !== null ||
                                    !contextMenu.set.difficulties[0]
                                }
                                onClick={() => {
                                    const first =
                                        contextMenu.set.difficulties[0];
                                    setContextMenu(null);
                                    if (first) {
                                        stopPreview();
                                        onOpenMap(first);
                                    }
                                }}
                            >
                                Open First Difficulty
                            </button>
                            <button
                                disabled={!selectedPreviewPath}
                                onClick={() => {
                                    setContextMenu(null);
                                    // Right-clicking the set selected it
                                    togglePreviewForSelected();
                                }}
                            >
                                {previewState.mapPath === selectedPreviewPath &&
                                (previewState.status === "playing" ||
                                    previewState.status === "loading")
                                    ? "Stop Audio Preview"
                                    : "Play Audio Preview"}
                            </button>
                            <button
                                title="Pinned maps are listed under Pinned in the library sidebar"
                                onClick={() => {
                                    const s = contextMenu.set;
                                    setContextMenu(null);
                                    onTogglePinSet(s);
                                }}
                            >
                                {isSetPinned(pinnedMaps, contextMenu.set.id)
                                    ? "Unpin Set"
                                    : "Pin Set (all difficulties)"}
                            </button>
                            <div className="menu-sep" />
                            {contextMenu.set.libraryKind === "osu-lazer" ? (
                                <button
                                    disabled={openingPath !== null}
                                    onClick={() => {
                                        const s = contextMenu.set;
                                        setContextMenu(null);
                                        stopPreview();
                                        onCloneLazerSet(s);
                                    }}
                                >
                                    Copy Set to Workspace…
                                </button>
                            ) : (
                                <>
                                    <button
                                        disabled={
                                            !contextMenu.set.difficulties[0]
                                        }
                                        onClick={() => {
                                            const path =
                                                contextMenu.set.difficulties[0]
                                                    ?.mapPath;
                                            setContextMenu(null);
                                            if (path) onOpenFolder(path);
                                        }}
                                    >
                                        Open Folder
                                    </button>

                                    <button
                                        disabled={openingPath !== null}
                                        onClick={() => {
                                            const s = contextMenu.set;
                                            setContextMenu(null);
                                            stopPreview();
                                            onExportSet(s);
                                        }}
                                    >
                                        Export Set…
                                    </button>

                                    <button
                                        disabled={
                                            openingPath !== null ||
                                            !contextMenu.set.difficulties[0]
                                        }
                                        onClick={() => {
                                            const first =
                                                contextMenu.set.difficulties[0];
                                            setContextMenu(null);
                                            stopPreview();
                                            if (first) {
                                                onCopyToLibrary(first, "set");
                                            }
                                        }}
                                    >
                                        Copy to Library…
                                    </button>

                                    {contextMenu.set.difficulties.some((d) =>
                                        d.mapPath
                                            .toLowerCase()
                                            .endsWith(".osu"),
                                    ) && (
                                        <button
                                            disabled={openingPath !== null}
                                            onClick={() => {
                                                const targetDiff =
                                                    contextMenu.set.difficulties.find(
                                                        (d) =>
                                                            d.mapPath
                                                                .toLowerCase()
                                                                .endsWith(
                                                                    ".osu",
                                                                ),
                                                    );
                                                setContextMenu(null);
                                                if (targetDiff) {
                                                    stopPreview();
                                                    onCreateRatesForDiff(
                                                        targetDiff,
                                                    );
                                                }
                                            }}
                                        >
                                            Create Rates…
                                        </button>
                                    )}

                                    <button
                                        onClick={() => {
                                            const s = contextMenu.set;
                                            setContextMenu(null);
                                            stopPreview();
                                            const targets =
                                                batchSelectedIds.has(s.id) &&
                                                batchSelectedSets.length > 1
                                                    ? batchSelectedSets
                                                    : [s];
                                            onBatchEditSets(targets);
                                        }}
                                    >
                                        {batchSelectedIds.has(
                                            contextMenu.set.id,
                                        ) && batchSelectedSets.length > 1
                                            ? `Batch Edit Metadata (${batchSelectedSets.length} sets)…`
                                            : "Batch Edit Metadata…"}
                                    </button>

                                    <div className="menu-sep" />
                                    <button
                                        disabled={openingPath !== null}
                                        onClick={() => {
                                            const s = contextMenu.set;
                                            setContextMenu(null);
                                            stopPreview();
                                            onFindUnusedFiles(s);
                                        }}
                                    >
                                        Remove Unused Files…
                                    </button>
                                    <button
                                        className="danger"
                                        disabled={openingPath !== null}
                                        onClick={() => {
                                            const s = contextMenu.set;
                                            setContextMenu(null);
                                            deleteSetKeepingPlace(s);
                                        }}
                                    >
                                        Delete Beatmapset…
                                    </button>
                                </>
                            )}
                        </>
                    )}
                </div>
            )}
        </main>
    );
}
