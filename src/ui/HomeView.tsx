import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
    groupRecentMaps,
    mapEntryKey,
    type LibraryMapEntry,
    type LibrarySource,
    type RecentMapEntry,
    type RecentMapGroup,
} from "../core/library";
import {
    showsDifficultyName,
    type HomeMapNameMode,
} from "../core/homeMapNames";
import { libraryEmptyState } from "../core/libraryEmptyState";
import { isModalLayerOpen } from "../app/modalLayer";
import { loadAppVersion } from "../platform/appWindow";
import type { ScanProgress } from "../platform/libraryScanner";
import { tauriFs } from "../platform/tauriFs";
import { HomeEqualizer } from "./HomeEqualizer";
import { PauseIcon, PlayIcon, SkipIcon } from "./commonIcons";
import {
    ExitIcon,
    JoinSessionIcon,
    LibraryIcon,
    MusicIcon,
    NewChartIcon,
    OptionsIcon,
} from "./homeIcons";
import { HiroMark } from "./HiroMark";
import { LibraryEmptyPanel } from "./LibraryEmptyPanel";
import { UsageTotalsLine, type UsageTotalsSource } from "./UsageTotals";
import { useCardThumbnail } from "./useCardThumbnail";
import { usePopupPlacement } from "./usePopupPlacement";
import {
    HOME_MUSIC_TOGGLE_ATTR,
    useAmbientBackgrounds,
    useHomeMusic,
} from "./useHomeAmbient";
import "./LibraryView.css";
import "./HomeView.css";

interface OpenSessionSummary {
    entryKey: string;
    title: string;
    diffName: string;
    keyCount: number;
    dirty: boolean;
    // Live editor background (reflects unsaved BG changes)
    backgroundUrl?: string | null;
}

// Static beat-line pattern for the Library Explorer hero card
const HERO_PATTERN_BARS = Array.from({ length: 34 }, (_, i) => {
    const wave =
        0.55 * Math.abs(Math.sin(i * 0.52)) +
        0.3 * Math.abs(Math.sin(i * 1.37 + 0.8)) +
        (i % 4 === 0 ? 0.15 : 0);
    return Math.min(1, 0.18 + wave * 0.82);
});

function HeroPattern() {
    return (
        <svg
            className="home-hero-pattern"
            viewBox="0 0 204 60"
            preserveAspectRatio="xMaxYMid slice"
            aria-hidden="true"
        >
            {HERO_PATTERN_BARS.map((level, i) => {
                const h = level * 52;
                return (
                    <rect
                        key={i}
                        x={i * 6 + 2}
                        y={30 - h / 2}
                        width={2}
                        height={h}
                        rx={1}
                        opacity={i % 4 === 0 ? 0.9 : 0.55}
                    />
                );
            })}
        </svg>
    );
}

interface HomeViewProps {
    // Time in Hiro and editing totals (footer)
    usageSource?: UsageTotalsSource;
    libraries: readonly LibrarySource[];
    libraryMaps: readonly LibraryMapEntry[];
    // The saved index was read (before that, no maps means nothing)
    libraryLoaded: boolean;
    recentMaps: readonly RecentMapEntry[];
    scanning: boolean;
    scanProgress: ScanProgress | null;
    // Scans queued behind the running one
    scansWaiting: number;
    scanError: string | null;
    openingPath: string | null;
    activeSession: OpenSessionSummary | null;
    optionsShortcut?: string;
    newChartShortcut?: string;
    // Effective Master x Music volume for the background music
    musicVolume: number;
    musicPaused: boolean;
    onMusicPausedChange: (paused: boolean) => void;
    // Pauses and resumes the music (null while there is none)
    toggleMusicRef: RefObject<(() => void) | null>;
    mapNameMode: HomeMapNameMode;
    onOpenOptions: () => void;
    // Report a bug / Suggest a feature
    onOpenFeedback?: () => void;
    onNewChart: () => void;
    onImport: () => void;
    onAddLibrary: () => void;
    onRescan: () => void;
    // Opens the collab join dialog
    onJoinSession: () => void;
    onOpenExplorer: (libraryId?: string | "all") => void;
    onOpenRecent: (entry: RecentMapEntry) => void;
    onRemoveRecents: (keys: string[]) => void;
    onResumeEditor: () => void;
    onExit: () => void;
}

