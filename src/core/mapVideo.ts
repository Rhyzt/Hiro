import type { Chart } from "./model";

// Range of the background video offset editable from the Inspector
export const MIN_VIDEO_OFFSET_MS = -600_000;
export const MAX_VIDEO_OFFSET_MS = 600_000;

// Immutably sets or clears `chart.videoFile` (clearing also drops the
// offset). A new file keeps the current offset. Returns the same object
// reference when unchanged so Undo/Redo never records no-ops.
export function setChartVideo(
    chart: Chart,
    videoFile: string | undefined,
): Chart {
    const next = videoFile?.trim() || undefined;
    const prev = chart.videoFile?.trim() || undefined;
    if (next === prev) return chart;
    if (next === undefined) {
        const { videoFile: _file, videoOffsetMs: _offset, ...rest } = chart;
        return rest;
    }
    return { ...chart, videoFile: next, videoOffsetMs: chart.videoOffsetMs ?? 0 };
}

// Immutably sets the video offset (whole ms, clamped). Charts without a
// video, invalid values and unchanged offsets return the same object.
export function setChartVideoOffset(chart: Chart, offsetMs: number): Chart {
    if (!chart.videoFile || !Number.isFinite(offsetMs)) return chart;
    const next = Math.round(
        Math.min(MAX_VIDEO_OFFSET_MS, Math.max(MIN_VIDEO_OFFSET_MS, offsetMs)),
    );
    if (next === (chart.videoOffsetMs ?? 0)) return chart;
    return { ...chart, videoOffsetMs: next };
}
