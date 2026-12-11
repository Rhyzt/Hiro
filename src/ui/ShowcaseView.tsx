import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useModalLayer, modalLayerCount } from "../app/modalLayer";
import { chartFormat, type Chart } from "../core/model";
import {
    createPlaytestState,
    DEFAULT_PLAYTEST_WINDOWS,
    stepPlaytestAuto,
} from "../core/playtest";
import { defaultPlaytestHud, type PlaytestHudLayout } from "../core/playtestHud";
import {
    addShowcaseSticker,
    canSkipIntro,
    computeSnapRuns,
    introSkipTarget,
    removeShowcaseSticker,
    setShowcaseElement,
    SHOWCASE_ELEMENT_LABELS,
    SHOWCASE_ELEMENTS,
    SHOWCASE_INFO_FIELDS,
    SHOWCASE_INFO_LABELS,
    showcaseBoxes,
    SNAP_MIN_ROWS_OPTIONS,
    snapRunAt,
    STICKER_BASE_WIDTH,
    updateShowcaseSticker,
    type ShowcaseElementId,
    type ShowcaseLayout,
} from "../core/showcase";
import { buildChartSvTrack } from "../core/smTiming";
import { formatSnapDivisor } from "../core/snaps";
import { computeFieldLayout } from "../core/view";
import {
    computeDifficulty,
    getDifficultyCalculator,
} from "../core/plugins/builtin/difficulty";
import type { LoadedImage } from "../platform/media";
import type { Player } from "../platform/player";
import {
    deleteSticker,
    importSticker,
    listStickers,
    stickerFileName,
    stickerUrl,
} from "../platform/stickerStore";
import { drawPlaytestField } from "../render/playtest";
import type { SkinRenderContext } from "../render/skinDraw";
import { HudHandles, type HudHandleBox } from "./HudHandles";

// The playtest HUD stays hidden in showcase recordings
const HIDDEN_HUD: PlaytestHudLayout = (() => {
    const hud = defaultPlaytestHud();
    for (const el of Object.values(hud)) el.visible = false;
    return hud;
})();

// Toolbar hides itself after this long without mouse movement
const TOOLBAR_HIDE_MS = 2200;
// How long the "Press H" hint stays after hiding the toolbar
const HIDDEN_HINT_MS = 1500;

function calculatorIdFor(chart: Chart): string {
    switch (chartFormat(chart)) {
        case "qua":
            return "quaver";
        case "sm":
        case "ssc":
            return "etterna";
        default:
            return "osu-mania";
    }
}

interface ShowcaseViewProps {
    chart: Chart;
    player: Player;
    playing: boolean;
    maxTime: number;
    background: LoadedImage | null;
    skin?: SkinRenderContext;
    pxPerMs: number;
    upscroll: boolean;
    svOn: boolean;
    // Column width of the playtest skin (scaled by the playfield size)
    laneWidth?: number;
    fieldOpacity: number;
    playbackRate: number;
    layout: ShowcaseLayout;
    onLayoutChange: (change: (prev: ShowcaseLayout) => ShowcaseLayout) => void;
    hitsoundsOn: boolean;
    onToggleHitsounds: () => void;
    onTogglePlay: () => void;
    // Moves the song (and hitsounds) to `ms`; used by the intro skip
    onSeek: (ms: number) => void;
    onExit: () => void;
}

