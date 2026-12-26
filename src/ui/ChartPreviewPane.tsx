import { useEffect, useMemo, useRef, useState } from "react";
import {
    advanceSilentPreview,
    chartPreviewSpan,
} from "../core/chartPreview";
import { formatShortcut, type ShortcutCombo } from "../core/keybinds";
import type { LibraryMapEntry } from "../core/library";
import type { Chart } from "../core/model";
import {
    createPlaytestState,
    DEFAULT_PLAYTEST_WINDOWS,
    stepPlaytestAuto,
} from "../core/playtest";
import { defaultPlaytestHud, type PlaytestHudLayout } from "../core/playtestHud";
import { buildSmScrollTrack } from "../core/smScroll";
import { buildChartSvTrack } from "../core/smTiming";
import type { DensityColorMode } from "../core/timelineOverview";
import { VisualClock } from "../core/visualClock";
import type { AudioPreviewPlayer } from "../platform/audioPreview";
import { loadChartPreview } from "../platform/chartPreviewLoader";
import { detectAudioPrimingMs } from "../platform/tauriFs";
import { LaneLights } from "../render/laneLights";
import { drawPlaytestField } from "../render/playtest";
import type { SkinRenderContext } from "../render/skinDraw";
import { TimelineOverview } from "./TimelineOverview";
import { CloseIcon } from "./commonIcons";

// Moving quickly through the list only loads the chart it stops at
const LOAD_DELAY_MS = 150;
// A longer step than this is a jump, not playback
const JUMP_MS = 1000;

// The preview only shows the playfield
const HIDDEN_HUD: PlaytestHudLayout = (() => {
    const hud = defaultPlaytestHud();
    for (const el of Object.values(hud)) el.visible = false;
    return hud;
})();

// How the playtest looks, and what the preview needs per difficulty
export interface ChartPreviewSettings {
    shortcut: ShortcutCombo | null;
    skin: SkinRenderContext;
    pxPerMs: number;
    upscroll: boolean;
    svOn: boolean;
    fieldOpacity: number;
    densityColorMode: DensityColorMode;
    laneWidthFor: (keyCount: number) => number | undefined;
    judgementLineFor: (keyCount: number) => boolean;
    audioOffsetFor: (diff: LibraryMapEntry) => number;
}

interface ChartPreviewPaneProps {
    title: string;
    diff: LibraryMapEntry;
    settings: ChartPreviewSettings;
    audio: AudioPreviewPlayer;
    // Audio preview of this difficulty
    audioStatus: "idle" | "loading" | "playing" | "unavailable";
    // File that sounds, or null
    audioPath: string | null;
    closing: boolean;
    onClose: () => void;
}

type LoadState =
    | { status: "loading" }
    | { status: "ready"; chart: Chart }
    | { status: "error"; message: string };

