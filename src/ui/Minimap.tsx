import { useEffect, useRef, useState } from "react";
import { useFrameThrottle } from "./useFrameThrottle";
import { BG_APP_RGB } from "./theme";
import { noteEnd, isHoldNote, type Chart } from "../core/model";
import { getCachedSmGimmickMarkers } from "../core/smTiming";
import { type ChartSection } from "../core/sections";
import {
    DEFAULT_SKIN_RENDER_CONTEXT,
    drawMinimapLnBody,
    drawMinimapNoteHead,
    minimapNoteHeadHeight,
    resolveMinimapLaneStyle,
    SELECTION_COLOR,
    type SkinRenderContext,
    drawMinimapLnTail,
} from "../render/skinDraw";
import type { Player } from "../platform/player";
import { PING_DURATION_MS, type PingStore } from "../core/collab/pings";
import {
    clampMinimapScale,
    clampMinimapStart,
    computeMinimapPlacement,
    DEFAULT_MINIMAP_PX_PER_MS,
    followMinimapStart,
    MINIMAP_PAD,
    minimapSpanMs,
    minimapTimeToY,
    minimapVisibleRange,
    minimapYToTime,
    type MinimapLayout,
    type MinimapSide,
} from "../core/minimap";

// View spans covered by the offscreen static buffer (one before the view,
// the view, one after)
const MINIMAP_BUFFER_SPANS = 3;
const MINIMAP_BACKGROUND = `rgba(${BG_APP_RGB}, 0.86)`;

