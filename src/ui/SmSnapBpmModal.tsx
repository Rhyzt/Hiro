import { useId, useMemo, useState } from "react";
import type { Chart } from "../core/model";
import { formatSnapDivisor } from "../core/snaps";
import {
    planSmSnapBpmSegment,
    SNAP_BPM_MAX_MEASURES,
    type SmSnapBpmPlan,
} from "../core/smTimingEdit";
import { Modal } from "./Modal";
import { NumberField } from "./NumberField";

export interface SmSnapBpmChoice {
    plan: SmSnapBpmPlan;
    // .ssc sharing its timing with other charts: give this chart its own
    enableSplitTiming: boolean;
    // "Insert and don't ask again"
    dontAskAgain: boolean;
}

interface SmSnapBpmModalProps {
    chart: Chart;
    format: "sm" | "ssc";
    divisor: number;
    // Cursor time when the snap was picked (the segment starts on its row)
    cursorMs: number;
    // Playable charts in the file (others share the song timing)
    fileChartCount: number;
    onCancel: () => void;
    onInsert: (choice: SmSnapBpmChoice) => void;
}

function formatBpm(bpm: number): string {
    return String(Math.round(bpm * 1000) / 1000);
}

// Asks before inserting the BPM segment that makes a snap StepMania cannot
// store (1/5, 1/11, 1/32...) save exactly. Esc / Cancel keep the old snap.
export function SmSnapBpmModal({
    chart,
    format,
    divisor,
    cursorMs,
    fileChartCount,
    onCancel,
    onInsert,
}: SmSnapBpmModalProps) {
    const labelId = useId();
    const [measures, setMeasures] = useState(1);
    const sharedTiming =
        fileChartCount > 1 && !(chart.smTiming?.splitTiming ?? false);
    const [enableSplitTiming, setEnableSplitTiming] = useState(true);

    const result = useMemo(
        () => planSmSnapBpmSegment(chart, cursorMs, divisor, measures),
        [chart, cursorMs, divisor, measures],
    );
    const plan = result.ok ? result.plan : null;
    const label = formatSnapDivisor(divisor);
    const others = fileChartCount - 1;
    const willDrift =
        sharedTiming && (format === "sm" || !enableSplitTiming);

    function insert(dontAskAgain: boolean) {
        if (!plan) return;
        onInsert({
            plan,
            enableSplitTiming: format === "ssc" && sharedTiming && enableSplitTiming,
            dontAskAgain,
        });
    }

    return (
        <Modal
            ariaLabel={`Insert BPM change for ${label}`}
            closeOnBackdrop={false}
            onClose={onCancel}
            style={{ width: "min(480px, 94vw)" }}
        >
            <h3 className="batch-modal-title">
                {label} needs a BPM change
            </h3>

            {plan ? (
                <p>
                    StepMania can&apos;t store {label}. Hiro will insert a BPM
                    change (<strong>{formatBpm(plan.baseBpm)}</strong> →{" "}
                    <strong>{formatBpm(plan.newBpm)}</strong>) for{" "}
                    {plan.measures}{" "}
                    {plan.measures === 1 ? "measure" : "measures"} starting at
                    the cursor. Place {label} notes there with{" "}
                    <strong>{formatSnapDivisor(plan.placeDivisor)}</strong>;
                    every other note keeps its time.
                </p>
            ) : (
                <p>StepMania can&apos;t store {label}.</p>
            )}

            <div className="inline-row">
                <span id={`${labelId}-measures`}>Measures</span>
                <NumberField
                    ariaLabelledBy={`${labelId}-measures`}
                    value={measures}
                    min={1}
                    max={SNAP_BPM_MAX_MEASURES}
                    step={1}
                    width={56}
                    onChange={(v) =>
                        setMeasures(
                            Math.min(
                                SNAP_BPM_MAX_MEASURES,
                                Math.max(1, Math.round(v)),
                            ),
                        )
                    }
                />
            </div>

            {!result.ok && (
                <div className="panel-hint danger-hint">{result.reason}</div>
            )}

            {plan && plan.offGridNotes > 0 && (
                <div className="panel-hint danger-hint">
                    {plan.offGridNotes} existing{" "}
                    {plan.offGridNotes === 1 ? "note" : "notes"} in this range
                    will no longer sit on a StepMania row and will move
                    slightly when saved.
                </div>
            )}

            {format === "ssc" && sharedTiming && (
                <label className="check-row">
                    <input
                        type="checkbox"
                        checked={enableSplitTiming}
                        onChange={(e) => setEnableSplitTiming(e.target.checked)}
                    />
                    <span>
                        Give this chart its own timing (split timing) so the
                        other {others} {others === 1 ? "chart is" : "charts are"}{" "}
                        not affected
                    </span>
                </label>
            )}

            {willDrift && (
                <div className="panel-hint danger-hint">
                    This file has {fileChartCount} charts sharing one timing:
                    the other {others} {others === 1 ? "chart" : "charts"} will
                    play out of sync inside the segment and shifted after it.
                </div>
            )}

            {plan && (
                <div className="panel-hint">
                    {format === "ssc"
                        ? "A #SCROLLS change keeps the scroll speed the same for players using XMod."
                        : `Players using XMod will see this part scroll ×${formatBpm(plan.multiplier)} (CMod is not affected).`}
                </div>
            )}

            <div className="modal-actions">
                <button onClick={onCancel}>Cancel</button>
                <button disabled={!plan} onClick={() => insert(true)}>
                    Insert and don&apos;t ask again
                </button>
                <button
                    className="btn-primary"
                    data-autofocus
                    disabled={!plan}
                    onClick={() => insert(false)}
                >
                    Insert BPM
                </button>
            </div>
        </Modal>
    );
}
