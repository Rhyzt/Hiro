import { useEffect, useId, useMemo, useRef, useState } from "react";
import { usePlaybackClock, usePlaybackSelector } from "../app/playbackTime";
import type { Chart } from "../core/model";
import {
    remapChartBpm,
    RESNAP_PRESETS,
    resnapChartNotes,
    shiftChartOffset,
    type ResnapPresetId,
    type ResnapScope,
    type TimingTransformResult,
} from "../core/resnap";
import { timingPointAt } from "../core/timing";
import { clampBpm, formatBpm, sanitizeBpm } from "../core/timingEdit";
import { NumberField } from "./NumberField";

type ToolSubMode = "resnap" | "remap" | "shift";

interface ResnapSectionProps {
    chart: Chart;
    currentDivisor: number;
    selectedIds: ReadonlySet<number>;
    audioKey: number;
    selectedRedLineTime?: number;
    selectedRedLineBpm?: number;
    // False while its tab is hidden: the options stay, the preview is not
    // recomputed on every edit
    active?: boolean;
    onApply: (updater: (c: Chart) => Chart, toast?: string) => void;
}

function BpmInlineField({
    ariaLabelledBy,
    value,
    onChange,
}: {
    ariaLabelledBy: string;
    value: number;
    onChange: (bpm: number) => void;
}) {
    const [text, setText] = useState(() => formatBpm(value));
    const [focused, setFocused] = useState(false);

    useEffect(() => {
        if (!focused) setText(formatBpm(value));
    }, [value, focused]);

    function commit() {
        const parsed = sanitizeBpm(Number(text.trim()));
        if (parsed !== null && parsed > 0) {
            onChange(parsed);
            setText(formatBpm(parsed));
        } else {
            setText(formatBpm(value));
        }
    }

    return (
        <input
            type="text"
            aria-labelledby={ariaLabelledBy}
            inputMode="decimal"
            className="num-field"
            style={{ width: 78 }}
            value={text}
            onFocus={(e) => {
                setFocused(true);
                e.currentTarget.select();
            }}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
                setFocused(false);
                commit();
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                else if (e.key === "Escape") {
                    setText(formatBpm(value));
                    e.currentTarget.blur();
                }
            }}
        />
    );
}

