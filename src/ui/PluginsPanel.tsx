import { useEffect, useMemo, useRef, useState } from "react";
import {
    filterPluginCatalog,
    type PluginListFilter,
} from "../core/plugins/registry";
import {
    areParamsAtDefaults,
    defaultParamValues,
    isParamVisible,
} from "../core/plugins/runner";
import type {
    PluginCatalogEntry,
    PluginKind,
    PluginParamDef,
    PluginResult,
} from "../core/plugins/types";
import type {
    SavedPluginsCatalog,
    SavedPluginWindow,
} from "../core/dockLayout";
import { sanitizePluginParams, type PluginParamStore } from "../core/settings";
import { AnalysisView } from "./AnalysisView";
import {
    clampWindowPos,
    currentFloatingZ,
    DEFAULT_WIN_WIDTH,
    FloatingWindow,
    nextFloatingZ,
} from "./FloatingWindow";
import { NumberField } from "./NumberField";

const COMMON_SNAP_DIVISORS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
const CATALOG_WIN_WIDTH = 300;
const DOCK_STRIP_GAP = 60;

export interface PluginRunOutcome {
    result: PluginResult;
    createdMapPath?: string;
    createdDiffName?: string;
}

export interface PluginsPanelHandle {
    openPlugin: (pluginId: string) => void;
    runPluginNow: (pluginId: string) => void;
}

interface FloatingWindowState {
    id: string;
    x: number;
    y: number;
    z: number;
    collapsed: boolean;
}

export interface PluginsCatalogPos {
    x: number;
    y: number;
    collapsed: boolean;
}

interface PluginsPanelProps {
    drawerOpen: boolean;
    catalog: readonly PluginCatalogEntry[];
    // False until user plugins were listed; saved windows are kept until then
    catalogReady: boolean;
    // Restored once on mount (settings.dockLayout / settings.pluginParams)
    savedCatalog: SavedPluginsCatalog;
    savedWindows: readonly SavedPluginWindow[];
    savedParams: PluginParamStore;
    onLayoutChange: (
        catalog: PluginsCatalogPos | null,
        windows: SavedPluginWindow[],
    ) => void;
    onParamsChange: (store: PluginParamStore) => void;
    keyCount: number;
    selectedCount: number;
    hasSession: boolean;
    actionsRef?: React.RefObject<PluginsPanelHandle | null>;
    onRunPlugin: (
        entry: PluginCatalogEntry,
        params: Record<string, unknown>,
    ) => Promise<PluginRunOutcome>;
    // Asks the user to trust an unapproved user plugin and loads it.
    // Resolves to its catalog id, or null when declined or broken.
    onApprovePlugin: (entry: PluginCatalogEntry) => Promise<string | null>;
    onOpenManager: () => void;
    onSeek: (ms: number) => void;
    onSelectNotes: (ids: number[]) => void;
    onOpenCreatedDiff: (mapPath: string) => void;
    onLoadCreatedInReference: (mapPath: string) => void;
    onClose: () => void;
}

function kindLabel(kind: PluginKind): string {
    switch (kind) {
        case "transform":
            return "Transform";
        case "new-difficulty":
            return "New Diff";
        case "analysis":
            return "Analysis";
    }
}

function runButtonLabel(kind: PluginKind, running: boolean): string {
    if (running) return "Running…";
    switch (kind) {
        case "transform":
            return "Apply";
        case "new-difficulty":
            return "Create New Difficulty";
        case "analysis":
            return "Run Analysis";
    }
}

function initialWindowPos(existingCount: number): { x: number; y: number } {
    const cascade = (existingCount % 7) * 26;
    const preferredX = window.innerWidth - DEFAULT_WIN_WIDTH - 340 - cascade;
    const preferredY = 54 + cascade;
    return clampWindowPos(preferredX, preferredY, DEFAULT_WIN_WIDTH, 320);
}

