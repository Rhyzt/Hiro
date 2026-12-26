import { useId, useMemo, useState } from "react";
import { usePlaybackTime } from "../app/playbackTime";
import type { Chart, SmTimingData } from "../core/model";
import { getCachedSmBeatClock, hasImplicitSmWarps } from "../core/smTiming";
import * as smEdit from "../core/smTimingEdit";
import { computeTapBpm } from "../core/timingEdit";
import type { BpmDetectionResult } from "../core/bpmDetector";
import { ResnapSection } from "./ResnapSection";
import { BpmDetectorSection } from "./BpmDetectorSection";
import { NumberField } from "./NumberField";
import { OffsetStepper } from "./OffsetStepper";
import { CloseIcon } from "./commonIcons";

type GimmickKind =
    | "stops"
    | "delays"
    | "warps"
    | "scrolls"
    | "speeds"
    | "fakes"
    | "tickcounts"
    | "combos";

interface SmTimingPanelProps {
    format: "sm" | "ssc";
    smTiming: SmTimingData;
    svPreview: boolean;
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
    // Absent: this mapper may not convert (a collab guest)
    onConvertToSsc?: () => void;
    onAddRangeFromSelection?: (field: "warps" | "fakes") => void;
    onToggleSvPreview: (enabled: boolean) => void;
    onSeek: (ms: number) => void;
    // Ctrl+Click on an entry: jump there and pause (preview or playtest)
    onSeekAndPause?: (ms: number) => void;
    onApply: (updater: (c: Chart) => Chart, mergeKey?: string) => void;
}

const TAP_RESET_MS = 2000;
const PAUSE_BEAT_PRESETS: readonly { label: string; beats: number }[] = [
    { label: "1/4b", beats: 0.25 },
    { label: "1/2b", beats: 0.5 },
    { label: "1b", beats: 1 },
    { label: "2b", beats: 2 },
];
const SPEED_RATIO_PRESETS = [0.5, 1, 1.5, 2];

function bpmAtBeat(
    bpms: readonly { beat: number; value: number }[],
    beat: number,
): number {
    let active = bpms[0]?.value ?? 120;
    for (const b of bpms) {
        if (b.beat <= beat + 1e-6) active = b.value;
        else break;
    }
    return active > 0 ? active : 120;
}

