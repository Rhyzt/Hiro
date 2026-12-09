import { isHoldNote, type Chart } from "../core/model";
import {
    computePlaytestAccuracy,
    type Judgment,
    type PlaytestState,
} from "../core/playtest";
import { svTimeToY, type SvScrollTrack } from "../core/svEdit";
import { computeFieldLayout, fieldLeft, timeToY } from "../core/view";
import {
    ACCENT_HI_RGB,
    ACCENT_RGB,
    ACCENT_TEXT,
    BG_APP_RGB,
} from "../ui/theme";
import {
    DEFAULT_SKIN_RENDER_CONTEXT,
    drawSkinNote,
    drawSkinReceptor,
    type SkinRenderContext,
} from "./skinDraw";

const JUDGMENT_COLORS: Record<Judgment, string> = {
    MAX: "#7ee8ff",
    "300": "#ffd166",
    "200": "#7be88c",
    "100": "#6ea8ff",
    "50": "#c38fff",
    MISS: "#ff5c5c",
};

export interface PlaytestRenderView {
    currentTime: number; // ms
    pxPerMs: number;
    upscroll: boolean;
    svTrack?: SvScrollTrack;
    heldLanes: ReadonlySet<number>;
    keyLabels: readonly string[];
    preferredLaneWidth?: number;
    fieldAnchor?: number;
    skin?: SkinRenderContext;
    fieldOpacity?: number;
    autoOn?: boolean;
}

