import { useEffect, useId, useRef, useState } from "react";
import { usePlaybackClock, usePlaybackSelector } from "../app/playbackTime";
import type { SVPoint } from "../core/model";
import { clampSv, formatSv, type SvPatch } from "../core/svEdit";
import { DEFAULT_LINE_SOUND, isKiaiEffect } from "../core/hitsounds";
import { NumberField } from "./NumberField";
import { KiaiMark } from "./commonIcons";
import { OffsetStepper } from "./OffsetStepper";

const ROW_HEIGHT = 28;
const OVERSCAN = 8;

// Kiai, sample set, custom index and volume of a line: .osu only
export const LINE_SOUNDS_OSU_ONLY =
    "Line hitsounds are only saved in .osu maps";

interface SvPanelProps {
    svPoints: SVPoint[];
    svPreview: boolean;
    // False: the format does not store line hitsounds (shown disabled)
    lineSoundsEditable?: boolean;
    onToggleSvPreview: (enabled: boolean) => void;
    onSeek: (ms: number) => void;
    // Ctrl+Click on a line: jump there and pause (preview or playtest)
    onSeekAndPause?: (ms: number) => void;
    onAdd: (time: number) => void;
    onUpdate: (index: number, patch: SvPatch) => void;
    onRemove: (index: number) => void;
}

function formatShortTime(ms: number): string {
    const sign = ms < 0 ? "-" : "";
    const abs = Math.abs(Math.round(ms));
    const minutes = Math.floor(abs / 60000);
    const seconds = Math.floor((abs % 60000) / 1000);
    const millis = abs % 1000;
    return (
        sign +
        String(minutes).padStart(2, "0") +
        ":" +
        String(seconds).padStart(2, "0") +
        "." +
        String(millis).padStart(3, "0")
    );
}

// Binary search O(log N) for the active green line at `time`
function activeSvIndexAt(points: SVPoint[], time: number): number {
    if (points.length === 0 || points[0].time > time + 0.5) return -1;
    let lo = 0;
    let hi = points.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (points[mid].time <= time + 0.5) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

function SvField({
    ariaLabelledBy,
    value,
    onChange,
}: {
    ariaLabelledBy: string;
    value: number;
    onChange: (multiplier: number) => void;
}) {
    const [text, setText] = useState(() => formatSv(value));
    const [focused, setFocused] = useState(false);

    useEffect(() => {
        if (!focused) setText(formatSv(value));
    }, [value, focused]);

    function commitText() {
        const trimmed = text.trim();
        const parsed = trimmed === "" ? NaN : Number(trimmed);
        if (Number.isFinite(parsed)) {
            const clamped = clampSv(parsed);
            onChange(clamped);
            setText(formatSv(clamped));
        } else {
            setText(formatSv(value));
        }
    }

    return (
        <input
            type="text"
            aria-labelledby={ariaLabelledBy}
            inputMode="decimal"
            className="num-field"
            style={{ width: 84 }}
            value={text}
            onFocus={(e) => {
                setFocused(true);
                e.currentTarget.select();
            }}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
                setFocused(false);
                commitText();
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    e.currentTarget.blur();
                } else if (e.key === "Escape") {
                    setText(formatSv(value));
                    e.currentTarget.blur();
                }
            }}
        />
    );
}

