import { useEffect, useMemo, useRef, useState } from "react";
import {
    filterPluginCatalog,
    type PluginListFilter,
} from "../core/plugins/registry";
import { defaultParamValues, isParamVisible } from "../core/plugins/runner";
import type {
    PluginCatalogEntry,
    PluginKind,
    PluginParamDef,
    PluginResult,
} from "../core/plugins/types";
import { AnalysisView } from "./AnalysisView";
import { NumberField } from "./NumberField";

const COMMON_SNAP_DIVISORS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
const DEFAULT_WIN_WIDTH = 344;
const BASE_WIN_Z = 34;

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

interface PluginsPanelProps {
    drawerOpen: boolean;
    catalog: readonly PluginCatalogEntry[];
    keyCount: number;
    selectedCount: number;
    hasSession: boolean;
    currentTime: number;
    actionsRef?: React.RefObject<PluginsPanelHandle | null>;
    onRunPlugin: (
        entry: PluginCatalogEntry,
        params: Record<string, unknown>,
    ) => Promise<PluginRunOutcome>;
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

function clampWindowPos(
    x: number,
    y: number,
    width: number = DEFAULT_WIN_WIDTH,
    height: number = 120,
): { x: number; y: number } {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minX = 8;
    const minY = 42;
    const maxX = Math.max(minX, vw - Math.min(width, vw - 16) - 8);
    const maxY = Math.max(minY, vh - Math.min(height, 72) - 8);
    return {
        x: Math.round(Math.min(maxX, Math.max(minX, x))),
        y: Math.round(Math.min(maxY, Math.max(minY, y))),
    };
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
    currentTime: number;
    onFocus: () => void;
    onMove: (x: number, y: number) => void;
    onToggleCollapse: () => void;
    onUpdateParam: (key: string, value: unknown) => void;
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
    currentTime,
    onFocus,
    onMove,
    onToggleCollapse,
    onUpdateParam,
    onRun,
    onSeek,
    onSelectNotes,
    onOpenCreatedDiff,
    onLoadCreatedInReference,
    onClose,
}: PluginFloatingWindowProps) {
    const winRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{
        pointerId: number;
        startClientX: number;
        startClientY: number;
        origX: number;
        origY: number;
        width: number;
        height: number;
        curX: number;
        curY: number;
    } | null>(null);
    const [dragging, setDragging] = useState(false);

    const visibleParams = useMemo(
        () => entry.meta.params.filter((def) => isParamVisible(def, params)),
        [entry.meta.params, params],
    );

    const needsSelection = Boolean(
        entry.meta.requiresSelection && selectedCount === 0,
    );
    const needsSession = Boolean(
        entry.meta.kind === "new-difficulty" && !hasSession,
    );

    function handleHeaderPointerDown(e: React.PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement).closest("button")) return;
        const el = winRef.current;
        if (!el) return;
        onFocus();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const rect = el.getBoundingClientRect();
        dragRef.current = {
            pointerId: e.pointerId,
            startClientX: e.clientX,
            startClientY: e.clientY,
            origX: win.x,
            origY: win.y,
            width: rect.width,
            height: rect.height,
            curX: win.x,
            curY: win.y,
        };
        setDragging(true);
    }

    function handleHeaderPointerMove(e: React.PointerEvent<HTMLDivElement>) {
        const d = dragRef.current;
        const el = winRef.current;
        if (!d || e.pointerId !== d.pointerId || !el) return;
        const next = clampWindowPos(
            d.origX + (e.clientX - d.startClientX),
            d.origY + (e.clientY - d.startClientY),
            d.width,
            d.height,
        );
        d.curX = next.x;
        d.curY = next.y;
        el.style.left = `${next.x}px`;
        el.style.top = `${next.y}px`;
    }

    function finishDrag(e: React.PointerEvent<HTMLDivElement>) {
        const d = dragRef.current;
        if (!d || e.pointerId !== d.pointerId) return;
        dragRef.current = null;
        setDragging(false);
        onMove(d.curX, d.curY);
    }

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
        <section
            ref={winRef}
            className={`plugin-float-win${dragging ? " dragging" : ""}${
                win.collapsed ? " collapsed" : ""
            }`}
            style={{ left: win.x, top: win.y, zIndex: win.z }}
            role="dialog"
            aria-label={entry.meta.name}
            onMouseDown={onFocus}
        >
            <div
                className="plugin-float-header"
                title="Drag to move window"
                onPointerDown={handleHeaderPointerDown}
                onPointerMove={handleHeaderPointerMove}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
            >
                <div className="plugin-float-title">
                    <span
                        className={`plugin-kind-tag ${entry.meta.kind}`}
                        style={{ flexShrink: 0 }}
                    >
                        {kindLabel(entry.meta.kind)}
                    </span>
                    <strong className="plugin-float-name">
                        {entry.meta.name}
                    </strong>
                </div>
                <div className="plugin-float-actions">
                    <button
                        className="btn-step"
                        title={
                            win.collapsed ? "Expand window" : "Collapse window"
                        }
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onToggleCollapse();
                        }}
                    >
                        {win.collapsed ? "+" : "−"}
                    </button>
                    <button
                        className="btn-step"
                        title="Close plugin window"
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onClose();
                        }}
                    >
                        ✕
                    </button>
                </div>
            </div>

            {!win.collapsed && (
                <div className="plugin-float-body">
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
                            Open a saved map first to create a new difficulty in
                            its beatmapset folder.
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
                                        <div
                                            key={i}
                                            className="panel-hint active"
                                        >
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
                                                currentTime={currentTime}
                                                onSeek={onSeek}
                                                onSelectNotes={onSelectNotes}
                                            />
                                        )}
                                </>
                            )}
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}

