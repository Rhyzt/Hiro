import { useId, useMemo, useState } from "react";
import type { Chart } from "../core/model";
import {
    buildRateDiffName,
    buildRateRangeList,
    clampChartRate,
    DEFAULT_RATE_FROM,
    DEFAULT_RATE_STEP,
    DEFAULT_RATE_TO,
    formatRateTag,
    isUnityRate,
    MAX_CHART_RATE,
    mergeRateList,
    MIN_CHART_RATE,
} from "../core/rateChart";
import { Modal } from "./Modal";
import { NumberField } from "./NumberField";
import { CloseIcon } from "./commonIcons";

export interface RateGenerationProgress {
    current: number;
    total: number;
    rate: number;
    stage: "audio" | "chart";
    // Difficulty being processed when several charts are rated at once
    label?: string;
}

export interface RateGenerationSummary {
    createdPaths: string[];
    reusedAudioCount: number;
    errors: string[];
}

interface RateCreatorModalProps {
    chart: Chart;
    // Every chart that gets the rates (Library multi-selection); `chart` is
    // the first one and drives the BPM preview
    batchCharts?: readonly Chart[];
    onGenerate: (
        rates: number[],
        keepPitch: boolean,
        onProgress: (p: RateGenerationProgress) => void,
    ) => Promise<RateGenerationSummary>;
    onOpenCreatedMap?: (mapPath: string) => void;
    onClose: () => void;
}

const RATE_PRESETS: readonly {
    label: string;
    from: number;
    to: number;
    step: number;
}[] = [
    { label: "0.75–0.95x", from: 0.75, to: 0.95, step: 0.05 },
    { label: "1.0–1.2x", from: 1.0, to: 1.2, step: 0.05 },
    { label: "1.05–1.3x", from: 1.05, to: 1.3, step: 0.05 },
    { label: "1.0–1.5x", from: 1.0, to: 1.5, step: 0.1 },
];

