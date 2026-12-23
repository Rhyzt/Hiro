import { isHoldNote, type Chart } from "../core/model";
import {
    computePlaytestAccuracy,
    type Judgment,
    type PlaytestState,
} from "../core/playtest";
import {
    createSmScrollFrame,
    smBeatToY,
    smLastDrawnBeat,
    smTrackNoteBeats,
    type SmScrollFrame,
    type SmScrollTrack,
} from "../core/smScroll";
import { svTimeToY, type SvScrollTrack } from "../core/svEdit";
import {
    defaultPlaytestHud,
    errorBarWidth,
    playtestHudBoxes,
    type HudBox,
    type PlaytestHudGeometry,
    type PlaytestHudLayout,
} from "../core/playtestHud";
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
    drawSkinStageLight,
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

// Notes before the run's start position, shown but not judged
export const LEAD_IN_NOTE_ALPHA = 0.4;

export interface PlaytestRenderView {
    currentTime: number; // ms
    pxPerMs: number;
    upscroll: boolean;
    svTrack?: SvScrollTrack;
    // StepMania charts scroll by beats instead (svTrack is not used then)
    smScroll?: SmScrollTrack;
    heldLanes: ReadonlySet<number>;
    // Key lights still going out (see LaneLights) and their animation clock
    laneLights?: ReadonlyMap<number, number>;
    lightClockMs?: number;
    keyLabels: readonly string[];
    preferredLaneWidth?: number;
    fieldAnchor?: number;
    // See computeFieldLayout (default spot when absent)
    hitPosition?: number | null;
    skin?: SkinRenderContext;
    fieldOpacity?: number;
    autoOn?: boolean;
    judgementLine?: boolean; // drawn when absent
    // Position, size and visibility of the HUD elements (default HUD when
    // absent)
    hud?: PlaytestHudLayout;
}

const HUD_FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