type RecentContextTarget =
    | { kind: "group"; group: RecentMapGroup }
    | { kind: "entry"; entry: RecentMapEntry };

type RecentContextMenu = RecentContextTarget & { x: number; y: number };

function isTextInput(target: HTMLElement): boolean {
    if (target.tagName === "TEXTAREA" || target.isContentEditable) return true;
    if (target.tagName !== "INPUT") return false;
    const type = (target as HTMLInputElement).type;
    return type !== "checkbox" && type !== "range" && type !== "button";
}

// Space belongs to the focused control: an input, or a button reached with
// the keyboard. A button that was only clicked does not keep it.
function focusedControlUsesSpace(): boolean {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || el === document.body) return false;
    return (
        el.isContentEditable ||
        el.matches("input, textarea, select, :focus-visible")
    );
}

function setKeyOf(entry: LibraryMapEntry): string {
    return `${entry.libraryId}::${entry.folderName}`;
}

function focusItem(el: HTMLElement) {
    el.focus();
    el.scrollIntoView({ block: "nearest" });
}

interface RecentGroupRowProps {
    group: RecentMapGroup;
    // Heads the group with its latest difficulty instead of the set title
    showDiffName: boolean;
    libraryRoot: string | undefined;
    beatmapsetId: number | undefined;
    missingKeys: ReadonlySet<string>;
    openingPath: string | null;
    onOpen: (entry: RecentMapEntry) => void;
    onGroupContextMenu: (e: React.MouseEvent, group: RecentMapGroup) => void;
    onEntryContextMenu: (e: React.MouseEvent, entry: RecentMapEntry) => void;
}