export function RateCreatorModal({
    chart,
    batchCharts,
    onGenerate,
    onOpenCreatedMap,
    onClose,
}: RateCreatorModalProps) {
    const labelId = useId();
    const [rangeFrom, setRangeFrom] = useState(DEFAULT_RATE_FROM);
    const [rangeTo, setRangeTo] = useState(DEFAULT_RATE_TO);
    const [rangeStep, setRangeStep] = useState(DEFAULT_RATE_STEP);
    const [includeUnity, setIncludeUnity] = useState(false);

    const [rates, setRates] = useState<number[]>(() =>
        buildRateRangeList(
            DEFAULT_RATE_FROM,
            DEFAULT_RATE_TO,
            DEFAULT_RATE_STEP,
            false,
        ),
    );
    const [customRate, setCustomRate] = useState(1.25);
    const [keepPitch, setKeepPitch] = useState(false);

    const [running, setRunning] = useState(false);
    const [progress, setProgress] = useState<RateGenerationProgress | null>(
        null,
    );
    const [summary, setSummary] = useState<RateGenerationSummary | null>(null);

    const baseBpm = useMemo(() => {
        if (chart.timingPoints.length === 0) return 0;
        let min = Infinity;
        let max = -Infinity;
        for (const tp of chart.timingPoints) {
            if (tp.bpm > 0 && Number.isFinite(tp.bpm)) {
                if (tp.bpm < min) min = tp.bpm;
                if (tp.bpm > max) max = tp.bpm;
            }
        }
        if (!Number.isFinite(min)) return 0;
        return Math.abs(max - min) < 0.5 ? min : chart.timingPoints[0].bpm;
    }, [chart.timingPoints]);

    function applyRange(
        from: number,
        to: number,
        step: number,
        withUnity: boolean,
    ) {
        setRangeFrom(from);
        setRangeTo(to);
        setRangeStep(step);
        setRates(buildRateRangeList(from, to, step, withUnity));
        setSummary(null);
    }

    function addCustomRate() {
        setRates((prev) => mergeRateList(prev, customRate));
        setSummary(null);
    }

    function removeRate(target: number) {
        setRates((prev) => prev.filter((r) => Math.abs(r - target) > 1e-4));
        setSummary(null);
    }

    const mp3Count = useMemo(
        () => rates.filter((r) => !isUnityRate(r)).length,
        [rates],
    );

    const isBatch = batchCharts !== undefined && batchCharts.length > 1;
    const hasAudio = (isBatch ? batchCharts : [chart]).every(
        (c) => c.audioFile.trim() !== "",
    );
    const canGenerate = !running && hasAudio && rates.length > 0;

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (!canGenerate) return;
        setRunning(true);
        setSummary(null);
        setProgress({
            current: 0,
            total: rates.length,
            rate: rates[0],
            stage: "audio",
        });
        try {
            const res = await onGenerate(rates, keepPitch, (p) =>
                setProgress(p),
            );
            setSummary(res);
        } catch (err) {
            // Shown in the summary instead of failing silently
            setSummary({
                createdPaths: [],
                reusedAudioCount: 0,
                errors: [err instanceof Error ? err.message : String(err)],
            });
        } finally {
            setRunning(false);
            setProgress(null);
        }
    }

    const hp = chart.difficulty?.hp ?? 5;
    const od = chart.difficulty?.od ?? 5;

    return (
        <Modal
            as="form"
            className="modal-card batch-modal"
            style={{ width: "min(510px, 94vw)" }}
            noValidate
            ariaLabel="Create rates"
            busy={running}
            onClose={onClose}
            onSubmit={(e) => void handleSubmit(e)}
        >
            <div className="section-header-row">
                <h3 className="batch-modal-title">Create Rates (.osu)</h3>
                <span className="pill">{chart.keyCount}K</span>
            </div>

            <p className="batch-modal-sub">
                <strong>{chart.metadata.title || "Untitled"}</strong> [
                {chart.metadata.diffName || "Difficulty"}] · HP {hp.toFixed(1)}{" "}
                / OD {od.toFixed(1)}
                {baseBpm > 0 ? ` · ${Math.round(baseBpm)} BPM` : ""}
            </p>

            {isBatch && (
                <div className="panel-hint active">
                    The same rates are created for {batchCharts.length} charts:{" "}
                    {batchCharts
                        .map((c) => `[${c.metadata.diffName || "Difficulty"}]`)
                        .join(", ")}
                    . The BPM preview uses the first one.
                </div>
            )}

            {!hasAudio && (
                <div className="panel-hint danger-hint">
                    {isBatch
                        ? "At least one of these charts has no audio file configured."
                        : "This chart has no audio file configured."}
                </div>
            )}

            <div className="batch-group">
                <div className="section-header-row">
                    <span className="section-title">Rate range</span>
                    <div className="rate-presets-row">
                        {RATE_PRESETS.map((p) => (
                            <button
                                key={p.label}
                                type="button"
                                className="btn-compact"
                                disabled={running}
                                onClick={() =>
                                    applyRange(
                                        p.from,
                                        p.to,
                                        p.step,
                                        includeUnity,
                                    )
                                }
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="rate-range-grid">
                    <div className="field-row">
                        <span id={`${labelId}-from`} className="field-label">
                            From
                        </span>
                        <div className="unit-input">
                            <NumberField
                                ariaLabelledBy={`${labelId}-from`}
                                unit="x"
                                value={rangeFrom}
                                min={MIN_CHART_RATE}
                                max={MAX_CHART_RATE}
                                step={0.05}
                                width={68}
                                onChange={(v) =>
                                    applyRange(
                                        clampChartRate(v),
                                        rangeTo,
                                        rangeStep,
                                        includeUnity,
                                    )
                                }
                            />
                            <span className="unit">x</span>
                        </div>
                    </div>

                    <div className="field-row">
                        <span id={`${labelId}-to`} className="field-label">
                            To
                        </span>
                        <div className="unit-input">
                            <NumberField
                                ariaLabelledBy={`${labelId}-to`}
                                unit="x"
                                value={rangeTo}
                                min={MIN_CHART_RATE}
                                max={MAX_CHART_RATE}
                                step={0.05}
                                width={68}
                                onChange={(v) =>
                                    applyRange(
                                        rangeFrom,
                                        clampChartRate(v),
                                        rangeStep,
                                        includeUnity,
                                    )
                                }
                            />
                            <span className="unit">x</span>
                        </div>
                    </div>

                    <div className="field-row">
                        <span id={`${labelId}-step`} className="field-label">
                            Step
                        </span>
                        <div className="unit-input">
                            <NumberField
                                ariaLabelledBy={`${labelId}-step`}
                                unit="x"
                                value={rangeStep}
                                min={0.01}
                                max={1}
                                step={0.05}
                                width={64}
                                onChange={(v) =>
                                    applyRange(
                                        rangeFrom,
                                        rangeTo,
                                        Math.max(0.01, v),
                                        includeUnity,
                                    )
                                }
                            />
                            <span className="unit">x</span>
                        </div>
                    </div>
                </div>

                <label className="check-row">
                    <input
                        type="checkbox"
                        checked={includeUnity}
                        disabled={running}
                        onChange={(e) => {
                            const next = e.target.checked;
                            setIncludeUnity(next);
                            applyRange(rangeFrom, rangeTo, rangeStep, next);
                        }}
                    />
                    <span>Include 1.0x copy in range</span>
                </label>
            </div>

            <div className="batch-group">
                <span id={`${labelId}-custom`} className="section-title">
                    Add custom rate
                </span>
                <div className="inline-row">
                    <div className="unit-input">
                        <NumberField
                            ariaLabelledBy={`${labelId}-custom`}
                            unit="x"
                            value={customRate}
                            min={MIN_CHART_RATE}
                            max={MAX_CHART_RATE}
                            step={0.05}
                            width={76}
                            onChange={(v) => setCustomRate(clampChartRate(v))}
                        />
                        <span className="unit">x</span>
                    </div>
                    <button
                        type="button"
                        className="btn-compact"
                        disabled={running}
                        onClick={addCustomRate}
                    >
                        + Add {formatRateTag(customRate)}
                    </button>
                </div>
            </div>

            <div className="batch-group">
                <div className="section-header-row">
                    <span className="section-title">
                        Selected rates ({rates.length})
                    </span>
                    {rates.length > 0 && (
                        <button
                            type="button"
                            className="btn-compact"
                            disabled={running}
                            onClick={() => {
                                setRates([]);
                                setSummary(null);
                            }}
                        >
                            Clear
                        </button>
                    )}
                </div>

                {rates.length === 0 ? (
                    <div className="panel-hint">
                        No rates selected. Pick a range or add a custom rate
                        above.
                    </div>
                ) : (
                    <div className="rate-chips">
                        {rates.map((r) => (
                            <span
                                key={r}
                                className="rate-chip"
                                title={buildRateDiffName(
                                    chart.metadata.diffName,
                                    r,
                                    keepPitch,
                                )}
                            >
                                <span className="rate-chip-label">
                                    {formatRateTag(r)}
                                    {baseBpm > 0
                                        ? ` · ${Math.round(baseBpm * r)}`
                                        : ""}
                                </span>
                                <button
                                    type="button"
                                    className="rate-chip-del"
                                    disabled={running}
                                    title={`Remove ${formatRateTag(r)}`}
                                    aria-label={`Remove ${formatRateTag(r)}`}
                                    onClick={() => removeRate(r)}
                                >
                                    <CloseIcon
                                        size={12}
                                        className="icon-inline"
                                    />
                                </button>
                            </span>
                        ))}
                    </div>
                )}
            </div>

            <div className="batch-group">
                <label
                    className="check-row"
                    title="Off = pitch changes with speed (classic DT/HT). On = preserves original musical pitch using WSOLA."
                >
                    <input
                        type="checkbox"
                        checked={keepPitch}
                        disabled={running}
                        onChange={(e) => setKeepPitch(e.target.checked)}
                    />
                    <span>Keep original pitch (WSOLA)</span>
                </label>
                <div className="panel-hint">
                    Generates {rates.length} sibling .osu{" "}
                    {rates.length === 1 ? "difficulty" : "difficulties"} and{" "}
                    {mp3Count} .mp3 {mp3Count === 1 ? "file" : "files"} (192
                    kbps) inside this beatmapset folder, keeping original HP/OD.
                    Existing rate MP3s are reused automatically.
                    {isBatch &&
                        ` With ${batchCharts.length} charts selected, this happens once per chart, in each chart's own folder.`}
                </div>
            </div>

            {running && progress && (
                <div className="panel-hint active">
                    {progress.label ? `[${progress.label}] ` : ""}
                    Creating {formatRateTag(progress.rate)} ({progress.current}/
                    {progress.total}) —{" "}
                    {progress.stage === "audio"
                        ? "encoding MP3 audio…"
                        : "writing .osu chart…"}
                </div>
            )}

            {summary && (
                <div
                    className={`panel-hint ${
                        summary.errors.length > 0 ? "danger-hint" : "ok-hint"
                    }`}
                >
                    {[
                        `Created ${summary.createdPaths.length} ${summary.createdPaths.length === 1 ? "rate" : "rates"}`,
                        summary.reusedAudioCount > 0
                            ? `${summary.reusedAudioCount} MP3 reused`
                            : null,
                        summary.errors.length > 0
                            ? `${summary.errors.length} failed`
                            : null,
                    ]
                        .filter(Boolean)
                        .join(" · ")}
                    {summary.errors.map((err, i) => (
                        <div key={i} style={{ marginTop: 4 }}>
                            {err}
                        </div>
                    ))}
                </div>
            )}

            <div className="modal-actions">
                {summary &&
                    summary.createdPaths.length > 0 &&
                    onOpenCreatedMap && (
                        <button
                            type="button"
                            onClick={() =>
                                onOpenCreatedMap(summary.createdPaths[0])
                            }
                        >
                            Open first rate
                        </button>
                    )}
                <button type="button" disabled={running} onClick={onClose}>
                    Close
                </button>
                <button
                    type="submit"
                    className="btn-primary"
                    disabled={!canGenerate}
                >
                    {running
                        ? "Creating…"
                        : `Create ${rates.length} ${rates.length === 1 ? "Rate" : "Rates"}`}
                </button>
            </div>
        </Modal>
    );
}