// Runs `draw` with the origin at the element's center and its scale applied
function withHudBox(
    ctx: CanvasRenderingContext2D,
    box: HudBox,
    draw: () => void,
): void {
    if (!box.visible) return;
    ctx.save();
    ctx.translate(box.x, box.y);
    if (box.scale !== 1) ctx.scale(box.scale, box.scale);
    draw();
    ctx.restore();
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
        view.hitPosition,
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

    const skinCtx = view.skin ?? DEFAULT_SKIN_RENDER_CONTEXT;

    // Lane key press lights
    for (let i = 0; i < chart.keyCount; i++) {
        drawSkinStageLight(ctx, {
            skinCtx,
            keyCount: chart.keyCount,
            lane: i,
            x0,
            laneWidth: layout.laneWidth,
            hitY: layout.hitY,
            upscroll: view.upscroll,
            viewportHeight: height,
            level: view.heldLanes.has(i) ? 1 : (view.laneLights?.get(i) ?? 0),
            clockMs: view.lightClockMs ?? 0,
        });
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

    // Judgment line
    if (view.judgementLine ?? true) {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
        ctx.beginPath();
        ctx.moveTo(x0, layout.hitY);
        ctx.lineTo(x0 + fieldWidth, layout.hitY);
        ctx.stroke();
    }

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

    const smFrame = view.smScroll
        ? createSmScrollFrame(view.smScroll, view.currentTime)
        : null;
    const beatToY = (beat: number, frame: SmScrollFrame) =>
        smBeatToY(frame, beat, view.pxPerMs, layout.hitY, view.upscroll);
    const lastBeat = smFrame
        ? smLastDrawnBeat(
              smFrame,
              (view.upscroll ? height - layout.hitY : layout.hitY) + cullMargin,
              view.pxPerMs,
          )
        : Infinity;
    // Notes are in time order: none after this one can be drawn
    const lastTime = smFrame
        ? smFrame.track.clock.beatToMs(lastBeat) + 1
        : Infinity;

    for (const item of state.notes) {
        if (item.note.time > lastTime) break;
        if (item.status === "hit" || item.status === "avoided") continue;
        const note = item.note;
        const beats = smFrame ? smTrackNoteBeats(smFrame.track, note) : null;
        if (beats && beats.head > lastBeat) continue;
        const isHolding = item.status === "holding";
        const isFaded = item.status === "missed" || item.status === "dropped";

        const rawHeadY =
            smFrame && beats ? beatToY(beats.head, smFrame) : toY(note.time);
        const yHead = isHolding ? layout.hitY : rawHeadY;
        if (!Number.isFinite(yHead)) continue;

        let yTail: number | undefined;
        if (isHoldNote(note)) {
            const rawTailY =
                smFrame && beats
                    ? beatToY(beats.tail, smFrame)
                    : toY(note.release);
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
            alpha: isFaded ? 0.25 : item.leadIn ? LEAD_IN_NOTE_ALPHA : 1,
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

    drawPlaytestHud(
        ctx,
        state,
        view.hud ?? DEFAULT_HUD,
        {
            width,
            height,
            fieldCenterX: x0 + fieldWidth / 2,
            fieldWidth,
            upscroll: view.upscroll,
        },
        view.currentTime,
        view.autoOn ?? false,
    );
}

const DEFAULT_HUD = defaultPlaytestHud();

export function playtestCountersText(state: PlaytestState): string {
    const c = state.counts;
    return `M:${c.MAX} 300:${c["300"]} 200:${c["200"]} 100:${c["100"]} 50:${c["50"]} X:${c.MISS}`;
}

// Width of the accuracy pill (it grows with the counters); the customize
// handle uses it too, so it matches what is drawn
export function playtestAccuracyWidth(
    ctx: CanvasRenderingContext2D,
    state: PlaytestState,
): number {
    ctx.save();
    ctx.font = `600 10px ${HUD_FONT}`;
    const width = ctx.measureText(playtestCountersText(state)).width;
    ctx.restore();
    return Math.max(110, width + 16);
}

// Combo, judgment, accuracy, timing bar and AUTO badge, each at its own spot
// (see core/playtestHud.ts)
export function drawPlaytestHud(
    ctx: CanvasRenderingContext2D,
    state: PlaytestState,
    hud: PlaytestHudLayout,
    geom: PlaytestHudGeometry,
    currentTime: number,
    autoOn: boolean,
): void {
    const countersText = playtestCountersText(state);
    const pillW = playtestAccuracyWidth(ctx, state);
    const boxes = playtestHudBoxes({ ...geom, accuracyWidth: pillW }, hud);

    if (autoOn) {
        withHudBox(ctx, boxes.auto, () => {
            ctx.fillStyle = `rgba(${ACCENT_RGB}, 0.24)`;
            ctx.fillRect(-26, -11, 52, 22);
            ctx.strokeStyle = `rgba(${ACCENT_HI_RGB}, 0.75)`;
            ctx.lineWidth = 1;
            ctx.strokeRect(-25.5, -10.5, 51, 21);
            ctx.font = `700 11px ${HUD_FONT}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillStyle = ACCENT_TEXT;
            ctx.fillText("AUTO", 0, 0);
        });
    }

    // Accuracy & counters pill
    withHudBox(ctx, boxes.accuracy, () => {
        const acc = computePlaytestAccuracy(state.counts);
        const left = -pillW / 2;
        const top = -21;
        ctx.fillStyle = `rgba(${BG_APP_RGB}, 0.72)`;
        ctx.fillRect(left, top, pillW, 42);

        ctx.font = `700 17px ${HUD_FONT}`;
        ctx.textAlign = "right";
        ctx.textBaseline = "top";
        ctx.fillStyle = "#e8eaf2";
        ctx.fillText(`${acc.toFixed(2)}%`, pillW / 2 - 8, top + 4);

        ctx.font = `600 10px ${HUD_FONT}`;
        ctx.fillStyle = "#9aa0b8";
        ctx.fillText(countersText, pillW / 2 - 8, top + 26);
    });

    // Combo
    if (state.combo > 0) {
        withHudBox(ctx, boxes.combo, () => {
            ctx.font = `800 34px ${HUD_FONT}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
            ctx.fillText(String(state.combo), 0, 0);
        });
    }

    // Live judgment popup
    const ageMs = currentTime - state.lastJudgmentAtMs;
    if (state.lastJudgment && ageMs >= 0 && ageMs < 550) {
        const judgment = state.lastJudgment;
        withHudBox(ctx, boxes.judgment, () => {
            const alpha = Math.max(0, 1 - ageMs / 550);
            const popScale = ageMs < 70 ? 1 + (1 - ageMs / 70) * 0.14 : 1;
            ctx.globalAlpha = alpha;
            ctx.scale(popScale, popScale);
            ctx.font = `800 20px ${HUD_FONT}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            const isMineHit = judgment === "MISS" && state.lastJudgmentIsMine;
            ctx.fillStyle = isMineHit ? "#ff3b5c" : JUDGMENT_COLORS[judgment];
            ctx.fillText(isMineHit ? "MINE!" : judgment, 0, 0);
        });
    }

    // Hit Error (Early / Late) bar
    withHudBox(ctx, boxes.errorBar, () => {
        const barW = errorBarWidth(geom.fieldWidth);
        const halfBar = barW / 2;
        const maxWindow = Math.max(1, state.windows.w50);

        ctx.fillStyle = `rgba(${BG_APP_RGB}, 0.72)`;
        ctx.fillRect(-halfBar - 2, -6, barW + 4, 12);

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
            ctx.fillRect(-bw, -1.5, bw * 2, 3);
        }

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(-0.5, -6, 1, 12);

        for (let i = 0; i < state.hitErrors.length; i++) {
            const sample = state.hitErrors[i];
            const ratio = Math.max(-1, Math.min(1, sample.deltaMs / maxWindow));
            const tx = ratio * halfBar;
            const recency = (i + 1) / state.hitErrors.length;
            ctx.globalAlpha = 0.25 + recency * 0.75;
            ctx.fillStyle = JUDGMENT_COLORS[sample.judgment];
            ctx.fillRect(tx - 1, -5, 2, 10);
        }
        ctx.globalAlpha = 1;
    });
}
