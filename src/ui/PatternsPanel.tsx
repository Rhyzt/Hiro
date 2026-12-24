import { useEffect, useState, useMemo } from "react";
import {
    summarizeNotesHitsound,
    type NoteHitsoundPatch,
} from "../core/hitsounds";
import type { ChartFormat, Note } from "../core/model";
import {
    ArrowLeftIcon,
    ArrowRightIcon,
    MirrorIcon,
    MoveHorizontalIcon,
} from "./commonIcons";
import { HitsoundsSection } from "./HitsoundsSection";

const JACK_DIVISORS = [2, 3, 4, 6, 8];
const LN_DIVISORS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];

export type PatternsPanelView = "transform" | "hitsounds";

interface PatternsPanelProps {
    // Compose dock block shows "transform", Hitsounds dock block shows "hitsounds"
    view: PatternsPanelView;
    keyCount: number;
    selectedCount: number;
    notes: readonly Note[];
    selectedIds: ReadonlySet<number>;
    chartFormat: ChartFormat;
    canImportHitsounds: boolean;
    sampleFiles: readonly string[];
    onUpdateHitsound: (patch: NoteHitsoundPatch) => void;
    onClearHitsound: () => void;
    onPreviewSampleFile: (sampleKey: string) => void;
    onPreviewSelectedHitsound: () => void;
    onImportHitsounds: () => void;
    onMirror: () => void;
    onRotate: (delta: -1 | 1) => void;
    onSwapLanes: (laneA: number, laneB: number) => void;
    onShuffle: (avoidMinijacks: boolean, minJackDivisor: number) => void;
    onFullLn: (gapDivisor: number) => void;
    onShortenLn: (stepDivisor: number) => void;
    onToRice: () => void;
}

