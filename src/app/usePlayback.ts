import {
    useEffect,
    useRef,
    type Dispatch,
    type RefObject,
    type SetStateAction,
} from "react";
import { noteEnd, type Chart } from "../core/model";
import type { Settings } from "../core/settings";
import { chartGridPoints } from "../core/smGrid";
import { stepPlaybackBeats, stepSnap } from "../core/timing";
import {
    nextBookmark,
    nextTimingPointTime,
    prevBookmark,
    prevTimingPointTime,
    toggleBookmark,
} from "../core/timelineOverview";
import { clampZoom } from "../core/view";
import { startBackgroundTicker } from "../platform/backgroundTicker";
import type { ClickScheduler } from "../platform/clicks";
import type { MetronomeScheduler } from "../platform/metronome";
import type { Player } from "../platform/player";
import type { PlaybackClock } from "./playbackClock";
import type { EditorSideMode, Session } from "./storage";
import type { UseChartSessionResult } from "./useChartSession";

// Pause / resume of the running playtest (set by PlaytestPane)
export interface PlaytestPauseHandle {
    // Pauses a running playtest or resumes a paused one; false when there
    // is nothing to toggle (e.g. the song ended)
    togglePause: () => boolean;
}

export interface UsePlaybackOptions {
    player: Player;
    clicker: ClickScheduler;
    metronome: MetronomeScheduler;
    session: Session | null;
    // The song is still decoding after the editor was shown
    audioLoading: boolean;
    chart: Chart;
    settings: Settings;
    setSettings: Dispatch<SetStateAction<Settings>>;
    clock: PlaybackClock;
    playing: boolean;
    setPlaying: Dispatch<SetStateAction<boolean>>;
    divisor: number;
    maxTime: number;
    effectiveAudioOffset: number;
    setSeekVersion: Dispatch<SetStateAction<number>>;
    setPlaytestRun: Dispatch<
        SetStateAction<{
            startTimeMs: number;
            runId: number;
            startPaused?: boolean;
        }>
    >;
    edit: UseChartSessionResult["edit"];
    startPlaytest: (fromMs: number) => void;
    showStageToast: (text: string, kind?: "ok" | "warn") => void;
    refs: {
        sideModeRef: RefObject<EditorSideMode>;
        chartRef: RefObject<Chart>;
        clicksOnRef: RefObject<boolean>;
        mapHitsoundsOnRef: RefObject<boolean>;
        metronomeOnRef: RefObject<boolean>;
        clickOffsetRef: RefObject<number>;
        playtestPauseRef: RefObject<PlaytestPauseHandle | null>;
    };
}

export interface UsePlaybackResult {
    togglePlay: () => void;
    seek: (ms: number) => void;
    seekAndPause: (ms: number) => void;
    // Moves to `ms` and plays from there (not in playtest)
    playFrom: (ms: number) => void;
    toggleBookmarkAt: (ms?: number) => void;
    jumpBookmark: (direction: -1 | 1) => void;
    jumpTimingPoint: (direction: -1 | 1) => void;
    seekToEnd: () => void;
    scrollStep: (direction: 1 | -1) => void;
    wheelScroll: (direction: 1 | -1) => void;
    zoomStep: (direction: 1 | -1) => void;
}

