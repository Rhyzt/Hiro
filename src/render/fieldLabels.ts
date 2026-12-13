// One placement pass for every text label drawn beside the playfield.
// Section and break labels go first: rows that would overlap share one row
// and sit one after another, left to right. Timing labels (BPM, SV and
// gimmicks) come in rows fixed to the chart, so scrolling never regroups
// them; a row that touches a section or break label is moved beside it.

import { svDeltaPos, svTimeToPos, type SvScrollTrack } from "../core/svEdit";

export const FIELD_LABEL_FONT_FAMILY =
    "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

export function fieldLabelFont(sizePx: number): string {
    return `600 ${sizePx}px ${FIELD_LABEL_FONT_FAMILY}`;
}

export interface FieldLabel {
    text: string;
    // Text bottom (textBaseline = "bottom")
    y: number;
    color: string;
    sizePx: number;
    alpha?: number;
}

export interface FieldLabelRow {
    // Shared bottom of every label in the row
    y: number;
    height: number;
    labels: FieldLabel[];
}

// Line height used to decide whether two labels collide
export function fieldLabelLineHeight(sizePx: number): number {
    return Math.ceil(sizePx * 1.1);
}

// Groups labels into rows: a label joins the current row when it would
// overlap it vertically. Order inside a row follows the input order for
// labels of the same y, then top to bottom.
export function layoutFieldLabelRows(
    labels: readonly FieldLabel[],
): FieldLabelRow[] {
    if (labels.length === 0) return [];
    const order = labels
        .map((label, index) => ({ label, index }))
        .filter((e) => Number.isFinite(e.label.y))
        .sort((a, b) => a.label.y - b.label.y || a.index - b.index);
    const rows: FieldLabelRow[] = [];
    let row: FieldLabelRow | null = null;
    for (const { label } of order) {
        const h = fieldLabelLineHeight(label.sizePx);
        if (row && label.y - row.y < Math.max(row.height, h)) {
            row.labels.push(label);
            row.height = Math.max(row.height, h);
            continue;
        }
        row = { y: label.y, height: h, labels: [label] };
        rows.push(row);
    }
    // A taller label joining a row pushes the row down so it does not
    // overlap the row above
    for (let i = 1; i < rows.length; i++) {
        const prev = rows[i - 1];
        const cur = rows[i];
        if (cur.y - prev.y < cur.height) cur.y = prev.y + cur.height;
    }
    return rows;
}

// --- Timing label rows (fixed to the chart) ---

export const TIMING_LABEL_SIZE_PX = 10;

// The first point of each kind near `time`; `time` is the row's spot
export interface TimingLabelRow {
    time: number;
    items: { kind: number; index: number }[];
}

export interface TimingLabelEvent {
    time: number;
    pos: number;
    kind: number;
    index: number;
}

// Every timing point in placement order: the part of the rows that does not
// depend on the zoom (so it can be kept while zooming)
export interface PreparedTimingLabels {
    events: readonly TimingLabelEvent[];
    folded: boolean;
}

export function prepareTimingLabelEvents(
    kinds: readonly (readonly { time: number }[])[],
    track?: SvScrollTrack,
): PreparedTimingLabels {
    // Negative or 0x SVs fold the chart over itself: points far apart in
    // time can share a spot, so those are compared by scroll position
    const folded = track !== undefined && !track.monotonic;
    const events: TimingLabelEvent[] = [];
    for (let kind = 0; kind < kinds.length; kind++) {
        const list = kinds[kind];
        for (let index = 0; index < list.length; index++) {
            const time = list[index].time;
            const pos = folded ? svTimeToPos(track, time) : time;
            if (!Number.isFinite(pos)) continue;
            events.push({ time, pos, kind, index });
        }
    }
    events.sort(
        (a, b) =>
            a.pos - b.pos ||
            a.time - b.time ||
            a.kind - b.kind ||
            a.index - b.index,
    );
    return { events, folded };
}

