import { useMemo, useState } from "react";
import { usePlaybackSelector } from "../app/playbackTime";
import type {
    AnalysisBlock,
    AnalysisSeriesBlock,
    AnalysisWindowBarsBlock,
    AnalysisWindowFrame,
} from "../core/plugins/types";
import { ChevronLeftIcon, ChevronRightIcon } from "./commonIcons";

interface AnalysisViewProps {
    blocks: readonly AnalysisBlock[];
    onSeek: (ms: number) => void;
    onSelectNotes: (ids: number[]) => void;
}

function formatMs(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const m = Math.floor(safe / 60000);
    const s = Math.floor((safe % 60000) / 1000);
    const rem = safe % 1000;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(rem).padStart(3, "0")}`;
}

function findFrameIndexAtTime(
    frames: readonly AnalysisWindowFrame[],
    timeMs: number,
): number {
    if (frames.length <= 1) return 0;
    let lo = 0;
    let hi = frames.length - 1;
    let res = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid].startMs <= timeMs + 1) {
            res = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return res;
}

function WindowBarsExplorer({
    block,
    onSeek,
    onSelectNotes,
}: {
    block: AnalysisWindowBarsBlock;
    onSeek: (ms: number) => void;
    onSelectNotes: (ids: number[]) => void;
}) {
    const frames = block.frames;
    const [sync, setSync] = useState(true);
    const [scaleMode, setScaleMode] = useState<"global" | "local">("global");
    const [manualIdx, setManualIdx] = useState(0);
    // Frame under the playhead; only re-renders when it changes
    const syncedIdx = usePlaybackSelector((t) =>
        findFrameIndexAtTime(frames, t),
    );

    const { peakIdx, spreadIdx, overviewBars, overviewMax } = useMemo(() => {
        let bestPeakIdx = 0;
        let bestPeakVal = -1;
        let bestSpreadIdx = 0;
        let bestSpreadVal = -1;

        for (let i = 0; i < frames.length; i++) {
            const vals = frames[i].values;
            let hi = 0;
            let lo = Infinity;
            for (const v of vals) {
                if (v > hi) hi = v;
                if (v < lo) lo = v;
            }
            if (hi > bestPeakVal) {
                bestPeakVal = hi;
                bestPeakIdx = i;
            }
            const spread = hi - (Number.isFinite(lo) ? lo : 0);
            if (spread > bestSpreadVal) {
                bestSpreadVal = spread;
                bestSpreadIdx = i;
            }
        }

        // Downsample overview strip to <= 120 bars so scrubbing stays crisp on any song length.
        const maxBins = 120;
        const binCount = Math.min(frames.length, maxBins);
        const bins: { maxVal: number; startIdx: number; endIdx: number }[] = [];
        let maxOverview = 0.001;

        for (let b = 0; b < binCount; b++) {
            const startIdx = Math.floor((b / binCount) * frames.length);
            const endIdx = Math.max(
                startIdx + 1,
                Math.floor(((b + 1) / binCount) * frames.length),
            );
            let hi = 0;
            for (let i = startIdx; i < endIdx; i++) {
                for (const v of frames[i].values) {
                    if (v > hi) hi = v;
                }
            }
            if (hi > maxOverview) maxOverview = hi;
            bins.push({ maxVal: hi, startIdx, endIdx: endIdx - 1 });
        }

        return {
            peakIdx: bestPeakIdx,
            spreadIdx: bestSpreadIdx,
            overviewBars: bins,
            overviewMax: maxOverview,
        };
    }, [frames]);

    if (frames.length === 0) {
        return <div className="panel-hint">No windows available.</div>;
    }

    const activeIdx = sync
        ? syncedIdx
        : Math.min(frames.length - 1, Math.max(0, manualIdx));

    const frame = frames[activeIdx];
    // Loops, not Math.max(...values): spreading a huge plugin array throws
    let frameMax = 0;
    let frameMin = frame.values.length > 0 ? Infinity : 0;
    for (const v of frame.values) {
        if (v > frameMax) frameMax = v;
        if (v < frameMin) frameMin = v;
    }
    const frameSpread = Math.max(0, frameMax - frameMin);
    const frameSum = frame.values.reduce((acc, v) => acc + v, 0);

    const scaleDenom =
        scaleMode === "local"
            ? Math.max(0.001, frameMax)
            : Math.max(0.001, block.maxValue ?? overviewMax);

    function goToIndex(next: number) {
        const clamped = Math.min(frames.length - 1, Math.max(0, next));
        setManualIdx(clamped);
        if (sync) {
            onSeek(frames[clamped].startMs);
        }
    }

    function pickFromStrip(clientX: number, rect: DOMRect) {
        const ratio = Math.min(
            1,
            Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)),
        );
        const idx = Math.round(ratio * (frames.length - 1));
        goToIndex(idx);
    }

    const activeRatio = frames.length > 1 ? activeIdx / (frames.length - 1) : 0;

    return (
        <div className="window-explorer">
            <div className="window-explorer-top">
                <span className="window-explorer-label" title={frame.label}>
                    {frame.label ||
                        `${formatMs(frame.startMs)}–${formatMs(frame.endMs)}`}
                </span>
                <div className="seg-inline">
                    <button
                        type="button"
                        className={`btn-compact${sync ? " active-seg" : ""}`}
                        title="Sync active window with the editor playhead"
                        onClick={() => {
                            const next = !sync;
                            setSync(next);
                            if (!next) setManualIdx(activeIdx);
                        }}
                    >
                        Sync
                    </button>
                    <button
                        type="button"
                        className="btn-compact"
                        title="Toggle bar scale between global map peak and current window peak"
                        onClick={() =>
                            setScaleMode((m) =>
                                m === "global" ? "local" : "global",
                            )
                        }
                    >
                        {scaleMode === "global" ? "Global" : "Local"}
                    </button>
                </div>
            </div>

            <svg
                className="window-strip-svg"
                viewBox="0 0 260 34"
                preserveAspectRatio="none"
                onClick={(e) =>
                    pickFromStrip(
                        e.clientX,
                        e.currentTarget.getBoundingClientRect(),
                    )
                }
                onMouseMove={(e) => {
                    if (e.buttons === 1) {
                        pickFromStrip(
                            e.clientX,
                            e.currentTarget.getBoundingClientRect(),
                        );
                    }
                }}
            >
                {overviewBars.map((bin, i) => {
                    const w = 260 / Math.max(1, overviewBars.length);
                    const h = Math.max(1, (bin.maxVal / overviewMax) * 28);
                    const isHere =
                        activeIdx >= bin.startIdx && activeIdx <= bin.endIdx;
                    return (
                        <rect
                            key={i}
                            x={i * w}
                            y={32 - h}
                            width={Math.max(1, w - 0.5)}
                            height={h}
                            className={
                                isHere
                                    ? "window-strip-bar active"
                                    : "window-strip-bar"
                            }
                        />
                    );
                })}
                <line
                    x1={activeRatio * 258 + 1}
                    x2={activeRatio * 258 + 1}
                    y1={0}
                    y2={34}
                    className="window-strip-cursor"
                />
            </svg>

            <div className="window-scrubber-row">
                <button
                    type="button"
                    className="btn-step"
                    disabled={activeIdx <= 0}
                    title="Previous window"
                    aria-label="Previous window"
                    onClick={() => goToIndex(activeIdx - 1)}
                >
                    <ChevronLeftIcon size={12} />
                </button>
                <input
                    type="range"
                    aria-label="Window"
                    aria-valuetext={`${activeIdx + 1} of ${frames.length}, ${
                        frame.label ||
                        `${formatMs(frame.startMs)}–${formatMs(frame.endMs)}`
                    }`}
                    className="window-scrubber-range"
                    min={0}
                    max={Math.max(0, frames.length - 1)}
                    step={1}
                    value={activeIdx}
                    onChange={(e) => goToIndex(Number(e.target.value))}
                />
                <button
                    type="button"
                    className="btn-step"
                    disabled={activeIdx >= frames.length - 1}
                    title="Next window"
                    aria-label="Next window"
                    onClick={() => goToIndex(activeIdx + 1)}
                >
                    <ChevronRightIcon size={12} />
                </button>
                <span className="window-counter">
                    {activeIdx + 1}/{frames.length}
                </span>
            </div>

            <div className="analysis-bars">
                {block.seriesLabels.map((label, i) => {
                    const val = frame.values[i] ?? 0;
                    const pct = Math.min(
                        100,
                        Math.max(0, (val / scaleDenom) * 100),
                    );
                    const isHottestHere =
                        val > 0 &&
                        frameSpread > 0 &&
                        Math.abs(val - frameMax) < 1e-6;
                    const display =
                        frame.valueLabels?.[i] ??
                        `${val.toFixed(1)}${block.unit ? ` ${block.unit}` : ""}`;
                    return (
                        <div key={i} className="analysis-bar-row static">
                            <span className="analysis-bar-label">{label}</span>
                            <div className="analysis-bar-track">
                                <div
                                    className="analysis-bar-fill"
                                    style={{
                                        width: `${pct}%`,
                                        ...(isHottestHere
                                            ? { background: "var(--mark-section)" }
                                            : {}),
                                    }}
                                />
                            </div>
                            <span className="analysis-bar-val">{display}</span>
                        </div>
                    );
                })}
            </div>

            <div className="window-explorer-footer">
                <span className="window-explorer-stats">
                    Sum{" "}
                    {Number.isInteger(frameSum)
                        ? frameSum
                        : frameSum.toFixed(1)}{" "}
                    · Δ{" "}
                    {Number.isInteger(frameSpread)
                        ? frameSpread
                        : frameSpread.toFixed(1)}
                </span>
                <div className="seg-inline">
                    <button
                        type="button"
                        className="btn-compact"
                        title="Jump to the densest window"
                        onClick={() => goToIndex(peakIdx)}
                    >
                        Peak
                    </button>
                    <button
                        type="button"
                        className="btn-compact"
                        title="Jump to the window with the largest Max − Min spread between columns"
                        onClick={() => goToIndex(spreadIdx)}
                    >
                        Spread
                    </button>
                    {!sync && (
                        <button
                            type="button"
                            className="btn-compact"
                            onClick={() => onSeek(frame.startMs)}
                        >
                            Go
                        </button>
                    )}
                    {frame.noteIds && frame.noteIds.length > 0 && (
                        <button
                            type="button"
                            className="btn-compact"
                            onClick={() => {
                                onSeek(frame.startMs);
                                onSelectNotes([...frame.noteIds!]);
                            }}
                        >
                            Select
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}

function SeriesChart({
    block,
    onSeek,
}: {
    block: AnalysisSeriesBlock;
    onSeek: (ms: number) => void;
}) {
    const [hoverIdx, setHoverIdx] = useState<number | null>(null);
    const pts = block.points;
    if (pts.length === 0) {
        return <div className="panel-hint">No time-series points to plot.</div>;
    }

    const width = 260;
    const height = 88;
    const padX = 4;
    const padY = 6;
    const xMax = Math.max(block.xMaxMs, pts[pts.length - 1]?.timeMs ?? 1, 1);
    const maxVal = Math.max(
        0.001,
        ...pts.map((p) => p.value),
        block.threshold ?? 0,
    );

    const coords = pts.map((p) => {
        const x = padX + (Math.max(0, p.timeMs) / xMax) * (width - padX * 2);
        const y =
            height -
            padY -
            (Math.max(0, p.value) / maxVal) * (height - padY * 2);
        return { x, y, pt: p };
    });

    const linePath = coords
        .map(
            (c, i) =>
                `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`,
        )
        .join(" ");
    const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(height - padY).toFixed(1)} L${coords[0].x.toFixed(1)},${(height - padY).toFixed(1)} Z`;

    const thresholdY =
        block.threshold !== undefined
            ? height -
              padY -
              (Math.max(0, block.threshold) / maxVal) * (height - padY * 2)
            : null;

    function pickNearestIndex(clientX: number, rect: DOMRect): number {
        const ratio = Math.min(
            1,
            Math.max(0, (clientX - rect.left) / rect.width),
        );
        const targetMs = ratio * xMax;
        let best = 0;
        let bestDist = Infinity;
        for (let i = 0; i < pts.length; i++) {
            const d = Math.abs(pts[i].timeMs - targetMs);
            if (d < bestDist) {
                bestDist = d;
                best = i;
            }
        }
        return best;
    }

    const hovered = hoverIdx !== null ? coords[hoverIdx] : null;

    return (
        <div className="analysis-series">
            <div className="analysis-series-meta">
                <span>
                    {hovered
                        ? `${formatMs(hovered.pt.timeMs)} · ${hovered.pt.label ?? `${hovered.pt.value.toFixed(2)}${block.yLabel ? ` ${block.yLabel}` : ""}`}`
                        : `Peak ${maxVal.toFixed(2)}${block.yLabel ? ` ${block.yLabel}` : ""} · click graph to seek`}
                </span>
            </div>
            <svg
                className="analysis-series-svg"
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHoverIdx(pickNearestIndex(e.clientX, rect));
                }}
                onMouseLeave={() => setHoverIdx(null)}
                onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const idx = pickNearestIndex(e.clientX, rect);
                    onSeek(pts[idx].timeMs);
                }}
            >
                <path d={areaPath} className="analysis-series-area" />
                <path d={linePath} className="analysis-series-line" />
                {thresholdY !== null && (
                    <line
                        x1={padX}
                        x2={width - padX}
                        y1={thresholdY}
                        y2={thresholdY}
                        className="analysis-series-threshold"
                    />
                )}
                {hovered && (
                    <>
                        <line
                            x1={hovered.x}
                            x2={hovered.x}
                            y1={padY}
                            y2={height - padY}
                            className="analysis-series-cursor"
                        />
                        <circle
                            cx={hovered.x}
                            cy={hovered.y}
                            r={3}
                            className="analysis-series-dot"
                        />
                    </>
                )}
            </svg>
        </div>
    );
}

