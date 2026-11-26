import type { Chart } from "../core/model";
import { timeToY, fieldLeft, yToTime } from "../core/view";
import { gridLines } from "../core/grid";


const GRID_COLORS = {
    measure: "#8a8aa0",
    beat: "#5a5a70",
    sub: "#2f2f3b",
};

export interface FieldView {
    currentTime: number; // ms
    pxPerMs: number; // scroll speed
    laneWidth: number; // px
    hitY: number; // y of the judgment line
    noteHeight: number; // px
    ghost?: { lane: number; time: number; release?: number };
    snapDivisor: number;
}

export function drawField(
    ctx: CanvasRenderingContext2D,
    chart: Chart,
    view: FieldView,
    width: number,
    height: number,
): void {
    ctx.clearRect(0, 0, width, height);

    const fieldWidth = chart.keyCount * view.laneWidth;
    const x0 = fieldLeft(width, chart.keyCount, view.laneWidth);

    // Background and lane separators
    ctx.fillStyle = "#1b1b22";
    ctx.fillRect(x0, 0, fieldWidth, height);
    ctx.strokeStyle = "#33333f";
    ctx.lineWidth = 1;
    for (let i = 0; i <= chart.keyCount; i++) {
        const x = x0 + i * view.laneWidth;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
    }

    // Snap grid, under the notes. The screen shows the times from
    // bottomTime (at y = height) up to topTime (at y = 0).
    const bottomTime = yToTime(height, view.currentTime, view.pxPerMs, view.hitY);
    const topTime = yToTime(0, view.currentTime, view.pxPerMs, view.hitY);
    for (const line of gridLines(chart.timingPoints, bottomTime, topTime, view.snapDivisor)) {
        const y = timeToY(line.time, view.currentTime, view.pxPerMs, view.hitY);
        ctx.strokeStyle = GRID_COLORS[line.kind];
        ctx.lineWidth = line.kind === "measure" ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x0 + fieldWidth, y);
        ctx.stroke();
    }
    ctx.lineWidth = 1;

    // Judgment line
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(x0, view.hitY);
    ctx.lineTo(x0 + fieldWidth, view.hitY);
    ctx.stroke();

    // Notes
    const half = view.noteHeight / 2;
    for (const note of chart.notes) {
        const x = x0 + note.lane * view.laneWidth + 2;
        const w = view.laneWidth - 4;
        const yHead = timeToY(
            note.time,
            view.currentTime,
            view.pxPerMs,
            view.hitY,
        );

        if (note.type === "ln") {
            const yTail = timeToY(
                note.release,
                view.currentTime,
                view.pxPerMs,
                view.hitY,
            );
            if (yHead < -half || yTail > height) continue; // not visible
            ctx.fillStyle = "#3d4f8f"; // body
            ctx.fillRect(x + 4, yTail, w - 8, yHead - yTail);
            ctx.fillStyle = "#5a7bd8"; // head
            ctx.fillRect(x, yHead - half, w, view.noteHeight);
        } else {
            if (yHead < -half || yHead - half > height) continue; // not visible
            ctx.fillStyle = "#5a7bd8";
            ctx.fillRect(x, yHead - half, w, view.noteHeight);
        }
    }

    // Ghost under the mouse (a long note shape while dragging)
    if (view.ghost) {
        const { lane, time, release } = view.ghost;
        const gx = x0 + lane * view.laneWidth + 2;
        const gw = view.laneWidth - 4;
        const yHead = timeToY(time, view.currentTime, view.pxPerMs, view.hitY);

        ctx.globalAlpha = 0.4;
        ctx.fillStyle = "#ffffff";
        if (release !== undefined) {
            const yTail = timeToY(
                release,
                view.currentTime,
                view.pxPerMs,
                view.hitY,
            );
            ctx.fillRect(gx + 4, yTail, gw - 8, yHead - yTail); // body
        }
        ctx.fillRect(gx, yHead - half, gw, view.noteHeight); // head
        ctx.globalAlpha = 1;
    }
}
