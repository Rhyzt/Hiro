import { useId, type ReactNode } from "react";
import { usePlaybackClock, usePlaybackSelector } from "../app/playbackTime";
import { NumberField } from "./NumberField";

const NUDGE_STEPS = [-100, -10, 10, 100];

export interface TimeRangePatch {
    start?: number;
    end?: number;
}

interface TimeRangeEditorProps {
    start: number;
    end: number;
    maxMs: number;
    onChange: (patch: TimeRangePatch) => void;
    onSeek: (ms: number) => void;
    // Extra buttons appended to the "Go Start / Go End" row
    children?: ReactNode;
}

// Start / End editor shared by breaks and sections: ms field, nudges, Here and Go
export function TimeRangeEditor({
    start,
    end,
    maxMs,
    onChange,
    onSeek,
    children,
}: TimeRangeEditorProps) {
    const labelId = useId();
    const playbackClock = usePlaybackClock();
    // Re-renders only when a "Here" button becomes enabled or disabled
    const startHereDisabled = usePlaybackSelector((t) => Math.round(t) >= end);
    const endHereDisabled = usePlaybackSelector((t) => Math.round(t) <= start);
    const now = () => Math.round(playbackClock.getSnapshot());

    return (
        <>
            <div className="inline-row">
                <span id={`${labelId}-start`}>Start</span>
                <div className="unit-input">
                    <NumberField
                        ariaLabelledBy={`${labelId}-start`}
                        unit="ms"
                        value={Math.round(start)}
                        min={0}
                        max={maxMs}
                        step={10}
                        width={76}
                        onChange={(v) => onChange({ start: v })}
                    />
                    <span className="unit">ms</span>
                </div>
            </div>

            <div className="nudge-row">
                {NUDGE_STEPS.map((delta) => (
                    <button
                        key={delta}
                        className="btn-compact"
                        onClick={() => onChange({ start: start + delta })}
                    >
                        {delta > 0 ? `+${delta}` : delta}
                    </button>
                ))}
                <button
                    className="btn-compact"
                    disabled={startHereDisabled}
                    title="Set start to current playback time"
                    onClick={() => onChange({ start: now() })}
                >
                    Here
                </button>
            </div>

            <div className="inline-row">
                <span id={`${labelId}-end`}>End</span>
                <div className="unit-input">
                    <NumberField
                        ariaLabelledBy={`${labelId}-end`}
                        unit="ms"
                        value={Math.round(end)}
                        min={0}
                        max={maxMs}
                        step={10}
                        width={76}
                        onChange={(v) => onChange({ end: v })}
                    />
                    <span className="unit">ms</span>
                </div>
            </div>

            <div className="nudge-row">
                {NUDGE_STEPS.map((delta) => (
                    <button
                        key={delta}
                        className="btn-compact"
                        onClick={() => onChange({ end: end + delta })}
                    >
                        {delta > 0 ? `+${delta}` : delta}
                    </button>
                ))}
                <button
                    className="btn-compact"
                    disabled={endHereDisabled}
                    title="Set end to current playback time"
                    onClick={() => onChange({ end: now() })}
                >
                    Here
                </button>
            </div>

            <div className="nudge-row">
                <button className="btn-compact" onClick={() => onSeek(start)}>
                    Go Start
                </button>
                <button className="btn-compact" onClick={() => onSeek(end)}>
                    Go End
                </button>
                {children}
            </div>
        </>
    );
}