export function PatternsPanel({
    view,
    keyCount,
    selectedCount,
    notes,
    selectedIds,
    chartFormat,
    canImportHitsounds,
    sampleFiles,
    onUpdateHitsound,
    onClearHitsound,
    onPreviewSampleFile,
    onPreviewSelectedHitsound,
    onImportHitsounds,
    onMirror,
    onRotate,
    onSwapLanes,
    onShuffle,
    onFullLn,
    onShortenLn,
    onToRice,
}: PatternsPanelProps) {
    const [laneA, setLaneA] = useState(0);
    const [laneB, setLaneB] = useState(Math.min(1, Math.max(0, keyCount - 1)));
    const [avoidMinijacks, setAvoidMinijacks] = useState(true);
    const [minJackDivisor, setMinJackDivisor] = useState(4);
    const [lnDivisor, setLnDivisor] = useState(4);
    const subTab = view;
    const hitsoundSummary = useMemo(
        () => summarizeNotesHitsound(notes, selectedIds),
        [notes, selectedIds],
    );

    // Keep swap dropdowns inside bounds when switching keymodes
    useEffect(() => {
        setLaneA((a) => Math.min(a, Math.max(0, keyCount - 1)));
        setLaneB((b) => (keyCount <= 1 ? 0 : Math.min(b, keyCount - 1)));
    }, [keyCount]);

    const disabled = selectedCount === 0;
    const lanes = Array.from({ length: keyCount }, (_, i) => i);

    return (
        <>
            <div className={`panel-hint${disabled ? "" : " active"}`}>
                {disabled
                    ? subTab === "hitsounds"
                        ? "Select notes in the field to assign additions, sample sets, or custom keysounds."
                        : "Select notes in the field (Edit drag or Ctrl+A) to transform patterns."
                    : `${selectedCount} selected ${selectedCount === 1 ? "note" : "notes"} ready.`}
            </div>

            {subTab === "transform" ? (
                <>
                    <section className="panel-section">
                        <h3 className="section-title">Columns</h3>

                        <div className="pattern-grid">
                            <button
                                disabled={disabled || keyCount <= 1}
                                title="Mirror horizontally (Ctrl+H)"
                                onClick={onMirror}
                            >
                                <MirrorIcon size={12} className="icon-inline" />{" "}
                                Mirror
                            </button>
                            <button
                                disabled={disabled || keyCount <= 1}
                                title="Rotate lanes left"
                                onClick={() => onRotate(-1)}
                            >
                                <ArrowLeftIcon
                                    size={12}
                                    className="icon-inline"
                                />{" "}
                                Rot L
                            </button>
                            <button
                                disabled={disabled || keyCount <= 1}
                                title="Rotate lanes right"
                                onClick={() => onRotate(1)}
                            >
                                Rot R{" "}
                                <ArrowRightIcon
                                    size={12}
                                    className="icon-inline"
                                />
                            </button>
                        </div>

                        <div className="swap-row">
                            <select
                                disabled={keyCount <= 1}
                                value={laneA}
                                onChange={(e) =>
                                    setLaneA(Number(e.target.value))
                                }
                            >
                                {lanes.map((i) => (
                                    <option key={i} value={i}>
                                        K{i + 1}
                                    </option>
                                ))}
                            </select>
                            <MoveHorizontalIcon size={12} className="unit" />
                            <select
                                disabled={keyCount <= 1}
                                value={laneB}
                                onChange={(e) =>
                                    setLaneB(Number(e.target.value))
                                }
                            >
                                {lanes.map((i) => (
                                    <option key={i} value={i}>
                                        K{i + 1}
                                    </option>
                                ))}
                            </select>
                            <button
                                disabled={disabled || laneA === laneB}
                                onClick={() => onSwapLanes(laneA, laneB)}
                            >
                                Swap
                            </button>
                        </div>

                        <label
                            className="check-row"
                            title="Avoid moving notes into lanes where the gap would be shorter than the chosen snap"
                        >
                            <input
                                type="checkbox"
                                checked={avoidMinijacks}
                                onChange={(e) =>
                                    setAvoidMinijacks(e.target.checked)
                                }
                            />
                            <span>Avoid minijacks</span>
                        </label>

                        {avoidMinijacks && (
                            <div className="inline-row">
                                <span>Min jack gap</span>
                                <select
                                    value={minJackDivisor}
                                    onChange={(e) =>
                                        setMinJackDivisor(
                                            Number(e.target.value),
                                        )
                                    }
                                >
                                    {JACK_DIVISORS.map((d) => (
                                        <option key={d} value={d}>
                                            1/{d}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <button
                            className="tap-btn"
                            disabled={disabled || keyCount <= 1}
                            onClick={() =>
                                onShuffle(avoidMinijacks, minJackDivisor)
                            }
                        >
                            Shuffle columns
                        </button>
                    </section>

                    <section className="panel-section">
                        <h3 className="section-title">Long Notes</h3>

                        <div className="inline-row">
                            <span>Gap / Step</span>
                            <select
                                value={lnDivisor}
                                onChange={(e) =>
                                    setLnDivisor(Number(e.target.value))
                                }
                            >
                                {LN_DIVISORS.map((d) => (
                                    <option key={d} value={d}>
                                        1/{d}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="pattern-stack">
                            <button
                                disabled={disabled}
                                title="Extend selected notes to the next note in their lane minus the chosen gap"
                                onClick={() => onFullLn(lnDivisor)}
                            >
                                Full LN (FLN)
                            </button>
                            <button
                                disabled={disabled}
                                title="Shorten selected LNs by one step of the chosen snap"
                                onClick={() => onShortenLn(lnDivisor)}
                            >
                                Shorten LNs (-1/{lnDivisor})
                            </button>
                            <button
                                disabled={disabled}
                                title="Convert selected LNs to rice notes (NLN)"
                                onClick={onToRice}
                            >
                                Convert to Rice (NLN)
                            </button>
                        </div>
                    </section>
                </>
            ) : (
                <HitsoundsSection
                    chartFormat={chartFormat}
                    canImport={canImportHitsounds}
                    summary={hitsoundSummary}
                    sampleFiles={sampleFiles}
                    onUpdate={onUpdateHitsound}
                    onClear={onClearHitsound}
                    onPreviewFile={onPreviewSampleFile}
                    onPreviewSelected={onPreviewSelectedHitsound}
                    onImportFiles={onImportHitsounds}
                />
            )}
        </>
    );
}