export function ResnapSection({
    chart,
    currentDivisor,
    selectedIds,
    audioKey,
    selectedRedLineTime,
    selectedRedLineBpm,
    active = true,
    onApply,
}: ResnapSectionProps) {
    const labelId = useId();
    const lastPreviewRef = useRef<TimingTransformResult | null>(null);
    const playbackClock = usePlaybackClock();
    // The timing point object keeps its identity, so this only re-renders
    // when playback crosses into another timing point
    const activeTp = usePlaybackSelector((t) =>
        timingPointAt(chart.timingPoints, t),
    );
    const defaultAnchor = Math.round(
        selectedRedLineTime ?? activeTp?.time ?? 0,
    );
    const defaultBpm = Math.abs(selectedRedLineBpm ?? activeTp?.bpm ?? 120);

    const [mode, setMode] = useState<ToolSubMode>("resnap");
    const [scope, setScope] = useState<ResnapScope>("full");
    const [anchorMs, setAnchorMs] = useState<number>(defaultAnchor);

    // Mode: Re-snap
    const [presetId, setPresetId] = useState<ResnapPresetId>("active");
    const [maxToleranceMs, setMaxToleranceMs] = useState<number>(15);
    const [snapHoldTails, setSnapHoldTails] = useState<boolean>(true);

    // Mode: BPM Remap
    const [sourceBpm, setSourceBpm] = useState<number>(defaultBpm);
    const [targetBpm, setTargetBpm] = useState<number>(defaultBpm);
    const [remapOffsetMs, setRemapOffsetMs] = useState<number>(0);
    const [quantizeDiv, setQuantizeDiv] = useState<string>("none");
    const [remapUpdateTiming, setRemapUpdateTiming] = useState<boolean>(true);

    // Mode: Fixed Offset Shift
    const [shiftDeltaMs, setShiftDeltaMs] = useState<number>(0);
    const [shiftUpdateTiming, setShiftUpdateTiming] = useState<boolean>(true);

    // Reset anchor/BPM defaults when a new map is loaded
    useEffect(() => {
        const tp0 = chart.timingPoints[0];
        const bpm0 = tp0 && tp0.bpm > 0 ? tp0.bpm : 120;
        const t0 = tp0 ? Math.round(tp0.time) : 0;
        setAnchorMs(t0);
        setSourceBpm(bpm0);
        setTargetBpm(bpm0);
        setRemapOffsetMs(0);
        setShiftDeltaMs(0);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [audioKey]);

    const effectiveScope: ResnapScope =
        scope === "selection" && selectedIds.size === 0 ? "full" : scope;

    // StepMania has a single #OFFSET: a delta cannot start at the anchor
    const remapOffsetDisabled =
        chart.smTiming !== undefined &&
        effectiveScope === "fromAnchor" &&
        remapUpdateTiming;
    const effectiveRemapOffsetMs = remapOffsetDisabled ? 0 : remapOffsetMs;

    const resolvedDivisors = useMemo(() => {
        if (presetId === "active") return [currentDivisor];
        return (
            RESNAP_PRESETS.find((p) => p.id === presetId)?.divisors ?? [
                currentDivisor,
            ]
        );
    }, [presetId, currentDivisor]);

    const resolvedQuantizeDiv = useMemo(() => {
        if (quantizeDiv === "none") return null;
        if (quantizeDiv === "active") return currentDivisor;
        const n = Number(quantizeDiv);
        return Number.isFinite(n) && n > 0 ? n : null;
    }, [quantizeDiv, currentDivisor]);

    const preview = useMemo((): TimingTransformResult => {
        if (!active && lastPreviewRef.current) return lastPreviewRef.current;
        if (mode === "resnap") {
            return resnapChartNotes(chart, {
                scope: effectiveScope,
                selectedIds,
                anchorMs,
                divisors: resolvedDivisors,
                maxToleranceMs,
                snapHoldTails,
            });
        }
        if (mode === "remap") {
            return remapChartBpm(chart, {
                scope: effectiveScope,
                selectedIds,
                anchorMs,
                sourceBpm,
                targetBpm,
                offsetDeltaMs: effectiveRemapOffsetMs,
                quantizeSourceDivisor: resolvedQuantizeDiv,
                updateTiming: remapUpdateTiming,
            });
        }
        return shiftChartOffset(chart, {
            scope: effectiveScope,
            selectedIds,
            anchorMs,
            deltaMs: shiftDeltaMs,
            updateTiming: shiftUpdateTiming,
        });
    }, [
        active,
        mode,
        chart,
        effectiveScope,
        selectedIds,
        anchorMs,
        resolvedDivisors,
        maxToleranceMs,
        snapHoldTails,
        sourceBpm,
        targetBpm,
        effectiveRemapOffsetMs,
        resolvedQuantizeDiv,
        remapUpdateTiming,
        shiftDeltaMs,
        shiftUpdateTiming,
    ]);
    lastPreviewRef.current = preview;

    function handleApply() {
        if (!preview.changed) return;

        if (mode === "resnap") {
            const opts = {
                scope: effectiveScope,
                selectedIds: new Set(selectedIds),
                anchorMs,
                divisors: [...resolvedDivisors],
                maxToleranceMs,
                snapHoldTails,
            };
            onApply(
                (c) => resnapChartNotes(c, opts).chart,
                `Re-snapped ${preview.movedNotes} ${preview.movedNotes === 1 ? "note" : "notes"}`,
            );
            return;
        }

        if (mode === "remap") {
            const opts = {
                scope: effectiveScope,
                selectedIds: new Set(selectedIds),
                anchorMs,
                sourceBpm,
                targetBpm,
                offsetDeltaMs: effectiveRemapOffsetMs,
                quantizeSourceDivisor: resolvedQuantizeDiv,
                updateTiming: remapUpdateTiming,
            };
            onApply(
                (c) => remapChartBpm(c, opts).chart,
                `Remapped ${formatBpm(sourceBpm)} → ${formatBpm(targetBpm)} BPM (${preview.movedNotes} notes)`,
            );
            if (remapUpdateTiming) {
                setSourceBpm(targetBpm);
                setAnchorMs((prev) =>
                    Math.round(prev + effectiveRemapOffsetMs),
                );
                setRemapOffsetMs(0);
            }
            return;
        }

        const opts = {
            scope: effectiveScope,
            selectedIds: new Set(selectedIds),
            anchorMs,
            deltaMs: shiftDeltaMs,
            updateTiming: shiftUpdateTiming,
        };
        const sign = shiftDeltaMs > 0 ? "+" : "";
        onApply(
            (c) => shiftChartOffset(c, opts).chart,
            `Shifted by ${sign}${shiftDeltaMs} ms (${preview.movedNotes} notes)`,
        );
        if (shiftUpdateTiming) {
            setAnchorMs((prev) => Math.round(prev + shiftDeltaMs));
        }
        setShiftDeltaMs(0);
    }

    const summaryParts: string[] = [];
    if (preview.movedNotes > 0) {
        summaryParts.push(
            `${preview.movedNotes} ${preview.movedNotes === 1 ? "note" : "notes"}`,
        );
    }
    if (preview.movedTimingPoints > 0) {
        summaryParts.push(
            `${preview.movedTimingPoints} ${preview.movedTimingPoints === 1 ? "BPM" : "BPMs"}`,
        );
    }
    if (preview.movedSvPoints > 0) {
        summaryParts.push(
            `${preview.movedSvPoints} ${preview.movedSvPoints === 1 ? "SV" : "SVs"}`,
        );
    }

    const skippedParts: string[] = [];
    if (preview.skippedLocked > 0) {
        skippedParts.push(`${preview.skippedLocked} locked`);
    }
    if (preview.skippedCollision > 0) {
        skippedParts.push(`${preview.skippedCollision} collision`);
    }
    if (preview.skippedTolerance > 0) {
        skippedParts.push(`${preview.skippedTolerance} outside tol.`);
    }
    if (preview.skippedOutOfBounds > 0) {
        skippedParts.push(`${preview.skippedOutOfBounds} < 0 ms`);
    }

    const isSmFormat = Boolean(chart.smTiming);

    return (
        <>
            <section className="panel-section">
                <h3 className="section-title">Mode</h3>
                <div className="sub-tabs three">
                    <button
                        type="button"
                        className={`sub-tab accent${mode === "resnap" ? " active" : ""}`}
                        onClick={() => setMode("resnap")}
                    >
                        Re-snap
                    </button>
                    <button
                        type="button"
                        className={`sub-tab accent${mode === "remap" ? " active" : ""}`}
                        onClick={() => setMode("remap")}
                    >
                        BPM Remap
                    </button>
                    <button
                        type="button"
                        className={`sub-tab accent${mode === "shift" ? " active" : ""}`}
                        onClick={() => setMode("shift")}
                    >
                        Shift ms
                    </button>
                </div>

                <div className="inline-row">
                    <span>Scope</span>
                    <select
                        value={effectiveScope}
                        onChange={(e) =>
                            setScope(e.target.value as ResnapScope)
                        }
                    >
                        <option value="full">Full map</option>
                        <option
                            value="selection"
                            disabled={selectedIds.size === 0}
                        >
                            Selection ({selectedIds.size})
                        </option>
                        <option value="fromAnchor">From anchor</option>
                    </select>
                </div>

                {(effectiveScope === "fromAnchor" || mode === "remap") && (
                    <>
                        <div className="inline-row">
                            <span id={`${labelId}-anchor`}>Anchor</span>
                            <div className="unit-input">
                                <NumberField
                                    ariaLabelledBy={`${labelId}-anchor`}
                                    unit="ms"
                                    value={anchorMs}
                                    min={-36000000}
                                    max={360000000}
                                    step={1}
                                    width={76}
                                    onChange={(v) => setAnchorMs(Math.round(v))}
                                />
                                <span className="unit">ms</span>
                            </div>
                        </div>
                        <div className="nudge-row">
                            <button
                                type="button"
                                className="btn-compact"
                                title="Set anchor to selected red line"
                                onClick={() => {
                                    const t =
                                        selectedRedLineTime ??
                                        activeTp?.time ??
                                        0;
                                    setAnchorMs(Math.round(t));
                                    if (mode === "remap") {
                                        const bpm = Math.abs(
                                            selectedRedLineBpm ??
                                                activeTp?.bpm ??
                                                120,
                                        );
                                        if (bpm > 0) setSourceBpm(bpm);
                                    }
                                }}
                            >
                                Red line
                            </button>
                            <button
                                type="button"
                                className="btn-compact"
                                title="Set anchor to current playback cursor"
                                onClick={() =>
                                    setAnchorMs(
                                        Math.round(playbackClock.getSnapshot()),
                                    )
                                }
                            >
                                Cursor
                            </button>
                            <button
                                type="button"
                                className="btn-compact"
                                title="Set anchor to first timing point"
                                onClick={() => {
                                    const first = chart.timingPoints[0];
                                    if (first) {
                                        setAnchorMs(Math.round(first.time));
                                        if (mode === "remap" && first.bpm > 0) {
                                            setSourceBpm(first.bpm);
                                        }
                                    }
                                }}
                            >
                                First BPM
                            </button>
                        </div>
                    </>
                )}
            </section>

            {mode === "resnap" && (
                <section className="panel-section">
                    <h3 className="section-title">Snap to Grid</h3>
                    <div className="inline-row">
                        <span>Grid</span>
                        <select
                            value={presetId}
                            onChange={(e) =>
                                setPresetId(e.target.value as ResnapPresetId)
                            }
                        >
                            {RESNAP_PRESETS.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.id === "active"
                                        ? `Active (1/${currentDivisor})`
                                        : p.label}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div
                        className="inline-row"
                        title="Only re-snap notes within this distance from a grid line (0 = unlimited)"
                    >
                        <span id={`${labelId}-tolerance`}>Max tolerance</span>
                        <div className="unit-input">
                            <NumberField
                                ariaLabelledBy={`${labelId}-tolerance`}
                                unit="ms"
                                value={maxToleranceMs}
                                min={0}
                                max={500}
                                step={1}
                                width={64}
                                onChange={(v) =>
                                    setMaxToleranceMs(
                                        Math.max(0, Math.round(v)),
                                    )
                                }
                            />
                            <span className="unit">ms</span>
                        </div>
                    </div>

                    <div className="nudge-row">
                        {[5, 15, 50, 0].map((tol) => (
                            <button
                                key={tol}
                                type="button"
                                className={`btn-compact${
                                    maxToleranceMs === tol ? " active-seg" : ""
                                }`}
                                onClick={() => setMaxToleranceMs(tol)}
                            >
                                {tol === 0 ? "∞" : `${tol}ms`}
                            </button>
                        ))}
                    </div>

                    <label className="check-row">
                        <input
                            type="checkbox"
                            checked={snapHoldTails}
                            onChange={(e) => setSnapHoldTails(e.target.checked)}
                        />
                        <span>Also re-snap LN / roll tails</span>
                    </label>
                </section>
            )}

            {mode === "remap" && (
                <section className="panel-section">
                    <h3 className="section-title">BPM Remap (by Beats)</h3>
                    <p className="panel-hint">
                        Re-projects each note&apos;s beat position from Source
                        BPM onto Target BPM around the anchor.
                    </p>

                    <div className="inline-row">
                        <span id={`${labelId}-source-bpm`}>Source BPM</span>
                        <div className="unit-input">
                            <BpmInlineField
                                ariaLabelledBy={`${labelId}-source-bpm`}
                                value={sourceBpm}
                                onChange={setSourceBpm}
                            />
                            <button
                                type="button"
                                className="btn-compact"
                                title="Use BPM active at anchor"
                                onClick={() => {
                                    const tp = timingPointAt(
                                        chart.timingPoints,
                                        anchorMs,
                                    );
                                    if (tp && tp.bpm > 0) {
                                        setSourceBpm(Math.abs(tp.bpm));
                                    }
                                }}
                            >
                                Active
                            </button>
                        </div>
                    </div>

                    <div className="inline-row">
                        <span id={`${labelId}-target-bpm`}>Target BPM</span>
                        <div className="unit-input">
                            <BpmInlineField
                                ariaLabelledBy={`${labelId}-target-bpm`}
                                value={targetBpm}
                                onChange={setTargetBpm}
                            />
                            <button
                                type="button"
                                className="btn-compact"
                                title="Halve target BPM"
                                onClick={() =>
                                    setTargetBpm(clampBpm(targetBpm / 2))
                                }
                            >
                                ÷2
                            </button>
                            <button
                                type="button"
                                className="btn-compact"
                                title="Double target BPM"
                                onClick={() =>
                                    setTargetBpm(clampBpm(targetBpm * 2))
                                }
                            >
                                ×2
                            </button>
                        </div>
                    </div>

                    <div
                        className={`inline-row${remapOffsetDisabled ? " is-disabled" : ""}`}
                        title={
                            remapOffsetDisabled
                                ? "In StepMania charts the offset delta only applies to the full map."
                                : undefined
                        }
                    >
                        <span id={`${labelId}-offset-delta`}>Offset delta</span>
                        <div className="unit-input">
                            <NumberField
                                ariaLabelledBy={`${labelId}-offset-delta`}
                                unit="ms"
                                value={effectiveRemapOffsetMs}
                                min={-60000}
                                max={60000}
                                step={1}
                                width={68}
                                disabled={remapOffsetDisabled}
                                onChange={(v) =>
                                    setRemapOffsetMs(Math.round(v))
                                }
                            />
                            <span className="unit">ms</span>
                        </div>
                    </div>

                    <div
                        className="inline-row"
                        title="Optionally snap each note to a clean beat division in Source BPM before projecting to Target BPM"
                    >
                        <span>Pre-quantize</span>
                        <select
                            value={quantizeDiv}
                            onChange={(e) => setQuantizeDiv(e.target.value)}
                        >
                            <option value="none">None (exact ratio)</option>
                            <option value="active">
                                Active (1/{currentDivisor})
                            </option>
                            <option value="4">1/4</option>
                            <option value="8">1/8</option>
                            <option value="12">1/12</option>
                            <option value="16">1/16</option>
                            <option value="24">1/24</option>
                        </select>
                    </div>

                    {effectiveScope !== "selection" && (
                        <label className="check-row">
                            <input
                                type="checkbox"
                                checked={remapUpdateTiming}
                                onChange={(e) =>
                                    setRemapUpdateTiming(e.target.checked)
                                }
                            />
                            <span>
                                {isSmFormat
                                    ? "Update #BPMS & #OFFSET"
                                    : "Update timing points & SVs"}
                            </span>
                        </label>
                    )}
                </section>
            )}

            {mode === "shift" && (
                <section className="panel-section">
                    <h3 className="section-title">Fixed Offset Shift</h3>
                    <p className="panel-hint">
                        Shifts timestamps by a fixed amount in ms (safe across
                        multiple BPM changes).
                    </p>

                    <div className="inline-row">
                        <span id={`${labelId}-shift`}>Shift</span>
                        <div className="unit-input">
                            <NumberField
                                ariaLabelledBy={`${labelId}-shift`}
                                unit="ms"
                                value={shiftDeltaMs}
                                min={-600000}
                                max={600000}
                                step={1}
                                width={76}
                                onChange={(v) => setShiftDeltaMs(Math.round(v))}
                            />
                            <span className="unit">ms</span>
                        </div>
                    </div>

                    <div className="nudge-row">
                        {[-10, -5, -1, 1, 5, 10].map((d) => (
                            <button
                                key={d}
                                type="button"
                                className="btn-compact"
                                onClick={() => setShiftDeltaMs((v) => v + d)}
                            >
                                {d > 0 ? `+${d}` : d}
                            </button>
                        ))}
                    </div>

                    {effectiveScope !== "selection" &&
                        (!isSmFormat || effectiveScope === "full") && (
                            <label className="check-row">
                                <input
                                    type="checkbox"
                                    checked={shiftUpdateTiming}
                                    onChange={(e) =>
                                        setShiftUpdateTiming(e.target.checked)
                                    }
                                />
                                <span>
                                    {isSmFormat
                                        ? "Also shift #OFFSET"
                                        : "Also shift timing points & SVs"}
                                </span>
                            </label>
                        )}
                </section>
            )}

            <section className="panel-section">
                <div className="panel-hint">
                    {preview.changed ? (
                        <>
                            Will update{" "}
                            <strong>{summaryParts.join(", ")}</strong>
                            {skippedParts.length > 0 && (
                                <> ({skippedParts.join(", ")})</>
                            )}
                            .
                        </>
                    ) : skippedParts.length > 0 ? (
                        <>No changes ({skippedParts.join(", ")}).</>
                    ) : (
                        <>No notes or timing points will change.</>
                    )}
                </div>

                <button
                    type="button"
                    className="full-btn btn-primary"
                    disabled={!preview.changed}
                    onClick={handleApply}
                >
                    {mode === "resnap"
                        ? "Apply Re-snap"
                        : mode === "remap"
                          ? "Apply BPM Remap"
                          : "Apply Offset Shift"}
                </button>
            </section>
        </>
    );
}