// Showcase mode: background, auto-played playfield, map info, snap and
// stickers, full screen, for recording the map. Esc leaves it.
export function ShowcaseView({
    chart,
    player,
    playing,
    maxTime,
    background,
    skin,
    pxPerMs,
    upscroll,
    svOn,
    laneWidth,
    fieldOpacity,
    playbackRate,
    layout,
    onLayoutChange,
    hitsoundsOn,
    onToggleHitsounds,
    onTogglePlay,
    onSeek,
    onExit,
}: ShowcaseViewProps) {
    useModalLayer({ onEscape: onExit });

    const rootRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const snapRef = useRef<HTMLDivElement>(null);
    const infoRef = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 1280, height: 720 });
    const [infoSize, setInfoSize] = useState({ w: 260, h: 90 });
    const [customizing, setCustomizing] = useState(false);
    const [toolbarVisible, setToolbarVisible] = useState(true);
    const [panel, setPanel] = useState<"info" | "stickers" | null>(null);
    const [library, setLibrary] = useState<string[]>([]);
    const [libraryError, setLibraryError] = useState<string | null>(null);
    const [stickerAspect, setStickerAspect] = useState<Record<string, number>>(
        {},
    );
    const [srText, setSrText] = useState<string | null>(null);
    // Hidden by hand (H): the mouse no longer brings the toolbar back
    const [barHidden, setBarHidden] = useState(false);
    const [hiddenHint, setHiddenHint] = useState(false);
    const [canSkip, setCanSkip] = useState(false);
    const hideTimerRef = useRef<number | null>(null);
    const hintTimerRef = useRef<number | null>(null);

    const svTrack = useMemo(
        () => (svOn ? buildChartSvTrack(chart, maxTime) : undefined),
        [svOn, chart, maxTime],
    );
    const snapRuns = useMemo(
        () => computeSnapRuns(chart, layout.snapMinRows),
        [chart, layout.snapMinRows],
    );
    const skipTarget = useMemo(() => introSkipTarget(chart), [chart]);

    const fieldScale = layout.elements.playfield.scale;
    const baseField = computeFieldLayout(
        size.width,
        size.height,
        chart.keyCount,
        upscroll,
        laneWidth,
    );
    const boxes = showcaseBoxes(
        {
            width: size.width,
            height: size.height,
            fieldWidth: chart.keyCount * baseField.laneWidth,
            infoSize,
        },
        layout,
    );
    const fieldAnchor = size.width > 0 ? boxes.playfield.x / size.width : 0.5;

    const liveRef = useRef({
        chart,
        pxPerMs,
        upscroll,
        svTrack,
        skin,
        fieldOpacity,
        lane: baseField.laneWidth * fieldScale,
        fieldAnchor,
        snapRuns,
        snapVisible: layout.elements.snap.visible,
        skipTarget,
        autoSkipIntro: layout.autoSkipIntro,
        onSeek,
    });
    liveRef.current = {
        chart,
        pxPerMs,
        upscroll,
        svTrack,
        skin,
        fieldOpacity,
        lane: baseField.laneWidth * fieldScale,
        fieldAnchor,
        snapRuns,
        snapVisible: layout.elements.snap.visible,
        skipTarget,
        autoSkipIntro: layout.autoSkipIntro,
        onSeek,
    };

    useEffect(() => {
        const el = rootRef.current;
        if (!el) return;
        const update = () =>
            setSize({ width: el.clientWidth, height: el.clientHeight });
        update();
        const ro = new ResizeObserver(update);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // The info box grows with the fields it shows
    useEffect(() => {
        const el = infoRef.current;
        if (!el) return;
        const update = () =>
            setInfoSize((prev) =>
                prev.w === el.offsetWidth && prev.h === el.offsetHeight
                    ? prev
                    : { w: el.offsetWidth, h: el.offsetHeight },
            );
        update();
        const ro = new ResizeObserver(update);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // Star rating of the map's own game, at the current rate
    useEffect(() => {
        let cancelled = false;
        const calc = getDifficultyCalculator(calculatorIdFor(chart));
        if (!calc) return;
        computeDifficulty(calc, chart, { rate: playbackRate })
            .then((report) => {
                if (cancelled) return;
                if (report.unsupported) {
                    setSrText(null);
                    return;
                }
                const r = report.rating.toFixed(2);
                setSrText(report.unit === "★" ? `${r}★` : `${r} ${report.unit}`);
            })
            .catch(() => {
                if (!cancelled) setSrText(null);
            });
        return () => {
            cancelled = true;
        };
    }, [chart, playbackRate]);

    // Auto-played playfield and snap indicator, every frame
    useEffect(() => {
        let raf = 0;
        let state = createPlaytestState(
            liveRef.current.chart,
            player.visualTimeMs(),
            DEFAULT_PLAYTEST_WINDOWS,
        );
        let stateChart = liveRef.current.chart;
        let lastMs = player.visualTimeMs();
        let lastCanSkip: boolean | null = null;
        // One auto-skip per play-through: re-armed on pause or a jump back
        let autoSkipped = false;
        const pulses = new Map<number, number>();

        function frame() {
            const live = liveRef.current;
            let songMs = player.visualTimeMs();
            if (!player.playing || songMs < lastMs - 30) autoSkipped = false;
            // Intro skip: on its own while playing (auto-skip), and the
            // button / S key only while it still saves time
            if (
                live.autoSkipIntro &&
                !autoSkipped &&
                player.playing &&
                live.skipTarget !== null &&
                canSkipIntro(live.skipTarget, songMs)
            ) {
                autoSkipped = true;
                live.onSeek(live.skipTarget);
                songMs = player.visualTimeMs();
            }
            const skippable = canSkipIntro(live.skipTarget, songMs);
            if (skippable !== lastCanSkip) {
                lastCanSkip = skippable;
                setCanSkip(skippable);
            }
            // Rebuilt after a jump back (seek / replay) or a chart change
            if (live.chart !== stateChart || songMs < lastMs - 30) {
                state = createPlaytestState(
                    live.chart,
                    songMs,
                    DEFAULT_PLAYTEST_WINDOWS,
                );
                stateChart = live.chart;
                pulses.clear();
            }
            lastMs = songMs;
            const auto = stepPlaytestAuto(state, songMs, pulses);

            const canvas = canvasRef.current;
            const ctx = canvas?.getContext("2d");
            const el = rootRef.current;
            if (canvas && ctx && el) {
                const width = el.clientWidth;
                const height = el.clientHeight;
                const dpr = window.devicePixelRatio || 1;
                const pw = Math.round(width * dpr);
                const ph = Math.round(height * dpr);
                if (canvas.width !== pw || canvas.height !== ph) {
                    canvas.width = pw;
                    canvas.height = ph;
                }
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                drawPlaytestField(
                    ctx,
                    live.chart,
                    state,
                    {
                        currentTime: songMs,
                        pxPerMs: live.pxPerMs,
                        upscroll: live.upscroll,
                        svTrack: live.svTrack,
                        heldLanes: auto.activeLanes,
                        keyLabels: [],
                        skin: live.skin,
                        preferredLaneWidth: live.lane,
                        fieldAnchor: live.fieldAnchor,
                        fieldOpacity: live.fieldOpacity,
                        autoOn: false,
                        hud: HIDDEN_HUD,
                    },
                    width,
                    height,
                );
            }

            // Written straight to the DOM: no React render per frame
            const snapEl = snapRef.current;
            if (snapEl) {
                const run = live.snapVisible
                    ? snapRunAt(live.snapRuns, songMs)
                    : null;
                const text = run ? formatSnapDivisor(run.divisor) : "";
                if (snapEl.textContent !== text) snapEl.textContent = text;
            }
            raf = requestAnimationFrame(frame);
        }
        raf = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(raf);
    }, [player]);

    // Space plays / pauses (only while nothing else is on top)
    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if (modalLayerCount() !== 1) return;
            const target = e.target as HTMLElement | null;
            if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) {
                return;
            }
            if (e.ctrlKey || e.altKey || e.metaKey) return;
            if (e.code === "Space") {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) onTogglePlayRef.current();
            } else if (e.code === "KeyH" && !e.shiftKey) {
                // H: hide / show the toolbar
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) toggleBarHiddenRef.current();
            } else if (e.code === "KeyS" && !e.shiftKey) {
                // S: skip the note-less intro
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) skipIntroRef.current();
            }
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, []);
    const onTogglePlayRef = useRef(onTogglePlay);
    onTogglePlayRef.current = onTogglePlay;

    // Skips the note-less intro (only while it still saves time)
    function skipIntro() {
        if (!canSkipIntro(skipTarget, player.visualTimeMs())) return;
        if (skipTarget !== null) onSeek(skipTarget);
    }
    const skipIntroRef = useRef(skipIntro);
    skipIntroRef.current = skipIntro;

    // Hiding by hand closes the panels and Customize, and shows a short hint
    function toggleBarHidden() {
        const next = !barHidden;
        setBarHidden(next);
        if (hintTimerRef.current !== null) {
            window.clearTimeout(hintTimerRef.current);
            hintTimerRef.current = null;
        }
        if (next) {
            setPanel(null);
            setCustomizing(false);
            setToolbarVisible(false);
            setHiddenHint(true);
            hintTimerRef.current = window.setTimeout(() => {
                hintTimerRef.current = null;
                setHiddenHint(false);
            }, HIDDEN_HINT_MS);
        } else {
            setHiddenHint(false);
            revealToolbarNow();
        }
    }
    const toggleBarHiddenRef = useRef(toggleBarHidden);
    toggleBarHiddenRef.current = toggleBarHidden;

    function revealToolbar() {
        if (barHidden) return;
        revealToolbarNow();
    }

    function revealToolbarNow() {
        setToolbarVisible(true);
        if (hideTimerRef.current !== null) {
            window.clearTimeout(hideTimerRef.current);
        }
        hideTimerRef.current = window.setTimeout(() => {
            hideTimerRef.current = null;
            setToolbarVisible(false);
        }, TOOLBAR_HIDE_MS);
    }

    useEffect(() => {
        revealToolbar();
        return () => {
            if (hideTimerRef.current !== null) {
                window.clearTimeout(hideTimerRef.current);
            }
            if (hintTimerRef.current !== null) {
                window.clearTimeout(hintTimerRef.current);
            }
        };
    }, []);

    async function refreshLibrary() {
        try {
            setLibrary(await listStickers());
            setLibraryError(null);
        } catch (e) {
            setLibraryError(e instanceof Error ? e.message : String(e));
        }
    }

    useEffect(() => {
        if (panel === "stickers") void refreshLibrary();
    }, [panel]);

    async function addImageToLibrary() {
        try {
            const picked = await open({
                multiple: false,
                directory: false,
                filters: [
                    {
                        name: "Images",
                        extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"],
                    },
                ],
            });
            if (typeof picked !== "string") return;
            const path = await importSticker(picked);
            await refreshLibrary();
            placeSticker(path);
        } catch (e) {
            setLibraryError(e instanceof Error ? e.message : String(e));
        }
    }

    function placeSticker(path: string) {
        const id = `st-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
        onLayoutChange((prev) => addShowcaseSticker(prev, path, id));
        setCustomizing(true);
    }

    async function removeFromLibrary(path: string) {
        try {
            await deleteSticker(path);
            // Placed copies of it go too
            onLayoutChange((prev) => {
                let next = prev;
                for (const s of prev.stickers) {
                    if (s.path === path) next = removeShowcaseSticker(next, s.id);
                }
                return next;
            });
            await refreshLibrary();
        } catch (e) {
            setLibraryError(e instanceof Error ? e.message : String(e));
        }
    }

    // --- Customize handles ---

    const elementBoxes = {} as Record<ShowcaseElementId, HudHandleBox>;
    for (const id of SHOWCASE_ELEMENTS) {
        elementBoxes[id] = {
            ...boxes[id],
            label: SHOWCASE_ELEMENT_LABELS[id],
            ...(id === "playfield" ? { lockY: true } : {}),
        };
    }
    const stickerBoxes: Record<string, HudHandleBox> = {};
    for (const s of layout.stickers) {
        const aspect = stickerAspect[s.id] ?? 1;
        stickerBoxes[s.id] = {
            x: s.x * size.width,
            y: s.y * size.height,
            w: STICKER_BASE_WIDTH,
            h: STICKER_BASE_WIDTH * aspect,
            scale: s.scale,
            visible: true,
            label: stickerFileName(s.path).replace(/_\d+\.\w+$/, ""),
        };
    }

    const m = chart.metadata;
    const info = layout.info;
    const diffLine = [
        info.diff ? `[${m.diffName}]` : "",
        info.keys ? `${chart.keyCount}K` : "",
        info.sr && srText ? srText : "",
    ]
        .filter(Boolean)
        .join(" · ");

    return (
        <div
            ref={rootRef}
            className={`showcase${toolbarVisible || customizing ? "" : " hide-cursor"}`}
            onMouseMove={revealToolbar}
        >
            {background && (
                <img
                    className="showcase-bg"
                    src={background.image.src}
                    alt=""
                    draggable={false}
                    style={{ opacity: layout.backgroundOpacity }}
                />
            )}
            <canvas ref={canvasRef} className="showcase-canvas" />

            {layout.stickers.map((s) => {
                const box = stickerBoxes[s.id];
                const w = box.w * box.scale;
                return (
                    <img
                        key={s.id}
                        className="showcase-sticker"
                        src={stickerUrl(s.path)}
                        alt=""
                        draggable={false}
                        style={{
                            left: box.x - w / 2,
                            top: box.y - (box.h * box.scale) / 2,
                            width: w,
                        }}
                        onLoad={(e) => {
                            const img = e.currentTarget;
                            if (img.naturalWidth <= 0) return;
                            const aspect = img.naturalHeight / img.naturalWidth;
                            setStickerAspect((prev) =>
                                prev[s.id] === aspect
                                    ? prev
                                    : { ...prev, [s.id]: aspect },
                            );
                        }}
                    />
                );
            })}

            <div
                className="showcase-snap"
                style={{
                    left: boxes.snap.x - boxes.snap.w / 2,
                    top: boxes.snap.y - boxes.snap.h / 2,
                    width: boxes.snap.w,
                    height: boxes.snap.h,
                    transform: `scale(${boxes.snap.scale})`,
                    display: boxes.snap.visible ? undefined : "none",
                }}
            >
                <span ref={snapRef} />
            </div>

            <div
                ref={infoRef}
                className="showcase-info"
                style={{
                    left: boxes.info.x - boxes.info.w / 2,
                    top: boxes.info.y - boxes.info.h / 2,
                    transform: `scale(${boxes.info.scale})`,
                    visibility: boxes.info.visible ? undefined : "hidden",
                }}
            >
                {info.title && <div className="showcase-title">{m.title}</div>}
                {info.artist && (
                    <div className="showcase-artist">{m.artist}</div>
                )}
                {diffLine && <div className="showcase-diff">{diffLine}</div>}
                {info.mapper && (
                    <div className="showcase-mapper">mapped by {m.mapper}</div>
                )}
            </div>

            <div
                className={`showcase-hint${hiddenHint ? " visible" : ""}`}
                aria-hidden={!hiddenHint}
            >
                Press H to show the toolbar
            </div>

            {customizing && (
                <>
                    <HudHandles
                        boxes={elementBoxes}
                        order={SHOWCASE_ELEMENTS}
                        paneWidth={size.width}
                        paneHeight={size.height}
                        onChange={(id, patch) =>
                            onLayoutChange((prev) =>
                                setShowcaseElement(prev, id, patch),
                            )
                        }
                    />
                    <HudHandles
                        boxes={stickerBoxes}
                        order={layout.stickers.map((s) => s.id)}
                        paneWidth={size.width}
                        paneHeight={size.height}
                        onChange={(id, patch) => {
                            if (patch === null) {
                                onLayoutChange((prev) =>
                                    updateShowcaseSticker(prev, id, { scale: 1 }),
                                );
                                return;
                            }
                            const pos =
                                patch.x !== undefined &&
                                patch.y !== undefined &&
                                patch.x !== null &&
                                patch.y !== null
                                    ? { x: patch.x, y: patch.y }
                                    : {};
                            onLayoutChange((prev) =>
                                updateShowcaseSticker(prev, id, {
                                    ...pos,
                                    ...(patch.scale !== undefined
                                        ? { scale: patch.scale }
                                        : {}),
                                }),
                            );
                        }}
                        onRemove={(id) =>
                            onLayoutChange((prev) =>
                                removeShowcaseSticker(prev, id),
                            )
                        }
                    />
                </>
            )}

            <div
                className={`showcase-toolbar${toolbarVisible || customizing || panel ? " visible" : ""}`}
                onMouseMove={(e) => e.stopPropagation()}
                onMouseEnter={() => {
                    if (barHidden) return;
                    if (hideTimerRef.current !== null) {
                        window.clearTimeout(hideTimerRef.current);
                        hideTimerRef.current = null;
                    }
                    setToolbarVisible(true);
                }}
                onMouseLeave={revealToolbar}
            >
                <span className="pill accent">SHOWCASE</span>
                <button
                    type="button"
                    className="btn-compact"
                    title="Play / pause (Space)"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onTogglePlay();
                    }}
                >
                    {playing ? "❚❚ Pause" : "▶ Play"}
                </button>
                {canSkip && (
                    <button
                        type="button"
                        className="btn-compact"
                        title="Skip the intro without notes (S)"
                        onClick={(e) => {
                            e.currentTarget.blur();
                            skipIntro();
                        }}
                    >
                        ⏭ Skip intro
                    </button>
                )}
                <button
                    type="button"
                    className={`btn-compact${customizing ? " active-seg" : ""}`}
                    title="Move and resize the playfield, map info, snap and stickers"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        setCustomizing((c) => !c);
                    }}
                >
                    {customizing ? "Done" : "Customize"}
                </button>
                <button
                    type="button"
                    className={`btn-compact${panel === "info" ? " active-seg" : ""}`}
                    onClick={() => setPanel((p) => (p === "info" ? null : "info"))}
                >
                    Map info ▾
                </button>
                <button
                    type="button"
                    className={`btn-compact${panel === "stickers" ? " active-seg" : ""}`}
                    onClick={() =>
                        setPanel((p) => (p === "stickers" ? null : "stickers"))
                    }
                >
                    Stickers ▾
                </button>
                <button
                    type="button"
                    className={`btn-compact${hitsoundsOn ? " active-seg" : ""}`}
                    title="Hitsounds while showcasing"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleHitsounds();
                    }}
                >
                    HS {hitsoundsOn ? "ON" : "OFF"}
                </button>
                <label
                    className="showcase-range"
                    title="How visible the background is"
                >
                    <span>BG</span>
                    <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={layout.backgroundOpacity}
                        onChange={(e) => {
                            const v = Number(e.target.value);
                            onLayoutChange((prev) => ({
                                ...prev,
                                backgroundOpacity: v,
                            }));
                        }}
                    />
                    <span>{Math.round(layout.backgroundOpacity * 100)}%</span>
                </label>
                <button
                    type="button"
                    className="btn-compact"
                    title="Hide this bar; the mouse won't bring it back (H shows it)"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        toggleBarHidden();
                    }}
                >
                    Hide
                </button>
                <button
                    type="button"
                    className="btn-compact danger-text"
                    title="Leave Showcase mode (Esc)"
                    onClick={onExit}
                >
                    Exit
                </button>

                {panel === "info" && (
                    <div className="showcase-panel">
                        {SHOWCASE_INFO_FIELDS.map((f) => (
                            <label key={f} className="check-row">
                                <input
                                    type="checkbox"
                                    checked={info[f]}
                                    onChange={(e) => {
                                        const on = e.target.checked;
                                        onLayoutChange((prev) => ({
                                            ...prev,
                                            info: { ...prev.info, [f]: on },
                                        }));
                                    }}
                                />
                                <span>{SHOWCASE_INFO_LABELS[f]}</span>
                            </label>
                        ))}
                        <label className="check-row">
                            <input
                                type="checkbox"
                                checked={layout.elements.snap.visible}
                                onChange={(e) => {
                                    const on = e.target.checked;
                                    onLayoutChange((prev) =>
                                        setShowcaseElement(prev, "snap", {
                                            visible: on,
                                        }),
                                    );
                                }}
                            />
                            <span>
                                Snap (streams of {layout.snapMinRows}+ notes)
                            </span>
                        </label>
                        <label
                            className="showcase-range"
                            title="Fewest notes in a row the snap needs to show (chords count as one note)"
                        >
                            <span>Min. notes</span>
                            <select
                                value={layout.snapMinRows}
                                onChange={(e) => {
                                    const n = Number(e.target.value);
                                    onLayoutChange((prev) => ({
                                        ...prev,
                                        snapMinRows: n,
                                    }));
                                }}
                            >
                                {SNAP_MIN_ROWS_OPTIONS.map((n) => (
                                    <option key={n} value={n}>
                                        {n}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label
                            className="check-row"
                            title="Jump past the intro without notes when playback starts there"
                        >
                            <input
                                type="checkbox"
                                checked={layout.autoSkipIntro}
                                onChange={(e) => {
                                    const on = e.target.checked;
                                    onLayoutChange((prev) => ({
                                        ...prev,
                                        autoSkipIntro: on,
                                    }));
                                }}
                            />
                            <span>Auto-skip intro</span>
                        </label>
                    </div>
                )}

                {panel === "stickers" && (
                    <div className="showcase-panel stickers">
                        <div className="inline-row">
                            <button
                                type="button"
                                className="btn-compact"
                                onClick={() => void addImageToLibrary()}
                            >
                                Add image…
                            </button>
                            <span className="panel-hint">
                                Click a sticker to place it; Customize moves
                                and resizes it.
                            </span>
                        </div>
                        {libraryError && (
                            <div className="panel-hint active">
                                {libraryError}
                            </div>
                        )}
                        <div className="showcase-sticker-grid">
                            {library.length === 0 && (
                                <span className="panel-hint">
                                    Your sticker library is empty.
                                </span>
                            )}
                            {library.map((path) => (
                                <div key={path} className="showcase-sticker-cell">
                                    <button
                                        type="button"
                                        title="Place on the showcase"
                                        onClick={() => placeSticker(path)}
                                    >
                                        <img src={stickerUrl(path)} alt="" />
                                    </button>
                                    <button
                                        type="button"
                                        className="showcase-sticker-delete"
                                        title="Delete from the library"
                                        onClick={() =>
                                            void removeFromLibrary(path)
                                        }
                                    >
                                        ×
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
