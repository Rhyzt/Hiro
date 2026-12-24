import { useEffect, useMemo, useRef, useState } from "react";
import type { Chart } from "../core/model";
import type { Player } from "../platform/player";
import {
    buildDensityGraph,
    densityColorAt,
    findBookmarkNear,
    OVERVIEW_PAD_X,
    overviewTimeToX,
    overviewXToTime,
    type DensityColorMode,
} from "../core/timelineOverview";
import { sectionAtTime, type ChartSection } from "../core/sections";
import { useFrameThrottle } from "./useFrameThrottle";
import { BG_APP } from "./theme";

interface TimelineOverviewProps {
    chart: Chart;
    currentTime: number;
    maxTime: number;
    // While both are set, the playhead is drawn from the player each frame
    player?: Pick<Player, "visualTimeMs">;
    playing?: boolean;
    sections?: readonly ChartSection[];
    // Bar colors: NPS intensity tiers or rice / LN split
    colorMode?: DensityColorMode;
    onSeek: (ms: number) => void;
    // Without it, bookmarks are only shown
    onToggleBookmark?: (timeMs: number) => void;
}

function formatTooltipTime(ms: number): string {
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

export function TimelineOverview({
    chart,
    currentTime,
    maxTime,
    player,
    playing = false,
    sections,
    colorMode = "nps",
    onSeek,
    onToggleBookmark,
}: TimelineOverviewProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const unplayedCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const playedCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const draggingRef = useRef(false);
    const [size, setSize] = useState({ width: 320, height: 30 });
    const [hoverX, setHoverX] = useState<number | null>(null);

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

    const bucketCount = Math.max(
        40,
        Math.min(260, Math.floor((size.width - OVERVIEW_PAD_X * 2) / 3)),
    );

    const density = useMemo(
        () => buildDensityGraph(chart, maxTime, bucketCount),
        [chart.notes, chart.smTiming, maxTime, bucketCount],
    );

    // Pre-render static unplayed & played bar layers only when chart/density/size changes
    useEffect(() => {
        if (size.width <= 0 || size.height <= 0) return;

        const { width, height } = size;
        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(width * dpr);
        const pixelH = Math.round(height * dpr);

        const renderLayer = (
            targetRef: React.MutableRefObject<HTMLCanvasElement | null>,
            played: boolean,
        ) => {
            let off = targetRef.current;
            if (!off) {
                off = document.createElement("canvas");
                targetRef.current = off;
            }
            const ctx = off.getContext("2d");
            if (!ctx) return;

            if (off.width !== pixelW || off.height !== pixelH) {
                off.width = pixelW;
                off.height = pixelH;
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            // Recessed track backdrop
            ctx.fillStyle = BG_APP;
            ctx.fillRect(0, 0, width, height);

            const usableW = Math.max(1, width - OVERVIEW_PAD_X * 2);
            const topPad = 4;
            const bottomY = height - 2;
            const graphH = Math.max(4, bottomY - topPad);

            // Subtle break shading
            if (chart.breaks.length > 0 && maxTime > 0) {
                ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
                for (const br of chart.breaks) {
                    const x1 = overviewTimeToX(br.start, maxTime, width);
                    const x2 = overviewTimeToX(br.end, maxTime, width);
                    if (x2 > x1) ctx.fillRect(x1, 0, x2 - x1, height);
                }
            }

            // Section bands (top accent stripe + subtle fill when locked)
            if (sections && sections.length > 0 && maxTime > 0) {
                for (const sec of sections) {
                    const x1 = overviewTimeToX(sec.start, maxTime, width);
                    const x2 = overviewTimeToX(sec.end, maxTime, width);
                    if (x2 <= x1) continue;
                    ctx.save();
                    ctx.fillStyle = sec.color;
                    if (sec.locked) {
                        ctx.globalAlpha = 0.14;
                        ctx.fillRect(x1, 0, x2 - x1, height);
                    }
                    ctx.globalAlpha = sec.locked ? 0.95 : 0.5;
                    ctx.fillRect(
                        x1,
                        0,
                        Math.max(2, x2 - x1),
                        sec.locked ? 3 : 2,
                    );
                    ctx.restore();
                }
            }

            // Intensity mode: each bar blends between the NPS tier colors
            if (
                colorMode === "nps" &&
                density.points.length > 0 &&
                density.maxNps > 0
            ) {
                const count = density.points.length;
                const stepW = usableW / count;
                const barW = Math.max(1, stepW - (stepW >= 3 ? 0.6 : 0));
                const alpha = played ? 0.92 : 0.5;
                for (let i = 0; i < count; i++) {
                    const pt = density.points[i];
                    if (pt.totalNps <= 0) continue;
                    const [r, g, b] = densityColorAt(pt.totalNps);
                    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
                    const totalH = Math.max(
                        1.5,
                        (pt.totalNps / density.maxNps) * graphH,
                    );
                    const x = OVERVIEW_PAD_X + i * stepW;
                    ctx.fillRect(x, bottomY - totalH, barW, totalH);
                }
            }

            // Note type mode: batched stacked rice / LN bars (2 fillStyle switches total)
            if (
                colorMode === "type" &&
                density.points.length > 0 &&
                density.maxNps > 0
            ) {
                const count = density.points.length;
                const stepW = usableW / count;
                const barW = Math.max(1, stepW - (stepW >= 3 ? 0.6 : 0));

                ctx.fillStyle = played
                    ? "rgba(96, 134, 240, 0.9)"
                    : "rgba(90, 123, 216, 0.48)";
                for (let i = 0; i < count; i++) {
                    const pt = density.points[i];
                    if (pt.totalNps <= 0 || pt.riceNps <= 0) continue;
                    const x = OVERVIEW_PAD_X + i * stepW;
                    const totalH = Math.max(
                        1.5,
                        (pt.totalNps / density.maxNps) * graphH,
                    );
                    const riceH = (pt.riceNps / pt.totalNps) * totalH;
                    ctx.fillRect(x, bottomY - riceH, barW, riceH);
                }

                ctx.fillStyle = played
                    ? "rgba(167, 124, 245, 0.92)"
                    : "rgba(155, 114, 230, 0.5)";
                for (let i = 0; i < count; i++) {
                    const pt = density.points[i];
                    if (pt.totalNps <= 0) continue;
                    const totalH = Math.max(
                        1.5,
                        (pt.totalNps / density.maxNps) * graphH,
                    );
                    const lnH = totalH - (pt.riceNps / pt.totalNps) * totalH;
                    if (lnH <= 0) continue;
                    const x = OVERVIEW_PAD_X + i * stepW;
                    ctx.fillRect(x, bottomY - totalH, barW, lnH);
                }
            }

            // Red-line BPM ticks along the bottom edge
            ctx.fillStyle = "rgba(224, 82, 82, 0.85)";
            for (const tp of chart.timingPoints) {
                if (tp.time < 0 || tp.time > maxTime) continue;
                const x = Math.round(overviewTimeToX(tp.time, maxTime, width));
                ctx.fillRect(x, height - 6, 1.5, 6);
            }

            // Bookmarks (cyan vertical line + small top flag)
            const bookmarks = chart.bookmarks ?? [];
            if (bookmarks.length > 0) {
                for (const bm of bookmarks) {
                    if (bm < 0 || bm > maxTime) continue;
                    const x = Math.round(overviewTimeToX(bm, maxTime, width));
                    ctx.fillStyle = "rgba(79, 195, 247, 0.7)";
                    ctx.fillRect(x, 0, 1.5, height);

                    ctx.fillStyle = "#4fc3f7";
                    ctx.beginPath();
                    ctx.moveTo(x - 3, 0);
                    ctx.lineTo(x + 4, 0);
                    ctx.lineTo(x + 0.5, 5);
                    ctx.closePath();
                    ctx.fill();
                }
            }

            // Song preview point (purple line + small flag to its right)
            const preview = chart.previewTimeMs;
            if (preview !== undefined && preview <= maxTime) {
                const x = Math.round(overviewTimeToX(preview, maxTime, width));
                ctx.fillStyle = "rgba(199, 92, 255, 0.85)";
                ctx.fillRect(x, 0, 1.5, height);

                ctx.fillStyle = "#c75cff";
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x + 8, 3.5);
                ctx.lineTo(x, 7);
                ctx.closePath();
                ctx.fill();
            }
        };

        renderLayer(unplayedCanvasRef, false);
        renderLayer(playedCanvasRef, true);
    }, [chart, maxTime, size, density, sections, colorMode]);

    // Latest values for the composite, read by the playback frame loop too
    const compositeStateRef = useRef({ size, maxTime, hoverX });
    compositeStateRef.current = { size, maxTime, hoverX };

    // Fast composite of the prerendered layers, playhead and hover guide
    function compositeAt(timeMs: number) {
        const {
            size: layerSize,
            maxTime: spanMs,
            hoverX: guideX,
        } = compositeStateRef.current;
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        const unplayedOff = unplayedCanvasRef.current;
        const playedOff = playedCanvasRef.current;
        if (
            !canvas ||
            !ctx ||
            !unplayedOff ||
            !playedOff ||
            layerSize.width <= 0 ||
            layerSize.height <= 0
        ) {
            return;
        }

        const { width, height } = layerSize;
        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(width * dpr);
        const pixelH = Math.round(height * dpr);
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const playheadX = overviewTimeToX(timeMs, spanMs, width);
        const px = Math.round(playheadX);

        ctx.drawImage(unplayedOff, 0, 0, width, height);
        if (px > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, Math.min(width, px), height);
            ctx.clip();
            ctx.drawImage(playedOff, 0, 0, width, height);
            ctx.restore();
        }

        // Hover cursor guide
        if (guideX !== null) {
            ctx.fillStyle = "rgba(255, 255, 255, 0.3)";
            ctx.fillRect(Math.round(guideX), 0, 1, height);
        }

        // Current playhead
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(px - 1, 0, 2, height);
    }

    // Paused: composite on currentTime / hoverX / content changes
    useEffect(() => {
        if (playing && player) return;
        compositeAt(currentTime);
    }, [
        chart,
        currentTime,
        maxTime,
        size,
        density,
        hoverX,
        sections,
        colorMode,
        playing,
        player,
    ]);

    // Playing: the playhead follows the audio clock at the display rate
    // instead of the ~12 Hz published time (zero React re-renders)
    useEffect(() => {
        if (!playing || !player) return;
        let rafId = 0;
        const step = () => {
            compositeAt(player.visualTimeMs());
            rafId = window.requestAnimationFrame(step);
        };
        rafId = window.requestAnimationFrame(step);
        return () => window.cancelAnimationFrame(rafId);
    }, [playing, player]);

    function timeFromClientX(clientX: number): number | null {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return null;
        const x = clientX - rect.left;
        return overviewXToTime(x, maxTime, size.width);
    }

    function seekFromClientX(clientX: number) {
        const ms = timeFromClientX(clientX);
        if (ms !== null) onSeek(ms);
    }

    // Dragging seeks at most once per frame (each seek restarts the audio)
    const dragSeek = useFrameThrottle<number>((ms) => onSeek(ms));

    function handleContextMenu(e: React.MouseEvent<HTMLCanvasElement>) {
        e.preventDefault();
        if (!onToggleBookmark) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const clickedTime = overviewXToTime(x, maxTime, size.width);

        // If right-clicking close to an existing bookmark (within ~8 px), toggle that exact one
        const usableW = Math.max(1, size.width - OVERVIEW_PAD_X * 2);
        const pxToleranceMs = (8 / usableW) * maxTime;
        const nearIdx = findBookmarkNear(
            chart.bookmarks,
            clickedTime,
            pxToleranceMs,
        );
        if (nearIdx !== -1 && chart.bookmarks) {
            onToggleBookmark(chart.bookmarks[nearIdx]);
        } else {
            onToggleBookmark(clickedTime);
        }
    }

    // Hover tooltip info (time + NPS + bookmark and preview badges)
    let tooltipText: string | null = null;
    let tooltipLeft = 0;
    if (hoverX !== null && maxTime > 0) {
        const hoverTime = overviewXToTime(hoverX, maxTime, size.width);
        const idx = Math.min(
            density.points.length - 1,
            Math.max(
                0,
                Math.floor((hoverTime / maxTime) * density.points.length),
            ),
        );
        const nps = density.points[idx]?.totalNps ?? 0;
        const usableW = Math.max(1, size.width - OVERVIEW_PAD_X * 2);
        const nearBm =
            findBookmarkNear(
                chart.bookmarks,
                hoverTime,
                (7 / usableW) * maxTime,
            ) !== -1;
        const nearPreview =
            chart.previewTimeMs !== undefined &&
            Math.abs(chart.previewTimeMs - hoverTime) <=
                (7 / usableW) * maxTime;

        const hoverSec =
            sections && sections.length > 0
                ? sectionAtTime(sections, hoverTime)
                : undefined;

        tooltipText = `${formatTooltipTime(hoverTime)} · ${nps.toFixed(1)} NPS${
            nearBm ? " · Bookmark" : ""
        }${nearPreview ? " · Preview" : ""}${hoverSec ? ` · ${hoverSec.locked ? "[LOCKED] " : ""}${hoverSec.name}` : ""}`;
        tooltipLeft = Math.min(
            Math.max(hoverX, 58),
            Math.max(58, size.width - 58),
        );
    }

    return (
        <div
            ref={containerRef}
            className="timeline-overview"
            title={
                onToggleBookmark
                    ? "Click or drag to seek · Right-click to toggle bookmark"
                    : "Click or drag to seek"
            }
        >
            <canvas
                ref={canvasRef}
                style={{
                    display: "block",
                    width: size.width,
                    height: size.height,
                    cursor: "pointer",
                }}
                onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    draggingRef.current = true;
                    dragSeek.cancel();
                    seekFromClientX(e.clientX);
                }}
                onPointerMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHoverX(e.clientX - rect.left);
                    if (draggingRef.current) {
                        const ms = timeFromClientX(e.clientX);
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
                    setHoverX(null);
                }}
                onContextMenu={handleContextMenu}
            />
            {tooltipText && (
                <div className="timeline-tooltip" style={{ left: tooltipLeft }}>
                    {tooltipText}
                </div>
            )}
        </div>
    );
}
