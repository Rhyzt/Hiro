import { useEffect, useRef, useState } from "react";
import type { BreakPatch } from "../core/breakEdit";
import type { BreakPeriod } from "../core/model";
import { NumberField } from "./NumberField";

interface BreaksPanelProps {
    breaks: BreakPeriod[];
    conflictIndices: ReadonlySet<number>;
    currentTime: number;
    maxTime: number;
    onSeek: (ms: number) => void;
    onAddAtCursor: () => void;
    onAutoDetect: () => void;
    onUpdate: (index: number, patch: BreakPatch) => void;
    onRemove: (index: number) => void;
}

function formatShortTime(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const minutes = Math.floor(safe / 60000);
    const seconds = Math.floor((safe % 60000) / 1000);
    const millis = safe % 1000;
    return (
        String(minutes).padStart(2, "0") +
        ":" +
        String(seconds).padStart(2, "0") +
        "." +
        String(millis).padStart(3, "0")
    );
}

function activeBreakIndexAt(breaks: BreakPeriod[], time: number): number {
    for (let i = 0; i < breaks.length; i++) {
        if (time >= breaks[i].start && time <= breaks[i].end) return i;
    }
    return -1;
}

export function BreaksPanel({
    breaks,
    conflictIndices,
    currentTime,
    maxTime,
    onSeek,
    onAddAtCursor,
    onAutoDetect,
    onUpdate,
    onRemove,
}: BreaksPanelProps) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const pendingFocusStartRef = useRef<number | null>(null);

    useEffect(() => {
        if (pendingFocusStartRef.current !== null) {
            const target = pendingFocusStartRef.current;
            pendingFocusStartRef.current = null;
            const found = breaks.findIndex(
                (b) => Math.abs(b.start - target) < 1,
            );
            if (found !== -1) {
                setSelectedIndex(found);
                return;
            }
        }
        if (breaks.length === 0) {
            if (selectedIndex !== 0) setSelectedIndex(0);
        } else if (selectedIndex >= breaks.length) {
            setSelectedIndex(breaks.length - 1);
        }
    }, [breaks, selectedIndex]);

    const safeIndex =
        breaks.length > 0 ? Math.min(selectedIndex, breaks.length - 1) : -1;
    const selected = safeIndex >= 0 ? breaks[safeIndex] : undefined;
    const playingIndex = activeBreakIndexAt(breaks, currentTime);
    const selectedHasConflict =
        safeIndex >= 0 && conflictIndices.has(safeIndex);

    function handleUpdate(patch: BreakPatch) {
        if (!selected || safeIndex < 0) return;
        if (patch.start !== undefined) {
            pendingFocusStartRef.current = Math.max(0, Math.round(patch.start));
        }
        onUpdate(safeIndex, patch);
    }

    const limitMs = Math.max(3600000, Math.round(maxTime));

    return (
        <>
            <section className="panel-section">
                <div className="section-header-row">
                    <h3 className="section-title">Breaks ({breaks.length})</h3>
                    <div className="seg-inline">
                        <button
                            className="btn-compact"
                            title="Auto-detect breaks from note gaps of 5 seconds or longer"
                            onClick={onAutoDetect}
                        >
                            Auto
                        </button>
                        <button
                            className="btn-compact"
                            title="Add a break around the current playback time"
                            onClick={onAddAtCursor}
                        >
                            + At cursor
                        </button>
                    </div>
                </div>

                {breaks.length === 0 ? (
                    <div className="panel-hint">
                        No breaks yet. Click "+ At cursor" to insert one or
                        "Auto" to detect long gaps between notes.
                    </div>
                ) : (
                    <div className="timing-list">
                        {breaks.map((br, i) => {
                            const isSelected = i === safeIndex;
                            const isActive = i === playingIndex;
                            const hasConflict = conflictIndices.has(i);
                            const durSec = ((br.end - br.start) / 1000).toFixed(
                                1,
                            );
                            return (
                                <button
                                    key={`${br.start}-${br.end}-${i}`}
                                    className={`timing-item break-item${
                                        isSelected ? " selected" : ""
                                    }${isActive ? " active" : ""}${
                                        hasConflict ? " conflict" : ""
                                    }`}
                                    onClick={() => {
                                        setSelectedIndex(i);
                                        onSeek(br.start);
                                    }}
                                >
                                    <span className="timing-time">
                                        {formatShortTime(br.start)}
                                    </span>
                                    <span className="break-dur">
                                        {hasConflict ? "! " : ""}
                                        {durSec}s
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </section>

            {selected && (
                <section className="panel-section">
                    <div className="section-header-row">
                        <h3 className="section-title">Selected Break</h3>
                        <button
                            className="btn-compact danger-text"
                            title="Delete selected break"
                            onClick={() => onRemove(safeIndex)}
                        >
                            Delete
                        </button>
                    </div>

                    {selectedHasConflict && (
                        <div className="panel-hint danger-hint">
                            This break overlaps one or more notes. Adjust its
                            start/end or remove the notes inside.
                        </div>
                    )}

                    <div className="inline-row">
                        <span>Start</span>
                        <div className="unit-input">
                            <NumberField
                                value={Math.round(selected.start)}
                                min={0}
                                max={limitMs}
                                step={10}
                                width={76}
                                onChange={(v) => handleUpdate({ start: v })}
                            />
                            <span className="unit">ms</span>
                        </div>
                    </div>

                    <div className="nudge-row">
                        {[-100, -10, 10, 100].map((delta) => (
                            <button
                                key={delta}
                                className="btn-compact"
                                onClick={() =>
                                    handleUpdate({
                                        start: selected.start + delta,
                                    })
                                }
                            >
                                {delta > 0 ? `+${delta}` : delta}
                            </button>
                        ))}
                        <button
                            className="btn-compact"
                            disabled={Math.round(currentTime) >= selected.end}
                            title="Set start to current playback time"
                            onClick={() =>
                                handleUpdate({
                                    start: Math.round(currentTime),
                                })
                            }
                        >
                            Here
                        </button>
                    </div>

                    <div className="inline-row">
                        <span>End</span>
                        <div className="unit-input">
                            <NumberField
                                value={Math.round(selected.end)}
                                min={0}
                                max={limitMs}
                                step={10}
                                width={76}
                                onChange={(v) => handleUpdate({ end: v })}
                            />
                            <span className="unit">ms</span>
                        </div>
                    </div>

                    <div className="nudge-row">
                        {[-100, -10, 10, 100].map((delta) => (
                            <button
                                key={delta}
                                className="btn-compact"
                                onClick={() =>
                                    handleUpdate({ end: selected.end + delta })
                                }
                            >
                                {delta > 0 ? `+${delta}` : delta}
                            </button>
                        ))}
                        <button
                            className="btn-compact"
                            disabled={Math.round(currentTime) <= selected.start}
                            title="Set end to current playback time"
                            onClick={() =>
                                handleUpdate({ end: Math.round(currentTime) })
                            }
                        >
                            Here
                        </button>
                    </div>

                    <div className="nudge-row">
                        <button
                            className="btn-compact"
                            onClick={() => onSeek(selected.start)}
                        >
                            Go Start
                        </button>
                        <button
                            className="btn-compact"
                            onClick={() => onSeek(selected.end)}
                        >
                            Go End
                        </button>
                    </div>
                </section>
            )}
        </>
    );
}