export function usePlayback(options: UsePlaybackOptions): UsePlaybackResult {
    const {
        player,
        clicker,
        metronome,
        session,
        audioLoading,
        chart,
        settings,
        setSettings,
        clock,
        playing,
        setPlaying,
        divisor,
        maxTime,
        effectiveAudioOffset,
        setSeekVersion,
        setPlaytestRun,
        edit,
        startPlaytest,
        showStageToast,
    } = options;
    // Latest toast callback for the player's stalled-output handler
    const showStageToastRef = useRef(showStageToast);
    showStageToastRef.current = showStageToast;
    // Read when seeking: some callers keep a seek from an older render
    const maxTimeRef = useRef(maxTime);
    maxTimeRef.current = maxTime;
    const {
        sideModeRef,
        chartRef,
        clicksOnRef,
        mapHitsoundsOnRef,
        metronomeOnRef,
        clickOffsetRef,
        playtestPauseRef,
    } = options.refs;

    // At the very end (of the notes, without a song), Play starts again from
    // the beginning
    function isSongEnd(ms: number): boolean {
        return ms >= maxTime - 50;
    }

    function togglePlay() {
        if (session === null || audioLoading) return; // no audio (yet)
        if (sideModeRef.current === "playtest") {
            // Same pause as the playtest's own key, so the run keeps its
            // score and stops judging while paused
            if (playtestPauseRef.current?.togglePause()) return;
            const now = clock.getNow();
            startPlaytest(isSongEnd(now) ? 0 : now);
            return;
        }
        if (playing) {
            player.pause();
            clock.publish(player.timeMs());
            setPlaying(false);
        } else {
            const time = clock.getSnapshot();
            const from = isSongEnd(time) ? 0 : time;
            player.play(from);
            clicker.reset(from);
            metronome.reset();
            clock.publish(from);
            setPlaying(true);
        }
    }

    // The song (or the notes, while there is no audio) is as far as the
    // position goes: past it the player stops at its end, so the editor and
    // the sound would no longer be at the same moment
    function clampPosition(ms: number): number {
        return Math.min(Math.max(ms, 0), maxTimeRef.current);
    }

    // Moves the editor and the sound to the same moment
    function seek(target: number) {
        const ms = clampPosition(target);
        clock.publish(ms);
        setSeekVersion((v) => v + 1);
        if (sideModeRef.current === "playtest") {
            setPlaytestRun((prev) => ({
                startTimeMs: ms,
                runId: prev.runId + 1,
            }));
            return;
        }
        player.seek(ms);
        clicker.reset(ms);
        metronome.reset();
    }

    // Moves to `target` and stays paused there: stops the preview, and in
    // playtest restarts the run at `target` without playing it (Play resumes)
    function seekAndPause(target: number) {
        const ms = clampPosition(target);
        if (sideModeRef.current === "playtest") {
            clock.publish(ms);
            setSeekVersion((v) => v + 1);
            setPlaytestRun((prev) => ({
                startTimeMs: ms,
                runId: prev.runId + 1,
                startPaused: true,
            }));
            return;
        }
        if (playing) {
            player.pause();
            setPlaying(false);
        }
        seek(ms);
    }

    function playFrom(ms: number) {
        if (sideModeRef.current === "playtest") return;
        seek(ms);
        if (!playing) togglePlay();
    }

    function toggleBookmarkAt(ms?: number) {
        const target = ms !== undefined ? ms : clock.getNow();
        edit((c) => toggleBookmark(c, target));
    }

    function jumpBookmark(direction: -1 | 1) {
        const current = clock.getNow();
        const target =
            direction < 0
                ? prevBookmark(chartRef.current.bookmarks, current)
                : nextBookmark(chartRef.current.bookmarks, current);
        if (target !== null) seek(target);
    }

    function jumpTimingPoint(direction: -1 | 1) {
        const current = clock.getNow();
        const points = chartRef.current.timingPoints;
        const target =
            direction < 0
                ? prevTimingPointTime(points, current)
                : nextTimingPointTime(points, current);
        if (target !== null) seek(target);
    }

    // End of the map: the end of its last note, or of the song with no notes
    function seekToEnd() {
        const notes = chartRef.current.notes;
        if (notes.length === 0) {
            seek(maxTime);
            return;
        }
        seek(notes.reduce((max, n) => Math.max(max, noteEnd(n)), 0));
    }

    // Paused: steps one active snap line. Playing + Fast scroll: steps multiples of 1/1 beat.
    function scrollStep(direction: 1 | -1) {
        const current = clock.getNow();
        const grid = chartGridPoints(chart);
        const target =
            player.playing && settings.fastScrollOnPlay
                ? stepPlaybackBeats(
                      grid,
                      current,
                      settings.fastScrollBeats,
                      direction,
                      settings.playbackRate,
                  )
                : stepSnap(grid, current, divisor, direction);
        seek(Math.min(Math.max(target, 0), maxTime));
    }

    function wheelScroll(direction: 1 | -1) {
        scrollStep(
            settings.invertScroll ? (direction === 1 ? -1 : 1) : direction,
        );
    }

    function zoomStep(direction: 1 | -1) {
        setSettings((prev) => {
            const factor = direction > 0 ? 1.1 : 1 / 1.1;
            const pxPerMs = clampZoom(
                Math.round(prev.pxPerMs * factor * 100) / 100,
            );
            return pxPerMs === prev.pxPerMs ? prev : { ...prev, pxPerMs };
        });
    }

    // The song reached its end
    useEffect(() => {
        player.onEnded = () => {
            setPlaying(false);
            clock.publish(player.durationMs);
        };
        // The audio output stopped and could not be resumed: the player
        // already paused where the sound stopped
        player.onStalled = () => {
            clock.publish(player.timeMs());
            setPlaying(false);
            clicker.reset(player.timeMs());
            metronome.reset();
            showStageToastRef.current(
                "Audio output stopped. Check your audio device.",
                "warn",
            );
        };
    }, [player, clock, clicker, metronome]);

    useEffect(() => {
        player.setRate(settings.playbackRate);
        if (player.playing) {
            clicker.reset(player.timeMs());
            metronome.reset();
        }
    }, [player, clicker, metronome, settings.playbackRate]);

    useEffect(() => {
        player.setPreservePitch(settings.preservePitch);
        if (player.playing) {
            clicker.reset(player.timeMs());
            metronome.reset();
        }
    }, [player, clicker, metronome, settings.preservePitch]);

    useEffect(() => {
        if (player.playing) {
            clicker.reset(player.timeMs());
            metronome.reset();
        }
    }, [player, clicker, metronome, settings.clickOffsetMs]);

    useEffect(() => {
        player.setAudioOffset(effectiveAudioOffset);
        if (player.playing) {
            clicker.reset(player.timeMs());
            metronome.reset();
        }
    }, [player, clicker, metronome, effectiveAudioOffset]);

    // If notes change while playing (edit, undo, redo), reschedule upcoming clicks
    useEffect(() => {
        if (!player.playing) return;
        clicker.reset(player.timeMs());
        metronome.reset();
    }, [chart.notes, player, clicker, metronome]);

    useEffect(() => {
        if (session === null) return;
        void clicker.ensureChartHitsounds(chart);
    }, [
        session?.mapPath,
        chart.notes,
        chart.timingPoints,
        chart.svPoints,
        clicker,
    ]);

    useEffect(() => {
        if (!player.playing) return;
        clicker.reset(player.timeMs());
    }, [settings.mapHitsoundsOn, player, clicker]);

    // While playing, keep hitsounds & metronome scheduled via a lightweight timer
    // (off the rAF compositor) and publish the time to subscribers at ~12 Hz.
    // Field drives its own canvas directly at full maxFps from `player`.
    // The timer ticks from a worker so clicks keep sounding while the window
    // is minimized; the time is not published then (nothing is visible, and
    // the first visible tick publishes it again).
    useEffect(() => {
        if (!playing) return;
        let lastUiSync = performance.now();
        const stopTicker = startBackgroundTicker(16, () => {
            if (!player.playing) return;
            const songMs = player.timeMs();
            if (clicksOnRef.current) {
                clicker.tick(
                    chartRef.current,
                    clickOffsetRef.current,
                    mapHitsoundsOnRef.current,
                );
            }
            if (metronomeOnRef.current) {
                metronome.tick(
                    chartGridPoints(chartRef.current),
                    clickOffsetRef.current,
                );
            }
            const now = performance.now();
            if (now - lastUiSync >= 85 && !document.hidden) {
                lastUiSync = now;
                clock.publish(songMs);
            }
        });
        return () => {
            stopTicker();
            clicker.reset(0);
            metronome.reset();
        };
    }, [playing, player, clicker, metronome, clock]);

    return {
        togglePlay,
        seek,
        seekAndPause,
        playFrom,
        toggleBookmarkAt,
        jumpBookmark,
        jumpTimingPoint,
        seekToEnd,
        scrollStep,
        wheelScroll,
        zoomStep,
    };
}
