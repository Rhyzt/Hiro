import { useEffect, useRef, useState } from "react";
import type { Chart } from "../core/model";
import { noteEnd, isHoldNote } from "../core/model";
import { resolveSmGimmickMarkers } from "../core/smTiming";
import { type ChartSection } from "../core/sections";
import {
    DEFAULT_SKIN_RENDER_CONTEXT,
    drawMinimapLnBody,
    drawMinimapNoteHead,
    minimapNoteHeadHeight,
    resolveMinimapLaneStyle,
    type SkinRenderContext,
    drawMinimapLnTail,
} from "../render/skinDraw";
import type { Player } from "../platform/player";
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
    type MinimapSide,
} from "../core/minimap";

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
    player?: Player;
    playing?: boolean;
    timeOffsetMs?: number;
    sections?: readonly ChartSection[];
    side?: MinimapSide;
    skin?: SkinRenderContext;
}

export function Minimap({
    chart,
    currentTime,
    maxTime,
    pxPerMs,
    invertScroll,
    preferredLaneWidth,
    selectedIds,
    seekVersion,
    ignorePointer,
    upscroll,
    sections,
    player,
    playing = false,
    side = "left",
    skin,
    timeOffsetMs = 0,
    onSeek,
}: MinimapProps) {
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
    const liveViewStartRef = useRef(viewStart);
    if (!playing) {
        liveViewStartRef.current = viewStart;
    }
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

    const placement = computeMinimapPlacement(
        stageSize.width,
        stageSize.height,
        chart.keyCount,
        side,
        preferredLaneWidth,
    );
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
                    player.timeMs() + timeOffsetMsRef.current,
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
        setViewStart((prev) =>
            followMinimapStart(prev, currentTime, maxTime, spanMs),
        );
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
        side,
        selectedIds,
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
        side,
        selectedIds,
        upscroll,
        sections,
        pxPerMs,
        hoverY,
    };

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
            height: h,
            chart: ch,
            maxTime: maxT,
            spanMs: span,
            skin: sk,
            side: sd,
            selectedIds: sel,
            upscroll: up,
            sections: secs,
        } = st;

        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(width * dpr);
        const pixelH = Math.round(h * dpr);
        if (off.width !== pixelW || off.height !== pixelH) {
            off.width = pixelW;
            off.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        ctx.clearRect(0, 0, width, h);
        ctx.fillStyle = "rgba(16, 17, 24, 0.86)";
        ctx.fillRect(0, 0, width, h);

        const viewEnd = activeViewStart + span;
        const trackW = 3;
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
            minimapTimeToY(t, activeViewStart, span, h, MINIMAP_PAD, up);

        if (secs && secs.length > 0) {
            for (const sec of secs) {
                if (sec.end < activeViewStart || sec.start > viewEnd) continue;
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
            const tpStart = lowerBoundTime(ch.timingPoints, activeViewStart);
            for (let i = tpStart; i < ch.timingPoints.length; i++) {
                const tp = ch.timingPoints[i];
                if (tp.time > viewEnd) break;
                ctx.fillRect(
                    padLeft - 2,
                    Math.round(toY(tp.time)),
                    innerW + 4,
                    1,
                );
            }
        }

        if (ch.svPoints.length > 0) {
            const svStart = lowerBoundTime(ch.svPoints, activeViewStart);
            const svEnd = lowerBoundTime(ch.svPoints, viewEnd + 0.5);
            const svSpanCount = svEnd - svStart;
            if (svSpanCount > 0) {
                const stride =
                    svSpanCount > 2400 ? Math.ceil(svSpanCount / 2400) : 1;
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
            const markers = resolveSmGimmickMarkers(ch.smTiming);
            for (const mk of markers) {
                const endMs = mk.endTimeMs ?? mk.timeMs;
                if (endMs < activeViewStart || mk.timeMs > viewEnd) continue;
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
                if (mk.timeMs >= activeViewStart && mk.timeMs <= viewEnd) {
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
            if (note.time > viewEnd) break;
            if (!isHoldNote(note) || note.release < activeViewStart) continue;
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
            );
            if (note.release >= activeViewStart && note.release <= viewEnd) {
                drawMinimapLnTail(
                    ctx,
                    style,
                    x,
                    rawTail,
                    noteW,
                    up,
                    selected,
                    isRoll,
                );
            }
        }

        const headStartIdx = lowerBoundTime(ch.notes, activeViewStart);
        for (let i = headStartIdx; i < ch.notes.length; i++) {
            const note = ch.notes[i];
            if (note.time > viewEnd) break;
            if (noteEnd(note) < activeViewStart) continue;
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
            );
        }

        if (maxT > span + 1) {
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
    }

    function drawDynamicLayer(nowMs: number, activeViewStart: number) {
        const st = renderStateRef.current;
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        const staticOff = staticCanvasRef.current;
        if (
            !st.placement ||
            !canvas ||
            !ctx ||
            !staticOff ||
            st.placement.width <= 0 ||
            st.height <= 0
        ) {
            return;
        }

        const { width } = st.placement;
        const { height: h, spanMs: span, side: sd, upscroll: up } = st;
        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(width * dpr);
        const pixelH = Math.round(h * dpr);
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, h);
        ctx.drawImage(staticOff, 0, 0, width, h);

        const viewEnd = activeViewStart + span;
        const padLeft = sd === "right" ? 4 : 7;
        const padRight = sd === "right" ? 7 : 4;
        const innerW = Math.max(4, width - padLeft - padRight);
        const toY = (t: number) =>
            minimapTimeToY(t, activeViewStart, span, h, MINIMAP_PAD, up);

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
    }

    // Pass 1: redraw static minimap layer only when chart, slice, skin, or selection changes
    useEffect(() => {
        const activeStart =
            playing && player ? liveViewStartRef.current : viewStart;
        drawStaticLayer(activeStart);
        drawDynamicLayer(
            playing && player
                ? Math.max(0, player.timeMs() + timeOffsetMsRef.current)
                : currentTime,
            activeStart,
        );
    }, [
        placementWidth,
        height,
        chart,
        maxTime,
        spanMs,
        viewStart,
        skin,
        side,
        selectedIds,
        upscroll,
        sections,
        playing,
        player,
    ]);

    // Pass 2 (paused only): redraw dynamic playhead/bracket/hover without rebuilding static layer
    useEffect(() => {
        if (playing && player) return;
        drawDynamicLayer(currentTime, viewStart);
    }, [currentTime, viewStart, pxPerMs, hoverY, playing, player]);

    // Dedicated full-Hz rAF loop while playing (zero React re-renders)
    useEffect(() => {
        if (!playing || !player) return;
        let rafId = 0;
        let lastStaticStart = liveViewStartRef.current;

        const step = () => {
            const st = renderStateRef.current;
            const nowMs = Math.max(
                0,
                player.timeMs() + timeOffsetMsRef.current,
            );
            let activeStart = liveViewStartRef.current;

            if (!draggingRef.current && !manualScrollRef.current) {
                const followed = followMinimapStart(
                    activeStart,
                    nowMs,
                    st.maxTime,
                    st.spanMs,
                );
                if (Math.abs(followed - lastStaticStart) > 0.25) {
                    activeStart = followed;
                    liveViewStartRef.current = followed;
                    lastStaticStart = followed;
                    drawStaticLayer(followed);
                }
            } else if (Math.abs(activeStart - lastStaticStart) > 0.25) {
                lastStaticStart = activeStart;
                drawStaticLayer(activeStart);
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

    function seekFromClientY(clientY: number) {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;
        const y = clientY - rect.top;
        onSeek(
            minimapYToTime(
                y,
                liveViewStartRef.current,
                spanMs,
                height,
                MINIMAP_PAD,
                upscroll,
            ),
        );
    }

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
                        seekFromClientY(e.clientY);
                    }}
                    onPointerMove={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        setHoverY(e.clientY - rect.top);
                        if (draggingRef.current) seekFromClientY(e.clientY);
                    }}
                    onPointerUp={() => {
                        draggingRef.current = false;
                    }}
                    onPointerCancel={() => {
                        draggingRef.current = false;
                    }}
                    onPointerLeave={() => {
                        setHoverY(null);
                    }}
                />
            )}
        </div>
    );
}
