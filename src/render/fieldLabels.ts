// One placement pass for every text label drawn beside the playfield
// (breaks, sections, BPM, SV and gimmicks): labels whose rows would overlap
// share one row and sit one after another, left to right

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

export const FIELD_LABEL_GAP_PX = 8;

const widthCache = new Map<string, number>();
const MAX_WIDTH_CACHE = 4000;

function measure(ctx: CanvasRenderingContext2D, font: string, text: string) {
    const key = `${font}\u0000${text}`;
    const hit = widthCache.get(key);
    if (hit !== undefined) return hit;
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
): void {
    if (labels.length === 0) return;
    const rows = layoutFieldLabelRows(labels);
    ctx.save();
    ctx.textBaseline = "bottom";
    ctx.textAlign = "left";
    for (const row of rows) {
        const widths = row.labels.map((lb) => {
            const font = fieldLabelFont(lb.sizePx);
            return measure(ctx, font, lb.text);
        });
        const rowWidth =
            widths.reduce((a, b) => a + b, 0) +
            FIELD_LABEL_GAP_PX * (row.labels.length - 1);
        const room = canvasWidth - rightEdge;
        const outside = room >= Math.min(rowWidth + 10, 96);
        let x = outside ? rightEdge + 6 : rightEdge - 4 - rowWidth;
        for (let i = 0; i < row.labels.length; i++) {
            const lb = row.labels[i];
            ctx.font = fieldLabelFont(lb.sizePx);
            ctx.fillStyle = lb.color;
            ctx.globalAlpha = lb.alpha ?? 1;
            ctx.fillText(lb.text, x, row.y);
            x += widths[i] + FIELD_LABEL_GAP_PX;
        }
    }
    ctx.restore();
}
