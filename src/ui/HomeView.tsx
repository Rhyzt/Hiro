import {
    libraryKindLabel,
    type LibraryMapEntry,
    type LibrarySource,
    type RecentMapEntry,
    mapEntryKey,
} from "../core/library";
import type { ScanProgress } from "../platform/libraryScanner";
import "./LibraryView.css";

interface OpenSessionSummary {
    title: string;
    diffName: string;
    keyCount: number;
    dirty: boolean;
}

interface HomeViewProps {
    libraries: readonly LibrarySource[];
    libraryMaps: readonly LibraryMapEntry[];
    recentMaps: readonly RecentMapEntry[];
    scanning: boolean;
    scanProgress: ScanProgress | null;
    openingPath: string | null;
    activeSession: OpenSessionSummary | null;
    optionsShortcut?: string;
    masterVolume: number;
    masterMuted: boolean;
    onStepVolume: (direction: 1 | -1, fine?: boolean) => void;
    onOpenOptions: () => void;
    onOpenLibraryFolder: (rootPath: string) => void;
    onSaveAndCloseSession: () => void;
    onNewChart: () => void;
    onShowVolume: () => void;
    onOpenExplorer: (libraryId?: string | "all") => void;
    onAddLibrary: () => void;
    onRemoveLibrary: (id: string) => void;
    onRescanLibraries: () => void;
    onOpenRecent: (entry: RecentMapEntry) => void;
    onOpenFileDialog: () => void;
    onResumeEditor: () => void;
}

