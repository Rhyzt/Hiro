import { useId, useState } from "react";
import { usePlaybackTime } from "../app/playbackTime";
import { parseSeekInput, type ParsedModTimestamp } from "../core/modTimestamp";
import { clampRate, MAX_RATE, MIN_RATE } from "../core/settings";
import { NumberField } from "./NumberField";
import { chartFormat, type Chart } from "../core/model";
import type { Player } from "../platform/player";
import { type ChartSection } from "../core/sections";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import type { SnapKeybind } from "../core/snapKeybinds";
import {
    findBookmarkNear,
    nextBookmark,
    prevBookmark,
    type DensityColorMode,
} from "../core/timelineOverview";
import { TimelineOverview } from "./TimelineOverview";
import { chartBeatPositionAt, formatBeatPosition } from "../core/beatPosition";
import { SnapPicker } from "./SnapPicker";
import {
    BookmarkIcon,
    MinusIcon,
    NextBookmarkIcon,
    PauseIcon,
    PlayIcon,
    PlusIcon,
    PrevBookmarkIcon,
} from "./commonIcons";

interface TransportBarProps {
    playing: boolean;
    // Lets the timeline playhead follow the audio clock every frame
    player?: Player;
    canPlay: boolean;
    maxTime: number;
    divisor: number;
    playbackRate: number;
    // Step of the rate shortcuts (shown in the tooltips)
    rateStep: number;
    densityColorMode: DensityColorMode;
    chart: Chart;
    customSnaps: readonly number[];
    snapKeybinds: readonly SnapKeybind[];
    sections?: readonly ChartSection[];
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    // Key shown for the Play button: in playtest, the playtest pause
    playKey: string;
    onAddCustomSnap: (divisor: number) => void;
    onRemoveCustomSnap: (divisor: number) => void;
    onToggleBookmark: (timeMs?: number) => void;
    onPrevBookmark: () => void;
    onNextBookmark: () => void;
    onTogglePlay: () => void;
    onSeek: (ms: number) => void;
    // Time typed or osu! timestamp pasted into the time readout
    onGoToTimestamp: (stamp: ParsedModTimestamp) => void;
    onDivisorChange: (divisor: number) => void;
    onRateChange: (rate: number) => void;
}

function formatTime(ms: number): string {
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

// Shows the live time; click it to type a time (mm:ss.mmm, mm:ss or ms) or
// paste an osu! timestamp, which jumps there and selects the listed notes
function TimeReadout({
    time,
    onGoTo,
}: {
    time: number;
    onGoTo: (stamp: ParsedModTimestamp) => void;
}) {
    // null while not editing: the live time is shown
    const [draft, setDraft] = useState<string | null>(null);
    const invalid =
        draft !== null && draft.trim() !== "" && !parseSeekInput(draft);

    function finish(input: HTMLInputElement, text: string | null) {
        const stamp = text === null ? null : parseSeekInput(text);
        setDraft(null);
        input.blur();
        if (stamp) onGoTo(stamp);
    }

    return (
        <input
            type="text"
            className={`time-readout${invalid ? " invalid" : ""}`}
            spellCheck={false}
            value={draft ?? formatTime(time)}
            title={`${Math.round(time)} ms — click to type a time or paste an osu! timestamp`}
            aria-label="Current time"
            onFocus={(e) => {
                setDraft(formatTime(time));
                e.currentTarget.select();
            }}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => {
                const text = e.clipboardData.getData("text");
                if (!parseSeekInput(text)) return;
                e.preventDefault();
                finish(e.currentTarget, text);
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    finish(e.currentTarget, draft);
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    finish(e.currentTarget, null);
                }
            }}
            onBlur={() => setDraft(null)}
        />
    );
}

