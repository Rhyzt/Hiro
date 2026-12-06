import { useEffect, useState } from "react";
import type { BpmDetectionResult } from "../core/bpmDetector";
import { clampBpm, formatBpm } from "../core/timingEdit";

interface BpmDetectorSectionProps {
    hasAudio: boolean;
    audioKey: number;
    hasSelectionRange: boolean;
    formatMode: "redline" | "sm";
    canApplyToSelected: boolean;
    onAnalyze: (
        scope: "full" | "selection",
    ) => Promise<BpmDetectionResult | null>;
    onSeek: (ms: number) => void;
    onApplyBpmOnly: (bpm: number) => void;
    onApplyBpmAndOffset: (bpm: number, offsetMs: number) => void;
    onAddBpmAtOffset: (bpm: number, offsetMs: number) => void;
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

export function BpmDetectorSection({
    hasAudio,
    audioKey,
    hasSelectionRange,
    formatMode,
    canApplyToSelected,
    onAnalyze,
    onSeek,
    onApplyBpmOnly,
    onApplyBpmAndOffset,
    onAddBpmAtOffset,
}: BpmDetectorSectionProps) {
    const [expanded, setExpanded] = useState(false);
    const [scope, setScope] = useState<"full" | "selection">("full");
    const [analyzing, setAnalyzing] = useState(false);
    const [result, setResult] = useState<BpmDetectionResult | null>(null);
    const [selectedIdx, setSelectedIdx] = useState(0);
    const [octaveScale, setOctaveScale] = useState<0.5 | 1 | 2>(1);
    const [rounded, setRounded] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Clear stale results whenever a different audio file is loaded
    useEffect(() => {
        setResult(null);
        setSelectedIdx(0);
        setOctaveScale(1);
        setRounded(false);
        setError(null);
    }, [audioKey]);

    const effectiveScope: "full" | "selection" =
        scope === "selection" && hasSelectionRange ? "selection" : "full";

    async function runDetection(targetScope: "full" | "selection") {
        if (!hasAudio || analyzing) return;
        setExpanded(true);
        setAnalyzing(true);
        setError(null);
        try {
            const res = await onAnalyze(targetScope);
            if (!res || res.candidates.length === 0) {
                setResult(null);
                setError(
                    "Could not detect a steady beat in this audio segment.",
                );
            } else {
                setResult(res);
                setSelectedIdx(0);
                setOctaveScale(1);
                setRounded(false);
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setAnalyzing(false);
        }
    }

    const activeCand = result?.candidates[selectedIdx];
    const scaledBpm = activeCand
        ? clampBpm(activeCand.bpm * octaveScale)
        : null;
    const finalBpm =
        scaledBpm !== null
            ? rounded
                ? Math.round(scaledBpm)
                : Math.round(scaledBpm * 100) / 100
            : null;

    const addLabel = formatMode === "sm" ? "+ Add #BPM" : "+ Add red line";
    const applyOffsetLabel =
        formatMode === "sm" ? "Apply + #OFFSET" : "Apply + offset";

    return (
        <section className="panel-section">
            <div className="section-header-row">
                <h3 className="section-title">Auto BPM Detector</h3>
                <div style={{ display: "flex", gap: 4 }}>
                    {!expanded && (
                        <button
                            className="btn-compact"
                            disabled={!hasAudio || analyzing}
                            title="Analyze loaded audio to estimate BPM and first beat"
                            onClick={() => void runDetection(effectiveScope)}
                        >
                            {analyzing ? "…" : "Detect"}
                        </button>
                    )}
                    <button
                        className="btn-compact"
                        onClick={() => setExpanded((v) => !v)}
                    >
                        {expanded ? "Hide" : "Show"}
                    </button>
                </div>
            </div>

            {expanded && (
                <>
                    <div className="nudge-row">
                        <button
                            className={`btn-compact${effectiveScope === "full" ? " active-seg" : ""}`}
                            disabled={analyzing}
                            onClick={() => setScope("full")}
                        >
                            Full song
                        </button>
                        <button
                            className={`btn-compact${effectiveScope === "selection" ? " active-seg" : ""}`}
                            disabled={!hasSelectionRange || analyzing}
                            title={
                                hasSelectionRange
                                    ? "Analyze only the selected notes range (useful for BPM changes)"
                                    : "Select notes spanning at least 1.5 s to analyze a range"
                            }
                            onClick={() => setScope("selection")}
                        >
                            Selection
                        </button>
                        <button
                            className="btn-compact"
                            disabled={!hasAudio || analyzing}
                            onClick={() => void runDetection(effectiveScope)}
                        >
                            {analyzing ? "Analyzing…" : "Detect BPM"}
                        </button>
                    </div>

                    {!hasAudio && (
                        <div className="panel-hint">
                            Open a chart with decoded audio to detect BPM.
                        </div>
                    )}

                    {error && <div className="panel-hint">{error}</div>}

                    {result && activeCand && finalBpm !== null && (
                        <>
                            <div className="inline-row">
                                <span>
                                    <strong>{formatBpm(finalBpm)} BPM</strong>
                                </span>
                                <span
                                    className="field-value"
                                    title="Estimated tempo confidence"
                                >
                                    {activeCand.confidence}% conf
                                </span>
                            </div>

                            <div className="nudge-row">
                                <button
                                    className={`btn-compact${octaveScale === 0.5 ? " active-seg" : ""}`}
                                    title="Use half-time BPM"
                                    onClick={() =>
                                        setOctaveScale((s) =>
                                            s === 0.5 ? 1 : 0.5,
                                        )
                                    }
                                >
                                    ÷2
                                </button>
                                <button
                                    className={`btn-compact${octaveScale === 2 ? " active-seg" : ""}`}
                                    title="Use double-time BPM"
                                    onClick={() =>
                                        setOctaveScale((s) => (s === 2 ? 1 : 2))
                                    }
                                >
                                    ×2
                                </button>
                                <button
                                    className={`btn-compact${rounded ? " active-seg" : ""}`}
                                    title="Round BPM to nearest whole number"
                                    onClick={() => setRounded((r) => !r)}
                                >
                                    Round ({Math.round(scaledBpm!)})
                                </button>
                            </div>

                            <div className="inline-row">
                                <span>
                                    First beat:{" "}
                                    {formatShortTime(activeCand.offsetMs)}
                                </span>
                                <button
                                    className="btn-compact"
                                    title="Seek to the detected beat to verify with metronome"
                                    onClick={() =>
                                        onSeek(Math.max(0, activeCand.offsetMs))
                                    }
                                >
                                    Seek
                                </button>
                            </div>

                            {result.candidates.length > 1 && (
                                <div className="timing-list">
                                    {result.candidates.map((cand, i) => (
                                        <button
                                            key={`${cand.bpm}-${i}`}
                                            className={`timing-item${i === selectedIdx ? " selected" : ""}`}
                                            onClick={() => {
                                                setSelectedIdx(i);
                                                setOctaveScale(1);
                                            }}
                                        >
                                            <span className="timing-bpm">
                                                {formatBpm(cand.bpm)} BPM
                                            </span>
                                            <span className="timing-time">
                                                {formatShortTime(cand.offsetMs)}
                                            </span>
                                            <span className="timing-meter">
                                                {cand.confidence}%
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            )}

                            <div className="nudge-row">
                                <button
                                    className="btn-compact"
                                    disabled={!canApplyToSelected}
                                    title="Update only the BPM of the currently selected timing section"
                                    onClick={() => onApplyBpmOnly(finalBpm)}
                                >
                                    Apply BPM
                                </button>
                                <button
                                    className="btn-compact"
                                    disabled={!canApplyToSelected}
                                    title={
                                        formatMode === "sm"
                                            ? "Set #OFFSET to the detected first beat and update beat 0 BPM"
                                            : "Update both BPM and offset of the selected red line"
                                    }
                                    onClick={() =>
                                        onApplyBpmAndOffset(
                                            finalBpm,
                                            activeCand.offsetMs,
                                        )
                                    }
                                >
                                    {applyOffsetLabel}
                                </button>
                                <button
                                    className="btn-compact"
                                    title="Insert a new BPM change at the detected beat"
                                    onClick={() =>
                                        onAddBpmAtOffset(
                                            finalBpm,
                                            activeCand.offsetMs,
                                        )
                                    }
                                >
                                    {addLabel}
                                </button>
                            </div>
                        </>
                    )}
                </>
            )}
        </section>
    );
}