export function AnalysisView({
    blocks,
    onSeek,
    onSelectNotes,
}: AnalysisViewProps) {
    if (blocks.length === 0) return null;

    function triggerRow(timeMs?: number, noteIds?: readonly number[]) {
        if (timeMs !== undefined) onSeek(timeMs);
        if (noteIds && noteIds.length > 0) onSelectNotes([...noteIds]);
    }

    return (
        <div className="analysis-stack">
            {blocks.map((block, idx) => {
                if (block.type === "notice") {
                    const cls =
                        block.tone === "error"
                            ? "danger-hint"
                            : block.tone === "ok"
                              ? "ok-hint"
                              : block.tone === "warn"
                                ? "active"
                                : "";
                    return (
                        <div key={idx} className={`panel-hint ${cls}`}>
                            {block.text}
                        </div>
                    );
                }

                if (block.type === "metrics") {
                    return (
                        <div key={idx} className="analysis-block">
                            {block.title && (
                                <h4 className="section-title">{block.title}</h4>
                            )}
                            <div className="analysis-metrics">
                                {block.items.map((item, i) => (
                                    <div
                                        key={i}
                                        className={`analysis-metric ${item.accent ?? "default"}`}
                                        title={item.hint}
                                    >
                                        <span className="analysis-metric-label">
                                            {item.label}
                                        </span>
                                        <span className="analysis-metric-val">
                                            {item.value}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                }

                if (block.type === "bars") {
                    let maxVal = block.maxValue ?? 0.001;
                    if (block.maxValue === undefined) {
                        for (const it of block.items) {
                            if (it.value > maxVal) maxVal = it.value;
                        }
                    }
                    return (
                        <div key={idx} className="analysis-block">
                            {block.title && (
                                <h4 className="section-title">{block.title}</h4>
                            )}
                            <div className="analysis-bars">
                                {block.items.map((item, i) => {
                                    const pct = Math.min(
                                        100,
                                        Math.max(
                                            0,
                                            (item.value / maxVal) * 100,
                                        ),
                                    );
                                    const clickable =
                                        item.timeMs !== undefined ||
                                        (item.noteIds &&
                                            item.noteIds.length > 0);
                                    return (
                                        <button
                                            key={i}
                                            type="button"
                                            className={`analysis-bar-row${clickable ? " clickable" : ""}`}
                                            disabled={!clickable}
                                            title={
                                                item.timeMs !== undefined
                                                    ? `Jump to ${formatMs(item.timeMs)}`
                                                    : undefined
                                            }
                                            onClick={() =>
                                                triggerRow(
                                                    item.timeMs,
                                                    item.noteIds,
                                                )
                                            }
                                        >
                                            <span className="analysis-bar-label">
                                                {item.label}
                                            </span>
                                            <div className="analysis-bar-track">
                                                <div
                                                    className="analysis-bar-fill"
                                                    style={{
                                                        width: `${pct}%`,
                                                        ...(item.color
                                                            ? {
                                                                  background:
                                                                      item.color,
                                                              }
                                                            : {}),
                                                    }}
                                                />
                                            </div>
                                            <span className="analysis-bar-val">
                                                {item.valueLabel ??
                                                    `${item.value.toFixed(1)}${block.unit ? ` ${block.unit}` : ""}`}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    );
                }

                if (block.type === "window-bars") {
                    return (
                        <div key={idx} className="analysis-block">
                            {block.title && (
                                <h4 className="section-title">{block.title}</h4>
                            )}
                            <WindowBarsExplorer
                                block={block}
                                onSeek={onSeek}
                                onSelectNotes={onSelectNotes}
                            />
                        </div>
                    );
                }

                if (block.type === "series") {
                    return (
                        <div key={idx} className="analysis-block">
                            {block.title && (
                                <h4 className="section-title">{block.title}</h4>
                            )}
                            <SeriesChart block={block} onSeek={onSeek} />
                        </div>
                    );
                }

                if (block.type === "table") {
                    return (
                        <div key={idx} className="analysis-block">
                            {block.title && (
                                <h4 className="section-title">{block.title}</h4>
                            )}
                            {block.rows.length === 0 ? (
                                <div className="panel-hint">
                                    {block.emptyText ?? "No matching items."}
                                </div>
                            ) : (
                                <div className="analysis-table-wrap">
                                    <table className="analysis-table">
                                        <thead>
                                            <tr>
                                                {block.columns.map((col, c) => (
                                                    <th key={c}>{col}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {block.rows.map((row, r) => {
                                                const clickable =
                                                    row.timeMs !== undefined ||
                                                    (row.noteIds &&
                                                        row.noteIds.length > 0);
                                                return (
                                                    <tr
                                                        key={r}
                                                        className={
                                                            clickable
                                                                ? "clickable"
                                                                : undefined
                                                        }
                                                        onClick={
                                                            clickable
                                                                ? () =>
                                                                      triggerRow(
                                                                          row.timeMs,
                                                                          row.noteIds,
                                                                      )
                                                                : undefined
                                                        }
                                                    >
                                                        {row.cells.map(
                                                            (cell, c) => (
                                                                <td key={c}>
                                                                    {cell}
                                                                </td>
                                                            ),
                                                        )}
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    );
                }

                return null;
            })}
        </div>
    );
}
