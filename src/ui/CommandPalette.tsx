import { useEffect, useMemo, useRef, useState } from "react";
import {
    filterPaletteCommands,
    parseQuickPaletteInput,
    type PaletteCommand,
} from "../core/commandPalette";
import type { ModTimestampNote } from "../core/modTimestamp";
import { CloseIcon, DotIcon } from "./commonIcons";
import { Modal } from "./Modal";

interface CommandPaletteProps {
    commands: readonly PaletteCommand[];
    recentIds: readonly string[];
    editorQuickActions?: {
        maxTimeMs: number;
        onSeek: (ms: number) => void;
        // Notes listed by a pasted osu! timestamp
        onSelectTimestampNotes: (notes: ModTimestampNote[]) => void;
        onSetSnap: (divisor: number) => void;
        onSetRate: (rate: number) => void;
    };
    // Layout customize mode: choosing a command pins it instead of running it
    pick?: { onPick: (command: PaletteCommand) => void };
    onRecordRecent: (id: string) => void;
    onClose: () => void;
}

export function CommandPalette({
    commands,
    recentIds,
    editorQuickActions,
    pick,
    onRecordRecent,
    onClose,
}: CommandPaletteProps) {
    const [query, setQuery] = useState("");
    const [activeIdx, setActiveIdx] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    const results = useMemo(() => {
        const filtered = filterPaletteCommands(commands, query, recentIds);

        if (!pick && editorQuickActions && query.trim() !== "") {
            const quick = parseQuickPaletteInput(
                query,
                editorQuickActions.maxTimeMs,
            );
            if (quick) {
                const quickCmd: PaletteCommand = {
                    id: `__quick_${quick.kind}`,
                    title: quick.title,
                    subtitle: quick.subtitle,
                    category: "Quick",
                    badge: "Quick",
                    badgeTone: "accent",
                    run: () => {
                        if (quick.kind === "seek") {
                            editorQuickActions.onSeek(quick.value);
                            if (quick.notes) {
                                editorQuickActions.onSelectTimestampNotes(
                                    quick.notes,
                                );
                            }
                        } else if (quick.kind === "snap") {
                            editorQuickActions.onSetSnap(quick.value);
                        } else {
                            editorQuickActions.onSetRate(quick.value);
                        }
                    },
                };
                return [quickCmd, ...filtered];
            }
        }

        return filtered;
    }, [commands, query, recentIds, editorQuickActions, pick]);

    useEffect(() => {
        setActiveIdx(0);
    }, [query]);

    useEffect(() => {
        setActiveIdx((prev) =>
            results.length === 0 ? 0 : Math.min(prev, results.length - 1),
        );
    }, [results.length]);

    useEffect(() => {
        inputRef.current?.focus();
    }, []);

    useEffect(() => {
        const list = listRef.current;
        if (!list) return;
        const el = list.children[activeIdx] as HTMLElement | undefined;
        el?.scrollIntoView({ block: "nearest" });
    }, [activeIdx, results.length]);

    function executeCommand(cmd: PaletteCommand, quick: boolean) {
        if (pick) {
            onClose();
            pick.onPick(cmd);
            return;
        }
        if (cmd.disabled) return;
        if (!cmd.id.startsWith("__quick_")) {
            onRecordRecent(cmd.id);
        }
        onClose();
        if (quick && cmd.quickRun) {
            cmd.quickRun();
        } else {
            cmd.run();
        }
    }

    // Esc is handled by Modal
    function handleKeyDown(e: React.KeyboardEvent) {
        if (e.key === "ArrowDown") {
            e.preventDefault();
            if (results.length > 0) {
                setActiveIdx((i) => (i + 1) % results.length);
            }
            return;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            if (results.length > 0) {
                setActiveIdx((i) => (i - 1 + results.length) % results.length);
            }
            return;
        }
        if (e.key === "PageDown") {
            e.preventDefault();
            if (results.length > 0) {
                setActiveIdx((i) => Math.min(results.length - 1, i + 6));
            }
            return;
        }
        if (e.key === "PageUp") {
            e.preventDefault();
            if (results.length > 0) {
                setActiveIdx((i) => Math.max(0, i - 6));
            }
            return;
        }
        if (e.key === "Enter") {
            e.preventDefault();
            const chosen = results[activeIdx];
            if (chosen) executeCommand(chosen, e.shiftKey);
        }
    }

    const activeCommand = results[activeIdx];

    return (
        <Modal
            className="palette-card"
            backdropClassName="palette-backdrop"
            ariaLabel="Command Palette"
            onClose={onClose}
            onKeyDown={handleKeyDown}
        >
            <div className="palette-input-row">
                <span className="palette-prompt" aria-hidden="true">
                    &gt;
                </span>
                <input
                    ref={inputRef}
                    type="text"
                    className="palette-input"
                    placeholder={
                        pick
                            ? "Pick a command to pin as a quick action…"
                            : editorQuickActions
                              ? "Type a command, plugin, :1:20, 01:20:500 (…), 1/12, or rate 0.8…"
                              : "Type a command…"
                    }
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                    <button
                        type="button"
                        className="btn-step"
                        title="Clear search"
                        aria-label="Clear search"
                        onClick={() => {
                            setQuery("");
                            inputRef.current?.focus();
                        }}
                    >
                        <CloseIcon size={12} />
                    </button>
                )}
            </div>

            <div
                ref={listRef}
                className="palette-list"
                role="listbox"
                aria-label="Matching commands"
            >
                {results.length === 0 ? (
                    <div className="palette-empty">
                        No matching commands for &ldquo;{query.trim()}
                        &rdquo;.
                    </div>
                ) : (
                    results.map((cmd, idx) => {
                        const isActive = idx === activeIdx;
                        return (
                            <button
                                key={cmd.id}
                                type="button"
                                role="option"
                                aria-selected={isActive}
                                aria-checked={cmd.checked ?? cmd.selected}
                                className={`palette-item${
                                    isActive ? " active" : ""
                                }${cmd.disabled ? " disabled" : ""}`}
                                title={
                                    cmd.disabled
                                        ? cmd.disabledReason
                                        : cmd.isPlugin
                                          ? "Enter to open plugin window · Shift+Enter to run immediately"
                                          : cmd.subtitle
                                }
                                onMouseEnter={() => setActiveIdx(idx)}
                                onClick={(e) => executeCommand(cmd, e.shiftKey)}
                            >
                                <div className="palette-item-left">
                                    <span
                                        className={`palette-cat${
                                            cmd.isPlugin ? " plugin" : ""
                                        }`}
                                    >
                                        {cmd.category}
                                    </span>
                                    <div className="palette-item-text">
                                        <span className="palette-item-title">
                                            {cmd.title}
                                        </span>
                                        {cmd.disabled && cmd.disabledReason ? (
                                            <span className="palette-item-sub">
                                                {cmd.disabledReason}
                                            </span>
                                        ) : cmd.subtitle ? (
                                            <span className="palette-item-sub">
                                                {cmd.subtitle}
                                            </span>
                                        ) : null}
                                    </div>
                                </div>

                                <div className="palette-item-right">
                                    {cmd.badge && (
                                        <span
                                            className={`palette-badge ${
                                                cmd.badgeTone ?? "default"
                                            }`}
                                        >
                                            {cmd.badge}
                                        </span>
                                    )}
                                    {cmd.checked !== undefined && (
                                        <span
                                            className={`palette-badge ${
                                                cmd.checked ? "ok" : "default"
                                            }`}
                                        >
                                            {cmd.checked ? "On" : "Off"}
                                        </span>
                                    )}
                                    {cmd.selected && (
                                        <span className="palette-dot">
                                            <DotIcon size={14} />
                                        </span>
                                    )}
                                    {cmd.shortcut && (
                                        <kbd className="palette-kbd">
                                            {cmd.shortcut}
                                        </kbd>
                                    )}
                                </div>
                            </button>
                        );
                    })
                )}
            </div>

            <div className="palette-footer">
                <span>↑↓ Navigate</span>
                <span>
                    Enter{" "}
                    {pick
                        ? "Pin to strip"
                        : activeCommand?.isPlugin
                          ? "Open window"
                          : "Run"}
                </span>
                {!pick && activeCommand?.quickRun && (
                    <span>Shift+Enter Run now</span>
                )}
                <span>Esc Close</span>
            </div>
        </Modal>
    );
}