interface PluginFloatingWindowProps {
    entry: PluginCatalogEntry;
    win: FloatingWindowState;
    params: Record<string, unknown>;
    outcome?: PluginRunOutcome;
    running: boolean;
    keyCount: number;
    selectedCount: number;
    hasSession: boolean;
    onFocus: () => void;
    onMove: (x: number, y: number) => void;
    onToggleCollapse: () => void;
    onUpdateParam: (key: string, value: unknown) => void;
    onResetParams: () => void;
    onRun: () => void;
    onSeek: (ms: number) => void;
    onSelectNotes: (ids: number[]) => void;
    onOpenCreatedDiff: (mapPath: string) => void;
    onLoadCreatedInReference: (mapPath: string) => void;
    onClose: () => void;
}

function PluginFloatingWindow({
    entry,
    win,
    params,
    outcome,
    running,
    keyCount,
    selectedCount,
    hasSession,
    onFocus,
    onMove,
    onToggleCollapse,
    onUpdateParam,
    onResetParams,
    onRun,
    onSeek,
    onSelectNotes,
    onOpenCreatedDiff,
    onLoadCreatedInReference,
    onClose,
}: PluginFloatingWindowProps) {
    const visibleParams = useMemo(
        () => entry.meta.params.filter((def) => isParamVisible(def, params)),
        [entry.meta.params, params],
    );
    const paramsAtDefaults = useMemo(
        () => areParamsAtDefaults(entry.meta.params, params, keyCount),
        [entry.meta.params, params, keyCount],
    );

    const needsSelection = Boolean(
        entry.meta.requiresSelection && selectedCount === 0,
    );
    const needsSession = Boolean(
        entry.meta.kind === "new-difficulty" && !hasSession,
    );

    function renderParam(def: PluginParamDef) {
        const val = params[def.key];

        if (def.type === "boolean") {
            return (
                <label
                    key={def.key}
                    className="check-row"
                    title={def.description}
                >
                    <input
                        type="checkbox"
                        checked={Boolean(val)}
                        onChange={(e) =>
                            onUpdateParam(def.key, e.target.checked)
                        }
                    />
                    <span>{def.label}</span>
                </label>
            );
        }

        if (def.type === "number") {
            return (
                <div
                    key={def.key}
                    className="inline-row"
                    title={def.description}
                >
                    <span>{def.label}</span>
                    <div className="unit-input">
                        <NumberField
                            value={typeof val === "number" ? val : def.default}
                            min={def.min ?? -1_000_000}
                            max={def.max ?? 1_000_000}
                            step={def.step ?? 1}
                            width={74}
                            onChange={(v) => onUpdateParam(def.key, v)}
                        />
                        {def.unit && <span className="unit">{def.unit}</span>}
                    </div>
                </div>
            );
        }

        if (def.type === "select") {
            return (
                <label
                    key={def.key}
                    className="field-row"
                    title={def.description}
                >
                    <span className="field-label">{def.label}</span>
                    <select
                        value={typeof val === "string" ? val : def.default}
                        onChange={(e) => onUpdateParam(def.key, e.target.value)}
                    >
                        {def.options.map((o) => (
                            <option key={o.value} value={o.value}>
                                {o.label}
                            </option>
                        ))}
                    </select>
                </label>
            );
        }

        if (def.type === "text") {
            return (
                <label
                    key={def.key}
                    className="field-row"
                    title={def.description}
                >
                    <span className="field-label">{def.label}</span>
                    <input
                        type="text"
                        value={typeof val === "string" ? val : def.default}
                        placeholder={def.placeholder}
                        onChange={(e) => onUpdateParam(def.key, e.target.value)}
                    />
                </label>
            );
        }

        if (def.type === "snap") {
            const num = typeof val === "number" ? val : def.default;
            return (
                <div
                    key={def.key}
                    className="inline-row"
                    title={def.description}
                >
                    <span>{def.label}</span>
                    <select
                        value={num}
                        onChange={(e) =>
                            onUpdateParam(def.key, Number(e.target.value))
                        }
                    >
                        {COMMON_SNAP_DIVISORS.map((d) => (
                            <option key={d} value={d}>
                                1/{d}
                            </option>
                        ))}
                    </select>
                </div>
            );
        }

        if (def.type === "lane") {
            const lane = Math.min(
                keyCount,
                Math.max(1, typeof val === "number" ? val : def.default),
            );
            return (
                <div
                    key={def.key}
                    className="inline-row"
                    title={def.description}
                >
                    <span>{def.label}</span>
                    <select
                        value={lane}
                        onChange={(e) =>
                            onUpdateParam(def.key, Number(e.target.value))
                        }
                    >
                        {Array.from({ length: keyCount }, (_, i) => i + 1).map(
                            (k) => (
                                <option key={k} value={k}>
                                    K{k}
                                </option>
                            ),
                        )}
                    </select>
                </div>
            );
        }

        return null;
    }

    return (
        <FloatingWindow
            title={
                <>
                    <span
                        className={`plugin-kind-tag ${entry.meta.kind}`}
                        style={{ flexShrink: 0 }}
                    >
                        {kindLabel(entry.meta.kind)}
                    </span>
                    <strong className="plugin-float-name">
                        {entry.meta.name}
                    </strong>
                </>
            }
            ariaLabel={entry.meta.name}
            x={win.x}
            y={win.y}
            z={win.z}
            collapsed={win.collapsed}
            closeTitle="Close plugin window"
            onFocus={onFocus}
            onMove={onMove}
            onToggleCollapse={onToggleCollapse}
            onClose={onClose}
        >
            <>
                <div className="plugin-meta-head">
                    <div className="plugin-meta-sub">
                        <span>by {entry.meta.author}</span>
                        <span className="inline-row">
                            <span className="pill muted">
                                v{entry.meta.version}
                            </span>
                            <span className="pill muted">
                                {entry.meta.source === "builtin"
                                    ? "Built-in"
                                    : "User"}
                            </span>
                        </span>
                    </div>
                    {entry.meta.description && (
                        <p className="plugin-meta-desc">
                            {entry.meta.description}
                        </p>
                    )}
                </div>

                {visibleParams.length > 0 && (
                    <div className="plugin-params">
                        <div className="plugin-params-head">
                            <button
                                className="btn-compact"
                                disabled={paramsAtDefaults}
                                title="Restore all parameters of this plugin to their default values"
                                onClick={(e) => {
                                    e.currentTarget.blur();
                                    onResetParams();
                                }}
                            >
                                Reset to defaults
                            </button>
                        </div>
                        {visibleParams.map(renderParam)}
                    </div>
                )}

                {needsSelection && (
                    <div className="panel-hint active">
                        Select notes in the editor to run this plugin.
                    </div>
                )}
                {needsSession && (
                    <div className="panel-hint active">
                        Open a saved map first to create a new difficulty in its
                        beatmapset folder.
                    </div>
                )}

                <button
                    className="btn-primary full-btn"
                    disabled={running || needsSelection || needsSession}
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onRun();
                    }}
                >
                    {runButtonLabel(entry.meta.kind, running)}
                </button>

                {outcome && (
                    <div className="plugin-output">
                        {outcome.result.type === "error" ? (
                            <div className="panel-hint danger-hint">
                                {outcome.result.message}
                            </div>
                        ) : (
                            <>
                                <div className="panel-hint ok-hint">
                                    {outcome.result.summary}
                                </div>

                                {outcome.result.warnings?.map((w, i) => (
                                    <div key={i} className="panel-hint active">
                                        {w}
                                    </div>
                                ))}

                                {outcome.result.type === "new-difficulty" &&
                                    outcome.createdMapPath && (
                                        <div className="plugin-diff-actions">
                                            <button
                                                className="btn-compact btn-primary"
                                                onClick={() =>
                                                    onOpenCreatedDiff(
                                                        outcome.createdMapPath!,
                                                    )
                                                }
                                            >
                                                Open [
                                                {outcome.createdDiffName ??
                                                    "Diff"}
                                                ]
                                            </button>
                                            <button
                                                className="btn-compact"
                                                onClick={() =>
                                                    onLoadCreatedInReference(
                                                        outcome.createdMapPath!,
                                                    )
                                                }
                                            >
                                                Load in Reference
                                            </button>
                                        </div>
                                    )}

                                {"blocks" in outcome.result &&
                                    outcome.result.blocks &&
                                    outcome.result.blocks.length > 0 && (
                                        <AnalysisView
                                            blocks={outcome.result.blocks}
                                            onSeek={onSeek}
                                            onSelectNotes={onSelectNotes}
                                        />
                                    )}
                            </>
                        )}
                    </div>
                )}
            </>
        </FloatingWindow>
    );
}

