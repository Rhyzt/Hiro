import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { chartFormat, type Chart, type ChartFormat, type Note } from "../core/model";
import type { PlaytestPauseHandle } from "../app/usePlayback";

import {
    formatShortcut,
    keyLabel,
    laneForKey,
    matchesShortcut,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import type { HudElementLayout } from "../core/hudLayout";
import {
    PLAYTEST_HUD_ELEMENTS,
    PLAYTEST_HUD_LABELS,
    playtestHudBoxes,
    type PlaytestHudElementId,
    type PlaytestHudLayout,
} from "../core/playtestHud";
import { computeFieldLayout, fieldLeft, rateScrollSpeed } from "../core/view";
import { HudHandles, type HudHandleBox } from "./HudHandles";
import type { SkinRenderContext } from "../render/skinDraw";
import {
    advancePlaytest,
    clampPlaytestSpeed,
    createPlaytestState,
    DEFAULT_PLAYTEST_WINDOWS,
    mapJudgmentPreset,
    pressPlaytestLane,
    releasePlaytestLane,
    resolvePlaytestWindows,
    sanitizeJudgmentWindows,
    scaleWindowsForRate,
    syncPlaytestChart,
    type JudgmentWindows,
    type PlaytestJudgmentMode,
    type PlaytestState,
    stepPlaytestAuto,
} from "../core/playtest";
import { buildSmScrollTrack } from "../core/smScroll";
import { buildChartSvTrack } from "../core/smTiming";
import { isModalLayerOpen } from "../app/modalLayer";
import { MAX_EVENT_AGE_MS, type Player } from "../platform/player";
import { LaneLights } from "../render/laneLights";
import { drawPlaytestField, playtestAccuracyWidth } from "../render/playtest";
import { FieldAnchorHandle } from "./FieldAnchorHandle";
import { NumberField } from "./NumberField";

const WINDOW_FIELDS: readonly {
    key: keyof JudgmentWindows;
    label: string;
}[] = [
    { key: "max", label: "MAX" },
    { key: "w300", label: "300" },
    { key: "w200", label: "200" },
    { key: "w100", label: "100" },
    { key: "w50", label: "50" },
    { key: "miss", label: "MISS" },
];

export interface PlaytestBarProps {
    playbackRate: number;
    pxPerMs: number;
    svOn: boolean;
    judgmentMode: PlaytestJudgmentMode;
    customWindows: JudgmentWindows;
    mapOd: number;
    // Format of the open map: picks the windows of the "mapOd" mode
    mapFormat: ChartFormat;
    startTimeMs: number;
    hitsoundsOn: boolean;
    autoOn: boolean;
    onToggleAuto: () => void;
    onToggleHitsounds: (enabled: boolean) => void;
    onChangeSpeed: (pxPerMs: number) => void;
    onToggleSv: (enabled: boolean) => void;
    onChangeJudgmentMode: (mode: PlaytestJudgmentMode) => void;
    onChangeCustomWindows: (windows: JudgmentWindows) => void;
    onRestart: (fromMs: number) => void;
    onExit: () => void;
}

export function PlaytestBar({
    playbackRate,
    pxPerMs,
    svOn,
    judgmentMode,
    customWindows,
    mapOd,
    mapFormat,
    startTimeMs,
    hitsoundsOn,
    autoOn,
    onToggleAuto,
    onToggleHitsounds,
    onChangeSpeed,
    onToggleSv,
    onChangeJudgmentMode,
    onChangeCustomWindows,
    onRestart,
    onExit,
}: PlaytestBarProps) {
    const judgeMenuRef = useRef<HTMLDivElement>(null);
    const [judgeOpen, setJudgeOpen] = useState(false);

    const activeWindows = useMemo(
        () =>
            resolvePlaytestWindows(
                judgmentMode,
                customWindows,
                mapOd,
                mapFormat,
            ),
        [judgmentMode, customWindows, mapOd, mapFormat],
    );
    const mapPresetLabel = mapJudgmentPreset(mapFormat, mapOd).label;

    useEffect(() => {
        if (!judgeOpen) return;
        function onMouseDown(e: MouseEvent) {
            if (!judgeMenuRef.current?.contains(e.target as Node)) {
                setJudgeOpen(false);
            }
        }
        window.addEventListener("mousedown", onMouseDown);
        return () => window.removeEventListener("mousedown", onMouseDown);
    }, [judgeOpen]);

    function updateCustomWindow(key: keyof JudgmentWindows, val: number) {
        const next = sanitizeJudgmentWindows({
            ...customWindows,
            [key]: val,
        });
        onChangeCustomWindows(next);
        if (judgmentMode !== "custom") onChangeJudgmentMode("custom");
    }

    const judgeLabel =
        judgmentMode === "default"
            ? "OD8"
            : judgmentMode === "mapOd"
              ? mapPresetLabel
              : "Custom";

    return (
        <div
            className="stage-mode-bar"
            role="toolbar"
            aria-label="Playtest controls"
        >
            <div className="side-pane-left">
                <span className="pill accent">PLAYTEST</span>
                <span className="side-pane-meta">
                    {playbackRate.toFixed(2)}x
                </span>
            </div>

            <div className="side-pane-controls">
                <div
                    className="rate-stepper"
                    title="Playtest scroll speed (F3 / F4)"
                >
                    <button
                        className="btn-step"
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onChangeSpeed(clampPlaytestSpeed(pxPerMs - 0.05));
                        }}
                    >
                        −
                    </button>
                    <span className="side-speed-val">{pxPerMs.toFixed(2)}</span>
                    <button
                        className="btn-step"
                        onClick={(e) => {
                            e.currentTarget.blur();
                            onChangeSpeed(clampPlaytestSpeed(pxPerMs + 0.05));
                        }}
                    >
                        +
                    </button>
                </div>

                <div className="judge-anchor" ref={judgeMenuRef}>
                    <button
                        className={`btn-compact${judgeOpen ? " active-seg" : ""}`}
                        title="Configure playtest judgment windows (ms)"
                        onClick={(e) => {
                            e.currentTarget.blur();
                            setJudgeOpen((o) => !o);
                        }}
                    >
                        Judge: {judgeLabel}
                    </button>
                    {judgeOpen && (
                        <div className="judge-popover">
                            <div className="section-header-row">
                                <span className="section-title">
                                    Judgment (ms)
                                </span>
                                <button
                                    className="btn-compact"
                                    onClick={() => {
                                        onChangeCustomWindows({
                                            ...DEFAULT_PLAYTEST_WINDOWS,
                                        });
                                        onChangeJudgmentMode("default");
                                    }}
                                >
                                    Reset
                                </button>
                            </div>

                            <div className="sub-tabs three">
                                <button
                                    className={`sub-tab accent${
                                        judgmentMode === "default"
                                            ? " active"
                                            : ""
                                    }`}
                                    onClick={() =>
                                        onChangeJudgmentMode("default")
                                    }
                                >
                                    OD8
                                </button>
                                <button
                                    className={`sub-tab accent${
                                        judgmentMode === "mapOd"
                                            ? " active"
                                            : ""
                                    }`}
                                    onClick={() =>
                                        onChangeJudgmentMode("mapOd")
                                    }
                                >
                                    {mapPresetLabel}
                                </button>
                                <button
                                    className={`sub-tab accent${
                                        judgmentMode === "custom"
                                            ? " active"
                                            : ""
                                    }`}
                                    onClick={() =>
                                        onChangeJudgmentMode("custom")
                                    }
                                >
                                    Custom
                                </button>
                            </div>

                            <div className="judge-grid">
                                {WINDOW_FIELDS.map(({ key, label }) => (
                                    <div key={key} className="inline-row">
                                        <span className="field-label">
                                            {label}
                                        </span>
                                        <div className="unit-input">
                                            <NumberField
                                                value={activeWindows[key]}
                                                min={1}
                                                max={500}
                                                step={1}
                                                width={58}
                                                onChange={(v) =>
                                                    updateCustomWindow(key, v)
                                                }
                                            />
                                            <span className="unit">ms</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                <button
                    className={`btn-compact${autoOn ? " active-seg" : ""}`}
                    title="Toggle Auto play (Tab)"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleAuto();
                    }}
                >
                    Auto {autoOn ? "ON" : "OFF"}
                </button>

                <button
                    className={`btn-compact${svOn ? " active-seg" : ""}`}
                    title="Toggle SV scroll multipliers during Playtest"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleSv(!svOn);
                    }}
                >
                    SV {svOn ? "ON" : "OFF"}
                </button>

                <button
                    className={`btn-compact${hitsoundsOn ? " active-seg" : ""}`}
                    title="Toggle hitsounds during Playtest"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleHitsounds(!hitsoundsOn);
                    }}
                >
                    HS {hitsoundsOn ? "ON" : "OFF"}
                </button>

                <button
                    className="btn-compact"
                    title="Restart playtest from same point (R or ~)"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onRestart(startTimeMs);
                    }}
                >
                    Retry
                </button>
                <button
                    className="btn-compact"
                    title="Restart playtest from 00:00 (Shift+F5)"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onRestart(0);
                    }}
                >
                    Start
                </button>
                <button
                    className="btn-compact danger-text"
                    title="Exit playtest (Esc)"
                    onClick={onExit}
                >
                    Exit
                </button>
            </div>
        </div>
    );
}

