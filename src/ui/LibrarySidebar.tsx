import { useEffect, useRef, useState } from "react";
import {
    libraryKindLabel,
    type KeymodeFilter,
    type LibrarySource,
} from "../core/library";
import { PINNED_LIBRARY_ID } from "../core/pinnedMaps";
import { MenuIcon, PinIcon } from "./commonIcons";

const KEYMODE_OPTIONS: readonly { value: KeymodeFilter; label: string }[] = [
    { value: "all", label: "All Keys" },
    { value: 1, label: "1K" },
    { value: 2, label: "2K" },
    { value: 3, label: "3K" },
    { value: 4, label: "4K" },
    { value: 5, label: "5K" },
    { value: 6, label: "6K" },
    { value: 7, label: "7K" },
    { value: 8, label: "8K" },
    { value: 9, label: "9K" },
    { value: "10+", label: "10K+" },
];

// Delay before collapsing after the pointer leaves (avoids flicker)
const CLOSE_DELAY_MS = 180;
// Delay before opening on hover: the panel pushes the list aside, so merely
// crossing the rail with the pointer should not make the list jump
const OPEN_DELAY_MS = 120;

function libraryInitials(name: string): string {
    const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (words.length === 0) return "?";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
}

interface LibrarySidebarProps {
    libraries: readonly LibrarySource[];
    libraryId: string | "all";
    keymode: KeymodeFilter;
    // Charts indexed per library id (whole library, ignoring filters)
    chartCounts: ReadonlyMap<string, number>;
    // Pinned difficulties (Pinned entry, filter id PINNED_LIBRARY_ID)
    pinnedCount: number;
    onSelectLibrary: (libraryId: string | "all") => void;
    onSelectKeymode: (keymode: KeymodeFilter) => void;
}