export function PluginsPanel({
    drawerOpen,
    catalog,
    catalogReady,
    savedCatalog,
    savedWindows,
    savedParams,
    onLayoutChange,
    onParamsChange,
    keyCount,
    selectedCount,
    hasSession,
    actionsRef,
    onRunPlugin,
    onApprovePlugin,
    onOpenManager,
    onSeek,
    onSelectNotes,
    onOpenCreatedDiff,
    onLoadCreatedInReference,
    onClose,
}: PluginsPanelProps) {
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<PluginListFilter>("all");
    const [highlightedIdx, setHighlightedIdx] = useState(0);
    const [openWindows, setOpenWindows] = useState<FloatingWindowState[]>(() =>
        savedWindows.map((w) => {
            const pos = clampWindowPos(w.x, w.y);
            return {
                id: w.id,
                ...pos,
                z: nextFloatingZ(),
                collapsed: w.collapsed,
            };
        }),
    );
    const [catalogWin, setCatalogWin] = useState<Omit<
        FloatingWindowState,
        "id"
    > | null>(() => {
        if (savedCatalog.x === null || savedCatalog.y === null) return null;
        const pos = clampWindowPos(
            savedCatalog.x,
            savedCatalog.y,
            CATALOG_WIN_WIDTH,
            320,
        );
        return {
            ...pos,
            z: nextFloatingZ(),
            collapsed: savedCatalog.collapsed,
        };
    });
    const [paramStore, setParamStore] = useState<
        Record<string, Record<string, unknown>>
    >(() => ({ ...savedParams }));
    const onLayoutChangeRef = useRef(onLayoutChange);
    onLayoutChangeRef.current = onLayoutChange;
    const onParamsChangeRef = useRef(onParamsChange);
    onParamsChangeRef.current = onParamsChange;
    const [runningId, setRunningId] = useState<string | null>(null);
    const [outcomes, setOutcomes] = useState<Record<string, PluginRunOutcome>>(
        {},
    );

    const visible = useMemo(
        () =>
            filterPluginCatalog(catalog, {
                query,
                filter,
                onlyEnabled: true,
            }),
        [catalog, query, filter],
    );

    const catalogById = useMemo(() => {
        const map = new Map<string, PluginCatalogEntry>();
        for (const entry of catalog) {
            if (entry.enabled) map.set(entry.meta.id, entry);
        }
        return map;
    }, [catalog]);

    const openIdSet = useMemo(
        () => new Set(openWindows.map((w) => w.id)),
        [openWindows],
    );

    useEffect(() => {
        setHighlightedIdx((prev) =>
            visible.length === 0 ? 0 : Math.min(prev, visible.length - 1),
        );
    }, [visible.length]);

    // Close floating windows if their plugin is disabled or removed (only once
    // user plugins are listed, so restored user plugin windows survive startup)
    useEffect(() => {
        if (!catalogReady) return;
        setOpenWindows((prev) => {
            const filtered = prev.filter((w) => catalogById.has(w.id));
            return filtered.length === prev.length ? prev : filtered;
        });
    }, [catalogById, catalogReady]);

    // Keep floating windows reachable when the viewport resizes
    useEffect(() => {
        if (openWindows.length === 0 && catalogWin === null) return;
        function onResize() {
            setOpenWindows((prev) =>
                prev.map((w) => {
                    const clamped = clampWindowPos(w.x, w.y);
                    return clamped.x === w.x && clamped.y === w.y
                        ? w
                        : { ...w, x: clamped.x, y: clamped.y };
                }),
            );
            setCatalogWin((prev) => {
                if (!prev) return prev;
                const clamped = clampWindowPos(
                    prev.x,
                    prev.y,
                    CATALOG_WIN_WIDTH,
                    320,
                );
                return clamped.x === prev.x && clamped.y === prev.y
                    ? prev
                    : { ...prev, x: clamped.x, y: clamped.y };
            });
        }
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, [openWindows.length > 0 || catalogWin !== null]);

    // Persist catalog + plugin window positions (stacking order is not saved)
    useEffect(() => {
        onLayoutChangeRef.current(
            catalogWin
                ? {
                      x: catalogWin.x,
                      y: catalogWin.y,
                      collapsed: catalogWin.collapsed,
                  }
                : null,
            openWindows.map((w) => ({
                id: w.id,
                x: w.x,
                y: w.y,
                collapsed: w.collapsed,
            })),
        );
    }, [catalogWin, openWindows]);

    // Persist last used parameters per plugin
    useEffect(() => {
        onParamsChangeRef.current(sanitizePluginParams(paramStore));
    }, [paramStore]);

    // Place the catalog window next to the right dock strip the first time it opens
    useEffect(() => {
        if (!drawerOpen) return;
        setCatalogWin((prev) => {
            if (prev) return { ...prev, z: nextFloatingZ() };
            const pos = clampWindowPos(
                window.innerWidth - CATALOG_WIN_WIDTH - DOCK_STRIP_GAP,
                54,
                CATALOG_WIN_WIDTH,
                320,
            );
            return { ...pos, z: nextFloatingZ(), collapsed: false };
        });
    }, [drawerOpen]);

    // A plugin the user has not approved yet asks for trust first; its window
    // opens (under its real id) only once it loaded
    async function requestApproval(entry: PluginCatalogEntry) {
        const loadedId = await onApprovePluginRef.current(entry);
        if (loadedId) openOrFocusRef.current(loadedId, true);
    }

    function openOrFocusPlugin(pluginId: string, approved = false) {
        const pending = catalogById.get(pluginId);
        if (!approved && pending?.pendingApproval) {
            void requestApproval(pending);
            return;
        }
        const z = nextFloatingZ();
        setOpenWindows((prev) => {
            const exists = prev.find((w) => w.id === pluginId);
            if (exists) {
                return prev.map((w) =>
                    w.id === pluginId ? { ...w, z, collapsed: false } : w,
                );
            }
            const pos = initialWindowPos(prev.length);
            return [
                ...prev,
                { id: pluginId, x: pos.x, y: pos.y, z, collapsed: false },
            ];
        });
    }

    function focusWindow(pluginId: string) {
        setOpenWindows((prev) => {
            const target = prev.find((w) => w.id === pluginId);
            if (!target || target.z === currentFloatingZ()) return prev;
            const z = nextFloatingZ();
            return prev.map((w) => (w.id === pluginId ? { ...w, z } : w));
        });
    }

    function focusCatalogWindow() {
        setCatalogWin((prev) =>
            !prev || prev.z === currentFloatingZ()
                ? prev
                : { ...prev, z: nextFloatingZ() },
        );
    }

    function moveWindow(pluginId: string, x: number, y: number) {
        setOpenWindows((prev) =>
            prev.map((w) => (w.id === pluginId ? { ...w, x, y } : w)),
        );
    }

    function toggleCollapseWindow(pluginId: string) {
        setOpenWindows((prev) =>
            prev.map((w) =>
                w.id === pluginId ? { ...w, collapsed: !w.collapsed } : w,
            ),
        );
    }

    function closeWindow(pluginId: string) {
        setOpenWindows((prev) => prev.filter((w) => w.id !== pluginId));
    }

    function paramsFor(entry: PluginCatalogEntry): Record<string, unknown> {
        const defaults = defaultParamValues(entry.meta.params, keyCount);
        const saved = paramStore[entry.meta.id];
        return saved ? { ...defaults, ...saved } : defaults;
    }

    function updateParam(
        entry: PluginCatalogEntry,
        key: string,
        value: unknown,
    ) {
        const id = entry.meta.id;
        setParamStore((prev) => ({
            ...prev,
            [id]: {
                ...defaultParamValues(entry.meta.params, keyCount),
                ...prev[id],
                [key]: value,
            },
        }));
    }

    function resetParams(entry: PluginCatalogEntry) {
        const id = entry.meta.id;
        setParamStore((prev) => {
            if (!(id in prev)) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
        });
    }

    async function handleRun(entry: PluginCatalogEntry) {
        // Approval is asked when opening it; never run unapproved code here
        if (runningId !== null || entry.pendingApproval) return;
        const id = entry.meta.id;
        setRunningId(id);
        try {
            const outcome = await onRunPlugin(entry, paramsFor(entry));
            setOutcomes((prev) => ({ ...prev, [id]: outcome }));
        } finally {
            setRunningId(null);
        }
    }

    const handleRunRef = useRef(handleRun);
    handleRunRef.current = handleRun;
    const openOrFocusRef = useRef(openOrFocusPlugin);
    openOrFocusRef.current = openOrFocusPlugin;
    const catalogByIdRef = useRef(catalogById);
    catalogByIdRef.current = catalogById;
    const onApprovePluginRef = useRef(onApprovePlugin);
    onApprovePluginRef.current = onApprovePlugin;

    useEffect(() => {
        if (!actionsRef) return;
        actionsRef.current = {
            openPlugin(pluginId: string) {
                if (!catalogByIdRef.current.has(pluginId)) return;
                openOrFocusRef.current(pluginId);
            },
            runPluginNow(pluginId: string) {
                const entry = catalogByIdRef.current.get(pluginId);
                if (!entry) return;
                openOrFocusRef.current(pluginId);
                void handleRunRef.current(entry);
            },
        };
        return () => {
            actionsRef.current = null;
        };
    }, [actionsRef]);

    if (!drawerOpen && openWindows.length === 0) return null;

    return (
        <>
            {drawerOpen && catalogWin && (
                <FloatingWindow
                    title={
                        <strong className="plugin-float-name">Plugins</strong>
                    }
                    ariaLabel="Plugins"
                    x={catalogWin.x}
                    y={catalogWin.y}
                    z={catalogWin.z}
                    collapsed={catalogWin.collapsed}
                    className="dock-float-win"
                    bodyClassName="plugins-catalog-body"
                    closeTitle="Close plugins panel"
                    onFocus={focusCatalogWindow}
                    onMove={(x, y) =>
                        setCatalogWin((prev) =>
                            prev ? { ...prev, x, y } : prev,
                        )
                    }
                    onToggleCollapse={() =>
                        setCatalogWin((prev) =>
                            prev
                                ? { ...prev, collapsed: !prev.collapsed }
                                : prev,
                        )
                    }
                    onClose={onClose}
                >
                    <div className="plugins-drawer-header">
                        <span className="panel-hint">
                            Click a plugin to open or close its window.
                        </span>
                        <button
                            className="btn-compact"
                            onClick={onOpenManager}
                            title="Import, enable/disable, or create custom plugins"
                        >
                            Manage…
                        </button>
                    </div>

                    <div className="plugins-search-block">
                        <input
                            type="text"
                            placeholder="Filter plugins… (↑↓ / Enter)"
                            value={query}
                            onChange={(e) => {
                                setQuery(e.target.value);
                                setHighlightedIdx(0);
                            }}
                            onKeyDown={(e) => {
                                if (visible.length === 0) return;
                                if (e.key === "ArrowDown") {
                                    e.preventDefault();
                                    setHighlightedIdx(
                                        (i) => (i + 1) % visible.length,
                                    );
                                } else if (e.key === "ArrowUp") {
                                    e.preventDefault();
                                    setHighlightedIdx(
                                        (i) =>
                                            (i - 1 + visible.length) %
                                            visible.length,
                                    );
                                } else if (e.key === "Enter") {
                                    e.preventDefault();
                                    const entry = visible[highlightedIdx];
                                    if (!entry) return;
                                    openOrFocusPlugin(entry.meta.id);
                                    if (e.shiftKey) {
                                        void handleRun(entry);
                                    }
                                }
                            }}
                        />
                        <div className="plugins-filter-pills">
                            {(
                                [
                                    ["all", "All"],
                                    ["transform", "Edit"],
                                    ["new-difficulty", "Diff"],
                                    ["analysis", "Analyze"],
                                    ["user", "User"],
                                ] as const
                            ).map(([id, label]) => (
                                <button
                                    key={id}
                                    className={`btn-compact${filter === id ? " active-seg" : ""}`}
                                    onClick={() => setFilter(id)}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {visible.length === 0 ? (
                        <div className="panel-hint">
                            {catalog.length === 0
                                ? "No plugins installed yet. Click Manage… to create a sample user plugin or import a .js file."
                                : "No enabled plugins match your current filter."}
                        </div>
                    ) : (
                        <div className="plugins-picker-list full">
                            {visible.map((entry, idx) => {
                                const isOpen = openIdSet.has(entry.meta.id);
                                const isHighlighted = idx === highlightedIdx;
                                return (
                                    <button
                                        key={entry.meta.id}
                                        className={`plugin-row-btn${isOpen ? " active" : ""}${isHighlighted ? " highlighted" : ""}`}
                                        onMouseEnter={() =>
                                            setHighlightedIdx(idx)
                                        }
                                        onClick={(e) => {
                                            e.currentTarget.blur();
                                            if (isOpen) {
                                                closeWindow(entry.meta.id);
                                            } else {
                                                openOrFocusPlugin(
                                                    entry.meta.id,
                                                );
                                            }
                                        }}
                                    >
                                        <div className="plugin-row-main">
                                            <div className="plugin-row-top">
                                                {isOpen && (
                                                    <span
                                                        className="plugin-open-dot"
                                                        aria-hidden="true"
                                                    />
                                                )}
                                                <span className="plugin-row-name">
                                                    {entry.meta.name}
                                                </span>
                                            </div>
                                            {entry.meta.description && (
                                                <span className="plugin-row-desc">
                                                    {entry.meta.description}
                                                </span>
                                            )}
                                        </div>
                                        <span
                                            className={`plugin-kind-tag ${entry.meta.kind}`}
                                        >
                                            {kindLabel(entry.meta.kind)}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </FloatingWindow>
            )}

            {openWindows.map((win) => {
                const entry = catalogById.get(win.id);
                if (!entry) return null;
                return (
                    <PluginFloatingWindow
                        key={win.id}
                        entry={entry}
                        win={win}
                        params={paramsFor(entry)}
                        outcome={outcomes[win.id]}
                        running={runningId === win.id}
                        keyCount={keyCount}
                        selectedCount={selectedCount}
                        hasSession={hasSession}
                        onFocus={() => focusWindow(win.id)}
                        onMove={(x, y) => moveWindow(win.id, x, y)}
                        onToggleCollapse={() => toggleCollapseWindow(win.id)}
                        onUpdateParam={(key, val) =>
                            updateParam(entry, key, val)
                        }
                        onResetParams={() => resetParams(entry)}
                        onRun={() => void handleRun(entry)}
                        onSeek={onSeek}
                        onSelectNotes={onSelectNotes}
                        onOpenCreatedDiff={onOpenCreatedDiff}
                        onLoadCreatedInReference={onLoadCreatedInReference}
                        onClose={() => closeWindow(win.id)}
                    />
                );
            })}
        </>
    );
}
