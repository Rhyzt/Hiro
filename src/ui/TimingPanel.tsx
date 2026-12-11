import { useEffect, useRef, useState } from "react";
import { usePlaybackClock, usePlaybackSelector } from "../app/playbackTime";
import { DEFAULT_LINE_SOUND, isKiaiEffect } from "../core/hitsounds";
import { ResnapSection } from "./ResnapSection";
import {
    clampBpm,
    clampMeter,
    computeTapBpm,
    formatBpm,
    MAX_METER,
    MIN_METER,
    sanitizeBpm,
    type TimingPatch,
} from "../core/timingEdit";
import type { BpmDetectionResult } from "../core/bpmDetector";
import { BpmDetectorSection } from "./BpmDetectorSection";
import { NumberField } from "./NumberField";
import { OffsetStepper } from "./OffsetStepper";
import type {
    Chart,
    ChartFormat,
    SmTimingData,
    SVPoint,
    TimingPoint,
} from "../core/model";
import { SmTimingPanel } from "./SmTimingPanel";
import type { SvPatch } from "../core/svEdit";
import { LINE_SOUNDS_OSU_ONLY, SvPanel } from "./SvPanel";

const TAP_RESET_MS = 2000;

interface TimingPanelProps {
    timingPoints: TimingPoint[];
    chartFormat?: ChartFormat;
    svPoints: SVPoint[];
    svPreview: boolean;
    smTiming?: SmTimingData;
    selectedCount?: number;
    pendingSscUpgrade?: boolean;
    hasAudio: boolean;
    audioKey: number;
    hasBpmSelectionRange: boolean;
    chart: Chart;
    selectedIds: ReadonlySet<number>;
    currentDivisor: number;
    onApplyTimingTool: (updater: (c: Chart) => Chart, toast?: string) => void;
    onDetectBpm: (
        scope: "full" | "selection",
    ) => Promise<BpmDetectionResult | null>;
    onSeek: (ms: number) => void;
    // Ctrl+Click on a line: jump there and pause (preview or playtest)
    onSeekAndPause?: (ms: number) => void;
    onAdd: (time: number, bpm?: number) => void;
    onConvertToSsc?: () => void;
    onAddSmRangeFromSelection?: (field: "warps" | "fakes") => void;
    onApplySmTiming?: (updater: (c: Chart) => Chart, mergeKey?: string) => void;
    onUpdate: (index: number, patch: TimingPatch) => void;
    onRemove: (index: number) => void;
    onToggleSvPreview: (enabled: boolean) => void;
    onAddSv: (time: number) => void;
    onUpdateSv: (index: number, patch: SvPatch) => void;
    onRemoveSv: (index: number) => void;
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

function activeIndexAt(points: TimingPoint[], time: number): number {
    let idx = 0;
    for (let i = 0; i < points.length; i++) {
        if (points[i].time <= time + 0.5) idx = i;
        else break;
    }
    return idx;
}

function BpmField({
    value,
    onChange,
}: {
    value: number;
    onChange: (bpm: number) => void;
}) {
    const [text, setText] = useState(() => formatBpm(value));
    const [focused, setFocused] = useState(false);

    useEffect(() => {
        if (!focused) setText(formatBpm(value));
    }, [value, focused]);

    function commitText() {
        const parsed = sanitizeBpm(Number(text.trim()));
        if (parsed !== null) {
            onChange(parsed);
            setText(formatBpm(parsed));
        } else {
            setText(formatBpm(value));
        }
    }

    return (
        <input
            type="text"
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
                    setText(formatBpm(value));
                    e.currentTarget.blur();
                }
            }}
        />
    );
}