// Groups prepared points into rows at least `minGapPx` apart at this zoom.
// `track` must be the one the points were prepared with when it folds; a
// track that only moves forward measures the gaps (svDeltaPos).
export function groupTimingLabelRows(
    prepared: PreparedTimingLabels,
    pxPerMs: number,
    track?: SvScrollTrack,
    minGapPx: number = fieldLabelLineHeight(TIMING_LABEL_SIZE_PX),
): TimingLabelRow[] {
    if (!(pxPerMs > 0)) return [];
    const minGap = minGapPx / pxPerMs;
    const { events, folded } = prepared;
    const rows: TimingLabelRow[] = [];
    let row: TimingLabelRow | null = null;
    let rowPos = 0;
    for (const ev of events) {
        if (row) {
            // svDeltaPos stays exact next to huge (1e100) SV jumps
            const gap =
                track && !folded
                    ? svDeltaPos(track, row.time, ev.time)
                    : ev.pos - rowPos;
            if (gap < minGap) {
                if (!row.items.some((it) => it.kind === ev.kind)) {
                    row.items.push({ kind: ev.kind, index: ev.index });
                }
                continue;
            }
        }
        row = { time: ev.time, items: [{ kind: ev.kind, index: ev.index }] };
        rowPos = ev.pos;
        rows.push(row);
    }
    for (const r of rows) r.items.sort((a, b) => a.kind - b.kind);
    if (folded) rows.sort((a, b) => a.time - b.time);
    return rows;
}

// Thins dense timing points into rows at least `minGapPx` apart. `kinds` are
// time-sorted lists (BPM, SV, gimmicks...); each row keeps the first point of
// every kind. The result depends on the chart, the zoom and the SV track but
// never on the scroll position, so labels do not flicker while scrolling.
// Rows come back sorted by time.
export function buildTimingLabelRows(
    kinds: readonly (readonly { time: number }[])[],
    pxPerMs: number,
    track?: SvScrollTrack,
    minGapPx: number = fieldLabelLineHeight(TIMING_LABEL_SIZE_PX),
): TimingLabelRow[] {
    if (!(pxPerMs > 0)) return [];
    return groupTimingLabelRows(
        prepareTimingLabelEvents(kinds, track),
        pxPerMs,
        track,
        minGapPx,
    );
}

export const FIELD_LABEL_GAP_PX = 8;

const widthCache = new Map<string, number>();
const MAX_WIDTH_CACHE = 4000;

function measure(ctx: CanvasRenderingContext2D, font: string, text: string) {
    const key = `${font}\u0000${text}`;
    const hit = widthCache.get(key);
    if (hit !== undefined) return hit;
    ctx.font = font;
    const w = ctx.measureText(text).width;
    if (widthCache.size >= MAX_WIDTH_CACHE) widthCache.clear();
    widthCache.set(key, w);
    return w;
}

// Draws the rows beside the playfield: outside to its right when there is
// room, otherwise inside, right-aligned against its right edge
export function drawFieldLabels(
    ctx: CanvasRenderingContext2D,
    labels: readonly FieldLabel[],
    rightEdge: number,
    canvasWidth: number,
    timingRows: readonly FieldLabelRow[] = [],
): void {
    if (labels.length === 0 && timingRows.length === 0) return;
    ctx.save();
    ctx.textBaseline = "bottom";
    ctx.textAlign = "left";
    const room = canvasWidth - rightEdge;

    // `taken`: width already used next to the playfield at that height
    const drawRow = (
        row: FieldLabelRow,
        takenBy?: (outside: boolean) => number,
    ) => {
        const widths = row.labels.map((lb) =>
            measure(ctx, fieldLabelFont(lb.sizePx), lb.text),
        );
        const rowWidth =
            widths.reduce((a, b) => a + b, 0) +
            FIELD_LABEL_GAP_PX * (row.labels.length - 1);
        const outside = room >= Math.min(rowWidth + 10, 96);
        const taken = takenBy ? takenBy(outside) : 0;
        let x = outside
            ? rightEdge + 6 + taken
            : rightEdge - 4 - rowWidth - taken;
        for (let i = 0; i < row.labels.length; i++) {
            const lb = row.labels[i];
            ctx.font = fieldLabelFont(lb.sizePx);
            ctx.fillStyle = lb.color;
            ctx.globalAlpha = lb.alpha ?? 1;
            ctx.fillText(lb.text, x, row.y);
            x += widths[i] + FIELD_LABEL_GAP_PX;
        }
        return { y: row.y, height: row.height, width: rowWidth, outside };
    };

    const fixed = layoutFieldLabelRows(labels).map((row) => drawRow(row));
    for (const row of timingRows) {
        drawRow(row, (outside) => {
            let taken = 0;
            for (const f of fixed) {
                if (f.outside !== outside) continue;
                if (row.y <= f.y - f.height || row.y - row.height >= f.y) {
                    continue;
                }
                taken = Math.max(taken, f.width + FIELD_LABEL_GAP_PX);
            }
            return taken;
        });
    }
    ctx.restore();
}