export function PluginsPanel({
    drawerOpen,
    catalog,
    keyCount,
    selectedCount,
    hasSession,
    currentTime,
    actionsRef,
    onRunPlugin,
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
    const [openWindows, setOpenWindows] = useState<FloatingWindowState[]>([]);
    const nextZRef = useRef(BASE_WIN_Z);
    const [paramStore, setParamStore] = useState<
        Record<string, Record<string, unknown>>
    >({});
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

    // Close floating windows if their plugin is disabled or removed
    useEffect(() => {
        setOpenWindows((prev) => {
            const filtered = prev.filter((w) => catalogById.has(w.id));
            return filtered.length === prev.length ? prev : filtered;
        });
    }, [catalogById]);

    // Keep floating windows reachable when the viewport resizes
    useEffect(() => {
        if (openWindows.length === 0) return;
        function onResize() {
            setOpenWindows((prev) =>
                prev.map((w) => {
                    const clamped = clampWindowPos(w.x, w.y);
                    return clamped.x === w.x && clamped.y === w.y
                        ? w
                        : { ...w, x: clamped.x, y: clamped.y };
                }),
            );
        }
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, [openWindows.length > 0]);

    function openOrFocusPlugin(pluginId: string) {
        const z = ++nextZRef.current;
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
        const z = ++nextZRef.current;
        setOpenWindows((prev) => {
            const target = prev.find((w) => w.id === pluginId);
            if (!target || target.z === z - 1) return prev;
            return prev.map((w) => (w.id === pluginId ? { ...w, z } : w));
        });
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

    async function handleRun(entry: PluginCatalogEntry) {
        if (runningId !== null) return;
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
            {drawerOpen && (
                <aside className="plugins-drawer" aria-label="Plugins">
                    <div className="plugins-drawer-header">
                        <h3 className="section-title">Plugins</h3>
                        <div className="seg-inline">
                            <button
                                className="btn-compact"
                                onClick={onOpenManager}
                                title="Import, enable/disable, or create custom plugins"
                            >
                                Manage…
                            </button>
                            <button
                                className="btn-step"
                                title="Close plugins panel"
                                onClick={onClose}
                            >
                                ✕
                            </button>
                        </div>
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
                                            openOrFocusPlugin(entry.meta.id);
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
                </aside>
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
                        currentTime={currentTime}
                        onFocus={() => focusWindow(win.id)}
                        onMove={(x, y) => moveWindow(win.id, x, y)}
                        onToggleCollapse={() => toggleCollapseWindow(win.id)}
                        onUpdateParam={(key, val) =>
                            updateParam(entry, key, val)
                        }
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