function formatBeat(beat: number): string {
    return `b${beat.toFixed(3).replace(/\.?0+$/, "")}`;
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

const ALL_GIMMICKS: readonly {
    id: GimmickKind;
    label: string;
    sscOnly?: boolean;
}[] = [
    { id: "stops", label: "Stops" },
    { id: "delays", label: "Delays", sscOnly: true },
    { id: "warps", label: "Warps", sscOnly: true },
    { id: "scrolls", label: "Scrolls", sscOnly: true },
    { id: "speeds", label: "Speeds", sscOnly: true },
    { id: "fakes", label: "Fakes", sscOnly: true },
    { id: "tickcounts", label: "Ticks", sscOnly: true },
    { id: "combos", label: "Combos", sscOnly: true },
];

export function SmTimingPanel({
    format,
    smTiming,
    svPreview,
    selectedCount = 0,
    pendingSscUpgrade = false,
    hasAudio,
    audioKey,
    hasBpmSelectionRange,
    chart,
    selectedIds,
    currentDivisor,
    onApplyTimingTool,
    onDetectBpm,
    onConvertToSsc,
    onAddRangeFromSelection,
    onToggleSvPreview,
    onSeek,
    onSeekAndPause,
    onApply,
}: SmTimingPanelProps) {
    const labelId = useId();
    // Shows the current beat, so it follows every published time
    const currentTime = usePlaybackTime();
    const [subTab, setSubTab] = useState<"timing" | "gimmicks" | "resnap">(
        "timing",
    );
    const [selectedBpmIdx, setSelectedBpmIdx] = useState(0);
    const [gimmickKind, setGimmickKind] = useState<GimmickKind>("stops");
    const [selectedGimmickIdx, setSelectedGimmickIdx] = useState(0);
    const [taps, setTaps] = useState<number[]>([]);

    // Keeping the times rebuilds the timing around its warps, and a .sm with
    // negative BPMs or stops can only hold those once it is a .ssc
    const lockNeedsSsc = useMemo(
        () => format === "sm" && hasImplicitSmWarps(smTiming),
        [format, smTiming],
    );
    const [lockBpmTimeOn, setLockBpmTime] = useState(false);
    const lockBpmTime = lockBpmTimeOn && !lockNeedsSsc;
    const bpmOpts = lockBpmTime ? { lockTimeMs: true } : undefined;
    const clock = useMemo(() => getCachedSmBeatClock(smTiming), [smTiming]);
    const currentBeat = Math.max(0, clock.msToBeat(currentTime));

    const visibleGimmicks = useMemo(
        () =>
            ALL_GIMMICKS.filter(
                (g) =>
                    format === "ssc" || !g.sscOnly || smTiming[g.id].length > 0,
            ),
        [format, smTiming],
    );

    const activeKind: GimmickKind = visibleGimmicks.some(
        (g) => g.id === gimmickKind,
    )
        ? gimmickKind
        : "stops";

    const gimmickTotal =
        smTiming.stops.length +
        smTiming.delays.length +
        smTiming.warps.length +
        smTiming.scrolls.length +
        smTiming.speeds.length +
        smTiming.fakes.length +
        smTiming.tickcounts.length +
        smTiming.combos.length;

    const safeBpmIdx = Math.min(
        selectedBpmIdx,
        Math.max(0, smTiming.bpms.length - 1),
    );
    const selectedBpm = smTiming.bpms[safeBpmIdx];
    const tappedBpm = computeTapBpm(taps);

    const currentListLen = smTiming[activeKind].length;
    const safeGimmickIdx =
        currentListLen > 0
            ? Math.min(selectedGimmickIdx, currentListLen - 1)
            : -1;

    function handleTap() {
        const now = performance.now();
        setTaps((prev) => {
            if (prev.length > 0 && now - prev[prev.length - 1] > TAP_RESET_MS) {
                return [now];
            }
            return [...prev.slice(-15), now];
        });
    }

    // Click on an entry jumps there; Ctrl+Click also pauses
    function seekFromRow(ms: number, e: React.MouseEvent) {
        if (ms < 0) return;
        if (e.ctrlKey || e.metaKey) onSeekAndPause?.(ms);
        else onSeek(ms);
    }

    function cursorBeatFor(c: Chart, field: GimmickKind): number {
        return field === "stops" || field === "delays"
            ? smEdit.cursorBeatForPause(c, currentTime)
            : smEdit.cursorBeatForChart(c, currentTime);
    }

    function addGimmickAtCursor() {
        const add = (c: Chart): Chart => {
            const beat = cursorBeatFor(c, activeKind);
            if (activeKind === "speeds")
                return smEdit.addSmSpeed(c, beat, 1, 0, "beats");
            if (activeKind === "combos")
                return smEdit.addSmCombo(c, beat, 1, 1);
            return smEdit.addSmBeatValue(
                c,
                activeKind as smEdit.SmBeatValueField,
                beat,
            );
        };
        // Select the new entry: it may not be the only one added (a 1x entry
        // on beat 0 can come with it)
        const beat = cursorBeatFor(chart, activeKind);
        const added = add(chart).smTiming?.[activeKind] ?? [];
        const index = added.findIndex((x) => Math.abs(x.beat - beat) < 1e-4);
        if (index >= 0) setSelectedGimmickIdx(index);
        onApply(add);
    }

    function renderBeatValueGimmick(
        field: Exclude<smEdit.SmBeatValueField, "bpms">,
        valueLabel: string,
        unit: string,
        minVal: number,
        maxVal: number,
        stepVal: number,
    ) {
        const items = smTiming[field];
        const sel = safeGimmickIdx >= 0 ? items[safeGimmickIdx] : undefined;

        return (
            <>
                <div className="section-header-row">
                    <h3 className="section-title">
                        #{field.toUpperCase()} ({items.length})
                    </h3>
                    <div style={{ display: "flex", gap: 4 }}>
                        {(field === "warps" || field === "fakes") &&
                            onAddRangeFromSelection && (
                                <button
                                    className="btn-compact"
                                    disabled={selectedCount === 0}
                                    title={`Add #${field.toUpperCase()} spanning the selected notes`}
                                    onClick={() =>
                                        onAddRangeFromSelection(field)
                                    }
                                >
                                    + From sel
                                </button>
                            )}
                        <button
                            className="btn-compact"
                            onClick={addGimmickAtCursor}
                        >
                            + At cursor
                        </button>
                    </div>
                </div>

                {items.length === 0 ? (
                    <div className="panel-hint">
                        No #{field.toUpperCase()} entries yet.
                    </div>
                ) : (
                    <div className="timing-list">
                        {items.map((item, i) => {
                            const ms = clock.beatToMs(item.beat);
                            return (
                                <button
                                    key={`${item.beat}-${i}`}
                                    className={`timing-item${i === safeGimmickIdx ? " selected" : ""}`}
                                    title="Click: jump · Ctrl+Click: jump and pause"
                                    onClick={(e) => {
                                        setSelectedGimmickIdx(i);
                                        seekFromRow(ms, e);
                                    }}
                                >
                                    <span className="timing-time">
                                        {formatBeat(item.beat)}
                                    </span>
                                    <span className="timing-bpm">
                                        {item.value}
                                        {unit}
                                    </span>
                                    <span className="timing-meter">
                                        {formatShortTime(ms)}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}

                {sel && safeGimmickIdx >= 0 && (
                    <section className="panel-section">
                        <div className="section-header-row">
                            <h3 className="section-title">Selected</h3>
                            <button
                                className="btn-compact danger-text"
                                onClick={() =>
                                    onApply((c) =>
                                        smEdit.removeSmBeatValue(
                                            c,
                                            field,
                                            safeGimmickIdx,
                                        ),
                                    )
                                }
                            >
                                Delete
                            </button>
                        </div>

                        <div className="inline-row">
                            <span id={`${labelId}-gimmick-beat`}>Beat</span>
                            <div className="unit-input">
                                <NumberField
                                    ariaLabelledBy={`${labelId}-gimmick-beat`}
                                    value={sel.beat}
                                    min={0}
                                    max={100000}
                                    step={0.25}
                                    width={76}
                                    onChange={(v) =>
                                        onApply(
                                            (c) =>
                                                smEdit.updateSmBeatValue(
                                                    c,
                                                    field,
                                                    safeGimmickIdx,
                                                    { beat: v },
                                                ),
                                            `sm:${field}:beat`,
                                        )
                                    }
                                />
                                <button
                                    className="btn-compact"
                                    onClick={() =>
                                        onApply((c) =>
                                            smEdit.updateSmBeatValue(
                                                c,
                                                field,
                                                safeGimmickIdx,
                                                { beat: cursorBeatFor(c, field) },
                                            ),
                                        )
                                    }
                                >
                                    Here
                                </button>
                            </div>
                        </div>

                        <div className="inline-row">
                            <span id={`${labelId}-gimmick-value`}>
                                {valueLabel}
                            </span>
                            <div className="unit-input">
                                <NumberField
                                    ariaLabelledBy={`${labelId}-gimmick-value`}
                                    unit={unit}
                                    value={sel.value}
                                    min={minVal}
                                    max={maxVal}
                                    allowNegative={smEdit.allowsNegativeSmValue(
                                        format,
                                        field,
                                    )}
                                    step={stepVal}
                                    width={76}
                                    onChange={(v) =>
                                        onApply(
                                            (c) =>
                                                smEdit.updateSmBeatValue(
                                                    c,
                                                    field,
                                                    safeGimmickIdx,
                                                    { value: v },
                                                ),
                                            `sm:${field}:val:${safeGimmickIdx}`,
                                        )
                                    }
                                />
                                {unit && <span className="unit">{unit}</span>}
                            </div>
                        </div>

                        {(field === "stops" || field === "delays") && (
                            <div className="nudge-row">
                                {PAUSE_BEAT_PRESETS.map((p) => (
                                    <button
                                        key={p.label}
                                        className="btn-compact"
                                        title={`Set duration to ${p.label} at active BPM`}
                                        onClick={() => {
                                            const bpm = bpmAtBeat(
                                                smTiming.bpms,
                                                sel.beat,
                                            );
                                            const sec =
                                                Math.round(
                                                    ((p.beats * 60) / bpm) *
                                                        1000,
                                                ) / 1000;
                                            onApply((c) =>
                                                smEdit.updateSmBeatValue(
                                                    c,
                                                    field,
                                                    safeGimmickIdx,
                                                    { value: sec },
                                                ),
                                            );
                                        }}
                                    >
                                        {p.label}
                                    </button>
                                ))}
                            </div>
                        )}
                    </section>
                )}
            </>
        );
    }

    return (
        <>
            {pendingSscUpgrade && (
                <div className="panel-hint active">
                    Converted to .ssc in memory. Save (Ctrl+S) to create the
                    .ssc file, or discard / undo to keep the original .sm.
                </div>
            )}

            <label
                className="check-row"
                title="Preview #STOPS, #DELAYS, #SCROLLS, and #SPEEDS directly on the playfield"
            >
                <input
                    type="checkbox"
                    checked={svPreview}
                    onChange={(e) => onToggleSvPreview(e.target.checked)}
                />
                <span>Preview SM gimmick scroll</span>
            </label>

            {format === "ssc" && (
                <label
                    className="check-row"
                    title="Store timing and gimmick tags inside this difficulty's #NOTEDATA block instead of the shared song header"
                >
                    <input
                        type="checkbox"
                        checked={Boolean(smTiming.splitTiming)}
                        onChange={(e) =>
                            onApply((c) =>
                                smEdit.setSmSplitTiming(c, e.target.checked),
                            )
                        }
                    />
                    <span>Chart split-timing (.ssc)</span>
                </label>
            )}

            <div className="sub-tabs three">
                <button
                    className={`sub-tab red${subTab === "timing" ? " active" : ""}`}
                    onClick={() => setSubTab("timing")}
                >
                    BPM ({smTiming.bpms.length})
                </button>
                <button
                    className={`sub-tab gimmick${subTab === "gimmicks" ? " active" : ""}`}
                    onClick={() => setSubTab("gimmicks")}
                >
                    Gimmicks ({gimmickTotal})
                </button>
                <button
                    className={`sub-tab accent${subTab === "resnap" ? " active" : ""}`}
                    onClick={() => setSubTab("resnap")}
                >
                    Tools
                </button>
            </div>

            {/* The three tabs stay mounted (hidden when inactive) so their
                options survive switching tabs */}
            <div className="sub-tab-panel" hidden={subTab !== "timing"}>
                <section className="panel-section">
                    <div className="section-header-row">
                        <h3 className="section-title">Song Offset</h3>
                        <span className="field-value">
                            {formatBeat(currentBeat)}
                        </span>
                    </div>
                    <div className="inline-row">
                        <span id={`${labelId}-offset`}>#OFFSET</span>
                        <div className="unit-input">
                            <OffsetStepper
                                ariaLabelledBy={`${labelId}-offset`}
                                unit="s"
                                value={smTiming.offsetSec}
                                min={-3600}
                                max={3600}
                                coarseStep={0.005}
                                fineStep={0.001}
                                msPerUnit={1000}
                                width={82}
                                onChange={(v) =>
                                    onApply(
                                        (c) => smEdit.updateSmOffset(c, v),
                                        "sm:offset",
                                    )
                                }
                            />
                            <span className="unit">s</span>
                        </div>
                    </div>
                </section>

                <section className="panel-section">
                    <div className="section-header-row">
                        <h3 className="section-title">
                            #BPMS ({smTiming.bpms.length})
                        </h3>
                        <button
                            className="btn-compact"
                            onClick={() =>
                                onApply((c) =>
                                    smEdit.addSmBpmAtTime(
                                        c,
                                        currentTime,
                                        undefined,
                                        bpmOpts,
                                    ),
                                )
                            }
                        >
                            + At cursor
                        </button>
                    </div>

                    <label
                        className="check-row"
                        title={
                            lockNeedsSsc
                                ? onConvertToSsc
                                    ? "This .sm warps with negative BPMs or stops: turning this on converts it to .ssc (in memory until you save), where they are real #WARPS"
                                    : "This .sm warps with negative BPMs or stops: the host has to convert it to .ssc first"
                                : "Keep notes and later BPM changes fixed at their current timestamps (ms) instead of shifting them by beat"
                        }
                    >
                        <input
                            type="checkbox"
                            checked={lockBpmTime}
                            disabled={lockNeedsSsc && !onConvertToSsc}
                            onChange={(e) => {
                                if (e.target.checked && lockNeedsSsc) {
                                    onConvertToSsc?.();
                                }
                                setLockBpmTime(e.target.checked);
                            }}
                        />
                        <span>Lock notes &amp; later BPMs (ms)</span>
                    </label>

                    <div className="timing-list">
                        {smTiming.bpms.map((b, i) => {
                            const ms = clock.beatToMs(b.beat);
                            return (
                                <button
                                    key={`${b.beat}-${i}`}
                                    className={`timing-item${i === safeBpmIdx ? " selected" : ""}`}
                                    title="Click: jump · Ctrl+Click: jump and pause"
                                    onClick={(e) => {
                                        setSelectedBpmIdx(i);
                                        seekFromRow(ms, e);
                                    }}
                                >
                                    <span className="timing-time">
                                        {formatBeat(b.beat)}
                                    </span>
                                    <span className="timing-bpm">
                                        {b.value} BPM
                                    </span>
                                    <span className="timing-meter">
                                        {formatShortTime(ms)}
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    {selectedBpm && (
                        <>
                            <div className="section-header-row">
                                <span className="field-label">
                                    Selected BPM
                                </span>
                                <button
                                    className="btn-compact danger-text"
                                    disabled={smTiming.bpms.length <= 1}
                                    onClick={() =>
                                        onApply((c) =>
                                            smEdit.removeSmBeatValue(
                                                c,
                                                "bpms",
                                                safeBpmIdx,
                                                bpmOpts,
                                            ),
                                        )
                                    }
                                >
                                    Delete
                                </button>
                            </div>

                            <div className="inline-row">
                                <span id={`${labelId}-bpm-beat`}>Beat</span>
                                <div className="unit-input">
                                    <NumberField
                                        ariaLabelledBy={`${labelId}-bpm-beat`}
                                        value={selectedBpm.beat}
                                        min={0}
                                        max={100000}
                                        step={0.25}
                                        width={74}
                                        onChange={(v) =>
                                            onApply(
                                                (c) =>
                                                    smEdit.updateSmBeatValue(
                                                        c,
                                                        "bpms",
                                                        safeBpmIdx,
                                                        { beat: v },
                                                        bpmOpts,
                                                    ),
                                                "sm:bpms:beat",
                                            )
                                        }
                                    />
                                    <button
                                        className="btn-compact"
                                        onClick={() =>
                                            onApply((c) =>
                                                smEdit.moveSmBpmToTime(
                                                    c,
                                                    safeBpmIdx,
                                                    currentTime,
                                                    bpmOpts,
                                                ),
                                            )
                                        }
                                    >
                                        Here
                                    </button>
                                </div>
                            </div>

                            <div className="inline-row">
                                <span id={`${labelId}-bpm`}>BPM</span>
                                <div className="unit-input">
                                    <NumberField
                                        ariaLabelledBy={`${labelId}-bpm`}
                                        value={selectedBpm.value}
                                        min={1}
                                        max={100000}
                                        allowNegative={smEdit.allowsNegativeSmValue(
                                            format,
                                            "bpms",
                                        )}
                                        step={0.5}
                                        width={74}
                                        onChange={(v) =>
                                            onApply(
                                                (c) =>
                                                    smEdit.updateSmBeatValue(
                                                        c,
                                                        "bpms",
                                                        safeBpmIdx,
                                                        { value: v },
                                                        bpmOpts,
                                                    ),
                                                `sm:bpms:val:${safeBpmIdx}`,
                                            )
                                        }
                                    />
                                    <button
                                        className="btn-compact"
                                        onClick={() =>
                                            onApply((c) =>
                                                smEdit.updateSmBeatValue(
                                                    c,
                                                    "bpms",
                                                    safeBpmIdx,
                                                    {
                                                        value:
                                                            selectedBpm.value /
                                                            2,
                                                    },
                                                    bpmOpts,
                                                ),
                                            )
                                        }
                                    >
                                        ÷2
                                    </button>

                                    <button
                                        className="btn-compact"
                                        onClick={() =>
                                            onApply((c) =>
                                                smEdit.updateSmBeatValue(
                                                    c,
                                                    "bpms",
                                                    safeBpmIdx,
                                                    {
                                                        value:
                                                            selectedBpm.value *
                                                            2,
                                                    },
                                                    bpmOpts,
                                                ),
                                            )
                                        }
                                    >
                                        ×2
                                    </button>
                                </div>
                            </div>
                        </>
                    )}
                </section>

                <section className="panel-section">
                    <div className="section-header-row">
                        <h3 className="section-title">
                            #TIMESIGNATURES (
                            {smTiming.timeSignatures.length})
                        </h3>
                        <button
                            className="btn-compact"
                            onClick={() =>
                                onApply((c) =>
                                    smEdit.addSmTimeSignature(
                                        c,
                                        smEdit.cursorBeatForChart(
                                            c,
                                            currentTime,
                                        ),
                                    ),
                                )
                            }
                        >
                            + At cursor
                        </button>
                    </div>

                    {smTiming.timeSignatures.map((sig, i) => (
                        <div
                            key={`${sig.beat}-${i}`}
                            className="inline-row"
                        >
                            <span className="timing-time">
                                {formatBeat(sig.beat)}
                            </span>
                            <div className="unit-input">
                                <NumberField
                                    ariaLabel={`Time signature numerator at ${formatBeat(sig.beat)}`}
                                    value={sig.numerator}
                                    min={1}
                                    max={16}
                                    step={1}
                                    width={44}
                                    onChange={(v) =>
                                        onApply((c) =>
                                            smEdit.updateSmTimeSignature(
                                                c,
                                                i,
                                                { numerator: v },
                                            ),
                                        )
                                    }
                                />
                                <span className="unit">/</span>
                                <NumberField
                                    ariaLabel={`Time signature denominator at ${formatBeat(sig.beat)}`}
                                    value={sig.denominator}
                                    min={1}
                                    max={32}
                                    step={1}
                                    width={44}
                                    onChange={(v) =>
                                        onApply((c) =>
                                            smEdit.updateSmTimeSignature(
                                                c,
                                                i,
                                                { denominator: v },
                                            ),
                                        )
                                    }
                                />
                                <button
                                    className="btn-step danger-text"
                                    title="Delete signature"
                                    aria-label="Delete signature"
                                    onClick={() =>
                                        onApply((c) =>
                                            smEdit.removeSmTimeSignature(
                                                c,
                                                i,
                                            ),
                                        )
                                    }
                                >
                                    <CloseIcon size={12} className="icon-inline" />
                                </button>
                            </div>
                        </div>
                    ))}
                </section>

                <BpmDetectorSection
                    hasAudio={hasAudio}
                    audioKey={audioKey}
                    hasSelectionRange={hasBpmSelectionRange}
                    formatMode="sm"
                    canApplyToSelected={Boolean(selectedBpm)}
                    onAnalyze={onDetectBpm}
                    onSeek={onSeek}
                    onApplyBpmOnly={(bpm) =>
                        onApply((c) =>
                            smEdit.updateSmBeatValue(
                                c,
                                "bpms",
                                safeBpmIdx,
                                { value: bpm },
                                bpmOpts,
                            ),
                        )
                    }
                    onApplyBpmAndOffset={(bpm, offsetMs) =>
                        onApply((c) => {
                            const withOffset = smEdit.updateSmOffset(
                                c,
                                -Math.round(offsetMs) / 1000,
                            );
                            return smEdit.updateSmBeatValue(
                                withOffset,
                                "bpms",
                                0,
                                { value: bpm },
                                bpmOpts,
                            );
                        })
                    }
                    onAddBpmAtOffset={(bpm, offsetMs) =>
                        onApply((c) => {
                            const beat = smEdit.cursorBeatForChart(
                                c,
                                offsetMs,
                            );
                            const existingIdx = c.smTiming?.bpms.findIndex(
                                (b) => Math.abs(b.beat - beat) < 1e-4,
                            );
                            if (
                                existingIdx !== undefined &&
                                existingIdx >= 0
                            ) {
                                return smEdit.updateSmBeatValue(
                                    c,
                                    "bpms",
                                    existingIdx,
                                    { value: bpm },
                                    bpmOpts,
                                );
                            }
                            return smEdit.addSmBpmAtTime(
                                c,
                                offsetMs,
                                bpm,
                                bpmOpts,
                            );
                        })
                    }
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
                            disabled={tappedBpm === null || !selectedBpm}
                            onClick={() => {
                                if (tappedBpm !== null) {
                                    onApply((c) =>
                                        smEdit.updateSmBeatValue(
                                            c,
                                            "bpms",
                                            safeBpmIdx,
                                            {
                                                value: Math.round(
                                                    tappedBpm,
                                                ),
                                            },
                                            bpmOpts,
                                        ),
                                    );
                                }
                            }}
                        >
                            Apply rounded
                        </button>
                        <button
                            className="btn-compact"
                            disabled={tappedBpm === null || !selectedBpm}
                            onClick={() => {
                                if (tappedBpm !== null) {
                                    onApply((c) =>
                                        smEdit.updateSmBeatValue(
                                            c,
                                            "bpms",
                                            safeBpmIdx,
                                            {
                                                value:
                                                    Math.round(
                                                        tappedBpm * 10,
                                                    ) / 10,
                                            },
                                            bpmOpts,
                                        ),
                                    );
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
            </div>
            <div className="sub-tab-panel" hidden={subTab !== "gimmicks"}>
                <section className="panel-section">
                    <div className="gimmick-pills">
                        {ALL_GIMMICKS.map((g) => {
                            const count = smTiming[g.id].length;
                            const lockedSm =
                                format === "sm" && g.sscOnly && count === 0;
                            return (
                                <button
                                    key={g.id}
                                    disabled={lockedSm}
                                    title={
                                        lockedSm
                                            ? "Requires .ssc format"
                                            : undefined
                                    }
                                    className={`btn-compact${activeKind === g.id ? " active-seg" : ""}`}
                                    onClick={() => {
                                        setGimmickKind(g.id);
                                        setSelectedGimmickIdx(0);
                                    }}
                                >
                                    {g.label}
                                    {count > 0 ? ` (${count})` : ""}
                                </button>
                            );
                        })}
                    </div>

                    {format === "sm" && (
                        <div className="panel-hint">
                            {onConvertToSsc
                                ? "Classic .sm files only support #STOPS. Convert to .ssc to enable Delays, Warps, Scrolls, Speeds, Fakes, and split-timing."
                                : "Classic .sm files only support #STOPS. Only the host can convert the map to .ssc, which enables the other gimmicks."}
                            {onConvertToSsc && (
                                <button
                                    className="full-btn"
                                    style={{ marginTop: 6 }}
                                    onClick={onConvertToSsc}
                                >
                                    Convert to .ssc (enable all gimmicks)
                                </button>
                            )}
                        </div>
                    )}

                    {activeKind === "stops" &&
                        renderBeatValueGimmick(
                            "stops",
                            "Duration",
                            "s",
                            0.001,
                            600,
                            0.05,
                        )}
                    {activeKind === "delays" &&
                        renderBeatValueGimmick(
                            "delays",
                            "Duration",
                            "s",
                            0.001,
                            600,
                            0.05,
                        )}
                    {activeKind === "warps" &&
                        renderBeatValueGimmick(
                            "warps",
                            "Length",
                            "b",
                            0.001,
                            10000,
                            0.25,
                        )}
                    {activeKind === "scrolls" &&
                        renderBeatValueGimmick(
                            "scrolls",
                            "Multiplier",
                            "x",
                            -1000,
                            1000,
                            0.25,
                        )}
                    {activeKind === "fakes" &&
                        renderBeatValueGimmick(
                            "fakes",
                            "Length",
                            "b",
                            0.001,
                            10000,
                            0.25,
                        )}
                    {activeKind === "tickcounts" &&
                        renderBeatValueGimmick(
                            "tickcounts",
                            "Ticks/beat",
                            "",
                            0,
                            64,
                            1,
                        )}

                    {activeKind === "speeds" && (
                        <>
                            <div className="section-header-row">
                                <h3 className="section-title">
                                    #SPEEDS ({smTiming.speeds.length})
                                </h3>
                                <button
                                    className="btn-compact"
                                    onClick={addGimmickAtCursor}
                                >
                                    + At cursor
                                </button>
                            </div>
                            {smTiming.speeds.length === 0 ? (
                                <div className="panel-hint">
                                    No #SPEEDS entries yet.
                                </div>
                            ) : (
                                <div className="timing-list">
                                    {smTiming.speeds.map((sp, i) => {
                                        const ms = clock.beatToMs(sp.beat);
                                        return (
                                            <button
                                                key={`${sp.beat}-${i}`}
                                                className={`timing-item${i === safeGimmickIdx ? " selected" : ""}`}
                                                title="Click: jump · Ctrl+Click: jump and pause"
                                                onClick={(e) => {
                                                    setSelectedGimmickIdx(i);
                                                    seekFromRow(ms, e);
                                                }}
                                            >
                                                <span className="timing-time">
                                                    {formatBeat(sp.beat)}
                                                </span>
                                                <span className="timing-bpm">
                                                    {sp.ratio}x
                                                </span>
                                                <span className="timing-meter">
                                                    {sp.duration}
                                                    {sp.unit === "seconds"
                                                        ? "s"
                                                        : "b"}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                            {safeGimmickIdx >= 0 &&
                                smTiming.speeds[safeGimmickIdx] && (
                                    <section className="panel-section">
                                        <div className="section-header-row">
                                            <h3 className="section-title">
                                                Selected Speed
                                            </h3>
                                            <button
                                                className="btn-compact danger-text"
                                                onClick={() =>
                                                    onApply((c) =>
                                                        smEdit.removeSmSpeed(
                                                            c,
                                                            safeGimmickIdx,
                                                        ),
                                                    )
                                                }
                                            >
                                                Delete
                                            </button>
                                        </div>

                                        <div className="inline-row">
                                            <span id={`${labelId}-speed-beat`}>
                                                Beat
                                            </span>
                                            <div className="unit-input">
                                                <NumberField
                                                    ariaLabelledBy={`${labelId}-speed-beat`}
                                                    value={
                                                        smTiming.speeds[
                                                            safeGimmickIdx
                                                        ].beat
                                                    }
                                                    min={0}
                                                    max={100000}
                                                    step={0.25}
                                                    width={74}
                                                    onChange={(v) =>
                                                        onApply(
                                                            (c) =>
                                                                smEdit.updateSmSpeed(
                                                                    c,
                                                                    safeGimmickIdx,
                                                                    { beat: v },
                                                                ),
                                                            "sm:speeds:beat",
                                                        )
                                                    }
                                                />
                                                <button
                                                    className="btn-compact"
                                                    onClick={() =>
                                                        onApply((c) =>
                                                            smEdit.updateSmSpeed(
                                                                c,
                                                                safeGimmickIdx,
                                                                {
                                                                    beat: smEdit.cursorBeatForChart(
                                                                        c,
                                                                        currentTime,
                                                                    ),
                                                                },
                                                            ),
                                                        )
                                                    }
                                                >
                                                    Here
                                                </button>
                                            </div>
                                        </div>

                                        <div className="inline-row">
                                            <span id={`${labelId}-speed-ratio`}>
                                                Ratio
                                            </span>
                                            <div className="unit-input">
                                                <NumberField
                                                    ariaLabelledBy={`${labelId}-speed-ratio`}
                                                    unit="x"
                                                    value={
                                                        smTiming.speeds[
                                                            safeGimmickIdx
                                                        ].ratio
                                                    }
                                                    min={0}
                                                    max={100}
                                                    step={0.25}
                                                    width={76}
                                                    onChange={(v) =>
                                                        onApply(
                                                            (c) =>
                                                                smEdit.updateSmSpeed(
                                                                    c,
                                                                    safeGimmickIdx,
                                                                    {
                                                                        ratio: v,
                                                                    },
                                                                ),
                                                            `sm:speeds:ratio:${safeGimmickIdx}`,
                                                        )
                                                    }
                                                />
                                                <span className="unit">x</span>
                                            </div>
                                        </div>

                                        <div className="nudge-row">
                                            {SPEED_RATIO_PRESETS.map(
                                                (preset) => (
                                                    <button
                                                        key={preset}
                                                        className="btn-compact"
                                                        onClick={() =>
                                                            onApply((c) =>
                                                                smEdit.updateSmSpeed(
                                                                    c,
                                                                    safeGimmickIdx,
                                                                    {
                                                                        ratio: preset,
                                                                    },
                                                                ),
                                                            )
                                                        }
                                                    >
                                                        {preset}x
                                                    </button>
                                                ),
                                            )}
                                        </div>

                                        <div className="inline-row">
                                            <span id={`${labelId}-speed-duration`}>
                                                Duration
                                            </span>
                                            <div className="unit-input">
                                                <NumberField
                                                    ariaLabelledBy={`${labelId}-speed-duration`}
                                                    unit={smTiming.speeds[safeGimmickIdx].unit}
                                                    value={
                                                        smTiming.speeds[
                                                            safeGimmickIdx
                                                        ].duration
                                                    }
                                                    min={0}
                                                    max={1000}
                                                    step={0.25}
                                                    width={62}
                                                    onChange={(v) =>
                                                        onApply(
                                                            (c) =>
                                                                smEdit.updateSmSpeed(
                                                                    c,
                                                                    safeGimmickIdx,
                                                                    {
                                                                        duration:
                                                                            v,
                                                                    },
                                                                ),
                                                            `sm:speeds:dur:${safeGimmickIdx}`,
                                                        )
                                                    }
                                                />
                                                <select
                                                    value={
                                                        smTiming.speeds[
                                                            safeGimmickIdx
                                                        ].unit
                                                    }
                                                    onChange={(e) =>
                                                        onApply((c) =>
                                                            smEdit.updateSmSpeed(
                                                                c,
                                                                safeGimmickIdx,
                                                                {
                                                                    unit: e
                                                                        .target
                                                                        .value as
                                                                        | "beats"
                                                                        | "seconds",
                                                                },
                                                            ),
                                                        )
                                                    }
                                                >
                                                    <option value="beats">
                                                        beats
                                                    </option>
                                                    <option value="seconds">
                                                        sec
                                                    </option>
                                                </select>
                                            </div>
                                        </div>
                                    </section>
                                )}
                        </>
                    )}

                    {activeKind === "combos" && (
                        <>
                            <div className="section-header-row">
                                <h3 className="section-title">
                                    #COMBOS ({smTiming.combos.length})
                                </h3>
                                <button
                                    className="btn-compact"
                                    onClick={addGimmickAtCursor}
                                >
                                    + At cursor
                                </button>
                            </div>
                            {smTiming.combos.length === 0 ? (
                                <div className="panel-hint">
                                    No #COMBOS entries yet.
                                </div>
                            ) : (
                                <div className="timing-list">
                                    {smTiming.combos.map((cb, i) => {
                                        const ms = clock.beatToMs(cb.beat);
                                        return (
                                            <button
                                                key={`${cb.beat}-${i}`}
                                                className={`timing-item${i === safeGimmickIdx ? " selected" : ""}`}
                                                title="Click: jump · Ctrl+Click: jump and pause"
                                                onClick={(e) => {
                                                    setSelectedGimmickIdx(i);
                                                    seekFromRow(ms, e);
                                                }}
                                            >
                                                <span className="timing-time">
                                                    {formatBeat(cb.beat)}
                                                </span>
                                                <span className="timing-bpm">
                                                    ×{cb.hit} / {cb.miss}
                                                </span>
                                                <span className="timing-meter">
                                                    {formatShortTime(ms)}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                            {safeGimmickIdx >= 0 &&
                                smTiming.combos[safeGimmickIdx] && (
                                    <section className="panel-section">
                                        <div className="section-header-row">
                                            <h3 className="section-title">
                                                Selected Combo
                                            </h3>
                                            <button
                                                className="btn-compact danger-text"
                                                onClick={() =>
                                                    onApply((c) =>
                                                        smEdit.removeSmCombo(
                                                            c,
                                                            safeGimmickIdx,
                                                        ),
                                                    )
                                                }
                                            >
                                                Delete
                                            </button>
                                        </div>

                                        <div className="inline-row">
                                            <span id={`${labelId}-combo-beat`}>
                                                Beat
                                            </span>
                                            <div className="unit-input">
                                                <NumberField
                                                    ariaLabelledBy={`${labelId}-combo-beat`}
                                                    value={
                                                        smTiming.combos[
                                                            safeGimmickIdx
                                                        ].beat
                                                    }
                                                    min={0}
                                                    max={100000}
                                                    step={0.25}
                                                    width={74}
                                                    onChange={(v) =>
                                                        onApply(
                                                            (c) =>
                                                                smEdit.updateSmCombo(
                                                                    c,
                                                                    safeGimmickIdx,
                                                                    { beat: v },
                                                                ),
                                                            "sm:combos:beat",
                                                        )
                                                    }
                                                />
                                                <button
                                                    className="btn-compact"
                                                    onClick={() =>
                                                        onApply((c) =>
                                                            smEdit.updateSmCombo(
                                                                c,
                                                                safeGimmickIdx,
                                                                {
                                                                    beat: smEdit.cursorBeatForChart(
                                                                        c,
                                                                        currentTime,
                                                                    ),
                                                                },
                                                            ),
                                                        )
                                                    }
                                                >
                                                    Here
                                                </button>
                                            </div>
                                        </div>

                                        <div className="inline-row">
                                            <span>Hit / Miss</span>
                                            <div className="unit-input">
                                                <NumberField
                                                    ariaLabel="Hit"
                                                    value={
                                                        smTiming.combos[
                                                            safeGimmickIdx
                                                        ].hit
                                                    }
                                                    min={0}
                                                    max={100}
                                                    step={1}
                                                    width={50}
                                                    onChange={(v) =>
                                                        onApply((c) =>
                                                            smEdit.updateSmCombo(
                                                                c,
                                                                safeGimmickIdx,
                                                                { hit: v },
                                                            ),
                                                        )
                                                    }
                                                />
                                                <span className="unit">/</span>
                                                <NumberField
                                                    ariaLabel="Miss"
                                                    value={
                                                        smTiming.combos[
                                                            safeGimmickIdx
                                                        ].miss
                                                    }
                                                    min={0}
                                                    max={100}
                                                    step={1}
                                                    width={50}
                                                    onChange={(v) =>
                                                        onApply((c) =>
                                                            smEdit.updateSmCombo(
                                                                c,
                                                                safeGimmickIdx,
                                                                { miss: v },
                                                            ),
                                                        )
                                                    }
                                                />
                                            </div>
                                        </div>
                                    </section>
                                )}
                        </>
                    )}
                </section>
            </div>
            <div className="sub-tab-panel" hidden={subTab !== "resnap"}>
                <ResnapSection
                    chart={chart}
                    currentDivisor={currentDivisor}
                    selectedIds={selectedIds}
                    audioKey={audioKey}
                    selectedRedLineTime={
                        selectedBpm
                            ? clock.beatToMs(selectedBpm.beat)
                            : undefined
                    }
                    selectedRedLineBpm={selectedBpm?.value}
                    active={subTab === "resnap"}
                    onApply={onApplyTimingTool}
                />
            </div>
        </>
    );
}