// Auto-played playfield of the selected difficulty, over the detail panel
export function ChartPreviewPane({
    title,
    diff,
    settings,
    audio,
    audioStatus,
    audioPath,
    closing,
    onClose,
}: ChartPreviewPaneProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [load, setLoad] = useState<LoadState>({ status: "loading" });
    const [primingMs, setPrimingMs] = useState(0);
    const firstLoadRef = useRef(true);

    const { mapPath, chartIndex, keyCount, diffName, modifiedMs } = diff;
    useEffect(() => {
        setLoad({ status: "loading" });
        const controller = new AbortController();
        const { signal } = controller;
        const timer = window.setTimeout(
            () => {
                firstLoadRef.current = false;
                loadChartPreview(
                    { mapPath, chartIndex, keyCount, diffName },
                    signal,
                )
                    .then((chart) => {
                        if (!signal.aborted) setLoad({ status: "ready", chart });
                    })
                    .catch((e: unknown) => {
                        if (signal.aborted) return;
                        setLoad({
                            status: "error",
                            message: e instanceof Error ? e.message : String(e),
                        });
                    });
            },
            firstLoadRef.current ? 0 : LOAD_DELAY_MS,
        );
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [mapPath, chartIndex, keyCount, diffName, modifiedMs]);

    // Same MP3 compensation as opening a StepMania map
    const isStepMania = /\.(sm|ssc)$/i.test(mapPath);
    useEffect(() => {
        setPrimingMs(0);
        if (!isStepMania || audioStatus !== "playing" || !audioPath) return;
        if (!audioPath.toLowerCase().endsWith(".mp3")) return;
        let cancelled = false;
        void detectAudioPrimingMs(audioPath).then((ms) => {
            if (!cancelled) setPrimingMs(Math.max(0, ms));
        });
        return () => {
            cancelled = true;
        };
    }, [audioPath, audioStatus, isStepMania, mapPath]);

    const chart = load.status === "ready" ? load.chart : null;
    const scene = useMemo(() => {
        if (!chart) return null;
        const span = chartPreviewSpan(chart);
        return {
            chart,
            span,
            svTrack:
                settings.svOn && !chart.smTiming
                    ? buildChartSvTrack(chart, span.endMs)
                    : undefined,
            smScroll:
                settings.svOn && chart.smTiming
                    ? buildSmScrollTrack(chart.smTiming, span.endMs)
                    : undefined,
        };
    }, [chart, settings.svOn]);

    const live = {
        mapPath,
        scene,
        settings,
        audioStatus,
        offsetMs: settings.audioOffsetFor(diff) - primingMs,
    };
    const liveRef = useRef(live);
    liveRef.current = live;

    // Song position on screen, for the frame loop and the density bar
    const songMsRef = useRef(0);
    const [playhead] = useState(() => ({
        visualTimeMs: () => songMsRef.current,
    }));
    // Section picked while the audio was not playing: it starts from there
    const pendingSeekRef = useRef<number | null>(null);

    function seek(ms: number) {
        songMsRef.current = ms;
        if (audioStatus === "playing" && audio.positionMs(mapPath) !== null) {
            audio.seek(ms + live.offsetMs);
        } else {
            pendingSeekRef.current = ms;
        }
    }

    useEffect(() => {
        let raf = 0;
        let shown: Chart | null = null;
        // Song position of the last frame drawn
        let lastMs = 0;
        let lastPerf = performance.now();
        let state: ReturnType<typeof createPlaytestState> | null = null;
        const pulses = new Map<number, number>();
        const laneLights = new LaneLights();
        const clock = new VisualClock();

        function frame(now: number) {
            raf = requestAnimationFrame(frame);
            const elapsed = now - lastPerf;
            lastPerf = now;

            const canvas = canvasRef.current;
            const ctx = canvas?.getContext("2d");
            if (!canvas || !ctx) return;
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            const dpr = window.devicePixelRatio || 1;
            const pw = Math.round(width * dpr);
            const ph = Math.round(height * dpr);
            if (canvas.width !== pw || canvas.height !== ph) {
                canvas.width = pw;
                canvas.height = ph;
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            const { mapPath, scene, settings, audioStatus, offsetMs } =
                liveRef.current;
            if (!scene) {
                shown = null;
                ctx.clearRect(0, 0, width, height);
                return;
            }

            let songMs = songMsRef.current;
            if (shown !== scene.chart) {
                songMs = scene.span.startMs;
                pendingSeekRef.current = null;
                state = null;
            }
            shown = scene.chart;
            let audioMs =
                audioStatus === "playing" ? audio.positionMs(mapPath) : null;
            if (audioMs !== null && pendingSeekRef.current !== null) {
                audio.seek(pendingSeekRef.current + offsetMs);
                pendingSeekRef.current = null;
                audioMs = audio.positionMs(mapPath);
            }
            if (audioMs !== null) {
                songMs = clock.at(audioMs / 1000, now) * 1000 - offsetMs;
            } else if (audioStatus === "unavailable") {
                songMs = advanceSilentPreview(songMs, elapsed, scene.span);
            }
            songMsRef.current = songMs;

            // Rebuilt for another chart and after a jump (the audio starting
            // or looping, or a click on the density bar)
            if (
                state === null ||
                songMs < lastMs - 30 ||
                songMs > lastMs + JUMP_MS
            ) {
                state = createPlaytestState(
                    scene.chart,
                    songMs,
                    DEFAULT_PLAYTEST_WINDOWS,
                );
                pulses.clear();
            }
            lastMs = songMs;
            const auto = stepPlaytestAuto(state, songMs, pulses);
            const keys = scene.chart.keyCount;
            drawPlaytestField(
                ctx,
                scene.chart,
                state,
                {
                    currentTime: songMs,
                    pxPerMs: settings.pxPerMs,
                    upscroll: settings.upscroll,
                    svTrack: scene.svTrack,
                    smScroll: scene.smScroll,
                    heldLanes: auto.activeLanes,
                    laneLights: laneLights.update(auto.activeLanes, now),
                    lightClockMs: now,
                    keyLabels: [],
                    skin: settings.skin,
                    preferredLaneWidth: settings.laneWidthFor(keys),
                    fieldOpacity: settings.fieldOpacity,
                    judgementLine: settings.judgementLineFor(keys),
                    hud: HIDDEN_HUD,
                },
                width,
                height,
            );
        }
        raf = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(raf);
    }, [audio]);

    const closeKeys = [formatShortcut(settings.shortcut), "Esc"]
        .filter(Boolean)
        .join(" / ");
    const status =
        load.status === "loading"
            ? "Loading chart…"
            : load.status === "error"
              ? null
              : audioStatus === "unavailable"
                ? "Audio not available: playing without sound"
                : audioStatus === "loading"
                  ? "Loading audio…"
                  : audioStatus === "idle"
                    ? "Stopped · Space to play"
                    : "Playing · Space to stop";

    return (
        <section
            className={`chart-preview${closing ? " closing" : ""}`}
            aria-label="Map preview"
        >
            <header className="chart-preview-head">
                <div className="chart-preview-names">
                    <span className="chart-preview-title">{title}</span>
                    <span className="chart-preview-diff">
                        <span className="lib-badge key">{keyCount}K</span> [
                        {diffName}]
                    </span>
                </div>
                <button
                    className="btn"
                    title={`Close the map preview (${closeKeys})`}
                    aria-label="Close the map preview"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onClose();
                    }}
                >
                    <CloseIcon size={12} className="icon-inline" />
                </button>
            </header>
            <div className="chart-preview-stage">
                <canvas ref={canvasRef} className="chart-preview-canvas" />
                {load.status === "error" && (
                    <div className="chart-preview-error" role="alert">
                        This chart could not be previewed: {load.message}
                    </div>
                )}
            </div>
            <div className="chart-preview-timeline">
                {scene && (
                    <TimelineOverview
                        chart={scene.chart}
                        currentTime={0}
                        maxTime={scene.span.endMs}
                        player={playhead}
                        playing
                        colorMode={settings.densityColorMode}
                        onSeek={seek}
                    />
                )}
            </div>
            <footer className="chart-preview-foot">
                <span>{status}</span>
                <span className="chart-preview-keys">
                    ↑↓ difficulty · Shift+↑↓ set · {closeKeys} to close
                </span>
            </footer>
        </section>
    );
}