function RecentGroupRow({
    group,
    showDiffName,
    libraryRoot,
    beatmapsetId,
    missingKeys,
    openingPath,
    onOpen,
    onGroupContextMenu,
    onEntryContextMenu,
}: RecentGroupRowProps) {
    const primary =
        group.entries.find((e) => !missingKeys.has(mapEntryKey(e))) ?? null;
    const allMissing = primary === null;
    const thumbUrl = useCardThumbnail(
        (primary ?? group.entries[0]).mapPath,
        libraryRoot,
        beatmapsetId,
    );
    const busy = openingPath !== null;
    const diffTitle = showDiffName
        ? (primary ?? group.entries[0]).diffName
        : "";

    return (
        <div
            className={`recent-group${allMissing ? " missing" : ""}`}
            data-home-group
        >
            {thumbUrl && (
                <>
                    <div
                        className="recent-group-bg"
                        style={{ backgroundImage: `url("${thumbUrl}")` }}
                    />
                    <div className="recent-group-scrim" />
                </>
            )}

            <button
                className="recent-row"
                data-home-nav
                disabled={busy || allMissing}
                title={
                    primary
                        ? diffTitle
                            ? `Open ${group.title} [${primary.diffName}]`
                            : `Open [${primary.diffName}]`
                        : "This map can no longer be found on disk"
                }
                onClick={() => {
                    if (primary) onOpen(primary);
                }}
                onContextMenu={(e) => onGroupContextMenu(e, group)}
            >
                <div className="recent-main">
                    <span className="recent-title">
                        {diffTitle || group.title}
                    </span>
                    <span className="recent-meta">
                        {group.artist} · mapped by {group.mapper}
                    </span>
                </div>
                <div className="recent-badges">
                    {allMissing && (
                        <span className="lib-badge missing">Missing</span>
                    )}
                    <span className="lib-badge">{group.libraryName}</span>
                </div>
            </button>

            <div className="recent-diffs">
                {group.entries.map((entry) => {
                    const key = mapEntryKey(entry);
                    const missing = missingKeys.has(key);
                    const isOpening = openingPath === entry.mapPath;
                    return (
                        <button
                            key={key}
                            className={`recent-diff-chip${missing ? " missing" : ""}`}
                            disabled={busy || missing}
                            title={
                                missing
                                    ? "This difficulty can no longer be found on disk"
                                    : `Open [${entry.diffName}]`
                            }
                            onClick={() => onOpen(entry)}
                            onContextMenu={(e) => onEntryContextMenu(e, entry)}
                        >
                            <span className="recent-diff-name">
                                {entry.diffName}
                            </span>
                            <span className="lib-badge key">
                                {isOpening
                                    ? "Opening…"
                                    : missing
                                      ? "Missing"
                                      : `${entry.keyCount}K`}
                            </span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

export function HomeView({
    usageSource,
    libraries,
    libraryMaps,
    libraryLoaded,
    recentMaps,
    scanning,
    scanProgress,
    scansWaiting,
    scanError,
    openingPath,
    activeSession,
    optionsShortcut,
    newChartShortcut,
    musicVolume,
    musicPaused,
    onMusicPausedChange,
    toggleMusicRef,
    mapNameMode,
    onOpenOptions,
    onOpenFeedback,
    onNewChart,
    onImport,
    onAddLibrary,
    onRescan,
    onJoinSession,
    onOpenExplorer,
    onOpenRecent,
    onRemoveRecents,
    onResumeEditor,
    onExit,
}: HomeViewProps) {
    const rootRef = useRef<HTMLElement>(null);
    const [appVersion, setAppVersion] = useState<string | null>(null);
    const [missingKeys, setMissingKeys] = useState<ReadonlySet<string>>(
        () => new Set(),
    );
    const [contextMenu, setContextMenu] = useState<RecentContextMenu | null>(
        null,
    );
    const contextMenuRef = useRef(contextMenu);
    contextMenuRef.current = contextMenu;
    const contextMenuElRef = useRef<HTMLDivElement>(null);
    const contextMenuPos = usePopupPlacement(
        contextMenuElRef,
        contextMenu,
        false,
    );
    const [confirmingClear, setConfirmingClear] = useState(false);

    const libraryRootById = useMemo(
        () => new Map(libraries.map((lib) => [lib.id, lib.rootPath])),
        [libraries],
    );
    const indexByKey = useMemo(() => {
        const byKey = new Map<string, LibraryMapEntry>();
        for (const map of libraryMaps) byKey.set(mapEntryKey(map), map);
        return byKey;
    }, [libraryMaps]);
    const recentGroups = useMemo(
        () =>
            groupRecentMaps(
                recentMaps,
                (entry) => indexByKey.get(mapEntryKey(entry))?.folderName,
            ),
        [recentMaps, indexByKey],
    );

    const sessionEntry = activeSession
        ? indexByKey.get(activeSession.entryKey)
        : undefined;
    // Every indexed difficulty of the sets shown here (Smart names only)
    const shownSets = useMemo(() => {
        const sets = new Map<string, LibraryMapEntry[]>();
        if (mapNameMode !== "smart") return sets;
        for (const recent of recentMaps) {
            const entry = indexByKey.get(mapEntryKey(recent));
            if (entry) sets.set(setKeyOf(entry), []);
        }
        if (sessionEntry) sets.set(setKeyOf(sessionEntry), []);
        if (sets.size === 0) return sets;
        for (const map of libraryMaps) sets.get(setKeyOf(map))?.push(map);
        return sets;
    }, [mapNameMode, recentMaps, sessionEntry, indexByKey, libraryMaps]);

    function usesDiffName(entry: LibraryMapEntry | undefined): boolean {
        return showsDifficultyName(
            mapNameMode,
            (entry && shownSets.get(setKeyOf(entry))) ?? [],
        );
    }

    useEffect(() => {
        let cancelled = false;
        void loadAppVersion().then((v) => {
            if (!cancelled) setAppVersion(v);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    // Flag recent entries whose chart file no longer exists on disk
    useEffect(() => {
        let cancelled = false;
        void Promise.all(
            recentMaps.map(async (entry) => {
                try {
                    return (await tauriFs.exists(entry.mapPath))
                        ? null
                        : mapEntryKey(entry);
                } catch {
                    return null;
                }
            }),
        ).then((keys) => {
            if (cancelled) return;
            setMissingKeys(
                new Set(keys.filter((k): k is string => k !== null)),
            );
        });
        return () => {
            cancelled = true;
        };
    }, [recentMaps]);

    useEffect(() => {
        if (recentMaps.length === 0) setConfirmingClear(false);
    }, [recentMaps.length]);

    // Dismiss context menu on click outside, Escape, or resize
    useEffect(() => {
        if (!contextMenu) return;
        const close = () => setContextMenu(null);
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") close();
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

    // Keyboard navigation: Up/Down across menu buttons and recent sets,
    // Left/Right across a set's difficulties, Enter activates the focused
    // button. Space pauses and resumes the music.
    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) {
                return;
            }
            if (isModalLayerOpen()) return;
            if (contextMenuRef.current) return;
            if (isTextInput(e.target as HTMLElement)) return;
            if (e.code === "Space") {
                const toggleMusic = toggleMusicRef.current;
                if (e.shiftKey || !toggleMusic || focusedControlUsesSpace()) {
                    return;
                }
                // Also keeps a button focused by a click from being pressed
                e.preventDefault();
                if (!e.repeat) toggleMusic();
                return;
            }
            const root = rootRef.current;
            if (!root) return;
            const active =
                document.activeElement instanceof HTMLElement &&
                root.contains(document.activeElement)
                    ? document.activeElement
                    : null;

            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                const items = Array.from(
                    root.querySelectorAll<HTMLElement>(
                        "[data-home-nav]:not(:disabled)",
                    ),
                );
                if (items.length === 0) return;
                e.preventDefault();
                const dir = e.key === "ArrowDown" ? 1 : -1;
                const group = active?.closest("[data-home-group]") ?? null;
                const current = active
                    ? items.findIndex(
                          (it) =>
                              it === active ||
                              (group !== null && group.contains(it)),
                      )
                    : -1;
                const next =
                    current < 0
                        ? dir > 0
                            ? 0
                            : items.length - 1
                        : Math.min(
                              items.length - 1,
                              Math.max(0, current + dir),
                          );
                focusItem(items[next]);
                return;
            }

            if (
                (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
                active
            ) {
                const group = active.closest("[data-home-group]");
                if (!group) return;
                const items = Array.from(
                    group.querySelectorAll<HTMLElement>("button:not(:disabled)"),
                );
                const current = items.indexOf(active);
                if (current < 0) return;
                e.preventDefault();
                const dir = e.key === "ArrowRight" ? 1 : -1;
                const next = Math.min(
                    items.length - 1,
                    Math.max(0, current + dir),
                );
                focusItem(items[next]);
            }
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    function openContextMenu(e: React.MouseEvent, menu: RecentContextTarget) {
        e.preventDefault();
        e.stopPropagation();
        // Kept inside the viewport with its measured size when drawn
        setContextMenu({ ...menu, x: e.clientX, y: e.clientY });
    }

    const missingCount = recentMaps.filter((r) =>
        missingKeys.has(mapEntryKey(r)),
    ).length;
    const busy = openingPath !== null;

    const ambientLayers = useAmbientBackgrounds(
        libraryMaps,
        activeSession === null,
    );
    const musicActive = activeSession === null;
    const music = useHomeMusic(
        libraryMaps,
        musicActive,
        musicVolume,
        musicPaused,
        onMusicPausedChange,
    );
    toggleMusicRef.current =
        musicActive && libraryMaps.length > 0 ? music.togglePause : null;
    useEffect(
        () => () => {
            toggleMusicRef.current = null;
        },
        [toggleMusicRef],
    );
    const sessionBgUrl = activeSession?.backgroundUrl ?? null;
    const sessionDiffTitle =
        activeSession && usesDiffName(sessionEntry)
            ? activeSession.diffName
            : "";

    const emptyState = libraryEmptyState({
        libraries,
        chartCount: libraryMaps.length,
        loaded: libraryLoaded,
        scanning,
    });
    const explorerDesc =
        scanning && scanProgress
            ? `Scanning… ${scanProgress.maniaFound.toLocaleString()} charts found (${scanProgress.filesChecked.toLocaleString()} files checked)`
            : emptyState === "workspace-only"
              ? "Add a Songs folder to browse and search maps"
              : emptyState === "external-empty"
                ? "No charts found in your libraries"
                : libraryMaps.length === 0
                  ? "Loading your libraries…"
                  : `${libraryMaps.length.toLocaleString()} ${libraryMaps.length === 1 ? "chart" : "charts"} · ${libraries.length} ${libraries.length === 1 ? "library" : "libraries"}`;

    return (
        <main
            className={`hub-page home-page${musicActive ? " with-equalizer" : ""}`}
            ref={rootRef}
        >
            <div className="home-ambient" aria-hidden="true">
                {activeSession
                    ? sessionBgUrl && (
                          <div
                              className="home-ambient-layer resume visible"
                              style={{
                                  backgroundImage: `url("${sessionBgUrl}")`,
                              }}
                          />
                      )
                    : // Both layers stay mounted so every swap cross-fades
                      ambientLayers.urls.map((url, i) => (
                          <div
                              key={i}
                              className={`home-ambient-layer${
                                  url && ambientLayers.front === i
                                      ? " visible"
                                      : ""
                              }`}
                              style={
                                  url
                                      ? { backgroundImage: `url("${url}")` }
                                      : undefined
                              }
                          />
                      ))}
            </div>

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

            <div className="home-layout">
                <aside className="home-left">
                    <h1 className="home-brand">
                        <HiroMark size={56} className="home-brand-mark" />
                        HIRO
                    </h1>

                    <nav className="home-menu">
                        {activeSession ? (
                            <>
                                <button
                                    className="home-resume-card"
                                    data-home-nav
                                    title={`Resume ${activeSession.title} [${activeSession.diffName}]`}
                                    onClick={onResumeEditor}
                                >
                                    {sessionBgUrl && (
                                        <span
                                            className="home-resume-bg"
                                            style={{
                                                backgroundImage: `url("${sessionBgUrl}")`,
                                            }}
                                        />
                                    )}
                                    <span className="home-resume-scrim" />
                                    <span className="home-resume-content">
                                        <span className="home-resume-eyebrow">
                                            {activeSession.dirty && (
                                                <span
                                                    className="dirty-dot"
                                                    title="Unsaved changes"
                                                />
                                            )}
                                            Continue mapping ·{" "}
                                            {activeSession.keyCount}K
                                        </span>
                                        <span className="home-resume-title">
                                            {sessionDiffTitle ||
                                                activeSession.title}
                                        </span>
                                        {!sessionDiffTitle && (
                                            <span className="home-resume-diff">
                                                [{activeSession.diffName}]
                                            </span>
                                        )}
                                    </span>
                                </button>

                                <button
                                    className="home-menu-btn"
                                    data-home-nav
                                    onClick={() => onOpenExplorer()}
                                >
                                    <LibraryIcon className="home-menu-icon" />
                                    <span className="home-menu-text">
                                        <span className="home-menu-label">
                                            Library Explorer
                                        </span>
                                        <span className="home-menu-desc">
                                            {explorerDesc}
                                        </span>
                                    </span>
                                </button>
                            </>
                        ) : (
                            <button
                                className="home-hero"
                                data-home-nav
                                onClick={() => onOpenExplorer()}
                            >
                                <HeroPattern />
                                <span className="home-hero-icon">
                                    <LibraryIcon size={34} />
                                </span>
                                <span className="home-menu-text">
                                    <span className="home-hero-title">
                                        Library Explorer
                                    </span>
                                    <span className="home-hero-desc">
                                        {explorerDesc}
                                    </span>
                                </span>
                            </button>
                        )}

                        <button
                            className="home-menu-btn"
                            data-home-nav
                            onClick={onNewChart}
                        >
                            <NewChartIcon className="home-menu-icon" />
                            <span className="home-menu-text">
                                <span className="home-menu-label">
                                    New Chart
                                </span>
                            </span>
                            {newChartShortcut && (
                                <kbd className="home-menu-kbd">
                                    {newChartShortcut}
                                </kbd>
                            )}
                        </button>

                        <button
                            className="home-menu-btn"
                            data-home-nav
                            onClick={onJoinSession}
                        >
                            <JoinSessionIcon className="home-menu-icon" />
                            <span className="home-menu-text">
                                <span className="home-menu-label">
                                    Join Session
                                </span>
                            </span>
                        </button>

                        <button
                            className="home-menu-btn"
                            data-home-nav
                            onClick={onOpenOptions}
                        >
                            <OptionsIcon className="home-menu-icon" />
                            <span className="home-menu-text">
                                <span className="home-menu-label">Options</span>
                            </span>
                            {optionsShortcut && (
                                <kbd className="home-menu-kbd">
                                    {optionsShortcut}
                                </kbd>
                            )}
                        </button>
                    </nav>

                    {musicActive && music.nowPlaying && (
                        <div
                            className="home-now-playing"
                            title={`${music.nowPlaying.artist} - ${music.nowPlaying.title}`}
                        >
                            <MusicIcon
                                size={14}
                                className="home-now-playing-icon"
                            />
                            <span className="home-now-playing-text">
                                <span className="home-now-playing-title">
                                    {music.nowPlaying.title}
                                </span>
                                <span className="home-now-playing-artist">
                                    {music.nowPlaying.artist}
                                </span>
                            </span>
                            <button
                                className="home-chip-btn"
                                title={
                                    musicPaused
                                        ? "Resume music (Space)"
                                        : "Pause music (Space)"
                                }
                                aria-label={
                                    musicPaused ? "Resume music" : "Pause music"
                                }
                                {...{ [HOME_MUSIC_TOGGLE_ATTR]: true }}
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    music.togglePause();
                                }}
                            >
                                {musicPaused ? (
                                    <PlayIcon size={14} />
                                ) : (
                                    <PauseIcon size={14} />
                                )}
                            </button>
                            <button
                                className="home-chip-btn"
                                title="Next random song"
                                aria-label="Next random song"
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    music.skip();
                                }}
                            >
                                <SkipIcon size={14} />
                            </button>
                        </div>
                    )}

                    {musicActive &&
                        musicPaused &&
                        !music.nowPlaying &&
                        libraryMaps.length > 0 && (
                            <div className="home-now-playing compact">
                                <MusicIcon
                                    size={14}
                                    className="home-now-playing-icon"
                                />
                                <span className="home-now-playing-text">
                                    <span className="home-now-playing-artist">
                                        Music paused
                                    </span>
                                </span>
                                <button
                                    className="home-chip-btn"
                                    title="Play random songs from your libraries (Space)"
                                    aria-label="Play random songs from your libraries"
                                    onClick={(e) => {
                                        e.currentTarget.blur();
                                        music.togglePause();
                                    }}
                                >
                                    <PlayIcon size={14} />
                                </button>
                            </div>
                        )}

                    {usageSource && <UsageTotalsLine source={usageSource} />}
                    <footer className="home-footer">
                        <span>Hiro{appVersion ? ` v${appVersion}` : ""}</span>
                        {onOpenFeedback && (
                            <button
                                className="home-exit-btn home-feedback-btn"
                                data-home-nav
                                title="Report a bug or suggest a feature on GitHub"
                                onClick={onOpenFeedback}
                            >
                                Feedback
                            </button>
                        )}
                        <button
                            className="home-exit-btn"
                            data-home-nav
                            title="Exit"
                            onClick={onExit}
                        >
                            <ExitIcon size={14} />
                            Exit
                        </button>
                    </footer>
                </aside>

                <section className="home-recents">
                    {emptyState && (
                        <LibraryEmptyPanel
                            state={emptyState}
                            scanError={scanError}
                            onAddLibrary={onAddLibrary}
                            onImport={onImport}
                            onNewChart={onNewChart}
                            onRescan={onRescan}
                        />
                    )}
                    <div
                        className="home-section-header"
                        hidden={emptyState !== null && recentMaps.length === 0}
                    >
                        <h2>Recent Maps</h2>
                        {recentMaps.length > 0 && (
                            <div className="home-recents-actions">
                                {confirmingClear ? (
                                    <>
                                        <span className="home-recents-confirm">
                                            Clear all recent maps?
                                        </span>
                                        <button
                                            className="btn danger-text"
                                            onClick={() => {
                                                setConfirmingClear(false);
                                                onRemoveRecents(
                                                    recentMaps.map(mapEntryKey),
                                                );
                                            }}
                                        >
                                            Clear
                                        </button>
                                        <button
                                            className="btn"
                                            onClick={() =>
                                                setConfirmingClear(false)
                                            }
                                        >
                                            Cancel
                                        </button>
                                    </>
                                ) : (
                                    <>
                                        {missingCount > 0 && (
                                            <button
                                                className="btn"
                                                title="Remove recent maps that no longer exist on disk"
                                                onClick={() =>
                                                    onRemoveRecents([
                                                        ...missingKeys,
                                                    ])
                                                }
                                            >
                                                Clear missing ({missingCount})
                                            </button>
                                        )}
                                        <button
                                            className="btn"
                                            onClick={() =>
                                                setConfirmingClear(true)
                                            }
                                        >
                                            Clear
                                        </button>
                                    </>
                                )}
                            </div>
                        )}
                    </div>

                    {recentMaps.length === 0 ? (
                        !emptyState && (
                            <div className="hub-empty">
                                No recent maps yet. Open any chart from the
                                Library Explorer and it will appear here for
                                quick access.
                            </div>
                        )
                    ) : (
                        <div className="home-recents-list">
                            {recentGroups.map((group) => {
                                const known = group.entries.map((e) =>
                                    indexByKey.get(mapEntryKey(e)),
                                );
                                const indexed = known.find(
                                    (m) =>
                                        m?.beatmapsetId !== undefined &&
                                        m.beatmapsetId > 0,
                                );
                                return (
                                    <RecentGroupRow
                                        key={group.id}
                                        group={group}
                                        showDiffName={usesDiffName(
                                            known.find((m) => m !== undefined),
                                        )}
                                        libraryRoot={libraryRootById.get(
                                            group.libraryId,
                                        )}
                                        beatmapsetId={indexed?.beatmapsetId}
                                        missingKeys={missingKeys}
                                        openingPath={openingPath}
                                        onOpen={onOpenRecent}
                                        onGroupContextMenu={(e, g) =>
                                            openContextMenu(e, {
                                                kind: "group",
                                                group: g,
                                            })
                                        }
                                        onEntryContextMenu={(e, entry) =>
                                            openContextMenu(e, {
                                                kind: "entry",
                                                entry,
                                            })
                                        }
                                    />
                                );
                            })}
                        </div>
                    )}
                </section>
            </div>

            {musicActive && (
                <HomeEqualizer
                    analyser={music.analyser}
                    active={
                        music.nowPlaying !== null &&
                        !musicPaused &&
                        musicVolume > 0
                    }
                />
            )}

            {contextMenu && contextMenuPos && (
                <div
                    ref={contextMenuElRef}
                    className="menu explorer-context-menu"
                    style={{ left: contextMenuPos.x, top: contextMenuPos.y }}
                    onMouseDown={(e) => e.stopPropagation()}
                >
                    {contextMenu.kind === "group" ? (
                        <>
                            <button
                                disabled={
                                    busy ||
                                    contextMenu.group.entries.every((e) =>
                                        missingKeys.has(mapEntryKey(e)),
                                    )
                                }
                                onClick={() => {
                                    const target =
                                        contextMenu.group.entries.find(
                                            (e) =>
                                                !missingKeys.has(
                                                    mapEntryKey(e),
                                                ),
                                        );
                                    setContextMenu(null);
                                    if (target) onOpenRecent(target);
                                }}
                            >
                                Open Latest Difficulty
                            </button>
                            <div className="menu-sep" />
                            <button
                                className="danger"
                                onClick={() => {
                                    const keys =
                                        contextMenu.group.entries.map(
                                            mapEntryKey,
                                        );
                                    setContextMenu(null);
                                    onRemoveRecents(keys);
                                }}
                            >
                                Remove Set from Recents
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                disabled={
                                    busy ||
                                    missingKeys.has(
                                        mapEntryKey(contextMenu.entry),
                                    )
                                }
                                onClick={() => {
                                    const entry = contextMenu.entry;
                                    setContextMenu(null);
                                    onOpenRecent(entry);
                                }}
                            >
                                Open [{contextMenu.entry.diffName}]
                            </button>
                            <div className="menu-sep" />
                            <button
                                className="danger"
                                onClick={() => {
                                    const key = mapEntryKey(contextMenu.entry);
                                    setContextMenu(null);
                                    onRemoveRecents([key]);
                                }}
                            >
                                Remove from Recents
                            </button>
                        </>
                    )}
                </div>
            )}
        </main>
    );
}