function lowerBoundTime<T extends { time: number }>(
    items: readonly T[],
    target: number,
): number {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (items[mid].time < target) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

interface MinimapProps {
    chart: Chart;
    currentTime: number;
    maxTime: number;
    pxPerMs: number;
    upscroll: boolean;
    invertScroll: boolean;
    selectedIds: ReadonlySet<number>;
    onSeek: (ms: number) => void;
    seekVersion: number;
    ignorePointer: boolean;
    preferredLaneWidth?: number;
    fieldAnchor?: number;
    player?: Player;
    playing?: boolean;
    timeOffsetMs?: number;
    sections?: readonly ChartSection[];
    // Position, width and visibility from the layout (default: attached left)
    layout?: MinimapLayout;
    skin?: SkinRenderContext;
    // Collab: pings show as marks while they last
    pings?: PingStore;
    // Color of the selected notes (collab: this mapper's own color)
    selectionColor?: string;
}

export function Minimap({
    chart,
    currentTime,
    maxTime,
    pxPerMs,
    invertScroll,
    preferredLaneWidth,
    fieldAnchor,
    selectedIds,
    seekVersion,
    ignorePointer,
    upscroll,
    sections,
    player,
    playing = false,
    layout,
    skin,
    timeOffsetMs = 0,
    onSeek,
    pings,
    selectionColor = SELECTION_COLOR,
}: MinimapProps) {
    const pingsRef = useRef(pings);
    pingsRef.current = pings;
    const currentTimeRef = useRef(currentTime);
    currentTimeRef.current = currentTime;
    const anchorRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const draggingRef = useRef(false);
    const manualScrollRef = useRef(false);
    const prevSeekVersionRef = useRef(seekVersion);
    const [stageSize, setStageSize] = useState({ width: 800, height: 500 });
    const [scale, setScale] = useState(DEFAULT_MINIMAP_PX_PER_MS);
    const [viewStart, setViewStart] = useState(0);
    const [hoverY, setHoverY] = useState<number | null>(null);
    // Where the view is now. While playing only this moves (no re-renders);
    // `viewStart` catches up on pause, so drawing always reads this one.
    const liveViewStartRef = useRef(viewStart);
    const timeOffsetMsRef = useRef(timeOffsetMs);
    timeOffsetMsRef.current = timeOffsetMs;

    useEffect(() => {
        if (ignorePointer) setHoverY(null);
    }, [ignorePointer]);

    // Measure parent `.stage` so we know exact playfield left edge (x0) and height
    useEffect(() => {
        const parent = anchorRef.current?.parentElement;
        if (!parent) return;
        const update = () => {
            const width = Math.floor(parent.clientWidth);
            const height = Math.floor(parent.clientHeight);
            if (width > 0 && height > 0) {
                setStageSize((prev) =>
                    prev.width === width && prev.height === height
                        ? prev
                        : { width, height },
                );
            }
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(parent);
        return () => observer.disconnect();
    }, []);

    const placement = layout?.hidden
        ? null
        : computeMinimapPlacement(
              stageSize.width,
              stageSize.height,
              chart.keyCount,
              layout ?? "left",
              preferredLaneWidth,
              fieldAnchor,
          );
    // The minimap flips to the other side of the field when it has no room
    const effectiveSide: MinimapSide = placement?.side ?? "left";
    const height = stageSize.height;
    const spanMs = minimapSpanMs(height, scale, maxTime);
    const placementWidth = placement?.width ?? 0;

    // Auto-follow currentTime unless the user manually scrolled the minimap.
    // Any explicit seek (playfield wheel, slider, timing jump, minimap click) re-enables follow.
    useEffect(() => {
        if (seekVersion !== prevSeekVersionRef.current) {
            prevSeekVersionRef.current = seekVersion;
            manualScrollRef.current = false;
            if (playing && player) {
                const nowMs = Math.max(
                    0,
                    player.visualTimeMs() + timeOffsetMsRef.current,
                );
                liveViewStartRef.current = followMinimapStart(
                    liveViewStartRef.current,
                    nowMs,
                    maxTime,
                    spanMs,
                );
            }
        }
        if (playing && player) return;
        if (draggingRef.current || manualScrollRef.current) return;
        const nextStart = followMinimapStart(
            liveViewStartRef.current,
            currentTime,
            maxTime,
            spanMs,
        );
        liveViewStartRef.current = nextStart;
        setViewStart(nextStart);
    }, [currentTime, maxTime, spanMs, seekVersion, playing, player]);

    // Native non-passive wheel listener: scroll minimap window, or Ctrl+wheel to zoom it
    const wheelStateRef = useRef({
        maxTime,
        spanMs,
        invertScroll,
        currentTime,
    });
    wheelStateRef.current = { maxTime, spanMs, invertScroll, currentTime };
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        function onWheel(e: WheelEvent) {
            if (e.altKey) return; // let Alt+Wheel volume HUD handle it
            e.preventDefault();
            e.stopPropagation();
            if (e.deltaY === 0) return;

            const {
                maxTime: maxT,
                spanMs: span,
                invertScroll: inv,
            } = wheelStateRef.current;

            if (e.ctrlKey || e.metaKey) {
                const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
                setScale((s) => clampMinimapScale(s * factor));
                return;
            }

            const rawDir = e.deltaY < 0 ? 1 : -1;
            const dir = inv ? -rawDir : rawDir;
            const step = span * 0.14;
            manualScrollRef.current = true;
            const nextStart = clampMinimapStart(
                liveViewStartRef.current + dir * step,
                maxT,
                span,
            );
            liveViewStartRef.current = nextStart;
            setViewStart(nextStart);
        }
        canvas.addEventListener("wheel", onWheel, { passive: false });
        return () => canvas.removeEventListener("wheel", onWheel);
    }, [placement !== null]);

    const renderStateRef = useRef({
        placement,
        height,
        chart,
        maxTime,
        spanMs,
        skin,
        side: effectiveSide,
        selectedIds,
        selectionColor,
        upscroll,
        sections,
        pxPerMs,
        hoverY,
    });
    renderStateRef.current = {
        placement,
        height,
        chart,
        maxTime,
        spanMs,
        skin,
        side: effectiveSide,
        selectedIds,
        selectionColor,
        upscroll,
        sections,
        pxPerMs,
        hoverY,
    };

    // Static content (sections, lines, notes) is drawn once into an offscreen
    // buffer that covers MINIMAP_BUFFER_SPANS view spans around the view.
    // Scrolling and auto-follow only blit another slice of it; the buffer is
    // redrawn when the view leaves it or the content changes.
    const staticRangeRef = useRef<{
        start: number;
        span: number;
        height: number;
        viewSpan: number;
        viewHeight: number;
        pixelWidth: number;
    } | null>(null);

    function drawStaticLayer(activeViewStart: number) {
        const st = renderStateRef.current;
        if (!st.placement || st.placement.width <= 0 || st.height <= 0) return;

        let off = staticCanvasRef.current;
        if (!off) {
            off = document.createElement("canvas");
            staticCanvasRef.current = off;
        }
        const ctx = off.getContext("2d");
        if (!ctx) return;

        const { width } = st.placement;
        const {
            height: viewH,
            chart: ch,
            spanMs: viewSpan,
            skin: sk,
            side: sd,
            selectedIds: sel,
            selectionColor: selColor,
            upscroll: up,
            sections: secs,
        } = st;

        // Buffer geometry: same px per ms as the view, one span before it
        const span = viewSpan * MINIMAP_BUFFER_SPANS;
        const rangeStart = Math.max(0, activeViewStart - viewSpan);
        const usable = Math.max(1, viewH - MINIMAP_PAD * 2);
        const h = usable * MINIMAP_BUFFER_SPANS + MINIMAP_PAD * 2;

        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(width * dpr);
        const pixelH = Math.round(h * dpr);
        if (off.width !== pixelW || off.height !== pixelH) {
            off.width = pixelW;
            off.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        ctx.clearRect(0, 0, width, h);
        ctx.fillStyle = MINIMAP_BACKGROUND;
        ctx.fillRect(0, 0, width, h);

        const rangeEnd = rangeStart + span;
        const padLeft = sd === "right" ? 4 : 7;
        const padRight = sd === "right" ? 7 : 4;
        const innerW = Math.max(4, width - padLeft - padRight);
        const colW = innerW / Math.max(1, ch.keyCount);

        if (ch.keyCount <= 10) {
            ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let i = 0; i <= ch.keyCount; i++) {
                const x = Math.round(padLeft + i * colW) + 0.5;
                ctx.moveTo(x, MINIMAP_PAD);
                ctx.lineTo(x, h - MINIMAP_PAD);
            }
            ctx.stroke();
        }

        const toY = (t: number) =>
            minimapTimeToY(t, rangeStart, span, h, MINIMAP_PAD, up);

        if (secs && secs.length > 0) {
            for (const sec of secs) {
                if (sec.end < rangeStart || sec.start > rangeEnd) continue;
                const yA = toY(sec.start);
                const yB = toY(sec.end);
                const yTop = Math.max(MINIMAP_PAD, Math.min(yA, yB));
                const yBot = Math.min(h - MINIMAP_PAD, Math.max(yA, yB));
                if (yBot <= yTop) continue;

                ctx.save();
                ctx.fillStyle = sec.color;
                ctx.globalAlpha = sec.locked ? 0.16 : 0.07;
                ctx.fillRect(padLeft - 2, yTop, innerW + 4, yBot - yTop);
                ctx.globalAlpha = sec.locked ? 0.9 : 0.45;
                ctx.fillRect(padLeft - 2, yTop, 2, yBot - yTop);
                ctx.restore();
            }
        }

        if (ch.timingPoints.length > 0) {
            ctx.fillStyle = "rgba(224, 82, 82, 0.8)";
            const tpStart = lowerBoundTime(ch.timingPoints, rangeStart);
            for (let i = tpStart; i < ch.timingPoints.length; i++) {
                const tp = ch.timingPoints[i];
                if (tp.time > rangeEnd) break;
                ctx.fillRect(
                    padLeft - 2,
                    Math.round(toY(tp.time)),
                    innerW + 4,
                    1,
                );
            }
        }

        if (ch.svPoints.length > 0) {
            const svStart = lowerBoundTime(ch.svPoints, rangeStart);
            const svEnd = lowerBoundTime(ch.svPoints, rangeEnd + 0.5);
            const svSpanCount = svEnd - svStart;
            if (svSpanCount > 0) {
                // Same density per view span as before buffering
                const maxLines = 2400 * MINIMAP_BUFFER_SPANS;
                const stride =
                    svSpanCount > maxLines
                        ? Math.ceil(svSpanCount / maxLines)
                        : 1;
                const drawnRows = new Set<number>();
                ctx.fillStyle = "rgba(76, 217, 100, 0.7)";
                for (let i = svStart; i < svEnd; i += stride) {
                    const rowY = Math.round(toY(ch.svPoints[i].time));
                    if (drawnRows.has(rowY)) continue;
                    drawnRows.add(rowY);
                    ctx.fillRect(padLeft - 2, rowY, innerW + 4, 1);
                }
            }
        }

        if (ch.smTiming) {
            const markers = getCachedSmGimmickMarkers(ch.smTiming);
            for (const mk of markers) {
                const endMs = mk.endTimeMs ?? mk.timeMs;
                if (endMs < rangeStart || mk.timeMs > rangeEnd) continue;
                const color =
                    mk.kind === "stop"
                        ? "rgba(245, 159, 0, 0.85)"
                        : mk.kind === "delay"
                          ? "rgba(59, 201, 219, 0.85)"
                          : mk.kind === "warp"
                            ? "rgba(177, 151, 252, 0.85)"
                            : mk.kind === "fake"
                              ? "rgba(218, 119, 242, 0.8)"
                              : mk.kind === "speed"
                                ? "rgba(77, 171, 247, 0.8)"
                                : "rgba(105, 219, 124, 0.8)";
                if (mk.endTimeMs !== undefined && mk.endTimeMs > mk.timeMs) {
                    const yA = toY(mk.timeMs);
                    const yB = toY(mk.endTimeMs);
                    const topY = Math.max(MINIMAP_PAD, Math.min(yA, yB));
                    const botY = Math.min(h - MINIMAP_PAD, Math.max(yA, yB));
                    if (botY > topY) {
                        ctx.save();
                        ctx.globalAlpha = 0.22;
                        ctx.fillStyle = color;
                        ctx.fillRect(
                            padLeft - 2,
                            topY,
                            innerW + 4,
                            botY - topY,
                        );
                        ctx.restore();
                    }
                }
                if (mk.timeMs >= rangeStart && mk.timeMs <= rangeEnd) {
                    ctx.fillStyle = color;
                    ctx.fillRect(
                        padLeft - 2,
                        Math.round(toY(mk.timeMs)),
                        innerW + 4,
                        1.5,
                    );
                }
            }
        }

        const noteW = Math.max(1.5, colW - (colW >= 5 ? 1.5 : 0.5));
        const noteInset = (colW - noteW) / 2;
        const skinCtx = sk ?? DEFAULT_SKIN_RENDER_CONTEXT;
        const laneStyles = Array.from({ length: ch.keyCount }, (_, lane) =>
            resolveMinimapLaneStyle(skinCtx, ch.keyCount, lane),
        );

        for (let i = 0; i < ch.notes.length; i++) {
            const note = ch.notes[i];
            if (note.time > rangeEnd) break;
            if (!isHoldNote(note) || note.release < rangeStart) continue;
            const selected = sel.has(note.id);
            const isRoll = note.type === "roll";
            const style = laneStyles[note.lane];
            const x = padLeft + note.lane * colW + noteInset;
            const rawHead = toY(note.time);
            const rawTail = toY(note.release);
            const headHalf = isRoll
                ? 0
                : minimapNoteHeadHeight(style, noteW, true) / 2;

            const anchorHead = up
                ? Math.min(rawTail, rawHead + headHalf)
                : Math.max(rawTail, rawHead - headHalf);
            const yTop = Math.max(MINIMAP_PAD, Math.min(anchorHead, rawTail));
            const yBot = Math.min(
                h - MINIMAP_PAD,
                Math.max(anchorHead, rawTail),
            );
            const bodyH = yBot - yTop;
            if (bodyH < 0.5) continue;

            drawMinimapLnBody(
                ctx,
                style,
                x,
                yTop,
                noteW,
                bodyH,
                up,
                selected,
                isRoll,
                selColor,
            );
            if (note.release >= rangeStart && note.release <= rangeEnd) {
                drawMinimapLnTail(
                    ctx,
                    style,
                    x,
                    rawTail,
                    noteW,
                    up,
                    selected,
                    isRoll,
                    selColor,
                );
            }
        }

        const headStartIdx = lowerBoundTime(ch.notes, rangeStart);
        for (let i = headStartIdx; i < ch.notes.length; i++) {
            const note = ch.notes[i];
            if (note.time > rangeEnd) break;
            if (noteEnd(note) < rangeStart) continue;
            const selected = sel.has(note.id);
            const x = padLeft + note.lane * colW + noteInset;
            const yHead = toY(note.time);

            drawMinimapNoteHead(
                ctx,
                laneStyles[note.lane],
                x,
                yHead,
                noteW,
                note.type,
                up,
                selected,
                selColor,
            );
        }

        staticRangeRef.current = {
            start: rangeStart,
            span,
            height: h,
            viewSpan,
            viewHeight: viewH,
            pixelWidth: pixelW,
        };
    }

    // Redraws the buffer only if it does not cover the view (or is stale)
    function ensureStaticLayer(activeViewStart: number) {
        const st = renderStateRef.current;
        const r = staticRangeRef.current;
        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round((st.placement?.width ?? 0) * dpr);
        const covers =
            r !== null &&
            r.viewSpan === st.spanMs &&
            r.viewHeight === st.height &&
            r.pixelWidth === pixelW &&
            activeViewStart >= r.start - 1e-6 &&
            activeViewStart + st.spanMs <= r.start + r.span + 1e-6;
        if (!covers) drawStaticLayer(activeViewStart);
        return staticRangeRef.current;
    }

    function drawDynamicLayer(nowMs: number, activeViewStart: number) {
        const st = renderStateRef.current;
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (
            !st.placement ||
            !canvas ||
            !ctx ||
            st.placement.width <= 0 ||
            st.height <= 0
        ) {
            return;
        }
        const range = ensureStaticLayer(activeViewStart);
        const staticOff = staticCanvasRef.current;
        if (!range || !staticOff) return;

        const { width } = st.placement;
        const {
            height: h,
            spanMs: span,
            side: sd,
            upscroll: up,
            maxTime: maxT,
        } = st;
        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(width * dpr);
        const pixelH = Math.round(h * dpr);
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, h);

        // Slice of the buffer under the view, aligned to device pixels; the
        // top and bottom margins only show the background, as before
        const usable = h - MINIMAP_PAD * 2;
        ctx.fillStyle = MINIMAP_BACKGROUND;
        ctx.fillRect(0, 0, width, MINIMAP_PAD);
        ctx.fillRect(0, h - MINIMAP_PAD, width, MINIMAP_PAD);
        if (usable > 0) {
            const offset =
                minimapTimeToY(
                    activeViewStart,
                    range.start,
                    range.span,
                    range.height,
                    MINIMAP_PAD,
                    up,
                ) -
                minimapTimeToY(
                    activeViewStart,
                    activeViewStart,
                    span,
                    h,
                    MINIMAP_PAD,
                    up,
                );
            const sy = Math.round((offset + MINIMAP_PAD) * dpr);
            const sh = Math.max(1, Math.round(usable * dpr));
            ctx.drawImage(
                staticOff,
                0,
                sy,
                staticOff.width,
                sh,
                0,
                MINIMAP_PAD,
                width,
                sh / dpr,
            );
        }

        const viewEnd = activeViewStart + span;
        const padLeft = sd === "right" ? 4 : 7;
        const padRight = sd === "right" ? 7 : 4;
        const innerW = Math.max(4, width - padLeft - padRight);
        const toY = (t: number) =>
            minimapTimeToY(t, activeViewStart, span, h, MINIMAP_PAD, up);

        // Scrollbar (moves with the view, so it is not part of the buffer)
        if (maxT > span + 1) {
            const trackW = 3;
            const trackH = h - MINIMAP_PAD * 2;
            const thumbH = Math.max(18, (span / maxT) * trackH);
            const progress = activeViewStart / (maxT - span);
            const thumbY =
                MINIMAP_PAD +
                (up ? progress : 1 - progress) * (trackH - thumbH);
            const trackX = sd === "right" ? width - 2 - trackW : 2;

            ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
            ctx.fillRect(trackX, MINIMAP_PAD, trackW, trackH);
            ctx.fillStyle = "rgba(122, 155, 240, 0.65)";
            ctx.fillRect(trackX, thumbY, trackW, thumbH);
        }

        const { startMs, endMs } = minimapVisibleRange(
            nowMs,
            st.pxPerMs,
            h,
            up,
        );
        if (endMs >= activeViewStart && startMs <= viewEnd) {
            const yA = toY(startMs);
            const yB = toY(endMs);
            const yTop = Math.max(0, Math.min(yA, yB));
            const yBottom = Math.min(h, Math.max(yA, yB));
            const boxH = Math.max(4, yBottom - yTop);

            ctx.fillStyle = "rgba(255, 255, 255, 0.1)";
            ctx.fillRect(padLeft - 2, yTop, innerW + 4, boxH);
            ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
            ctx.lineWidth = 1;
            ctx.strokeRect(
                padLeft - 1.5,
                yTop + 0.5,
                innerW + 3,
                Math.max(1, boxH - 1),
            );
        }

        if (st.hoverY !== null) {
            ctx.fillStyle = "rgba(255, 255, 255, 0.25)";
            ctx.fillRect(padLeft - 2, Math.round(st.hoverY), innerW + 4, 1);
        }

        if (nowMs >= activeViewStart && nowMs <= viewEnd) {
            const yNow = toY(nowMs);
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(padLeft - 2, Math.round(yNow) - 1, innerW + 4, 2);
        }

        // Collab pings: a line across in the sender's color and a notch on
        // the outer edge
        const activePings = pingsRef.current?.active(performance.now()) ?? [];
        for (const ping of activePings) {
            if (ping.time < activeViewStart || ping.time > viewEnd) continue;
            const y = Math.round(toY(ping.time));
            ctx.fillStyle = ping.color;
            ctx.fillRect(padLeft - 2, y - 1, innerW + 4, 2);
            const edge = sd === "right" ? width - 1 : 1;
            const dir = sd === "right" ? -1 : 1;
            ctx.beginPath();
            ctx.moveTo(edge, y - 5);
            ctx.lineTo(edge + dir * 6, y);
            ctx.lineTo(edge, y + 5);
            ctx.closePath();
            ctx.fill();
        }
    }

    // A ping arrived (or one ran out): draw the marks now when paused
    useEffect(() => {
        if (!pings) return;
        let timer: number | null = null;
        const redraw = () => {
            if (playing && player) return;
            drawDynamicLayer(currentTimeRef.current, liveViewStartRef.current);
        };
        const unsubscribe = pings.subscribe(() => {
            redraw();
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(redraw, PING_DURATION_MS + 50);
        });
        return () => {
            unsubscribe();
            if (timer !== null) window.clearTimeout(timer);
        };
    }, [pings, playing, player]);

    // Content changed (chart, slice size, skin, selection...): the buffered
    // static layer is stale
    useEffect(() => {
        staticRangeRef.current = null;
        drawDynamicLayer(
            playing && player
                ? Math.max(0, player.visualTimeMs() + timeOffsetMsRef.current)
                : currentTime,
            liveViewStartRef.current,
        );
    }, [
        placementWidth,
        height,
        chart,
        maxTime,
        spanMs,
        skin,
        effectiveSide,
        selectedIds,
        selectionColor,
        upscroll,
        sections,
        playing,
        player,
    ]);

    // Paused: playhead, bracket, hover and scrolling (blits from the buffer)
    useEffect(() => {
        if (playing && player) return;
        drawDynamicLayer(currentTime, liveViewStartRef.current);
    }, [currentTime, viewStart, pxPerMs, hoverY, playing, player]);

    // Dedicated full-Hz rAF loop while playing (zero React re-renders)
    useEffect(() => {
        if (!playing || !player) return;
        let rafId = 0;

        const step = () => {
            const st = renderStateRef.current;
            const nowMs = Math.max(
                0,
                player.visualTimeMs() + timeOffsetMsRef.current,
            );
            let activeStart = liveViewStartRef.current;
            if (!draggingRef.current && !manualScrollRef.current) {
                activeStart = followMinimapStart(
                    activeStart,
                    nowMs,
                    st.maxTime,
                    st.spanMs,
                );
                liveViewStartRef.current = activeStart;
            }

            drawDynamicLayer(nowMs, activeStart);
            rafId = window.requestAnimationFrame(step);
        };

        rafId = window.requestAnimationFrame(step);
        return () => {
            window.cancelAnimationFrame(rafId);
            setViewStart(liveViewStartRef.current);
        };
    }, [playing, player]);

    // Target time is computed at event time; only the seek itself waits
    function timeFromClientY(clientY: number): number | null {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return null;
        const y = clientY - rect.top;
        return minimapYToTime(
            y,
            liveViewStartRef.current,
            spanMs,
            height,
            MINIMAP_PAD,
            upscroll,
        );
    }

    function seekFromClientY(clientY: number) {
        const ms = timeFromClientY(clientY);
        if (ms !== null) onSeek(ms);
    }

    // Dragging seeks at most once per frame (each seek restarts the audio)
    const dragSeek = useFrameThrottle<number>((ms) => onSeek(ms));

    return (
        <div
            ref={anchorRef}
            className="minimap"
            style={
                placement
                    ? {
                          left: placement.left,
                          width: placement.width,
                          pointerEvents: ignorePointer ? "none" : "auto",
                      }
                    : { display: "none" }
            }
            title="Scrollable minimap — click/drag to seek, Wheel to scroll, Ctrl+Wheel to zoom"
        >
            {placement && (
                <canvas
                    ref={canvasRef}
                    style={{
                        display: "block",
                        width: placement.width,
                        height,
                        cursor: "pointer",
                    }}
                    onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        draggingRef.current = true;
                        dragSeek.cancel();
                        seekFromClientY(e.clientY);
                    }}
                    onPointerMove={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        setHoverY(e.clientY - rect.top);
                        if (draggingRef.current) {
                            const ms = timeFromClientY(e.clientY);
                            if (ms !== null) dragSeek.schedule(ms);
                        }
                    }}
                    onPointerUp={() => {
                        draggingRef.current = false;
                        dragSeek.flush();
                    }}
                    onPointerCancel={() => {
                        draggingRef.current = false;
                        dragSeek.flush();
                    }}
                    onPointerLeave={() => {
                        setHoverY(null);
                    }}
                />
            )}
        </div>
    );
}
