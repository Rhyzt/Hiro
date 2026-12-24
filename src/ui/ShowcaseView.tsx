import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type MouseEvent as ReactMouseEvent,
} from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useModalLayer, modalLayerCount } from "../app/modalLayer";
import { useShowcasePlugins } from "../app/useShowcasePlugins";
import type { HudPoint } from "../core/hudLayout";
import type { Chart } from "../core/model";
import { showcaseFrameAt } from "../core/plugins/showcaseFrames";
import type { PluginCatalogEntry, PluginResult } from "../core/plugins/types";
import {
    createPlaytestState,
    DEFAULT_PLAYTEST_WINDOWS,
    stepPlaytestAuto,
} from "../core/playtest";
import { defaultPlaytestHud, type PlaytestHudLayout } from "../core/playtestHud";
import {
    addShowcasePlugin,
    addShowcaseSticker,
    canSkipIntro,
    computeSnapRuns,
    introSkipTarget,
    MAX_SHOWCASE_PLUGINS,
    MAX_SHOWCASE_STICKERS,
    OUTRO_DELAY_MS,
    OUTRO_FADE_MS,
    removeShowcasePlugin,
    removeShowcaseSticker,
    setShowcaseElement,
    SHOWCASE_ELEMENT_LABELS,
    SHOWCASE_ELEMENTS,
    SHOWCASE_INFO_FIELDS,
    SHOWCASE_INFO_LABELS,
    SHOWCASE_PLUGIN_BOX,
    showcaseBoxes,
    showcaseEndMs,
    showcaseLeadInMs,
    showcaseOutroAt,
    SNAP_MIN_ROWS_OPTIONS,
    snapRunAt,
    STICKER_BASE_WIDTH,
    updateShowcasePlugin,
    updateShowcaseSticker,
    type ShowcaseElementId,
    type ShowcaseLayout,
} from "../core/showcase";
import { buildSmScrollTrack } from "../core/smScroll";
import { buildChartSvTrack } from "../core/smTiming";
import { formatSnapDivisor } from "../core/snaps";
import { computeFieldLayout } from "../core/view";
import {
    computeDifficulty,
    defaultCalculatorId,
    getDifficultyCalculator,
} from "../core/plugins/builtin/difficulty";
import { cancelMinaCalc } from "../platform/difficultyBackends";
import type { LoadedImage } from "../platform/media";
import type { Player } from "../platform/player";
import {
    deleteSticker,
    importSticker,
    listStickers,
    stickerFileName,
    stickersDir,
    stickerUrl,
} from "../platform/stickerStore";
import { LaneLights } from "../render/laneLights";
import { drawPlaytestField } from "../render/playtest";
import type { SkinRenderContext } from "../render/skinDraw";
import { HudHandles, type HudHandleBox } from "./HudHandles";
import {
    ChevronDownIcon,
    CloseIcon,
    PauseIcon,
    PlayIcon,
    SkipIcon,
} from "./commonIcons";
import { ShowcasePluginSettings } from "./ShowcasePluginSettings";
import { ShowcasePopover } from "./ShowcasePopover";

// The playtest HUD stays hidden in showcase recordings
const HIDDEN_HUD: PlaytestHudLayout = (() => {
    const hud = defaultPlaytestHud();
    for (const el of Object.values(hud)) el.visible = false;
    return hud;
})();

// MinaCalc channel of the star rating shown in the map info
const SHOWCASE_SR_CHANNEL = "showcase-sr";

// Toolbar hides itself after this long without mouse movement
const TOOLBAR_HIDE_MS = 2200;
// How long the "Press H" hint stays after hiding the toolbar
const HIDDEN_HINT_MS = 1500;