export function TransportBar({
    playing,
    player,
    canPlay,
    maxTime,
    divisor,
    playbackRate,
    rateStep,
    densityColorMode,
    chart,
    customSnaps,
    snapKeybinds,
    sections,
    shortcuts,
    playKey,
    onAddCustomSnap,
    onRemoveCustomSnap,
    onToggleBookmark,
    onPrevBookmark,
    onNextBookmark,
    onTogglePlay,
    onSeek,
    onGoToTimestamp,
    onDivisorChange,
    onRateChange,
}: TransportBarProps) {
    const labelId = useId();
    const time = usePlaybackTime();
    const onBookmark = findBookmarkNear(chart.bookmarks, time) !== -1;
    const hasPrevBm = prevBookmark(chart.bookmarks, time) !== null;
    const hasNextBm = nextBookmark(chart.bookmarks, time) !== null;

    function tip(label: string, action: ShortcutAction): string {
        const key = formatShortcut(shortcuts[action]);
        return key ? `${label} (${key})` : label;
    }

    function rateTip(verb: string, action: ShortcutAction): string {
        const key = formatShortcut(shortcuts[action]);
        const base = `${verb} rate by 0.05x`;
        return key ? `${base} (${key}: ${rateStep}x steps)` : base;
    }

    return (
        <footer className="transport-bar">
            <button
                className={`play-btn${playing ? " active" : ""}`}
                disabled={!canPlay}
                title={`${playing ? "Pause" : "Play"}${playKey ? ` (${playKey})` : ""}`}
                aria-label={playing ? "Pause" : "Play"}
                onClick={(e) => {
                    e.currentTarget.blur();
                    onTogglePlay();
                }}
            >
                {playing ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
            </button>

            <TimeReadout time={time} onGoTo={onGoToTimestamp} />
            <span
                className="beat-readout"
                title="Measure:beat at the judgment line"
                aria-label="Current measure and beat"
            >
                {formatBeatPosition(chartBeatPositionAt(chart, time))}
            </span>

            <TimelineOverview
                chart={chart}
                currentTime={time}
                maxTime={maxTime}
                player={player}
                playing={playing}
                sections={sections}
                colorMode={densityColorMode}
                onSeek={onSeek}
                onToggleBookmark={(t) => onToggleBookmark(t)}
            />

            <div className="bookmark-group">
                <button
                    className="btn-step"
                    disabled={!hasPrevBm}
                    title={tip("Previous bookmark", "prevBookmark")}
                    aria-label="Previous bookmark"
                    onClick={onPrevBookmark}
                >
                    <PrevBookmarkIcon size={14} />
                </button>
                <button
                    className={`btn-compact bookmark-btn${onBookmark ? " active" : ""}`}
                    aria-label="Toggle bookmark at current time"
                    title={tip(
                        "Toggle bookmark at current time",
                        "toggleBookmark",
                    )}
                    onClick={() => onToggleBookmark()}
                >
                    <BookmarkIcon size={14} className="icon-inline" />
                </button>
                <button
                    className="btn-step"
                    disabled={!hasNextBm}
                    title={tip("Next bookmark", "nextBookmark")}
                    aria-label="Next bookmark"
                    onClick={onNextBookmark}
                >
                    <NextBookmarkIcon size={14} />
                </button>
            </div>

            <SnapPicker
                divisor={divisor}
                customSnaps={customSnaps}
                snapKeybinds={snapKeybinds}
                smGrid={
                    chartFormat(chart) === "sm" || chartFormat(chart) === "ssc"
                }
                onChange={onDivisorChange}
                onAddCustom={onAddCustomSnap}
                onRemoveCustom={onRemoveCustomSnap}
            />

            <div className="transport-sep" />

            <div
                className="transport-group transport-pill"
                title="Playback speed (0.10x to 3.00x)"
            >
                <span id={`${labelId}-rate`} className="transport-label">
                    Rate
                </span>
                <div className="rate-stepper">
                    <button
                        className="btn-step"
                        disabled={playbackRate <= MIN_RATE}
                        title={rateTip("Decrease", "rateDown")}
                        aria-label="Decrease rate"
                        onClick={() =>
                            onRateChange(clampRate(playbackRate - 0.05))
                        }
                    >
                        <MinusIcon size={12} />
                    </button>
                    <NumberField
                        ariaLabelledBy={`${labelId}-rate`}
                        unit="x"
                        value={playbackRate}
                        min={MIN_RATE}
                        max={MAX_RATE}
                        step={0.05}
                        width={54}
                        onChange={(v) => onRateChange(clampRate(v))}
                    />
                    <button
                        className="btn-step"
                        disabled={playbackRate >= MAX_RATE}
                        title={rateTip("Increase", "rateUp")}
                        aria-label="Increase rate"
                        onClick={() =>
                            onRateChange(clampRate(playbackRate + 0.05))
                        }
                    >
                        <PlusIcon size={12} />
                    </button>
                </div>
                <span className="unit">x</span>
            </div>
        </footer>
    );
}