export function SvPanel({
    svPoints,
    svPreview,
    lineSoundsEditable = true,
    onToggleSvPreview,
    onSeek,
    onSeekAndPause,
    onAdd,
    onUpdate,
    onRemove,
}: SvPanelProps) {
    const labelId = useId();
    const [selectedIndex, setSelectedIndex] = useState(0);
    const pendingFocusTimeRef = useRef<number | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportH, setViewportH] = useState(240);

    function scrollRowIntoView(index: number, center = false) {
        const el = listRef.current;
        if (!el || index < 0) return;
        const viewH = el.clientHeight || viewportH;
        const itemTop = index * ROW_HEIGHT;
        const itemBottom = itemTop + ROW_HEIGHT;

        if (center) {
            const next = Math.max(
                0,
                itemTop - Math.max(0, (viewH - ROW_HEIGHT) / 2),
            );
            el.scrollTop = next;
            setScrollTop(next);
            return;
        }
        if (itemTop < el.scrollTop) {
            el.scrollTop = itemTop;
            setScrollTop(itemTop);
        } else if (itemBottom > el.scrollTop + viewH) {
            const next = Math.max(0, itemBottom - viewH);
            el.scrollTop = next;
            setScrollTop(next);
        }
    }

    useEffect(() => {
        const el = listRef.current;
        if (!el) return;
        const measure = () => {
            if (el.clientHeight > 0) setViewportH(el.clientHeight);
        };
        measure();
        const obs = new ResizeObserver(measure);
        obs.observe(el);
        return () => obs.disconnect();
    }, [svPoints.length > 0]);

    useEffect(() => {
        if (pendingFocusTimeRef.current !== null) {
            const target = pendingFocusTimeRef.current;
            pendingFocusTimeRef.current = null;
            const found = svPoints.findIndex(
                (sv) => Math.abs(sv.time - target) < 0.5,
            );
            if (found !== -1) {
                setSelectedIndex(found);
                scrollRowIntoView(found);
                return;
            }
        }
        if (svPoints.length === 0) {
            if (selectedIndex !== 0) setSelectedIndex(0);
            if (scrollTop !== 0) setScrollTop(0);
        } else if (selectedIndex >= svPoints.length) {
            setSelectedIndex(svPoints.length - 1);
        }
    }, [svPoints, selectedIndex]);

    const safeIndex =
        svPoints.length > 0 ? Math.min(selectedIndex, svPoints.length - 1) : -1;
    const selected = safeIndex >= 0 ? svPoints[safeIndex] : undefined;
    const playbackClock = usePlaybackClock();
    const playingIndex = usePlaybackSelector((t) =>
        activeSvIndexAt(svPoints, t),
    );

    const totalHeight = svPoints.length * ROW_HEIGHT;
    const maxScroll = Math.max(0, totalHeight - viewportH);
    const clampedScrollTop = Math.min(scrollTop, maxScroll);
    const startIdx = Math.max(
        0,
        Math.floor(clampedScrollTop / ROW_HEIGHT) - OVERSCAN,
    );
    const endIdx = Math.min(
        svPoints.length,
        Math.ceil((clampedScrollTop + viewportH) / ROW_HEIGHT) + OVERSCAN,
    );

    function handleAdd() {
        const t = Math.round(playbackClock.getSnapshot());
        pendingFocusTimeRef.current = t;
        onAdd(t);
    }

    function handleUpdate(patch: SvPatch) {
        if (!selected || safeIndex < 0) return;
        if (patch.time !== undefined) {
            pendingFocusTimeRef.current = Math.round(patch.time);
        }
        onUpdate(safeIndex, patch);
    }

    return (
        <>
            <label
                className="check-row"
                title="Preview scroll velocity changes (including negative and 0x SVs) directly on the playfield"
            >
                <input
                    type="checkbox"
                    checked={svPreview}
                    onChange={(e) => onToggleSvPreview(e.target.checked)}
                />
                <span>Preview SV scroll</span>
            </label>

            <section className="panel-section">
                <div className="section-header-row">
                    <h3 className="section-title">
                        Green Lines ({svPoints.length})
                    </h3>
                    <div style={{ display: "flex", gap: 4 }}>
                        {svPoints.length > 0 && (
                            <button
                                className="btn-compact"
                                disabled={playingIndex < 0}
                                title="Select and scroll to the active green line at the cursor"
                                onClick={() => {
                                    if (playingIndex >= 0) {
                                        setSelectedIndex(playingIndex);
                                        scrollRowIntoView(playingIndex, true);
                                    }
                                }}
                            >
                                Locate
                            </button>
                        )}
                        <button
                            className="btn-compact"
                            title="Add a green line at the current playback time"
                            onClick={handleAdd}
                        >
                            + At cursor
                        </button>
                    </div>
                </div>

                {svPoints.length === 0 ? (
                    <div className="panel-hint">
                        No green lines yet. Click "+ At cursor" to add an SV
                        change.
                    </div>
                ) : (
                    <div
                        ref={listRef}
                        className="timing-list"
                        onScroll={(e) =>
                            setScrollTop(e.currentTarget.scrollTop)
                        }
                    >
                        <div
                            style={{
                                height: totalHeight,
                                position: "relative",
                                width: "100%",
                                flexShrink: 0,
                            }}
                        >
                            <div
                                style={{
                                    position: "absolute",
                                    top: 0,
                                    left: 0,
                                    right: 0,
                                    transform: `translateY(${startIdx * ROW_HEIGHT}px)`,
                                    display: "flex",
                                    flexDirection: "column",
                                }}
                            >
                                {svPoints
                                    .slice(startIdx, endIdx)
                                    .map((sv, offset) => {
                                        const i = startIdx + offset;
                                        const isSelected = i === safeIndex;
                                        const isActive = i === playingIndex;
                                        const multColor =
                                            sv.multiplier < 0
                                                ? "#ffc078"
                                                : sv.multiplier === 0
                                                  ? "var(--text-secondary)"
                                                  : undefined;
                                        return (
                                            <button
                                                key={`${sv.time}-${i}`}
                                                className={`timing-item sv-item${
                                                    isSelected
                                                        ? " selected"
                                                        : ""
                                                }${isActive ? " active" : ""}`}
                                                style={{
                                                    height: ROW_HEIGHT - 2,
                                                    marginBottom: 2,
                                                    boxSizing: "border-box",
                                                    flexShrink: 0,
                                                }}
                                                title="Click: jump · Ctrl+Click: jump and pause"
                                                onClick={(e) => {
                                                    setSelectedIndex(i);
                                                    if (sv.time < 0) return;
                                                    if (e.ctrlKey || e.metaKey) {
                                                        onSeekAndPause?.(
                                                            sv.time,
                                                        );
                                                    } else {
                                                        onSeek(sv.time);
                                                    }
                                                }}
                                            >
                                                <span className="timing-time">
                                                    {formatShortTime(sv.time)}
                                                </span>
                                                <span
                                                    className="timing-sv"
                                                    style={
                                                        multColor
                                                            ? {
                                                                  color: multColor,
                                                              }
                                                            : undefined
                                                    }
                                                >
                                                    {isKiaiEffect(
                                                        sv.sound?.effects,
                                                    ) && (
                                                        <>
                                                            <KiaiMark />{" "}
                                                        </>
                                                    )}
                                                    {formatSv(sv.multiplier)}x
                                                </span>
                                            </button>
                                        );
                                    })}
                            </div>
                        </div>
                    </div>
                )}
            </section>

            {selected && (
                <section className="panel-section">
                    <div className="section-header-row">
                        <h3 className="section-title">Selected SV</h3>
                        <button
                            className="btn-compact danger-text"
                            title="Delete selected green line"
                            onClick={() => onRemove(safeIndex)}
                        >
                            Delete
                        </button>
                    </div>

                    <div className="inline-row">
                        <span id={`${labelId}-offset`}>Offset</span>
                        <div className="unit-input">
                            <OffsetStepper
                                ariaLabelledBy={`${labelId}-offset`}
                                unit="ms"
                                value={selected.time}
                                fieldValue={Math.round(selected.time)}
                                min={-36000000}
                                max={360000000}
                                coarseStep={5}
                                fineStep={1}
                                onChange={(v) => handleUpdate({ time: v })}
                            />
                            <span className="unit">ms</span>
                            <button
                                className="btn-compact"
                                title="Move offset to current playback time"
                                onClick={() =>
                                    handleUpdate({
                                        time: Math.round(
                                            playbackClock.getSnapshot(),
                                        ),
                                    })
                                }
                            >
                                Here
                            </button>
                        </div>
                    </div>

                    <div className="inline-row">
                        <span id={`${labelId}-multiplier`}>Multiplier</span>
                        <div className="unit-input">
                            <SvField
                                ariaLabelledBy={`${labelId}-multiplier`}
                                value={selected.multiplier}
                                onChange={(multiplier) =>
                                    handleUpdate({ multiplier })
                                }
                            />
                            <span className="unit">x</span>
                        </div>
                    </div>

                    <fieldset
                        className="plain-fieldset"
                        disabled={!lineSoundsEditable}
                        title={
                            lineSoundsEditable ? undefined : LINE_SOUNDS_OSU_ONLY
                        }
                    >
                        <div
                            className="section-header-row"
                            style={{ marginTop: 8 }}
                        >
                            <h4 className="section-title">Line Hitsound</h4>
                            <label
                                className="check-row"
                                style={{ margin: 0 }}
                                title="Toggle osu! Kiai Time on this green line"
                            >
                                <input
                                    type="checkbox"
                                    checked={isKiaiEffect(selected.sound?.effects)}
                                    onChange={(e) =>
                                        handleUpdate({
                                            sound: { kiai: e.target.checked },
                                        })
                                    }
                                />
                                <span>Kiai</span>
                            </label>
                        </div>

                        <div className="inline-row">
                            <span>Sample set</span>
                            <select
                                value={
                                    selected.sound?.sampleSet ??
                                    DEFAULT_LINE_SOUND.sampleSet
                                }
                                onChange={(e) =>
                                    handleUpdate({
                                        sound: {
                                            sampleSet: Number(e.target.value),
                                        },
                                    })
                                }
                            >
                                <option value={1}>Normal</option>
                                <option value={2}>Soft</option>
                                <option value={3}>Drum</option>
                            </select>
                        </div>

                        <div className="inline-row">
                            <span id={`${labelId}-index`}>Custom index</span>
                            <NumberField
                                ariaLabelledBy={`${labelId}-index`}
                                value={
                                    selected.sound?.sampleIndex ??
                                    DEFAULT_LINE_SOUND.sampleIndex
                                }
                                min={0}
                                max={9999}
                                step={1}
                                width={68}
                                onChange={(v) =>
                                    handleUpdate({
                                        sound: { sampleIndex: v },
                                    })
                                }
                            />
                        </div>

                        <div className="inline-row">
                            <span id={`${labelId}-volume`}>Volume</span>
                            <div className="unit-input">
                                <NumberField
                                    ariaLabelledBy={`${labelId}-volume`}
                                    unit="%"
                                    value={
                                        selected.sound?.volume ??
                                        DEFAULT_LINE_SOUND.volume
                                    }
                                    min={0}
                                    max={100}
                                    step={5}
                                    width={68}
                                    onChange={(v) =>
                                        handleUpdate({
                                            sound: { volume: v },
                                        })
                                    }
                                />
                                <span className="unit">%</span>
                            </div>
                        </div>
                        {!lineSoundsEditable && (
                            <div className="panel-hint">{LINE_SOUNDS_OSU_ONLY}</div>
                        )}
                    </fieldset>
                </section>
            )}
        </>
    );
}