export function drawPlaytestField(
    ctx: CanvasRenderingContext2D,
    chart: Chart,
    state: PlaytestState,
    view: PlaytestRenderView,
    width: number,
    height: number,
): void {
    // Transparent canvas so only the playtest columns sit over the shared stage background
    ctx.clearRect(0, 0, width, height);

    const layout = computeFieldLayout(
        width,
        height,
        chart.keyCount,
        view.upscroll,
        view.preferredLaneWidth,
    );
    const fieldWidth = chart.keyCount * layout.laneWidth;
    const x0 = fieldLeft(
        width,
        chart.keyCount,
        layout.laneWidth,
        view.fieldAnchor,
    );

    const toY = (t: number) =>
        view.svTrack
            ? svTimeToY(
                  view.svTrack,
                  t,
                  view.currentTime,
                  view.pxPerMs,
                  layout.hitY,
                  view.upscroll,
              )
            : timeToY(
                  t,
                  view.currentTime,
                  view.pxPerMs,
                  layout.hitY,
                  view.upscroll,
              );

    // Column backdrop (matches editor playfield transparency)
    const fieldAlpha = Math.min(1, Math.max(0, view.fieldOpacity ?? 0.84));
    if (fieldAlpha > 0) {
        ctx.fillStyle = `rgba(20, 20, 26, ${fieldAlpha})`;
        ctx.fillRect(x0, 0, fieldWidth, height);
    }

    // Lane key press beams
    const beamH = Math.min(160, height * 0.3);
    for (let i = 0; i < chart.keyCount; i++) {
        if (!view.heldLanes.has(i)) continue;
        const lx = x0 + i * layout.laneWidth;
        const grad = view.upscroll
            ? ctx.createLinearGradient(0, layout.hitY, 0, layout.hitY + beamH)
            : ctx.createLinearGradient(0, layout.hitY, 0, layout.hitY - beamH);
        grad.addColorStop(0, `rgba(${ACCENT_HI_RGB}, 0.34)`);
        grad.addColorStop(1, `rgba(${ACCENT_HI_RGB}, 0)`);
        ctx.fillStyle = grad;
        ctx.fillRect(
            lx + 1,
            view.upscroll ? layout.hitY : layout.hitY - beamH,
            layout.laneWidth - 2,
            beamH,
        );
    }

    // Column dividers
    ctx.strokeStyle = "#33333f";
    ctx.lineWidth = 1;
    for (let i = 0; i <= chart.keyCount; i++) {
        const x = x0 + i * layout.laneWidth;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
    }

    const skinCtx = view.skin ?? DEFAULT_SKIN_RENDER_CONTEXT;

    // Judgment line
    ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    ctx.beginPath();
    ctx.moveTo(x0, layout.hitY);
    ctx.lineTo(x0 + fieldWidth, layout.hitY);
    ctx.stroke();

    // Receptors along the judgment line
    for (let i = 0; i < chart.keyCount; i++) {
        drawSkinReceptor(ctx, {
            skinCtx,
            keyCount: chart.keyCount,
            lane: i,
            x0,
            laneWidth: layout.laneWidth,
            hitY: layout.hitY,
            baseNoteHeight: layout.noteHeight,
            upscroll: view.upscroll,
            held: view.heldLanes.has(i),
        });
    }

    // Notes
    const cullMargin = Math.max(layout.noteHeight * 3, layout.laneWidth * 3);

    for (const item of state.notes) {
        if (item.status === "hit" || item.status === "avoided") continue;
        const note = item.note;
        const isHolding = item.status === "holding";
        const isFaded = item.status === "missed" || item.status === "dropped";

        const rawHeadY = toY(note.time);
        const yHead = isHolding ? layout.hitY : rawHeadY;
        if (!Number.isFinite(yHead)) continue;

        let yTail: number | undefined;
        if (isHoldNote(note)) {
            const rawTailY = toY(note.release);
            if (!Number.isFinite(rawTailY)) continue;
            // Time-based check keeps held LN/roll bodies visible during negative or 0x SVs
            if (!isHolding || note.release > view.currentTime) {
                yTail = rawTailY;
            }
        }

        const minY = yTail !== undefined ? Math.min(yHead, yTail) : yHead;
        const maxY = yTail !== undefined ? Math.max(yHead, yTail) : yHead;
        if (maxY + cullMargin < 0 || minY - cullMargin > height) {
            continue;
        }

        drawSkinNote(ctx, {
            skinCtx,
            keyCount: chart.keyCount,
            lane: note.lane,
            x0,
            laneWidth: layout.laneWidth,
            baseNoteHeight: layout.noteHeight,
            yHead,
            yTail,
            noteType: note.type,
            upscroll: view.upscroll,
            alpha: isFaded ? 0.25 : 1,
            viewportHeight: height,
            preservePercyCut: true,
        });
    }

    // Key labels outside the judgment line
    if (view.keyLabels.length > 0) {
        const fontSize = Math.max(
            9,
            Math.min(12, Math.floor(layout.laneWidth * 0.42)),
        );
        ctx.font = `bold ${fontSize}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const labelY = view.upscroll
            ? Math.max(14, layout.hitY - 26)
            : Math.min(height - 14, layout.hitY + 26);

        for (let i = 0; i < chart.keyCount; i++) {
            const label = view.keyLabels[i];
            if (!label) continue;
            ctx.fillStyle = view.heldLanes.has(i) ? "#ffffff" : "#8a8aa0";
            ctx.fillText(label, x0 + (i + 0.5) * layout.laneWidth, labelY);
        }
    }

    if (view.autoOn) {
        ctx.fillStyle = `rgba(${ACCENT_RGB}, 0.24)`;
        ctx.fillRect(8, 8, 52, 22);
        ctx.strokeStyle = `rgba(${ACCENT_HI_RGB}, 0.75)`;
        ctx.lineWidth = 1;
        ctx.strokeRect(8.5, 8.5, 51, 21);
        ctx.font =
            "700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = ACCENT_TEXT;
        ctx.fillText("AUTO", 34, 19);
    }

    // Accuracy & counters pill (top-right)
    const acc = computePlaytestAccuracy(state.counts);
    const countersText = `M:${state.counts.MAX} 300:${state.counts["300"]} 200:${state.counts["200"]} 100:${state.counts["100"]} 50:${state.counts["50"]} X:${state.counts.MISS}`;
    ctx.font =
        "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    const pillW = Math.max(110, ctx.measureText(countersText).width + 16);
    ctx.fillStyle = `rgba(${BG_APP_RGB}, 0.72)`;
    ctx.fillRect(width - pillW - 8, 8, pillW, 42);

    ctx.font =
        "700 17px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#e8eaf2";
    ctx.fillText(`${acc.toFixed(2)}%`, width - 16, 12);

    ctx.font =
        "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillStyle = "#9aa0b8";
    ctx.fillText(countersText, width - 16, 34);

    const centerX = x0 + fieldWidth / 2;
    const hudCenterY = view.upscroll ? height * 0.58 : height * 0.36;

    // Combo + live judgment popup
    if (state.combo > 0) {
        ctx.font =
            "800 34px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
        ctx.fillText(String(state.combo), centerX, hudCenterY);
    }

    const ageMs = view.currentTime - state.lastJudgmentAtMs;
    if (state.lastJudgment && ageMs >= 0 && ageMs < 550) {
        const alpha = Math.max(0, 1 - ageMs / 550);
        const popScale = ageMs < 70 ? 1 + (1 - ageMs / 70) * 0.14 : 1;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(centerX, hudCenterY + 34);
        ctx.scale(popScale, popScale);
        ctx.font =
            "800 20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const isMineHit =
            state.lastJudgment === "MISS" && state.lastJudgmentIsMine;
        ctx.fillStyle = isMineHit
            ? "#ff3b5c"
            : JUDGMENT_COLORS[state.lastJudgment];
        ctx.fillText(isMineHit ? "MINE!" : state.lastJudgment, 0, 0);
        ctx.restore();
    }

    // Hit Error (Early / Late) bar stacked right below combo + judgment
    const barW = Math.min(200, Math.max(110, fieldWidth * 0.85));
    const barY = Math.min(height - 24, Math.max(24, hudCenterY + 62));
    const halfBar = barW / 2;
    const maxWindow = Math.max(1, state.windows.w50);

    ctx.fillStyle = `rgba(${BG_APP_RGB}, 0.72)`;
    ctx.fillRect(centerX - halfBar - 2, barY - 6, barW + 4, 12);

    const bands: [number, string][] = [
        [state.windows.w50, "rgba(195, 143, 255, 0.35)"],
        [state.windows.w100, "rgba(110, 168, 255, 0.45)"],
        [state.windows.w200, "rgba(123, 232, 140, 0.55)"],
        [state.windows.w300, "rgba(255, 209, 102, 0.7)"],
        [state.windows.max, "rgba(126, 232, 255, 0.9)"],
    ];
    for (const [win, color] of bands) {
        const bw = Math.min(1, win / maxWindow) * halfBar;
        ctx.fillStyle = color;
        ctx.fillRect(centerX - bw, barY - 1.5, bw * 2, 3);
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(centerX - 0.5, barY - 6, 1, 12);

    for (let i = 0; i < state.hitErrors.length; i++) {
        const sample = state.hitErrors[i];
        const ratio = Math.max(-1, Math.min(1, sample.deltaMs / maxWindow));
        const tx = centerX + ratio * halfBar;
        const recency = (i + 1) / state.hitErrors.length;
        ctx.save();
        ctx.globalAlpha = 0.25 + recency * 0.75;
        ctx.fillStyle = JUDGMENT_COLORS[sample.judgment];
        ctx.fillRect(tx - 1, barY - 5, 2, 10);
        ctx.restore();
    }
}