// What Customize mode has open at a spot (px) of the showcase
type CustomizePopover = { x: number; y: number } & (
    | { kind: "menu" }
    | { kind: "stickers" }
    | { kind: "sticker-menu"; id: string }
    | { kind: "plugin-menu"; id: string }
    | { kind: "plugin-settings"; id: string }
);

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
    judgementLine: boolean;
    playbackRate: number;
    layout: ShowcaseLayout;
    onLayoutChange: (change: (prev: ShowcaseLayout) => ShowcaseLayout) => void;
    hitsoundsOn: boolean;
    onToggleHitsounds: () => void;
    onTogglePlay: () => void;
    // Moves the song (and hitsounds) to `ms`; used by the intro skip
    onSeek: (ms: number) => void;
    // Enabled "showcase" plugins, placed from Customize's right-click menu
    plugins: readonly PluginCatalogEntry[];
    // `cancelKey`: the element's MinaCalc channel (see useShowcasePlugins)
    onRunPlugin: (
        entry: PluginCatalogEntry,
        params: Record<string, unknown>,
        cancelKey?: string,
    ) => Promise<PluginResult>;
    // The volume HUD is on screen: the mouse stays visible
    volumeHudVisible: boolean;
    onExit: () => void;
    // The end-of-map fade to black finished (see core/showcase.ts outro)
    onFinished: () => void;
}