export function LibrarySidebar({
    libraries,
    libraryId,
    keymode,
    chartCounts,
    pinnedCount,
    onSelectLibrary,
    onSelectKeymode,
}: LibrarySidebarProps) {
    const pinnedActive = libraryId === PINNED_LIBRARY_ID;
    const [expanded, setExpanded] = useState(false);
    const hoveredRef = useRef(false);
    const closeTimerRef = useRef<number | null>(null);
    const openTimerRef = useRef<number | null>(null);

    function clearCloseTimer() {
        if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    }

    function clearOpenTimer() {
        if (openTimerRef.current !== null) {
            window.clearTimeout(openTimerRef.current);
            openTimerRef.current = null;
        }
    }

    useEffect(
        () => () => {
            clearCloseTimer();
            clearOpenTimer();
        },
        [],
    );

    let totalCharts = 0;
    for (const count of chartCounts.values()) totalCharts += count;

    const activeLibrary =
        libraryId === "all"
            ? null
            : (libraries.find((l) => l.id === libraryId) ?? null);
    const libraryChip = pinnedActive
        ? <PinIcon size={12} className="icon-inline" />
        : libraryId === "all"
          ? "All"
          : activeLibrary
            ? libraryInitials(activeLibrary.name)
            : "?";
    const libraryTitle = pinnedActive
        ? "Pinned maps"
        : libraryId === "all"
          ? "All libraries"
          : activeLibrary
            ? `${activeLibrary.name} (${libraryKindLabel(activeLibrary.kind)})`
            : "Unknown library";
    const keymodeOption = KEYMODE_OPTIONS.find((o) => o.value === keymode);
    const keymodeChip =
        keymode === "all" ? "All" : (keymodeOption?.label ?? String(keymode));

    // Mouse clicks drop focus so arrow keys keep driving the set list and
    // the panel does not stay open on a focused button; keyboard keeps focus
    function blurOnMouseClick(e: React.MouseEvent<HTMLButtonElement>) {
        if (e.detail > 0) e.currentTarget.blur();
    }

    return (
        <nav
            className={`lib-sidebar${expanded ? " expanded" : ""}`}
            aria-label="Library filters"
            onMouseEnter={() => {
                hoveredRef.current = true;
                clearCloseTimer();
                clearOpenTimer();
                openTimerRef.current = window.setTimeout(() => {
                    openTimerRef.current = null;
                    setExpanded(true);
                }, OPEN_DELAY_MS);
            }}
            onMouseLeave={() => {
                hoveredRef.current = false;
                clearOpenTimer();
                clearCloseTimer();
                closeTimerRef.current = window.setTimeout(() => {
                    closeTimerRef.current = null;
                    setExpanded(false);
                }, CLOSE_DELAY_MS);
            }}
            onFocus={() => {
                clearCloseTimer();
                setExpanded(true);
            }}
            onBlur={(e) => {
                const next = e.relatedTarget as Node | null;
                if (next && e.currentTarget.contains(next)) return;
                if (!hoveredRef.current) setExpanded(false);
            }}
        >
            <button
                className="lib-sidebar-rail"
                title={`Library filters: ${libraryTitle} · ${keymodeOption?.label ?? keymodeChip}`}
                aria-expanded={expanded}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setExpanded(true)}
            >
                <MenuIcon size={16} className="lib-sidebar-handle" />
                <span className="lib-sidebar-chip key">{keymodeChip}</span>
                <span className="lib-sidebar-chip">{libraryChip}</span>
            </button>

            <div className="lib-sidebar-panel">
                <div className="lib-sidebar-section">
                    <button
                        className={`lib-sidebar-item${pinnedActive ? " active" : ""}`}
                        aria-pressed={pinnedActive}
                        tabIndex={expanded ? 0 : -1}
                        title="Sets and difficulties you pinned (right-click one → Pin)"
                        onClick={(e) => {
                            blurOnMouseClick(e);
                            onSelectLibrary(PINNED_LIBRARY_ID);
                        }}
                    >
                        <span className="lib-sidebar-item-main">
                            <span className="lib-sidebar-item-name">
                                <PinIcon size={12} className="icon-inline" /> Pinned
                            </span>
                        </span>
                        <span
                            className="lib-sidebar-item-count"
                            title="Pinned charts"
                        >
                            {pinnedCount.toLocaleString()}
                        </span>
                    </button>
                </div>

                <div className="lib-sidebar-section">
                    <span className="lib-sidebar-heading">Libraries</span>
                    <button
                        className={`lib-sidebar-item${libraryId === "all" ? " active" : ""}`}
                        aria-pressed={libraryId === "all"}
                        tabIndex={expanded ? 0 : -1}
                        onClick={(e) => {
                            blurOnMouseClick(e);
                            onSelectLibrary("all");
                        }}
                    >
                        <span className="lib-sidebar-item-main">
                            <span className="lib-sidebar-item-name">
                                All Libraries
                            </span>
                        </span>
                        <span className="lib-sidebar-item-count">
                            {totalCharts.toLocaleString()}
                        </span>
                    </button>
                    {libraries.map((lib) => (
                        <button
                            key={lib.id}
                            className={`lib-sidebar-item${libraryId === lib.id ? " active" : ""}`}
                            aria-pressed={libraryId === lib.id}
                            tabIndex={expanded ? 0 : -1}
                            title={lib.rootPath}
                            onClick={(e) => {
                                blurOnMouseClick(e);
                                onSelectLibrary(lib.id);
                            }}
                        >
                            <span className="lib-sidebar-item-main">
                                <span className="lib-sidebar-item-name">
                                    {lib.name}
                                </span>
                                <span className="lib-sidebar-item-kind">
                                    {libraryKindLabel(lib.kind)}
                                </span>
                            </span>
                            <span
                                className="lib-sidebar-item-count"
                                title="Charts in this library"
                            >
                                {(chartCounts.get(lib.id) ?? 0).toLocaleString()}
                            </span>
                        </button>
                    ))}
                </div>

                <div className="lib-sidebar-section">
                    <span className="lib-sidebar-heading">Keys</span>
                    <div className="lib-sidebar-keys">
                        {KEYMODE_OPTIONS.map((opt) => (
                            <button
                                key={String(opt.value)}
                                className={`lib-sidebar-key${keymode === opt.value ? " active" : ""}${opt.value === "all" ? " wide" : ""}`}
                                aria-pressed={keymode === opt.value}
                                tabIndex={expanded ? 0 : -1}
                                onClick={(e) => {
                                    blurOnMouseClick(e);
                                    onSelectKeymode(opt.value);
                                }}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        </nav>
    );
}