function findPlaytestHitNote(
    state: PlaytestState,
    lane: number,
    timeMs: number,
): Note | null {
    for (const item of state.notes) {
        if (item.status !== "pending" || item.note.lane !== lane) continue;
        if (item.note.type === "mine" || item.note.type === "lift") continue;
        const delta = timeMs - item.note.time;
        if (delta < -state.windows.miss) break;
        if (Math.abs(delta) <= state.windows.miss) {
            return item.note;
        }
    }
    return null;
}

function findPlaytestLiftNote(
    state: PlaytestState,
    lane: number,
    timeMs: number,
): Note | null {
    const hasHeldLn = state.notes.some(
        (item) =>
            item.status === "holding" &&
            item.note.lane === lane &&
            item.note.type === "ln",
    );
    if (hasHeldLn) return null;

    for (const item of state.notes) {
        if (
            item.status !== "pending" ||
            item.note.lane !== lane ||
            item.note.type !== "lift"
        ) {
            continue;
        }
        const delta = timeMs - item.note.time;
        if (delta < -state.windows.miss) break;
        if (Math.abs(delta) <= state.windows.miss) {
            return item.note;
        }
    }
    return null;
}

interface PlaytestPaneProps {
    chart: Chart;
    player: Player;
    hasAudio: boolean;
    startTimeMs: number;
    runId: number;
    // Sets the run up at startTimeMs without playing (Play resumes)
    startPaused?: boolean;
    // Receives this pane's pause toggle (Play / Space while in playtest)
    pauseRef?: RefObject<PlaytestPauseHandle | null>;
    maxTime: number;
    pxPerMs: number;
    svOn: boolean;
    judgmentMode: PlaytestJudgmentMode;
    customWindows: JudgmentWindows;
    upscroll: boolean;
    playbackRate: number;
    // Scroll speed and judgment windows stay as at 1.00x in real time
    // (pxPerMs is the stored speed; the rate is applied when drawing)
    rateIndependent?: boolean;
    hitsoundsOn: boolean;
    preferredLaneWidth?: number;
    // Field center as a fraction of the pane width (0.5 = centered)
    fieldAnchor?: number;
    // Layout customize mode: shows the playfield position handle
    customizing?: boolean;
    onFieldAnchorChange?: (anchor: number) => void;
    // HUD layout (combo, judgment, accuracy, timing bar, AUTO badge)
    hud: PlaytestHudLayout;
    onHudChange?: (
        id: PlaytestHudElementId,
        patch: Partial<HudElementLayout> | null,
    ) => void;
    keybinds: readonly string[];
    shortcuts: Record<ShortcutAction, ShortcutCombo | null>;
    skin?: SkinRenderContext;
    autoOn: boolean;
    fieldOpacity?: number;
    judgementLine?: boolean;
    onToggleAuto: () => void;
    onToggleReference: (finalTimeMs: number) => void;
    onChangeSpeed: (pxPerMs: number) => void;
    onKeyHit: (note: Note | null) => void;
    onRestart: (fromMs: number) => void;
    onSyncEditorTime: (ms: number) => void;
    onExit: (finalTimeMs: number) => void;
}

