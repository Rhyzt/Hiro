import { usePlaybackTime } from "../app/playbackTime";
import { clampRate, MAX_RATE, MIN_RATE } from "../core/settings";
import { NumberField } from "./NumberField";
import type { Chart } from "../core/model";
import type { Player } from "../platform/player";
import { type ChartSection } from "../core/sections";
import {
    formatShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import {
    findBookmarkNear,
    nextBookmark,
    prevBookmark,
} from "../core/timelineOverview";
import { TimelineOverview } from "./TimelineOverview";
import { SnapPicker } from "./SnapPicker";

interface TransportBarProps {
    playing: boolean;
    // Lets the timeline playhead follow the audio clock every frame
    player?: Player;
    canPlay: boolean;
    maxTime: number;
    divisor: number;
    playbackRate: number;
    preservePitch: boolean;
    chart: Chart;
    customSnaps: readonly number[];
    sections?: readonly ChartSection[];
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    onAddCustomSnap: (divisor: number) => void;
    onRemoveCustomSnap: (divisor: number) => void;
    onToggleBookmark: (timeMs?: number) => void;
    onPrevBookmark: () => void;
    onNextBookmark: () => void;
    onTogglePlay: () => void;
    onSeek: (ms: number) => void;
    onDivisorChange: (divisor: number) => void;
    onRateChange: (rate: number) => void;
    onPreservePitchChange: (preserve: boolean) => void;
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

export function TransportBar({
    playing,
    player,
    canPlay,
    maxTime,
    divisor,
    playbackRate,
    preservePitch,
    chart,
    customSnaps,
    sections,
    shortcuts,
    onAddCustomSnap,
    onRemoveCustomSnap,
    onToggleBookmark,
    onPrevBookmark,
    onNextBookmark,
    onTogglePlay,
    onSeek,
    onDivisorChange,
    onRateChange,
    onPreservePitchChange,
}: TransportBarProps) {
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
        return key ? `${base} (${key}: 0.25x steps)` : base;
    }

    return (
        <footer className="transport-bar">
            <button
                className={`play-btn${playing ? " active" : ""}`}
                disabled={!canPlay}
                title={tip(playing ? "Pause" : "Play", "playPause")}
                onClick={(e) => {
                    e.currentTarget.blur();
                    onTogglePlay();
                }}
            >
                {playing ? "❚❚" : "▶"}
            </button>

            <span className="time-readout" title={`${Math.round(time)} ms`}>
                {formatTime(time)}
            </span>

            <TimelineOverview
                chart={chart}
                currentTime={time}
                maxTime={maxTime}
                player={player}
                playing={playing}
                sections={sections}
                onSeek={onSeek}
                onToggleBookmark={(t) => onToggleBookmark(t)}
            />

            <div className="bookmark-group">
                <button
                    className="btn-step"
                    disabled={!hasPrevBm}
                    title={tip("Previous bookmark", "prevBookmark")}
                    onClick={onPrevBookmark}
                >
                    ◀
                </button>
                <button
                    className={`btn-compact bookmark-btn${onBookmark ? " active" : ""}`}
                    title={tip(
                        "Toggle bookmark at current time",
                        "toggleBookmark",
                    )}
                    onClick={() => onToggleBookmark()}
                >
                    ★
                </button>
                <button
                    className="btn-step"
                    disabled={!hasNextBm}
                    title={tip("Next bookmark", "nextBookmark")}
                    onClick={onNextBookmark}
                >
                    ▶
                </button>
            </div>

            <SnapPicker
                divisor={divisor}
                customSnaps={customSnaps}
                onChange={onDivisorChange}
                onAddCustom={onAddCustomSnap}
                onRemoveCustom={onRemoveCustomSnap}
            />

            <div className="transport-sep" />

            <div
                className="transport-group"
                title="Playback speed (0.10x to 3.00x)"
            >
                <span className="transport-label">Rate</span>
                <div className="rate-stepper">
                    <button
                        className="btn-step"
                        disabled={playbackRate <= MIN_RATE}
                        title={rateTip("Decrease", "rateDown")}
                        onClick={() =>
                            onRateChange(clampRate(playbackRate - 0.05))
                        }
                    >
                        ◀
                    </button>
                    <NumberField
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
                        onClick={() =>
                            onRateChange(clampRate(playbackRate + 0.05))
                        }
                    >
                        ▶
                    </button>
                </div>
                <span className="unit">x</span>
                <button
                    className="btn-compact"
                    disabled={playbackRate === 1}
                    title={tip("Reset speed to 1.0x", "rateReset")}
                    onClick={() => onRateChange(1)}
                >
                    1x
                </button>
            </div>

            <label
                className="check-compact"
                title="Shift musical pitch with playback speed (uncheck to preserve original pitch)"
            >
                <input
                    type="checkbox"
                    checked={!preservePitch}
                    onChange={(e) => onPreservePitchChange(!e.target.checked)}
                />
                <span>Pitch</span>
            </label>
        </footer>
    );
}