// Lead-in running: the song starts at `fromMs` once `leadMs` of song time
// (at the playback rate) has scrolled by since `startPerf`
interface LeadIn {
    fromMs: number;
    leadMs: number;
    startPerf: number;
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
    judgementLine,
    playbackRate,
    layout,
    onLayoutChange,
    hitsoundsOn,
    onToggleHitsounds,
    onTogglePlay,
    onSeek,
    plugins,
    onRunPlugin,
    volumeHudVisible,
    onExit,
    onFinished,
}: ShowcaseViewProps) {
    useModalLayer({ onEscape: onExit });

    const rootRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const snapRef = useRef<HTMLDivElement>(null);
    const infoRef = useRef<HTMLDivElement>(null);
    const outroRef = useRef<HTMLDivElement>(null);
    const leadInRef = useRef<LeadIn | null>(null);
    const [leadIn, setLeadIn] = useState(false);
    const [size, setSize] = useState({ width: 1280, height: 720 });
    const [infoSize, setInfoSize] = useState({ w: 260, h: 90 });
    const [customizing, setCustomizing] = useState(false);
    const [toolbarVisible, setToolbarVisible] = useState(true);
    const [panel, setPanel] = useState<"info" | null>(null);
    const [popover, setPopover] = useState<CustomizePopover | null>(null);
    const pluginElsRef = useRef(new Map<string, HTMLDivElement>());
    const [library, setLibrary] = useState<string[]>([]);
    const [libraryError, setLibraryError] = useState<string | null>(null);
    // Folder of the sticker library (stickers are stored by file name)
    const [stickerDir, setStickerDir] = useState<string | null>(null);
    // Placed stickers whose file is not in the library
    const [missingStickers, setMissingStickers] = useState<
        ReadonlySet<string>
    >(() => new Set());
    useEffect(() => {
        let cancelled = false;
        void stickersDir().then((dir) => {
            if (!cancelled) setStickerDir(dir);
        });
        return () => {
            cancelled = true;
        };
    }, []);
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
        () =>
            svOn && !chart.smTiming
                ? buildChartSvTrack(chart, maxTime)
                : undefined,
        [svOn, chart, maxTime],
    );
    const smScroll = useMemo(
        () =>
            svOn && chart.smTiming
                ? buildSmScrollTrack(chart.smTiming, maxTime)
                : undefined,
        [svOn, chart.smTiming, maxTime],
    );
    const snapRuns = useMemo(
        () => computeSnapRuns(chart, layout.snapMinRows),
        [chart, layout.snapMinRows],
    );
    const skipTarget = useMemo(() => introSkipTarget(chart), [chart]);
    const endMs = useMemo(() => showcaseEndMs(chart), [chart]);
    const pluginRuns = useShowcasePlugins(
        layout.plugins,
        plugins,
        chart,
        playbackRate,
        onRunPlugin,
    );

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
        smScroll,
        skin,
        fieldOpacity,
        judgementLine,
        lane: baseField.laneWidth * fieldScale,
        fieldAnchor,
        snapRuns,
        snapVisible: layout.elements.snap.visible,
        skipTarget,
        autoSkipIntro: layout.autoSkipIntro,
        onSeek,
        pluginRuns,
        customizing,
        endMs,
        autoEnd: layout.autoEnd,
        onTogglePlay,
        onFinished,
    });
    liveRef.current = {
        chart,
        pxPerMs,
        upscroll,
        svTrack,
        smScroll,
        skin,
        fieldOpacity,
        judgementLine,
        lane: baseField.laneWidth * fieldScale,
        fieldAnchor,
        snapRuns,
        snapVisible: layout.elements.snap.visible,
        skipTarget,
        autoSkipIntro: layout.autoSkipIntro,
        onSeek,
        pluginRuns,
        customizing,
        endMs,
        autoEnd: layout.autoEnd,
        onTogglePlay,
        onFinished,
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
        const calc = getDifficultyCalculator(defaultCalculatorId(chart));
        if (!calc) return;
        // A newer rating (or leaving) supersedes this one in MinaCalc
        computeDifficulty(calc, chart, {
            rate: playbackRate,
            cancelKey: SHOWCASE_SR_CHANNEL,
        })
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
            cancelMinaCalc(SHOWCASE_SR_CHANNEL);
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
        const laneLights = new LaneLights();
        // End-of-map outro: armed while playing before the end; outroStart
        // is the wall-clock start of the running outro
        let outroArmed = false;
        let outroStart: number | null = null;
        let outroFading = false;
        let wasPlaying = player.playing;

        function cancelOutro() {
            outroStart = null;
            if (outroFading) player.resetOutputFade();
            outroFading = false;
            const cover = outroRef.current;
            if (cover) cover.style.opacity = "0";
        }

        function frame() {
            const live = liveRef.current;
            const now = performance.now();
            let songMs: number;
            const lead = leadInRef.current;
            if (lead) {
                // Lead-in: the chart scrolls in at the playback speed while
                // the song waits at its start
                const elapsed = (now - lead.startPerf) * player.rate;
                if (elapsed >= lead.leadMs) {
                    leadInRef.current = null;
                    setLeadIn(false);
                    live.onTogglePlay();
                    songMs = player.visualTimeMs();
                } else {
                    songMs = lead.fromMs - lead.leadMs + elapsed;
                }
            } else {
                songMs = player.visualTimeMs();
            }
            const playingNow = player.playing;
            const jumpedBack = songMs < lastMs - 30;
            if (!playingNow || jumpedBack) autoSkipped = false;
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
            const skippable =
                leadInRef.current === null &&
                canSkipIntro(live.skipTarget, songMs);
            if (skippable !== lastCanSkip) {
                lastCanSkip = skippable;
                setCanSkip(skippable);
            }

            // Outro: a pause, a jump back, Customize or turning it off
            // cancels it; the song ending on its own does not
            if (outroStart !== null) {
                const pausedByUser =
                    !playingNow && songMs < player.durationMs - 50;
                if (
                    jumpedBack ||
                    pausedByUser ||
                    live.customizing ||
                    !live.autoEnd
                ) {
                    cancelOutro();
                }
            }
            if (
                outroStart === null &&
                live.endMs !== null &&
                live.autoEnd &&
                !live.customizing
            ) {
                const reachedEnd = playingNow
                    ? songMs >= live.endMs
                    : wasPlaying && songMs >= player.durationMs - 50;
                if (outroArmed && reachedEnd) {
                    outroArmed = false;
                    outroStart = now;
                } else if (playingNow) {
                    outroArmed = songMs < live.endMs;
                } else if (!reachedEnd) {
                    outroArmed = false;
                }
            }
            if (outroStart !== null) {
                const elapsed = now - outroStart;
                if (!outroFading && elapsed >= OUTRO_DELAY_MS) {
                    outroFading = true;
                    player.fadeOutputOut(
                        OUTRO_FADE_MS - (elapsed - OUTRO_DELAY_MS),
                    );
                }
                const outro = showcaseOutroAt(elapsed);
                const cover = outroRef.current;
                if (cover) cover.style.opacity = String(outro.black);
                if (outro.done) {
                    // Stays black until the showcase closes
                    outroStart = null;
                    outroFading = false;
                    live.onFinished();
                }
            }
            wasPlaying = playingNow;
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
                        smScroll: live.smScroll,
                        heldLanes: auto.activeLanes,
                        laneLights: laneLights.update(auto.activeLanes, now),
                        lightClockMs: now,
                        keyLabels: [],
                        skin: live.skin,
                        preferredLaneWidth: live.lane,
                        fieldAnchor: live.fieldAnchor,
                        fieldOpacity: live.fieldOpacity,
                        judgementLine: live.judgementLine,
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
            for (const [id, el] of pluginElsRef.current) {
                const run = live.pluginRuns[id];
                const now = run ? showcaseFrameAt(run.frames, songMs) : null;
                let text = now?.text ?? "";
                // Something to see and move while customizing
                if (!now && live.customizing) {
                    if (run?.error) text = "⚠";
                    else if (!run || run.loading) text = "…";
                    else text = run.frames[0]?.text ?? "—";
                }
                const label = now?.label ?? "";
                const color = now?.color ?? "";
                const [textEl, labelEl] = el.children as unknown as [
                    HTMLElement,
                    HTMLElement,
                ];
                if (textEl.textContent !== text) textEl.textContent = text;
                if (labelEl.textContent !== label) labelEl.textContent = label;
                if (el.dataset.color !== color) {
                    el.dataset.color = color;
                    textEl.style.color = color;
                }
                const visibility = text || label ? "" : "hidden";
                if (el.style.visibility !== visibility) {
                    el.style.visibility = visibility;
                }
            }
            raf = requestAnimationFrame(frame);
        }
        raf = requestAnimationFrame(frame);
        return () => {
            cancelAnimationFrame(raf);
            // Never leave the app silent after a fade
            player.resetOutputFade();
        };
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
                if (!e.repeat) togglePlayRef.current();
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

    // Play / pause. Playing from before the first note first scrolls the
    // chart in (lead-in, see showcaseLeadInMs), then starts the song; a
    // press during the lead-in cancels it.
    function togglePlay() {
        if (leadInRef.current) {
            leadInRef.current = null;
            setLeadIn(false);
            return;
        }
        if (!player.playing) {
            const nowMs = player.timeMs();
            // Same rule as the editor's Play: at the very end, from the start
            const fromMs =
                player.durationMs > 0 && nowMs >= player.durationMs - 50
                    ? 0
                    : nowMs;
            const leadMs = showcaseLeadInMs(chart, fromMs);
            if (leadMs > 0) {
                leadInRef.current = {
                    fromMs,
                    leadMs,
                    startPerf: performance.now(),
                };
                setLeadIn(true);
                return;
            }
        }
        onTogglePlay();
    }
    const togglePlayRef = useRef(togglePlay);
    togglePlayRef.current = togglePlay;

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
            setPopover(null);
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
            const files = await listStickers();
            setLibrary(files);
            // A file back in the library is tried again
            setMissingStickers((prev) =>
                [...prev].some((f) => files.includes(f))
                    ? new Set([...prev].filter((f) => !files.includes(f)))
                    : prev,
            );
            setLibraryError(null);
        } catch (e) {
            setLibraryError(e instanceof Error ? e.message : String(e));
        }
    }

    useEffect(() => {
        if (popover?.kind === "stickers") void refreshLibrary();
    }, [popover?.kind]);

    async function addImageToLibrary(at: HudPoint) {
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
            const file = await importSticker(picked);
            await refreshLibrary();
            placeSticker(file, at);
        } catch (e) {
            setLibraryError(e instanceof Error ? e.message : String(e));
        }
    }

    function newElementId(prefix: string): string {
        return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
    }

    // Pane fractions of a spot in px
    function toFractions(spot: HudPoint): HudPoint {
        return {
            x: spot.x / Math.max(1, size.width),
            y: spot.y / Math.max(1, size.height),
        };
    }

    function placeSticker(file: string, at: HudPoint) {
        const id = newElementId("st");
        onLayoutChange((prev) =>
            addShowcaseSticker(prev, file, id, toFractions(at)),
        );
        setPopover(null);
    }

    function placePlugin(pluginId: string, at: HudPoint) {
        const id = newElementId("pl");
        onLayoutChange((prev) =>
            addShowcasePlugin(prev, pluginId, id, toFractions(at)),
        );
        setPopover(null);
    }

    function pluginName(pluginId: string): string {
        return plugins.find((p) => p.meta.id === pluginId)?.meta.name ?? pluginId;
    }

    // Customize mode: right-click adds elements, or acts on the one under
    // the mouse
    function openMenu(
        e: ReactMouseEvent<HTMLElement>,
        target:
            | { kind: "menu" }
            | { kind: "sticker-menu"; id: string }
            | { kind: "plugin-menu"; id: string },
    ) {
        e.preventDefault();
        e.stopPropagation();
        const rect = rootRef.current?.getBoundingClientRect();
        setPopover({
            ...target,
            x: e.clientX - (rect?.left ?? 0),
            y: e.clientY - (rect?.top ?? 0),
        });
    }

    async function removeFromLibrary(file: string) {
        try {
            await deleteSticker(file);
            // Placed copies of it go too
            onLayoutChange((prev) => {
                let next = prev;
                for (const s of prev.stickers) {
                    if (s.file === file) next = removeShowcaseSticker(next, s.id);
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
            label: stickerFileName(s.file).replace(/_\d+\.\w+$/, ""),
        };
    }

    const pluginBoxes: Record<string, HudHandleBox> = {};
    for (const p of layout.plugins) {
        pluginBoxes[p.id] = {
            x: p.x * size.width,
            y: p.y * size.height,
            ...SHOWCASE_PLUGIN_BOX,
            scale: p.scale,
            visible: true,
            label: pluginName(p.pluginId),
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

    function renderPopover(p: CustomizePopover) {
        const close = () => setPopover(null);
        if (p.kind === "stickers") {
            return (
                <ShowcasePopover
                    key="stickers"
                    x={p.x}
                    y={p.y}
                    ariaLabel="Sticker library"
                    className="stickers"
                    onClose={close}
                >
                    <div className="inline-row">
                        <button
                            type="button"
                            className="btn-compact"
                            onClick={() => void addImageToLibrary(p)}
                        >
                            Add image…
                        </button>
                        <span className="panel-hint">
                            Click a sticker to place it here.
                        </span>
                    </div>
                    {libraryError && (
                        <div className="panel-hint active">{libraryError}</div>
                    )}
                    <div className="showcase-sticker-grid">
                        {library.length === 0 && (
                            <span className="panel-hint">
                                Your sticker library is empty.
                            </span>
                        )}
                        {library.map((file) => (
                            <div key={file} className="showcase-sticker-cell">
                                <button
                                    type="button"
                                    title="Place on the showcase"
                                    aria-label="Place on the showcase"
                                    onClick={() => placeSticker(file, p)}
                                >
                                    {stickerDir !== null && (
                                        <img
                                            src={stickerUrl(stickerDir, file)}
                                            alt=""
                                        />
                                    )}
                                </button>
                                <button
                                    type="button"
                                    className="showcase-sticker-delete"
                                    title="Delete from the library"
                                    aria-label="Delete from the library"
                                    onClick={() => void removeFromLibrary(file)}
                                >
                                    <CloseIcon size={12} className="icon-inline" />
                                </button>
                            </div>
                        ))}
                    </div>
                </ShowcasePopover>
            );
        }

        if (p.kind === "plugin-settings") {
            const box = layout.plugins.find((b) => b.id === p.id);
            if (!box) return null;
            return (
                <ShowcasePopover
                    key="plugin-settings"
                    x={p.x}
                    y={p.y}
                    ariaLabel={`${pluginName(box.pluginId)} settings`}
                    onClose={close}
                >
                    <ShowcasePluginSettings
                        name={pluginName(box.pluginId)}
                        entry={plugins.find((e) => e.meta.id === box.pluginId)}
                        params={box.params}
                        run={pluginRuns[box.id]}
                        keyCount={chart.keyCount}
                        onChange={(params) =>
                            onLayoutChange((prev) =>
                                updateShowcasePlugin(prev, box.id, { params }),
                            )
                        }
                    />
                </ShowcasePopover>
            );
        }

        if (p.kind === "sticker-menu" || p.kind === "plugin-menu") {
            const { id } = p;
            const isPlugin = p.kind === "plugin-menu";
            return (
                <ShowcasePopover
                    key={`${p.kind}-${id}`}
                    x={p.x}
                    y={p.y}
                    ariaLabel="Element menu"
                    className="menu"
                    onClose={close}
                >
                    {isPlugin && (
                        <button
                            type="button"
                            onClick={() =>
                                setPopover({
                                    kind: "plugin-settings",
                                    id,
                                    x: p.x,
                                    y: p.y,
                                })
                            }
                        >
                            Settings…
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => {
                            onLayoutChange((prev) =>
                                isPlugin
                                    ? updateShowcasePlugin(prev, id, { scale: 1 })
                                    : updateShowcaseSticker(prev, id, {
                                          scale: 1,
                                      }),
                            );
                            close();
                        }}
                    >
                        Reset size
                    </button>
                    <button
                        type="button"
                        className="danger"
                        onClick={() => {
                            onLayoutChange((prev) =>
                                isPlugin
                                    ? removeShowcasePlugin(prev, id)
                                    : removeShowcaseSticker(prev, id),
                            );
                            close();
                        }}
                    >
                        Remove
                    </button>
                </ShowcasePopover>
            );
        }

        const pluginsFull = layout.plugins.length >= MAX_SHOWCASE_PLUGINS;
        return (
            <ShowcasePopover
                key="menu"
                x={p.x}
                y={p.y}
                ariaLabel="Add to the showcase"
                className="menu"
                onClose={close}
            >
                <button
                    type="button"
                    disabled={layout.stickers.length >= MAX_SHOWCASE_STICKERS}
                    onClick={() =>
                        setPopover({ kind: "stickers", x: p.x, y: p.y })
                    }
                >
                    Add sticker…
                </button>
                <div className="showcase-menu-title">
                    {pluginsFull
                        ? `Add plugin (limit of ${MAX_SHOWCASE_PLUGINS} reached)`
                        : "Add plugin"}
                </div>
                {plugins.length === 0 && (
                    <span className="panel-hint">
                        No Showcase plugins enabled.
                    </span>
                )}
                {plugins.map((entry) => (
                    <button
                        key={entry.meta.id}
                        type="button"
                        disabled={pluginsFull}
                        title={entry.meta.description}
                        onClick={() => placePlugin(entry.meta.id, p)}
                    >
                        {entry.meta.name}
                    </button>
                ))}
            </ShowcasePopover>
        );
    }

    return (
        <div
            ref={rootRef}
            className={`showcase${toolbarVisible || customizing || volumeHudVisible ? "" : " hide-cursor"}`}
            onMouseMove={revealToolbar}
            onContextMenu={(e) => {
                if (customizing) openMenu(e, { kind: "menu" });
            }}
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

            {stickerDir !== null &&
                layout.stickers.map((s) => {
                    const box = stickerBoxes[s.id];
                    const w = box.w * box.scale;
                    const place = {
                        left: box.x - w / 2,
                        top: box.y - (box.h * box.scale) / 2,
                        width: w,
                    };
                    // Not in this library (e.g. from a shared preset): kept in
                    // the layout, shown only while customizing so it can go
                    if (missingStickers.has(s.file)) {
                        return customizing ? (
                            <div
                                key={s.id}
                                className="showcase-sticker showcase-sticker-missing"
                                title={`Sticker not in your library: ${s.file}`}
                                style={{ ...place, height: box.h * box.scale }}
                            >
                                {s.file}
                            </div>
                        ) : null;
                    }
                    return (
                        <img
                            key={s.id}
                            className="showcase-sticker"
                            src={stickerUrl(stickerDir, s.file)}
                            alt=""
                            draggable={false}
                            style={place}
                            onError={() =>
                                setMissingStickers((prev) =>
                                    prev.has(s.file)
                                        ? prev
                                        : new Set(prev).add(s.file),
                                )
                            }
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

            {layout.plugins.map((p) => {
                const box = pluginBoxes[p.id];
                return (
                    <div
                        key={p.id}
                        ref={(el) => {
                            if (el) pluginElsRef.current.set(p.id, el);
                            else pluginElsRef.current.delete(p.id);
                        }}
                        className="showcase-plugin"
                        style={{
                            left: box.x - box.w / 2,
                            top: box.y - box.h / 2,
                            width: box.w,
                            height: box.h,
                            transform: `scale(${box.scale})`,
                        }}
                    >
                        <span className="showcase-plugin-text" />
                        <span className="showcase-plugin-label" />
                    </div>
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
                        onContextMenu={(id, e) =>
                            openMenu(e, { kind: "sticker-menu", id })
                        }
                    />
                    <HudHandles
                        boxes={pluginBoxes}
                        order={layout.plugins.map((p) => p.id)}
                        paneWidth={size.width}
                        paneHeight={size.height}
                        onChange={(id, patch) =>
                            onLayoutChange((prev) =>
                                updateShowcasePlugin(prev, id, {
                                    ...(typeof patch?.x === "number" &&
                                    typeof patch.y === "number"
                                        ? { x: patch.x, y: patch.y }
                                        : {}),
                                    // null: double-click, back to its size
                                    ...(patch === null
                                        ? { scale: 1 }
                                        : patch.scale !== undefined
                                          ? { scale: patch.scale }
                                          : {}),
                                }),
                            )
                        }
                        onRemove={(id) =>
                            onLayoutChange((prev) =>
                                removeShowcasePlugin(prev, id),
                            )
                        }
                        onContextMenu={(id, e) =>
                            openMenu(e, { kind: "plugin-menu", id })
                        }
                    />
                    <div className="showcase-hint bottom visible">
                        Right-click to add stickers or plugins
                    </div>
                </>
            )}

            {customizing && popover && renderPopover(popover)}

            <div ref={outroRef} className="showcase-outro" aria-hidden />

            <div
                className={`showcase-toolbar${toolbarVisible || customizing || panel ? " visible" : ""}`}
                onMouseMove={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.stopPropagation()}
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
                    className="btn-compact btn-with-icon"
                    title="Play / pause (Space)"
                    onClick={(e) => {
                        e.currentTarget.blur();
                        togglePlay();
                    }}
                >
                    {playing || leadIn ? (
                        <PauseIcon size={12} />
                    ) : (
                        <PlayIcon size={12} />
                    )}
                    {playing || leadIn ? "Pause" : "Play"}
                </button>
                {canSkip && (
                    <button
                        type="button"
                        className="btn-compact btn-with-icon"
                        title="Skip the intro without notes (S)"
                        onClick={(e) => {
                            e.currentTarget.blur();
                            skipIntro();
                        }}
                    >
                        <SkipIcon size={12} />
                        Skip intro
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
                    className={`btn-compact btn-with-icon${panel === "info" ? " active-seg" : ""}`}
                    onClick={() => setPanel((p) => (p === "info" ? null : "info"))}
                >
                    Map info
                    <ChevronDownIcon size={12} />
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
                        aria-label="BG opacity"
                        aria-valuetext={`${Math.round(layout.backgroundOpacity * 100)}%`}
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
                        <label
                            className="check-row"
                            title="After the last note, fade picture and sound to black and go back to the editor"
                        >
                            <input
                                type="checkbox"
                                checked={layout.autoEnd}
                                onChange={(e) => {
                                    const on = e.target.checked;
                                    onLayoutChange((prev) => ({
                                        ...prev,
                                        autoEnd: on,
                                    }));
                                }}
                            />
                            <span>Auto-end (fade out after the last note)</span>
                        </label>
                    </div>
                )}
            </div>
        </div>
    );
}