export function PlaytestPane({
    chart,
    player,
    hasAudio,
    startTimeMs,
    runId,
    startPaused = false,
    pauseRef,
    maxTime,
    pxPerMs,
    svOn,
    judgmentMode,
    customWindows,
    upscroll,
    playbackRate,
    rateIndependent = false,
    hitsoundsOn,
    keybinds,
    shortcuts,
    skin,
    preferredLaneWidth,
    fieldAnchor,
    customizing = false,
    onFieldAnchorChange,
    hud,
    onHudChange,
    autoOn,
    fieldOpacity,
    judgementLine,
    onToggleAuto,
    onToggleReference,
    onChangeSpeed,
    onKeyHit,
    onRestart,
    onSyncEditorTime,
    onExit,
}: PlaytestPaneProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [size, setSize] = useState({ width: 420, height: 500 });

    const mapOd = chart.difficulty?.od ?? 8;
    const mapFormat = chartFormat(chart);
    const activeWindows = useMemo(() => {
        const windows = resolvePlaytestWindows(
            judgmentMode,
            customWindows,
            mapOd,
            mapFormat,
        );
        // Rate-independent scroll: judged as at 1.00x in real time
        return rateIndependent
            ? scaleWindowsForRate(windows, playbackRate)
            : windows;
    }, [
        judgmentMode,
        customWindows,
        mapOd,
        mapFormat,
        rateIndependent,
        playbackRate,
    ]);

    const svTrack = useMemo(
        () =>
            svOn && !chart.smTiming
                ? buildChartSvTrack(chart, maxTime)
                : undefined,
        [svOn, chart.timingPoints, chart.svPoints, chart.smTiming, maxTime],
    );
    const smScroll = useMemo(
        () =>
            svOn && chart.smTiming
                ? buildSmScrollTrack(chart.smTiming, maxTime)
                : undefined,
        [svOn, chart.smTiming, maxTime],
    );

    const keyLabels = useMemo(() => keybinds.map(keyLabel), [keybinds]);

    const liveRef = useRef({
        chart,
        maxTime,
        pxPerMs,
        rateIndependent,
        upscroll,
        playbackRate,
        hitsoundsOn,
        svTrack,
        smScroll,
        activeWindows,
        keybinds,
        keyLabels,
        shortcuts,
        startTimeMs,
        skin,
        preferredLaneWidth,
        fieldAnchor,
        hud,
        autoOn,
        fieldOpacity,
        judgementLine,
        onToggleAuto,
        onToggleReference,
        onChangeSpeed,
        onKeyHit,
        onRestart,
        onSyncEditorTime,
        onExit,
    });
    liveRef.current = {
        chart,
        maxTime,
        pxPerMs,
        rateIndependent,
        upscroll,
        playbackRate,
        hitsoundsOn,
        svTrack,
        smScroll,
        activeWindows,
        keybinds,
        keyLabels,
        shortcuts,
        startTimeMs,
        skin,
        preferredLaneWidth,
        fieldAnchor,
        hud,
        autoOn,
        fieldOpacity,
        judgementLine,
        onToggleAuto,
        onToggleReference,
        onChangeSpeed,
        onKeyHit,
        onRestart,
        onSyncEditorTime,
        onExit,
    };

    const sizeRef = useRef(size);
    sizeRef.current = size;

    const pauseKey = formatShortcut(shortcuts.playtestPause);

    const heldLanesRef = useRef<Set<number>>(new Set());
    const autoPulseRef = useRef(new Map<number, number>());
    const laneLightsRef = useRef(new LaneLights());
    const stateRef = useRef(
        createPlaytestState(chart, startTimeMs, activeWindows),
    );

    // Same boxes the renderer uses, for the customize handles
    const hudHandleBoxes = useMemo(() => {
        const layout = computeFieldLayout(
            size.width,
            size.height,
            chart.keyCount,
            upscroll,
            preferredLaneWidth,
        );
        const fieldWidth = chart.keyCount * layout.laneWidth;
        const x0 = fieldLeft(
            size.width,
            chart.keyCount,
            layout.laneWidth,
            fieldAnchor,
        );
        // The accuracy pill as drawn now (it grows with the counters)
        const measureCtx = canvasRef.current?.getContext("2d");
        const boxes = playtestHudBoxes(
            {
                width: size.width,
                height: size.height,
                fieldCenterX: x0 + fieldWidth / 2,
                fieldWidth,
                upscroll,
                accuracyWidth: measureCtx
                    ? playtestAccuracyWidth(measureCtx, stateRef.current)
                    : undefined,
            },
            hud,
        );
        const out = {} as Record<PlaytestHudElementId, HudHandleBox>;
        for (const id of PLAYTEST_HUD_ELEMENTS) {
            out[id] = { ...boxes[id], label: PLAYTEST_HUD_LABELS[id] };
        }
        return out;
    }, [
        size.width,
        size.height,
        chart.keyCount,
        upscroll,
        preferredLaneWidth,
        fieldAnchor,
        hud,
    ]);

    const currentSongMsRef = useRef(startTimeMs);
    const demoClockRef = useRef({
        anchorPerf: performance.now(),
        anchorSong: startTimeMs,
    });
    // Paused mid-run: time stands still, nothing is judged, and resuming
    // keeps the combo and the score (pausedRef is read by the frame loop)
    const [paused, setPaused] = useState(false);
    const pausedRef = useRef(false);

    // Measure available right-side pane size
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const update = () => {
            const width = Math.floor(el.clientWidth);
            const height = Math.floor(el.clientHeight);
            if (width > 0 && height > 0) {
                setSize((prev) =>
                    prev.width === width && prev.height === height
                        ? prev
                        : { width, height },
                );
            }
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        heldLanesRef.current.clear();
        autoPulseRef.current.clear();
    }, [autoOn]);

    useEffect(() => {
        stateRef.current.windows = activeWindows;
    }, [activeWindows]);

    useEffect(() => {
        syncPlaytestChart(stateRef.current, chart, currentSongMsRef.current);
    }, [chart]);

    useEffect(() => {
        const safeStart = Math.max(0, startTimeMs);
        stateRef.current = createPlaytestState(
            liveRef.current.chart,
            safeStart,
            liveRef.current.activeWindows,
        );
        heldLanesRef.current.clear();
        autoPulseRef.current.clear();
        currentSongMsRef.current = safeStart;
        demoClockRef.current = {
            anchorPerf: performance.now(),
            anchorSong: safeStart,
        };
        // A run set up without playing starts paused: the pause key (or
        // Play) resumes it instead of pausing it again
        pausedRef.current = startPaused;
        setPaused(startPaused);
        if (hasAudio) {
            if (startPaused) {
                player.pause();
                player.seek(safeStart);
            } else {
                player.play(safeStart);
            }
        }
    }, [player, hasAudio, startTimeMs, runId, startPaused]);

    useEffect(() => {
        function sampleClock(nowPerf: number): number {
            if (hasAudio) return player.visualTimeMs();
            const rate = liveRef.current.playbackRate;
            const { anchorPerf, anchorSong } = demoClockRef.current;
            return Math.min(
                anchorSong + (nowPerf - anchorPerf) * rate,
                liveRef.current.maxTime,
            );
        }

        // Song time at which a key event happened (its timeStamp), not when
        // its handler runs, on the same clock the field is drawn with
        function sampleEventClock(e: KeyboardEvent): number {
            if (hasAudio) return player.timeMsAtPerf(e.timeStamp);
            const nowPerf = performance.now();
            const ageMs = nowPerf - e.timeStamp;
            // Unreliable timestamps fall back to the handler time
            const validAge = ageMs >= 0 && ageMs <= MAX_EVENT_AGE_MS;
            return sampleClock(validAge ? e.timeStamp : nowPerf);
        }

        let raf = 0;
        let lastEditorSync = 0;
        const editorSyncIntervalMs = hasAudio ? 250 : 67;

        function pause() {
            if (pausedRef.current) return;
            const songMs = hasAudio
                ? player.timeMs()
                : sampleClock(performance.now());
            currentSongMsRef.current = songMs;
            pausedRef.current = true;
            setPaused(true);
            // Keys held while pausing stay held: a long note still held on
            // resume goes on. One let go while paused is released at the
            // paused time (onKeyUp).
            autoPulseRef.current.clear();
            if (hasAudio) player.pause();
        }

        function resume() {
            if (!pausedRef.current) return;
            pausedRef.current = false;
            setPaused(false);
            const songMs = currentSongMsRef.current;
            demoClockRef.current = {
                anchorPerf: performance.now(),
                anchorSong: songMs,
            };
            if (hasAudio) player.play(songMs);
        }

        if (pauseRef) {
            pauseRef.current = {
                togglePause: () => {
                    if (pausedRef.current) {
                        resume();
                        return true;
                    }
                    // The song ended: nothing to pause (Play starts over)
                    if (hasAudio && !player.playing) return false;
                    pause();
                    return true;
                },
            };
        }

        function frame(nowPerf: number) {
            const live = liveRef.current;
            const isPaused = pausedRef.current;
            const songMs = isPaused
                ? currentSongMsRef.current
                : sampleClock(nowPerf);
            currentSongMsRef.current = songMs;

            let renderHeldLanes: ReadonlySet<number>;
            if (isPaused) {
                renderHeldLanes = heldLanesRef.current;
            } else if (live.autoOn) {
                const autoRes = stepPlaytestAuto(
                    stateRef.current,
                    songMs,
                    autoPulseRef.current,
                );
                renderHeldLanes = autoRes.activeLanes;
                if (live.hitsoundsOn && autoRes.hitNotes.length > 0) {
                    for (const note of autoRes.hitNotes) {
                        live.onKeyHit(note);
                    }
                }
            } else {
                advancePlaytest(stateRef.current, songMs, heldLanesRef.current);
                renderHeldLanes = heldLanesRef.current;
            }

            if (nowPerf - lastEditorSync >= editorSyncIntervalMs) {
                lastEditorSync = nowPerf;
                live.onSyncEditorTime(Math.max(0, songMs));
            }

            const canvas = canvasRef.current;
            const ctx = canvas?.getContext("2d");
            const { width, height } = sizeRef.current;
            if (canvas && ctx && width > 0 && height > 0) {
                const dpr = window.devicePixelRatio || 1;
                const pixelW = Math.round(width * dpr);
                const pixelH = Math.round(height * dpr);
                if (canvas.width !== pixelW || canvas.height !== pixelH) {
                    canvas.width = pixelW;
                    canvas.height = pixelH;
                }
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

                drawPlaytestField(
                    ctx,
                    live.chart,
                    stateRef.current,
                    {
                        currentTime: songMs,
                        pxPerMs: rateScrollSpeed(
                            live.pxPerMs,
                            live.playbackRate,
                            live.rateIndependent,
                        ),
                        upscroll: live.upscroll,
                        svTrack: live.svTrack,
                        smScroll: live.smScroll,
                        heldLanes: renderHeldLanes,
                        laneLights: laneLightsRef.current.update(
                            renderHeldLanes,
                            nowPerf,
                        ),
                        lightClockMs: nowPerf,
                        keyLabels: live.keyLabels,
                        skin: live.skin,
                        preferredLaneWidth: live.preferredLaneWidth,
                        fieldAnchor: live.fieldAnchor,
                        fieldOpacity: live.fieldOpacity,
                        autoOn: live.autoOn,
                        judgementLine: live.judgementLine,
                        hud: live.hud,
                    },
                    width,
                    height,
                );
            }

            raf = requestAnimationFrame(frame);
        }

        raf = requestAnimationFrame(frame);

        function isFormInput(target: EventTarget | null): boolean {
            if (!(target instanceof HTMLElement)) return false;
            return (
                target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.tagName === "SELECT"
            );
        }

        function onKeyDown(e: KeyboardEvent) {
            if (isFormInput(e.target)) return;
            // A modal on top (e.g. the unsaved-changes prompt from the close
            // button) owns the keyboard: Esc must not also exit playtest and
            // lane keys like Space must still reach its buttons
            if (isModalLayerOpen()) return;
            const live = liveRef.current;

            if (e.code === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                live.onExit(Math.max(0, currentSongMsRef.current));
                return;
            }

            // A lane key wins over a pause shortcut bound to the same key
            const isLaneKey =
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                !e.shiftKey &&
                laneForKey(live.keybinds, e.code) !== -1;
            if (
                !isLaneKey &&
                matchesShortcut(e, live.shortcuts.playtestPause)
            ) {
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) return;
                if (pausedRef.current) resume();
                // The song ended: nothing to pause (as togglePause)
                else if (!hasAudio || player.playing) pause();
                return;
            }

            if (
                e.code === "Tab" &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                !e.shiftKey
            ) {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) live.onToggleAuto();
                return;
            }

            if (e.code === "F3") {
                e.preventDefault();
                e.stopPropagation();
                live.onChangeSpeed(clampPlaytestSpeed(live.pxPerMs - 0.05));
                return;
            }
            if (e.code === "F4") {
                e.preventDefault();
                e.stopPropagation();
                live.onChangeSpeed(clampPlaytestSpeed(live.pxPerMs + 0.05));
                return;
            }

            if (matchesShortcut(e, live.shortcuts.playtestFromStart)) {
                e.preventDefault();
                e.stopPropagation();
                live.onRestart(0);
                return;
            }
            if (matchesShortcut(e, live.shortcuts.playtestFromCursor)) {
                e.preventDefault();
                e.stopPropagation();
                live.onRestart(live.startTimeMs);
                return;
            }

            if (matchesShortcut(e, live.shortcuts.toggleReference)) {
                e.preventDefault();
                e.stopPropagation();
                live.onToggleReference(Math.max(0, currentSongMsRef.current));
                return;
            }

            if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
                const lane = laneForKey(live.keybinds, e.code);
                if (lane !== -1) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat || live.autoOn || pausedRef.current) return;
                    const hitMs = sampleEventClock(e);
                    currentSongMsRef.current = hitMs;
                    advancePlaytest(
                        stateRef.current,
                        hitMs,
                        heldLanesRef.current,
                    );
                    const hitNote = findPlaytestHitNote(
                        stateRef.current,
                        lane,
                        hitMs,
                    );
                    const prevMines = stateRef.current.mineHits;
                    pressPlaytestLane(stateRef.current, lane, hitMs);
                    heldLanesRef.current.add(lane);
                    if (
                        live.hitsoundsOn &&
                        stateRef.current.mineHits === prevMines
                    ) {
                        live.onKeyHit(hitNote);
                    }
                    return;
                }

                if (e.code === "Backquote" || e.code === "KeyR") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) live.onRestart(live.startTimeMs);
                }
            }
        }

        function onKeyUp(e: KeyboardEvent) {
            if (isFormInput(e.target)) return;
            const lane = laneForKey(liveRef.current.keybinds, e.code);
            if (lane === -1) return;
            e.preventDefault();
            e.stopPropagation();
            if (liveRef.current.autoOn) return;
            if (!heldLanesRef.current.has(lane)) return;
            heldLanesRef.current.delete(lane);
            if (pausedRef.current) {
                // Let go while paused: released at the paused time, without
                // a hitsound (the song is not playing)
                releasePlaytestLane(
                    stateRef.current,
                    lane,
                    currentSongMsRef.current,
                );
                return;
            }
            const relMs = sampleEventClock(e);
            currentSongMsRef.current = relMs;
            const liftNote = findPlaytestLiftNote(
                stateRef.current,
                lane,
                relMs,
            );
            const relJudge = releasePlaytestLane(stateRef.current, lane, relMs);
            if (
                liveRef.current.hitsoundsOn &&
                liftNote !== null &&
                relJudge !== null &&
                relJudge !== "MISS"
            ) {
                liveRef.current.onKeyHit(liftNote);
            }
        }

        function onBlur() {
            heldLanesRef.current.clear();
        }

        window.addEventListener("keydown", onKeyDown, { capture: true });
        window.addEventListener("keyup", onKeyUp, { capture: true });
        window.addEventListener("blur", onBlur);

        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener("keydown", onKeyDown, { capture: true });
            window.removeEventListener("keyup", onKeyUp, { capture: true });
            window.removeEventListener("blur", onBlur);
            heldLanesRef.current.clear();
            autoPulseRef.current.clear();
            if (pauseRef) pauseRef.current = null;
            if (hasAudio) player.pause();
        };
    }, [player, hasAudio, pauseRef]);

    return (
        <section
            ref={containerRef}
            className="stage-side"
            aria-label="Integrated playtest"
            onWheel={(e) => {
                if (e.altKey) return;
                if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    onChangeSpeed(
                        clampPlaytestSpeed(
                            pxPerMs + (e.deltaY < 0 ? 0.05 : -0.05),
                        ),
                    );
                }
            }}
        >
            <canvas
                ref={canvasRef}
                style={{
                    display: "block",
                    width: size.width,
                    height: size.height,
                    background: "transparent",
                }}
            />
            {customizing && onFieldAnchorChange && (
                <FieldAnchorHandle
                    keyCount={chart.keyCount}
                    upscroll={upscroll}
                    preferredLaneWidth={preferredLaneWidth}
                    anchor={fieldAnchor}
                    onChange={onFieldAnchorChange}
                />
            )}
            {customizing && onHudChange && (
                <HudHandles
                    boxes={hudHandleBoxes}
                    order={PLAYTEST_HUD_ELEMENTS}
                    paneWidth={size.width}
                    paneHeight={size.height}
                    onChange={onHudChange}
                />
            )}
            {paused && (
                // Only a hint: the run is resumed from the keyboard
                <div
                    className="playtest-pause-overlay"
                    role="status"
                    aria-label="Playtest paused"
                >
                    <span className="playtest-pause-hint">
                        {pauseKey
                            ? `${pauseKey} to continue`
                            : "Paused (set a pause key in Keybinds to continue)"}
                    </span>
                </div>
            )}
        </section>
    );
}