export function TimingPanel({
    timingPoints,
    svPoints,
    svPreview,
    chartFormat,
    smTiming,
    selectedCount,
    pendingSscUpgrade,
    hasAudio,
    audioKey,
    hasBpmSelectionRange,
    chart,
    selectedIds,
    currentDivisor,
    onApplyTimingTool,
    onDetectBpm,
    onConvertToSsc,
    onAddSmRangeFromSelection,
    onSeek,
    onSeekAndPause,
    onAdd,
    onUpdate,
    onRemove,
    onApplySmTiming,
    onToggleSvPreview,
    onAddSv,
    onUpdateSv,
    onRemoveSv,
}: TimingPanelProps) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [taps, setTaps] = useState<number[]>([]);
    const pendingFocusTimeRef = useRef<number | null>(null);
    // Other formats do not store line hitsounds (no format given: as before)
    const lineSoundsEditable =
        chartFormat === undefined || chartFormat === "osu";
    const [subTab, setSubTab] = useState<"red" | "green" | "resnap">("red");

    // Keep selection valid if timing points were added, removed, or re-sorted
    useEffect(() => {
        if (pendingFocusTimeRef.current !== null) {
            const target = pendingFocusTimeRef.current;
            pendingFocusTimeRef.current = null;
            const found = timingPoints.findIndex(
                (tp) => Math.abs(tp.time - target) < 0.5,
            );
            if (found !== -1) {
                setSelectedIndex(found);
                return;
            }
        }
        if (selectedIndex >= timingPoints.length) {
            setSelectedIndex(Math.max(0, timingPoints.length - 1));
        }
    }, [timingPoints, selectedIndex]);

    const safeIndex = Math.min(
        selectedIndex,
        Math.max(0, timingPoints.length - 1),
    );
    const selected = timingPoints[safeIndex];
    const playbackClock = usePlaybackClock();
    const playingIndex = usePlaybackSelector((t) =>
        activeIndexAt(timingPoints, t),
    );
    const tappedBpm = computeTapBpm(taps);

    function handleAdd() {
        const t = Math.round(playbackClock.getSnapshot());
        pendingFocusTimeRef.current = t;
        onAdd(t);
    }

    function handleUpdate(patch: TimingPatch) {
        if (!selected) return;
        if (patch.time !== undefined) {
            pendingFocusTimeRef.current = Math.round(patch.time);
        }
        onUpdate(safeIndex, patch);
    }

    function handleTap() {
        const now = performance.now();
        setTaps((prev) => {
            if (prev.length > 0 && now - prev[prev.length - 1] > TAP_RESET_MS) {
                return [now];
            }
            return [...prev.slice(-15), now];
        });
    }

    if (
        (chartFormat === "sm" || chartFormat === "ssc") &&
        smTiming &&
        onApplySmTiming
    ) {
        return (
            <SmTimingPanel
                format={chartFormat}
                smTiming={smTiming}
                svPreview={svPreview}
                selectedCount={selectedCount}
                pendingSscUpgrade={pendingSscUpgrade}
                hasAudio={hasAudio}
                audioKey={audioKey}
                hasBpmSelectionRange={hasBpmSelectionRange}
                chart={chart}
                selectedIds={selectedIds}
                currentDivisor={currentDivisor}
                onApplyTimingTool={onApplyTimingTool}
                onDetectBpm={onDetectBpm}
                onConvertToSsc={onConvertToSsc}
                onAddRangeFromSelection={onAddSmRangeFromSelection}
                onToggleSvPreview={onToggleSvPreview}
                onSeek={onSeek}
                onSeekAndPause={onSeekAndPause}
                onApply={onApplySmTiming}
            />
        );
    }

    return (
        <>
            <div className="sub-tabs three">
                <button
                    className={`sub-tab red${subTab === "red" ? " active" : ""}`}
                    onClick={() => setSubTab("red")}
                >
                    BPM ({timingPoints.length})
                </button>
                <button
                    className={`sub-tab green${subTab === "green" ? " active" : ""}`}
                    onClick={() => setSubTab("green")}
                >
                    Scroll ({svPoints.length})
                </button>
                <button
                    className={`sub-tab accent${subTab === "resnap" ? " active" : ""}`}
                    onClick={() => setSubTab("resnap")}
                >
                    Tools
                </button>
            </div>

            {subTab === "red" ? (
                <>
                    <section className="panel-section">
                        <div className="section-header-row">
                            <h3 className="section-title">
                                Red Lines ({timingPoints.length})
                            </h3>
                            <button
                                className="btn-compact"
                                title="Add a timing point at the current playback time"
                                onClick={handleAdd}
                            >
                                + At cursor
                            </button>
                        </div>

                        <div className="timing-list">
                            {timingPoints.map((tp, i) => {
                                const isSelected = i === safeIndex;
                                const isActive = i === playingIndex;
                                return (
                                    <button
                                        key={`${tp.time}-${i}`}
                                        className={`timing-item${
                                            isSelected ? " selected" : ""
                                        }${isActive ? " active" : ""}`}
                                        title="Click: jump · Ctrl+Click: jump and pause"
                                        onClick={(e) => {
                                            setSelectedIndex(i);
                                            if (tp.time < 0) return;
                                            if (e.ctrlKey || e.metaKey) {
                                                onSeekAndPause?.(tp.time);
                                            } else {
                                                onSeek(tp.time);
                                            }
                                        }}
                                    >
                                        <span className="timing-time">
                                            {formatShortTime(tp.time)}
                                        </span>

                                        <span className="timing-bpm">
                                            {isKiaiEffect(tp.sound?.effects)
                                                ? "★ "
                                                : ""}
                                            {formatBpm(tp.bpm)} BPM
                                        </span>

                                        <span className="timing-meter">
                                            {tp.meter}/4
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </section>

                    {selected && (
                        <section className="panel-section">
                            <div className="section-header-row">
                                <h3 className="section-title">
                                    Selected Timing Point
                                </h3>
                                <button
                                    className="btn-compact danger-text"
                                    disabled={timingPoints.length <= 1}
                                    title="Delete selected timing point"
                                    onClick={() => onRemove(safeIndex)}
                                >
                                    Delete
                                </button>
                            </div>

                            <div className="inline-row">
                                <span>Offset</span>
                                <div className="unit-input">
                                    <OffsetStepper
                                        value={selected.time}
                                        fieldValue={Math.round(selected.time)}
                                        min={-36000000}
                                        max={360000000}
                                        coarseStep={5}
                                        fineStep={1}
                                        onChange={(v) =>
                                            handleUpdate({ time: v })
                                        }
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
                                <span>BPM</span>
                                <div className="unit-input">
                                    <BpmField
                                        value={selected.bpm}
                                        onChange={(bpm) =>
                                            handleUpdate({ bpm })
                                        }
                                    />
                                    <button
                                        className="btn-compact"
                                        title="Halve BPM"
                                        onClick={() =>
                                            handleUpdate({
                                                bpm: clampBpm(selected.bpm / 2),
                                            })
                                        }
                                    >
                                        ÷2
                                    </button>
                                    <button
                                        className="btn-compact"
                                        title="Double BPM"
                                        onClick={() =>
                                            handleUpdate({
                                                bpm: clampBpm(selected.bpm * 2),
                                            })
                                        }
                                    >
                                        ×2
                                    </button>
                                </div>
                            </div>

                            <div className="inline-row">
                                <span>Meter</span>
                                <div className="unit-input">
                                    <NumberField
                                        value={selected.meter}
                                        min={MIN_METER}
                                        max={MAX_METER}
                                        step={1}
                                        width={58}
                                        onChange={(v) =>
                                            handleUpdate({
                                                meter: clampMeter(v),
                                            })
                                        }
                                    />
                                    <span className="unit">/ 4</span>
                                </div>
                            </div>

                            <fieldset
                                className="plain-fieldset"
                                disabled={!lineSoundsEditable}
                                title={
                                    lineSoundsEditable
                                        ? undefined
                                        : LINE_SOUNDS_OSU_ONLY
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
                                        title="Toggle osu! Kiai Time on this red line"
                                    >
                                        <input
                                            type="checkbox"
                                            checked={isKiaiEffect(
                                                selected.sound?.effects,
                                            )}
                                            onChange={(e) =>
                                                handleUpdate({
                                                    sound: {
                                                        kiai: e.target.checked,
                                                    },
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
                                                    sampleSet: Number(
                                                        e.target.value,
                                                    ),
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
                                    <span>Custom index</span>
                                    <NumberField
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
                                    <span>Volume</span>
                                    <div className="unit-input">
                                        <NumberField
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
                                    <div className="panel-hint">
                                        {LINE_SOUNDS_OSU_ONLY}
                                    </div>
                                )}
                            </fieldset>
                        </section>
                    )}

                    <BpmDetectorSection
                        hasAudio={hasAudio}
                        audioKey={audioKey}
                        hasSelectionRange={hasBpmSelectionRange}
                        formatMode="redline"
                        canApplyToSelected={Boolean(selected)}
                        onAnalyze={onDetectBpm}
                        onSeek={onSeek}
                        onApplyBpmOnly={(bpm) => handleUpdate({ bpm })}
                        onApplyBpmAndOffset={(bpm, offsetMs) =>
                            handleUpdate({
                                bpm,
                                time: Math.round(offsetMs),
                            })
                        }
                        onAddBpmAtOffset={(bpm, offsetMs) => {
                            const t = Math.round(offsetMs);
                            const existingIdx = timingPoints.findIndex(
                                (tp) => Math.abs(tp.time - t) < 0.5,
                            );
                            pendingFocusTimeRef.current = t;
                            if (existingIdx !== -1) {
                                onUpdate(existingIdx, { bpm });
                            } else {
                                onAdd(t, bpm);
                            }
                        }}
                    />

                    <section className="panel-section">
                        <h3 className="section-title">Tap BPM</h3>
                        <button className="tap-btn" onClick={handleTap}>
                            {tappedBpm !== null
                                ? `${Math.round(tappedBpm * 10) / 10} BPM (${taps.length} taps)`
                                : "Tap along with the beat"}
                        </button>
                        <div className="nudge-row">
                            <button
                                className="btn-compact"
                                disabled={tappedBpm === null || !selected}
                                onClick={() => {
                                    if (tappedBpm !== null) {
                                        handleUpdate({
                                            bpm: Math.round(tappedBpm),
                                        });
                                    }
                                }}
                            >
                                Apply rounded
                            </button>
                            <button
                                className="btn-compact"
                                disabled={tappedBpm === null || !selected}
                                onClick={() => {
                                    if (tappedBpm !== null) {
                                        handleUpdate({
                                            bpm:
                                                Math.round(tappedBpm * 10) / 10,
                                        });
                                    }
                                }}
                            >
                                Apply exact
                            </button>
                            <button
                                className="btn-compact"
                                disabled={taps.length === 0}
                                onClick={() => setTaps([])}
                            >
                                Reset
                            </button>
                        </div>
                    </section>
                </>
            ) : subTab === "green" ? (
                <SvPanel
                    svPoints={svPoints}
                    svPreview={svPreview}
                    lineSoundsEditable={lineSoundsEditable}
                    onToggleSvPreview={onToggleSvPreview}
                    onSeek={onSeek}
                    onSeekAndPause={onSeekAndPause}
                    onAdd={onAddSv}
                    onUpdate={onUpdateSv}
                    onRemove={onRemoveSv}
                />
            ) : (
                <ResnapSection
                    chart={chart}
                    currentDivisor={currentDivisor}
                    selectedIds={selectedIds}
                    audioKey={audioKey}
                    selectedRedLineTime={selected?.time}
                    selectedRedLineBpm={selected?.bpm}
                    onApply={onApplyTimingTool}
                />
            )}
        </>
    );
}