export function HomeView({
    libraries,
    libraryMaps,
    recentMaps,
    scanning,
    scanProgress,
    openingPath,
    activeSession,
    optionsShortcut,
    masterVolume,
    masterMuted,
    onStepVolume,
    onOpenOptions,
    onOpenLibraryFolder,
    onNewChart,
    onShowVolume,
    onOpenExplorer,
    onAddLibrary,
    onRemoveLibrary,
    onRescanLibraries,
    onOpenRecent,
    onOpenFileDialog,
    onResumeEditor,
}: HomeViewProps) {
    const countsByLibrary = new Map<string, number>();
    for (const map of libraryMaps) {
        countsByLibrary.set(
            map.libraryId,
            (countsByLibrary.get(map.libraryId) ?? 0) + 1,
        );
    }

    return (
        <main className="hub-page">
            <header className="hub-topbar">
                <div className="hub-topbar-left">
                    <span className="brand">HIRO</span>
                    <span className="hub-title">Home</span>
                </div>
                <div className="hub-topbar-right">
                    {activeSession && (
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
                                {activeSession.diffName}] (
                                {activeSession.keyCount}K)
                            </span>
                        </button>
                    )}

                    <button
                        className="hub-btn"
                        title={
                            optionsShortcut
                                ? `Options (${optionsShortcut})`
                                : "Options"
                        }
                        onClick={onOpenOptions}
                    >
                        Options
                    </button>

                    <button
                        className="hub-btn"
                        title="Master volume (click or scroll, Shift for 1%, or Alt + Wheel anywhere)"
                        onClick={onShowVolume}
                        onWheel={(e) => {
                            if (e.altKey) return;
                            const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
                            if (delta === 0) return;
                            e.preventDefault();
                            onStepVolume(delta < 0 ? 1 : -1, e.shiftKey);
                        }}
                    >
                        {masterMuted
                            ? "Vol Muted"
                            : `Vol ${Math.round(masterVolume * 100)}%`}
                    </button>
                </div>
            </header>

            {scanning && (
                <div className="scan-banner">
                    <div className="scan-banner-left">
                        <span className="scan-dot" />
                        <span>
                            Scanning {scanProgress?.libraryName ?? "libraries"}…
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
                            .osu checked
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

            <div className="home-content">
                <section className="home-hero">
                    <div>
                        <h1 className="home-brand">HIRO</h1>
                        <p className="home-subtitle">
                            VSRG charting editor — browse your song libraries or
                            jump straight into a chart.
                        </p>
                    </div>
                </section>

                <section className="home-actions">
                    <button
                        className="home-action-card primary"
                        onClick={() => onOpenExplorer("all")}
                    >
                        <span className="home-action-title">
                            Library Explorer
                        </span>
                        <span className="home-action-desc">
                            {scanning && scanProgress
                                ? `Scanning… ${scanProgress.maniaFound.toLocaleString()} mania charts found (${scanProgress.filesChecked.toLocaleString()} .osu checked)`
                                : libraries.length === 0
                                  ? "Add a Songs folder to browse and search maps"
                                  : `${libraryMaps.length.toLocaleString()} mania charts indexed across ${libraries.length} ${libraries.length === 1 ? "library" : "libraries"}`}
                        </span>
                    </button>

                    <button className="home-action-card" onClick={onNewChart}>
                        <span className="home-action-title">+ New Chart</span>
                        <span className="home-action-desc">
                            Create a new osu!mania chart from an audio file
                            (Ctrl+N)
                        </span>
                    </button>

                    <button className="home-action-card" onClick={onAddLibrary}>
                        <span className="home-action-title">
                            + Add Library Folder
                        </span>
                        <span className="home-action-desc">
                            Connect an osu! stable, Quaver, or StepMania /
                            Etterna Songs folder
                        </span>
                    </button>

                    <button
                        className="home-action-card"
                        onClick={onOpenFileDialog}
                    >
                        <span className="home-action-title">
                            Open / Import Chart…
                        </span>
                        <span className="home-action-desc">
                            Open .osu or import .osz, .qp, .qua, .sm, .ssc, .zip
                        </span>
                    </button>
                </section>

                <div className="home-grid">
                    <section className="home-section">
                        <div className="home-section-header">
                            <h2>Recent Maps</h2>
                        </div>
                        {recentMaps.length === 0 ? (
                            <div className="hub-empty">
                                No recent maps yet. Open any chart from the
                                Library Explorer and it will appear here for
                                quick access.
                            </div>
                        ) : (
                            <div className="home-list">
                                {recentMaps.map((entry) => {
                                    const isOpening =
                                        openingPath === entry.mapPath;
                                    return (
                                        <button
                                            key={mapEntryKey(entry)}
                                            className="recent-row"
                                            disabled={openingPath !== null}
                                            onClick={() => onOpenRecent(entry)}
                                        >
                                            <div className="recent-main">
                                                <span className="recent-title">
                                                    {entry.title}{" "}
                                                    <span className="map-diff">
                                                        [{entry.diffName}]
                                                    </span>
                                                </span>
                                                <span className="recent-meta">
                                                    {entry.artist} · mapped by{" "}
                                                    {entry.mapper}
                                                </span>
                                            </div>
                                            <div className="recent-badges">
                                                <span className="lib-badge">
                                                    {entry.libraryName}
                                                </span>
                                                <span className="lib-badge key">
                                                    {isOpening
                                                        ? "Opening…"
                                                        : `${entry.keyCount}K`}
                                                </span>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </section>

                    <section className="home-section">
                        <div className="home-section-header">
                            <h2>Libraries</h2>
                            {libraries.length > 0 && (
                                <button
                                    className="hub-btn"
                                    disabled={scanning}
                                    onClick={onRescanLibraries}
                                >
                                    {scanning ? "Scanning…" : "Rescan All"}
                                </button>
                            )}
                        </div>

                        {libraries.length === 0 ? (
                            <div className="hub-empty">
                                No libraries configured yet. Click{" "}
                                <strong>+ Add Library Folder</strong> and select
                                your osu! <code>Songs</code> folder to get
                                started.
                            </div>
                        ) : (
                            <div className="home-list">
                                {libraries.map((lib) => (
                                    <div key={lib.id} className="lib-card">
                                        <div className="lib-card-top">
                                            <span className="lib-card-name">
                                                {lib.name}
                                            </span>
                                            <span className="lib-badge">
                                                {libraryKindLabel(lib.kind)} ·{" "}
                                                {(
                                                    countsByLibrary.get(
                                                        lib.id,
                                                    ) ?? 0
                                                ).toLocaleString()}{" "}
                                                maps
                                            </span>
                                        </div>
                                        <span className="lib-card-path">
                                            {lib.rootPath}
                                        </span>
                                        <div className="lib-card-actions">
                                            <button
                                                className="hub-btn"
                                                onClick={() =>
                                                    onOpenExplorer(lib.id)
                                                }
                                            >
                                                Browse
                                            </button>

                                            <button
                                                className="hub-btn"
                                                title="Open library folder in your file manager"
                                                onClick={() =>
                                                    onOpenLibraryFolder(
                                                        lib.rootPath,
                                                    )
                                                }
                                            >
                                                Open folder
                                            </button>

                                            <button
                                                className="hub-btn danger"
                                                disabled={scanning}
                                                onClick={() =>
                                                    onRemoveLibrary(lib.id)
                                                }
                                            >
                                                Remove
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>
                </div>
            </div>
        </main>
    );
}
