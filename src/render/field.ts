import {
    isHoldNote,
    type Chart,
    type Note,
    type NoteType,
} from "../core/model";
import { osuTimeMs, usesWholeMsNotes } from "../core/formats/osu";
import { coverRect, fieldLeft, timeToY, yToTime } from "../core/view";
import {
    detailedGridLines,
    isHalfGridLine,
    resolveGridLineDivisor,
    type GridKind,
} from "../core/grid";
import { smBeatPositionOf } from "../core/beatPosition";
import { ACCENT_HI, ACCENT_RGB } from "../ui/theme";
import {
    drawFieldSpectrogram,
    type SpectrogramRenderState,
} from "./spectrogram";
export type { SpectrogramRenderState } from "./spectrogram";
import {
    DEFAULT_SNAP_COLORS,
    resolveSnapLineColor,
    type SnapColorConfig,
} from "../core/snapColors";
import { formatBpm } from "../core/timingEdit";
import { breakHasConflict } from "../core/breakEdit";
import { chartGridPoints } from "../core/smGrid";
import type { ChartSection } from "../core/sections";
import type { RemoteCursor } from "../core/collab/presence";
import {
    isChartNoteUnjudgeable,
    getCachedSmGimmickMarkers,
    type SmGimmickMarkerKind,
} from "../core/smTiming";
import {
    createSmScrollFrame,
    smAxisToY,
    smBeatToY,
    smMarkerSpan,
    smTimeToY,
    smTrackNoteAxis,
    smVisibleAxisRanges,
    smYToAudioTime,
    type SmAxisRange,
    type SmScrollFrame,
    type SmScrollTrack,
} from "../core/smScroll";
import {
    applyGainAndThreshold,
    filterSolidColor,
    sampleWaveformSlice,
    type WaveformColorMode,
    type WaveformData,
    type WaveformFilterMode,
} from "../core/waveform";
import {
    DEFAULT_SKIN_RENDER_CONTEXT,
    drawSkinGhost,
    drawSkinNote,
    SELECTION_COLOR,
    type SkinRenderContext,
} from "./skinDraw";
import {
    createSvAnchor,
    formatSv,
    svTimeToYAnchored,
    svVisibleTimeRanges,
    svYToTime,
    type SvScrollTrack,
    type SvSegmentCursor,
    type SvTimeRange,
} from "../core/svEdit";
import {
    drawFieldLabels,
    fieldLabelLineHeight,
    groupTimingLabelRows,
    prepareTimingLabelEvents,
    TIMING_LABEL_SIZE_PX,
    type FieldLabel,
    type FieldLabelRow,
    type PreparedTimingLabels,
} from "./fieldLabels";

const GIMMICK_STYLES: Record<
    SmGimmickMarkerKind,
    { line: string; fill: string; text: string; dashed?: boolean }
> = {
    stop: {
        line: "#f59f00",
        fill: "rgba(245, 159, 0, 0.14)",
        text: "#ffd166",
    },
    delay: {
        line: "#3bc9db",
        fill: "rgba(59, 201, 219, 0.14)",
        text: "#8ce9f5",
    },
    warp: {
        line: "#b197fc",
        fill: "rgba(177, 151, 252, 0.14)",
        text: "#d0bfff",
        dashed: true,
    },
    scroll: {
        line: "#69db7c",
        fill: "rgba(105, 219, 124, 0.1)",
        text: "#8ce99a",
    },
    speed: {
        line: "#4dabf7",
        fill: "rgba(77, 171, 247, 0.11)",
        text: "#a5d8ff",
    },
    fake: {
        line: "#da77f2",
        fill: "rgba(218, 119, 242, 0.14)",
        text: "#eebefa",
        dashed: true,
    },
};

export interface FieldGhost {
    lane: number;
    time: number;
    release?: number;
    // StepMania beats, for a ghost inside a warp (its beats share one time)
    beat?: number;
    releaseBeat?: number;
    noteType?: NoteType;
    invalid?: boolean;
    // Drawn centered on this canvas point instead of on its lane and time
    at?: { x: number; y: number };
}

export interface SelectionBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}

export interface SelectionAnchor {
    lane: number;
    time: number;
    // StepMania beat, when the point was set on a field that scrolls by beats
    beat?: number;
}

export interface WaveformRenderState {
    data: WaveformData;
    audioOffsetMs: number;
    opacity: number;
    gain: number;
    threshold: number;
    colorMode: WaveformColorMode;
    filterMode: WaveformFilterMode;
}

export interface FieldView {
    currentTime: number; // ms
    pxPerMs: number; // scroll speed
    laneWidth: number; // px
    hitY: number; // y of the judgment line
    noteHeight: number; // px
    fieldAnchor?: number; // field center as a fraction of the width (0.5 = centered)
    upscroll?: boolean;
    background?: HTMLImageElement;
    backgroundDim?: number; // 0 = bright, 1 = fully black
    ghosts?: FieldGhost[];
    hideNotes?: boolean;
    dimNoteIds?: ReadonlySet<number>; // notes currently being moved or resized
    selectedIds?: ReadonlySet<number>; // notes currently selected
    selectionBox?: SelectionBox; // active marquee rectangle in Edit mode
    keyLabels?: string[]; // lane key hints drawn below the judgment line
    activeLanes?: number[]; // lanes currently held down on the keyboard
    transparentBackdrop?: boolean;
    snapDivisor: number;
    spectrogram?: SpectrogramRenderState;
    fieldOpacity?: number; // 0 = transparent columns, 1 = solid dark
    snapColors?: SnapColorConfig;
    // Opacity of the lines of snaps coarser than snapDivisor (default 1);
    // measure lines keep theirs
    coarseSnapOpacity?: number;
    showTimingLines?: boolean;
    skin?: SkinRenderContext;
    selectionAnchor?: SelectionAnchor; // first point of Ctrl+A two-point selection
    pointerSpot?: SelectionAnchor; // live mouse position while selectionAnchor is active
    svTrack?: SvScrollTrack;
    // StepMania charts: by beats, or by time with their warps open (svTrack is
    // not used then)
    smScroll?: SmScrollTrack;
    waveform?: WaveformRenderState;
    sections?: readonly ChartSection[];
    // Font size (px) of the section labels (default 10)
    sectionLabelFontSize?: number;
    // Indices of chart.breaks that overlap notes (computed once per edit by
    // the caller); breaks are checked here when it is not given
    breakConflicts?: ReadonlySet<number>;
    // Collab: where the other mappers' mice are, and the notes they have
    // selected (note id -> their color)
    remoteCursors?: readonly FieldRemoteCursor[];
    remoteSelection?: ReadonlyMap<number, string>;
    // Color of this mapper's selection (SELECTION_COLOR by default; in a
    // collab session their own color, to tell it from the others')
    selectionColor?: string;
    // Collab: what shows next to each cursor (default: the name)
    remoteLabelMode?: "name" | "picture";
    // Collab: pings showing now
    pings?: readonly FieldPing[];
}

// Another mapper's cursor, with their picture once it is loaded
export interface FieldRemoteCursor extends RemoteCursor {
    image?: HTMLImageElement;
    // AFK: 0 → 1, repeating (the floating z's)
    afkPhase?: number;
}

// A ping as drawn on one frame
export interface FieldPing {
    clientId: number;
    time: number;
    // Lane widths from the left edge of the lanes (absent: the whole width)
    x?: number;
    color: string;
    label: string;
    image?: HTMLImageElement;
    // 0 → 1 over the ping's life (it fades out at the end)
    progress: number;
    // 0 → 1, repeating (the pulse)
    phase: number;
}

// Text color that reads on `color` ("#rrggbb"; anything else gets white)
function badgeTextColor(color: string): string {
    const match = /^#([0-9a-f]{6})$/i.exec(color);
    if (!match) return "#ffffff";
    const n = parseInt(match[1], 16);
    const lum =
        (0.2126 * ((n >> 16) & 255) +
            0.7152 * ((n >> 8) & 255) +
            0.0722 * (n & 255)) /
        255;
    return lum > 0.6 ? "#111116" : "#ffffff";
}

const CURSOR_OUTLINE = "rgba(10, 10, 14, 0.9)";
const BADGE_HEIGHT = 16;
const AVATAR_RADIUS = 10;
const BADGE_FONT = "600 10px system-ui, sans-serif";

// "#rrggbb" mixed towards `target` by t (0..1); null for other formats
function mixHex(color: string, target: number, t: number): string | null {
    const match = /^#([0-9a-f]{6})$/i.exec(color);
    if (!match) return null;
    const n = parseInt(match[1], 16);
    const ch = (shift: number) => {
        const v = (n >> shift) & 255;
        return Math.round(v + (target - v) * t);
    };
    return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

// Collab: a mouse that left the playfield shows darker and see-through, the
// one of an AFK mapper gray
const PARKED_ALPHA = 0.6;
const PARKED_DARKEN = 0.45;
const AFK_COLOR = "#8b8e98";

// "#rrggbb" darkened by t (0..1), as another "#rrggbb"
export function darkenHex(color: string, t: number): string {
    const match = /^#([0-9a-f]{6})$/i.exec(color);
    if (!match) return color;
    const n = parseInt(match[1], 16);
    const ch = (shift: number) =>
        Math.round(((n >> shift) & 255) * (1 - t))
            .toString(16)
            .padStart(2, "0");
    return `#${ch(16)}${ch(8)}${ch(0)}`;
}

// Collab cursor ("Lily" design: petal arrow with a black ball), drawn with
// its tip at (0, 0) in the design's units (SVG viewBox 32 px)
const COLLAB_CURSOR_SCALE = 0.75;
const LILY_HEAD: readonly [number, number][] = [
    [0, 0],
    [0, 21],
    [6, 16],
    [15, 16.2],
];
const LILY_BALL = { x: 8, y: 18.8 };

function traceLilyHead(ctx: CanvasRenderingContext2D): void {
    ctx.beginPath();
    LILY_HEAD.forEach(([px, py], i) =>
        i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py),
    );
    ctx.closePath();
}

function traceLilyBall(ctx: CanvasRenderingContext2D, r: number): void {
    ctx.beginPath();
    ctx.arc(LILY_BALL.x, LILY_BALL.y, r, 0, Math.PI * 2);
}

// The collab cursor with its tip at (x, y), the arrow in the mapper's color
function drawMousePointer(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    color: string,
): void {
    const dark = mixHex(color, 0, 0.3) ?? "#B80F3A";
    const light = mixHex(color, 0, 0) ?? "#EE2F57";
    const ring = mixHex(color, 255, 0.35) ?? "#FF7A7A";
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(COLLAB_CURSOR_SCALE, COLLAB_CURSOR_SCALE);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Light halo so it reads on dark and light backgrounds
    ctx.fillStyle = "#FFF3F3";
    ctx.strokeStyle = "#FFF3F3";
    ctx.lineWidth = 5.6;
    traceLilyHead(ctx);
    ctx.fill();
    ctx.stroke();
    ctx.lineWidth = 2.4;
    traceLilyBall(ctx, 3.4);
    ctx.fill();
    ctx.stroke();

    // Dark outline
    ctx.fillStyle = "#14101C";
    ctx.strokeStyle = "#14101C";
    ctx.lineWidth = 3;
    traceLilyHead(ctx);
    ctx.fill();
    ctx.stroke();
    ctx.lineWidth = 1.4;
    traceLilyBall(ctx, 3.4);
    ctx.fill();
    ctx.stroke();

    // Two-tone petal arrow head
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 21);
    ctx.lineTo(6, 16);
    ctx.closePath();
    ctx.fillStyle = dark;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(6, 16);
    ctx.lineTo(15, 16.2);
    ctx.closePath();
    ctx.fillStyle = light;
    ctx.fill();

    // Black ball with a ring and a small highlight
    traceLilyBall(ctx, 3);
    ctx.fillStyle = "#0A0709";
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = ring;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(LILY_BALL.x - 1.1, LILY_BALL.y - 1.1, 0.7, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
    ctx.fill();
    ctx.restore();
}

// A small triangle at the top or bottom edge pointing at a cursor out of
// view
function drawEdgeArrow(
    ctx: CanvasRenderingContext2D,
    x: number,
    tipY: number,
    up: boolean,
    color: string,
): void {
    const base = up ? tipY + 8 : tipY - 8;
    ctx.beginPath();
    ctx.moveTo(x, tipY);
    ctx.lineTo(x - 6, base);
    ctx.lineTo(x + 6, base);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineJoin = "round";
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = CURSOR_OUTLINE;
    ctx.stroke();
}

// Size of the name pill or picture shown next to a cursor (BADGE_FONT
// must be set)
function cursorBadgeSize(
    ctx: CanvasRenderingContext2D,
    cursor: FieldRemoteCursor,
    mode: "name" | "picture",
): { w: number; h: number } {
    if (mode === "picture") {
        return { w: AVATAR_RADIUS * 2, h: AVATAR_RADIUS * 2 };
    }
    return {
        w: Math.ceil(ctx.measureText(cursor.label).width) + 10,
        h: BADGE_HEIGHT,
    };
}

// The name on a pill of the mapper's color, or their round picture with a
// ring of their color (their initial when there is no picture)
function drawCursorBadge(
    ctx: CanvasRenderingContext2D,
    cursor: FieldRemoteCursor,
    mode: "name" | "picture",
    left: number,
    top: number,
    w: number,
): void {
    if (mode === "picture") {
        const r = AVATAR_RADIUS;
        const cx = left + r;
        const cy = top + r;
        const image = cursor.image;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        if (image && image.complete && image.naturalWidth > 0) {
            ctx.save();
            ctx.clip();
            ctx.drawImage(image, cx - r, cy - r, r * 2, r * 2);
            ctx.restore();
        } else {
            ctx.fillStyle = cursor.color;
            ctx.fill();
            ctx.fillStyle = badgeTextColor(cursor.color);
            ctx.font = "700 10px system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(
                Array.from(cursor.label)[0]?.toUpperCase() ?? "?",
                cx,
                cy + 0.5,
            );
            ctx.font = BADGE_FONT;
        }
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = cursor.color;
        ctx.stroke();
        return;
    }
    const h = BADGE_HEIGHT;
    const r = h / 2;
    ctx.beginPath();
    ctx.moveTo(left + r, top);
    ctx.lineTo(left + w - r, top);
    ctx.arc(left + w - r, top + r, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(left + r, top + h);
    ctx.arc(left + r, top + r, r, Math.PI / 2, (Math.PI * 3) / 2);
    ctx.closePath();
    ctx.fillStyle = cursor.color;
    ctx.fill();
    ctx.fillStyle = badgeTextColor(cursor.color);
    ctx.textAlign = "left";
    ctx.fillText(cursor.label, left + 5, top + h / 2 + 0.5);
}

// Collab: pings. One with an x is a pulsing ring there, one without is a
// pulsing band across the lanes; each has the sender's badge, and one
// above or below the view becomes an arrow at that edge.
function drawPings(
    ctx: CanvasRenderingContext2D,
    pings: readonly FieldPing[],
    mode: "name" | "picture",
    x0: number,
    laneWidth: number,
    fieldWidth: number,
    width: number,
    height: number,
    toY: (t: number) => number,
): void {
    ctx.save();
    ctx.font = BADGE_FONT;
    ctx.textBaseline = "middle";
    for (const ping of pings) {
        const y = toY(ping.time);
        if (!Number.isFinite(y)) continue;
        // Full strength most of its life, fading over the last quarter
        const fade = ping.progress < 0.75 ? 1 : (1 - ping.progress) / 0.25;
        const cx =
            ping.x !== undefined
                ? Math.max(1, Math.min(width - 1, x0 + ping.x * laneWidth))
                : x0 + fieldWidth / 2;
        const badge = { ...ping, avatar: undefined, x: 0 } as FieldRemoteCursor;
        const size = cursorBadgeSize(ctx, badge, mode);
        if (y < 0 || y > height) {
            const up = y < 0;
            ctx.globalAlpha = 0.9 * fade;
            drawEdgeArrow(ctx, cx, up ? 3 : height - 3, up, ping.color);
            const left = Math.max(2, Math.min(width - size.w - 2, cx - size.w / 2));
            drawCursorBadge(ctx, badge, mode, left, up ? 14 : height - 14 - size.h, size.w);
            ctx.globalAlpha = 1;
            continue;
        }
        ctx.strokeStyle = ping.color;
        ctx.fillStyle = ping.color;
        if (ping.x !== undefined) {
            for (const offset of [0, 0.5]) {
                const t = (ping.phase + offset) % 1;
                ctx.globalAlpha = (1 - t) * 0.9 * fade;
                ctx.lineWidth = 2.5;
                ctx.beginPath();
                ctx.arc(cx, y, 6 + t * 24, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.globalAlpha = fade;
            ctx.beginPath();
            ctx.arc(cx, y, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.lineWidth = 1.2;
            ctx.strokeStyle = CURSOR_OUTLINE;
            ctx.stroke();
        } else {
            const glow = 0.35 + 0.35 * Math.sin(ping.phase * Math.PI * 2);
            ctx.globalAlpha = glow * fade;
            ctx.fillRect(x0, y - 3, fieldWidth, 6);
            ctx.globalAlpha = fade;
            ctx.fillRect(x0, y - 1, fieldWidth, 2);
        }
        ctx.globalAlpha = fade;
        let left = ping.x !== undefined ? cx + 12 : x0 + fieldWidth + 6;
        if (left + size.w > width - 2) {
            left = ping.x !== undefined ? cx - 12 - size.w : x0 - 6 - size.w;
        }
        const top = Math.max(2, Math.min(height - size.h - 2, y - size.h / 2));
        drawCursorBadge(ctx, badge, mode, Math.max(2, left), top, size.w);
        ctx.globalAlpha = 1;
    }
    ctx.restore();
}

// AFK: three z's that rise from the pointer one after another, growing and
// fading out
function drawAfkMarks(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    phase: number,
    alpha: number,
): void {
    ctx.save();
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = CURSOR_OUTLINE;
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 3; i++) {
        const t = (phase + i / 3) % 1;
        const fade = Math.min(1, t / 0.2, (1 - t) / 0.35);
        const zx = x + 10 + t * 12 + Math.sin(t * Math.PI * 2) * 2.5;
        const zy = y - 4 - t * 26;
        ctx.globalAlpha = alpha * fade;
        ctx.font = `700 ${(8 + t * 6).toFixed(1)}px system-ui, sans-serif`;
        ctx.strokeText("z", zx, zy);
        ctx.fillText("z", zx, zy);
    }
    ctx.restore();
}

// Collab: the other mappers' cursors. A cursor in view is a mouse pointer
// with the badge below-right of it; one above or below the view becomes an
// arrow at that edge with the badge under / over it (not for a mouse that
// left the playfield or an AFK mapper: the arrow would stay there).
function drawRemoteCursors(
    ctx: CanvasRenderingContext2D,
    cursors: readonly FieldRemoteCursor[],
    mode: "name" | "picture",
    x0: number,
    laneWidth: number,
    width: number,
    height: number,
    toY: (t: number) => number,
): void {
    ctx.save();
    ctx.font = BADGE_FONT;
    ctx.textBaseline = "middle";
    for (const shown of cursors) {
        const y = toY(shown.time);
        if (!Number.isFinite(y)) continue;
        const away = shown.afk === true || shown.parked === true;
        const cursor: FieldRemoteCursor = shown.afk
            ? { ...shown, color: AFK_COLOR, label: `${shown.label} · AFK` }
            : shown.parked
              ? { ...shown, color: darkenHex(shown.color, PARKED_DARKEN) }
              : shown;
        const x = Math.max(1, Math.min(width - 1, x0 + cursor.x * laneWidth));
        const size = cursorBadgeSize(ctx, cursor, mode);
        if (y >= 0 && y <= height) {
            const alpha = away ? PARKED_ALPHA : 1;
            ctx.globalAlpha = alpha;
            drawMousePointer(ctx, x, y, cursor.color);
            let left = x + 14;
            if (left + size.w > width - 2) left = x - 4 - size.w;
            const top = Math.min(y + 19, height - size.h - 2);
            drawCursorBadge(ctx, cursor, mode, left, top, size.w);
            if (cursor.afk && mode === "picture") {
                // The name pill says it already; a picture needs its own
                const tag = { ...cursor, label: "AFK" };
                const tagSize = cursorBadgeSize(ctx, tag, "name");
                let tagLeft = left + size.w + 4;
                if (tagLeft + tagSize.w > width - 2) {
                    tagLeft = left - 4 - tagSize.w;
                }
                const tagTop = top + (size.h - tagSize.h) / 2;
                drawCursorBadge(ctx, tag, "name", tagLeft, tagTop, tagSize.w);
            }
            ctx.globalAlpha = 1;
            if (cursor.afkPhase !== undefined) {
                drawAfkMarks(ctx, x, y, cursor.afkPhase, 0.9);
            }
            continue;
        }
        if (away) continue;
        const up = y < 0;
        ctx.globalAlpha = 0.9;
        drawEdgeArrow(ctx, x, up ? 3 : height - 3, up, cursor.color);
        const left = Math.max(2, Math.min(width - size.w - 2, x - size.w / 2));
        const top = up ? 14 : height - 14 - size.h;
        drawCursorBadge(ctx, cursor, mode, left, top, size.w);
        ctx.globalAlpha = 1;
    }
    ctx.restore();
}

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

function hasTimingNear(
    points: readonly { time: number }[],
    time: number,
    eps = 0.5,
): boolean {
    const idx = lowerBoundTime(points, time - eps);
    return idx < points.length && Math.abs(points[idx].time - time) < eps;
}

interface NotePartition {
    nonHolds: Note[];
    holds: Note[];
    // holdMaxRelease[i] = latest release among holds[0..i] (holds sorted by
    // time): lets a range lookup stop at the first older hold that cannot
    // reach it, so one very long LN no longer widens every frame's search
    holdMaxRelease: Float64Array;
}

const notePartitionCache = new WeakMap<readonly Note[], NotePartition>();

function getNotePartition(notes: readonly Note[]): NotePartition {
    const cached = notePartitionCache.get(notes);
    if (cached !== undefined) return cached;

    const nonHolds: Note[] = [];
    const holds: Note[] = [];

    for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        if (isHoldNote(n)) {
            holds.push(n);
        } else {
            nonHolds.push(n);
        }
    }

    const holdMaxRelease = new Float64Array(holds.length);
    let running = -Infinity;
    for (let i = 0; i < holds.length; i++) {
        const h = holds[i];
        const release = isHoldNote(h) ? h.release : h.time;
        if (release > running) running = release;
        holdMaxRelease[i] = running;
    }

    const part: NotePartition = { nonHolds, holds, holdMaxRelease };
    notePartitionCache.set(notes, part);
    return part;
}

// First index whose time is greater than `target`
function upperBoundTime<T extends { time: number }>(
    items: readonly T[],
    target: number,
): number {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (items[mid].time <= target) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

// Indices (ascending, each once) of the holds whose body overlaps any of the
// ranges (1 ms of slack on both sides). Walks back from the last hold that
// starts inside a range and stops once no older hold can still reach it.
function holdIndicesInRanges(
    part: NotePartition,
    ranges: readonly SvTimeRange[],
): number[] {
    const { holds, holdMaxRelease } = part;
    if (holds.length === 0) return [];
    const picked = new Set<number>();
    for (const r of ranges) {
        const start = r.start - 1;
        const end = r.end + 1;
        for (
            let i = upperBoundTime(holds, end) - 1;
            i >= 0 && holdMaxRelease[i] >= start;
            i--
        ) {
            const h = holds[i];
            if ((isHoldNote(h) ? h.release : h.time) >= start) picked.add(i);
        }
    }
    return [...picked].sort((a, b) => a - b);
}

export interface FieldVisibleRangeParams {
    currentTime: number;
    pxPerMs: number;
    hitY: number;
    height: number;
    noteHeight: number;
    laneWidth: number;
    upscroll: boolean;
    svTrack?: SvScrollTrack;
    smScroll?: SmScrollTrack;
}

// What is in view on the axis of a StepMania scroll, cull margin included
function fieldVisibleAxisRanges(
    p: FieldVisibleRangeParams,
    frame: SmScrollFrame,
): SmAxisRange[] {
    const cullMargin = Math.max(p.noteHeight * 3, p.laneWidth * 3);
    return smVisibleAxisRanges(
        frame,
        (p.upscroll ? -p.hitY : p.hitY - p.height) - cullMargin,
        (p.upscroll ? p.height - p.hitY : p.hitY) + cullMargin,
        p.pxPerMs,
    );
}

// Those ranges as times. Beats apart can share a time (a warp): ranges that
// touch become one, so no note is visited twice.
function axisRangesToTimes(
    track: SmScrollTrack,
    ranges: readonly SmAxisRange[],
): SvTimeRange[] {
    const out: SvTimeRange[] = [];
    for (const r of ranges) {
        const start = track.axis.toTime(r.start);
        const end = track.axis.toTime(r.end);
        const last = out[out.length - 1];
        if (last && start <= last.end + 3) last.end = Math.max(last.end, end);
        else out.push({ start, end });
    }
    return out;
}

// Time ranges the playfield draws notes for, including the off-screen cull
// margin (several ranges when negative SVs fold the scroll)
export function fieldVisibleTimeRanges(
    p: FieldVisibleRangeParams,
): SvTimeRange[] {
    if (p.smScroll) {
        const frame = createSmScrollFrame(p.smScroll, p.currentTime);
        return axisRangesToTimes(
            p.smScroll,
            fieldVisibleAxisRanges(p, frame),
        );
    }
    const cullMargin = Math.max(p.noteHeight * 3, p.laneWidth * 3);
    const padDelta = cullMargin / Math.max(0.05, p.pxPerMs);
    if (p.svTrack) {
        const d0 = (p.upscroll ? -p.hitY : p.hitY) / p.pxPerMs;
        const dH =
            (p.upscroll ? p.height - p.hitY : p.hitY - p.height) / p.pxPerMs;
        return svVisibleTimeRanges(
            p.svTrack,
            p.currentTime,
            Math.min(d0, dH) - padDelta,
            Math.max(d0, dH) + padDelta,
        );
    }
    const t0 = yToTime(0, p.currentTime, p.pxPerMs, p.hitY, p.upscroll);
    const tH = yToTime(p.height, p.currentTime, p.pxPerMs, p.hitY, p.upscroll);
    return [
        {
            start: Math.min(t0, tH) - padDelta,
            end: Math.max(t0, tH) + padDelta,
        },
    ];
}

// Calls `visit` for every note drawField would consider for these ranges
// (holds whose body reaches into a range included); same lookups as drawing
export function forEachNoteInRanges(
    notes: readonly Note[],
    ranges: readonly SvTimeRange[],
    visit: (note: Note) => void,
): void {
    const part = getNotePartition(notes);
    const { nonHolds, holds } = part;
    for (const i of holdIndicesInRanges(part, ranges)) {
        visit(holds[i]);
    }
    for (const nr of ranges) {
        for (
            let i = lowerBoundTime(nonHolds, nr.start - 1);
            i < nonHolds.length;
            i++
        ) {
            if (nonHolds[i].time > nr.end + 1) break;
            visit(nonHolds[i]);
        }
    }
}

const TIMING_LABEL_HEIGHT = fieldLabelLineHeight(TIMING_LABEL_SIZE_PX);

interface TimedLabelRow {
    time: number;
    // Their `y` is not used: the row carries the live position
    labels: FieldLabel[];
}

// Rows of the zooms used last, per chart data (zooming back and forth, or a
// rate change with rate-independent scroll, reuses them)
const MAX_TIMING_LABEL_ZOOMS = 4;

interface TimingLabelCacheEntry {
    svPoints: Chart["svPoints"];
    smTiming: Chart["smTiming"];
    // The track the points were placed with when it folds (null otherwise:
    // the order is then plain time order, whatever the track)
    foldTrack: SvScrollTrack | null;
    // Set when the points were placed on its axis
    smScroll: SmScrollTrack | undefined;
    // Zoom-independent part: placement order and the label of each point
    prepared: PreparedTimingLabels;
    toLabel: (kind: number, index: number) => FieldLabel;
    labels: Map<number, FieldLabel>;
    // Rows per zoom and track, most recently used last
    zooms: {
        pxPerMs: number;
        svTrack: SvScrollTrack | undefined;
        rows: TimedLabelRow[];
    }[];
}

// Chart data is immutable: the points are placed and labelled again only
// after a timing edit (or a folding Preview SV toggle); a zoom change only
// groups them again (last data per timing points array)
const timingLabelCache = new WeakMap<
    Chart["timingPoints"],
    TimingLabelCacheEntry
>();

// BPM, SV and gimmick labels of the whole chart, thinned for this zoom. With
// `smScroll`, `svTrack` is its scroll and the row times are on its axis.
function timingLabelRows(
    chart: Chart,
    pxPerMs: number,
    svTrack: SvScrollTrack | undefined,
    smScroll?: SmScrollTrack,
): readonly TimedLabelRow[] {
    const foldTrack =
        svTrack !== undefined && !svTrack.monotonic ? svTrack : null;
    let data = timingLabelCache.get(chart.timingPoints);
    if (
        !data ||
        data.svPoints !== chart.svPoints ||
        data.smTiming !== chart.smTiming ||
        data.foldTrack !== foldTrack ||
        data.smScroll !== smScroll
    ) {
        data = buildTimingLabelData(chart, svTrack, foldTrack, smScroll);
        timingLabelCache.set(chart.timingPoints, data);
    }
    const zooms = data.zooms;
    const at = zooms.findIndex(
        (z) => z.pxPerMs === pxPerMs && z.svTrack === svTrack,
    );
    if (at !== -1) {
        const hit = zooms[at];
        if (at !== zooms.length - 1) {
            zooms.splice(at, 1);
            zooms.push(hit);
        }
        return hit.rows;
    }
    const entry = data;
    const rows = groupTimingLabelRows(data.prepared, pxPerMs, svTrack).map(
        (row) => ({
            time: row.time,
            labels: row.items.map((it) => timingLabel(entry, it.kind, it.index)),
        }),
    );
    zooms.push({ pxPerMs, svTrack, rows });
    if (zooms.length > MAX_TIMING_LABEL_ZOOMS) zooms.shift();
    return rows;
}

// One label object per point, made when a row first shows it and shared by
// the rows of every zoom (drawing only reads them)
function timingLabel(
    entry: TimingLabelCacheEntry,
    kind: number,
    index: number,
): FieldLabel {
    const key = index * 4 + kind;
    let label = entry.labels.get(key);
    if (label === undefined) {
        label = entry.toLabel(kind, index);
        entry.labels.set(key, label);
    }
    return label;
}

function buildTimingLabelData(
    chart: Chart,
    svTrack: SvScrollTrack | undefined,
    foldTrack: SvScrollTrack | null,
    smScroll: SmScrollTrack | undefined,
): TimingLabelCacheEntry {
    const tps = chart.timingPoints;
    const svs = chart.svPoints;
    const markers = chart.smTiming
        ? getCachedSmGimmickMarkers(chart.smTiming)
        : [];
    const toLabel = (kind: number, index: number): FieldLabel => {
        const base = { y: 0, sizePx: TIMING_LABEL_SIZE_PX };
        if (kind === 0) {
            return {
                ...base,
                text: `${formatBpm(smScroll ? smScroll.bpms[index].value : tps[index].bpm)} BPM`,
                color: "#ff8585",
            };
        }
        if (kind === 1) {
            const { multiplier } = svs[index];
            return {
                ...base,
                text: `${formatSv(multiplier)}x`,
                color:
                    multiplier < 0
                        ? "#ffc078"
                        : multiplier === 0
                          ? "#c4c4d8"
                          : "#7be88c",
            };
        }
        const mk = markers[index];
        return {
            ...base,
            text: mk.label,
            color: GIMMICK_STYLES[mk.kind].text,
        };
    };
    const kinds = smScroll
        ? [
              smScroll.bpms.map((b) => ({ time: smScroll.axis.ofBeat(b.beat) })),
              svs.map((sv) => ({ time: smScroll.axis.ofTime(sv.time) })),
              markers.map((mk) => ({ time: smMarkerSpan(smScroll, mk).start })),
          ]
        : [tps, svs, markers.map((mk) => ({ time: mk.timeMs }))];
    return {
        svPoints: svs,
        smTiming: chart.smTiming,
        foldTrack,
        smScroll,
        prepared: prepareTimingLabelEvents(kinds, svTrack),
        toLabel,
        labels: new Map(),
        zooms: [],
    };
}

// Precomputed 16x16 quantized DJ-style RGB palette (zero string allocations per frame)
const RGB_LUT_BINS = 15;
const RGB_LUT_STRIDE = RGB_LUT_BINS + 1;
const RGB_LUT_FALLBACK = RGB_LUT_STRIDE * RGB_LUT_STRIDE;
const RGB_COLOR_LUT: string[] = (() => {
    const table = new Array<string>(RGB_LUT_FALLBACK + 1);
    for (let ai = 0; ai <= RGB_LUT_BINS; ai++) {
        for (let bi = 0; bi <= RGB_LUT_BINS; bi++) {
            const a = ai / RGB_LUT_BINS;
            const b = bi / RGB_LUT_BINS;
            const c = Math.max(0, 1 - a - b);
            const r = Math.min(
                255,
                Math.max(0, Math.round(a * 245 + b * 95 + c * 75)),
            );
            const g = Math.min(
                255,
                Math.max(0, Math.round(a * 92 + b * 220 + c * 195)),
            );
            const bl = Math.min(
                255,
                Math.max(0, Math.round(a * 82 + b * 125 + c * 250)),
            );
            table[ai * RGB_LUT_STRIDE + bi] = `rgb(${r}, ${g}, ${bl})`;
        }
    }
    table[RGB_LUT_FALLBACK] = "rgb(90, 123, 216)";
    return table;
})();

function rgbBandColorIndex(low: number, mid: number, high: number): number {
    const wLow = low;
    const wMid = mid * 1.35;
    const wHigh = high * 1.9;
    const total = wLow + wMid + wHigh;
    if (total <= 1e-4) return RGB_LUT_FALLBACK;
    const ai = Math.min(
        RGB_LUT_BINS,
        Math.round((wLow / total) * RGB_LUT_BINS),
    );
    const bi = Math.min(
        RGB_LUT_BINS - ai,
        Math.round((wMid / total) * RGB_LUT_BINS),
    );
    return ai * RGB_LUT_STRIDE + bi;
}

// Reusable scratch buffers for waveform rows (avoids GC churn on every frame)
let wfScratchCap = 1024;
let wfScratchY = new Int32Array(wfScratchCap);
let wfScratchPeak = new Float32Array(wfScratchCap);
let wfScratchRms = new Float32Array(wfScratchCap);
let wfScratchColor = new Uint16Array(wfScratchCap);

function ensureWfScratch(needed: number): void {
    if (needed <= wfScratchCap) return;
    wfScratchCap = Math.max(needed, wfScratchCap * 2);
    wfScratchY = new Int32Array(wfScratchCap);
    wfScratchPeak = new Float32Array(wfScratchCap);
    wfScratchRms = new Float32Array(wfScratchCap);
    wfScratchColor = new Uint16Array(wfScratchCap);
}

export function drawField(
    ctx: CanvasRenderingContext2D,
    chart: Chart,
    view: FieldView,
    width: number,
    height: number,
): void {
    const selectionColor = view.selectionColor ?? SELECTION_COLOR;
    if (view.transparentBackdrop) {
        ctx.clearRect(0, 0, width, height);
    } else {
        // Solid black base (also shown when the map has no background image)
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, width, height);

        // Optional beatmap background image + dim overlay
        if (view.background) {
            const rect = coverRect(
                view.background.naturalWidth,
                view.background.naturalHeight,
                width,
                height,
            );
            if (rect.width > 0 && rect.height > 0) {
                ctx.drawImage(
                    view.background,
                    rect.x,
                    rect.y,
                    rect.width,
                    rect.height,
                );
            }
            const dim = view.backgroundDim ?? 0.7;
            if (dim > 0) {
                ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, Math.max(0, dim))})`;
                ctx.fillRect(0, 0, width, height);
            }
        }
    }

    const fieldWidth = chart.keyCount * view.laneWidth;
    const x0 = fieldLeft(
        width,
        chart.keyCount,
        view.laneWidth,
        view.fieldAnchor,
    );

    const upscroll = view.upscroll ?? false;

    const svAnchor = view.svTrack
        ? createSvAnchor(view.svTrack, view.currentTime)
        : null;

    const smFrame = view.smScroll
        ? createSmScrollFrame(view.smScroll, view.currentTime)
        : null;
    const beatToY = (
        beat: number,
        frame: SmScrollFrame,
        cursor?: SvSegmentCursor,
    ) => smBeatToY(frame, beat, view.pxPerMs, view.hitY, upscroll, cursor);
    const axisToY = (
        pos: number,
        frame: SmScrollFrame,
        cursor?: SvSegmentCursor,
    ) => smAxisToY(frame, pos, view.pxPerMs, view.hitY, upscroll, cursor);

    const toY = (t: number) =>
        smFrame
            ? smTimeToY(smFrame, t, view.pxPerMs, view.hitY, upscroll)
            : svAnchor
              ? svTimeToYAnchored(
                    svAnchor,
                    t,
                    view.pxPerMs,
                    view.hitY,
                    upscroll,
                )
              : timeToY(t, view.currentTime, view.pxPerMs, view.hitY, upscroll);
    const toYWithCursor = (t: number, cursor: SvSegmentCursor) =>
        smFrame
            ? smTimeToY(smFrame, t, view.pxPerMs, view.hitY, upscroll, cursor)
            : svAnchor
              ? svTimeToYAnchored(
                    svAnchor,
                    t,
                    view.pxPerMs,
                    view.hitY,
                    upscroll,
                    cursor,
                )
              : timeToY(t, view.currentTime, view.pxPerMs, view.hitY, upscroll);
    const toTime = (y: number) =>
        smFrame
            ? smYToAudioTime(smFrame, y, view.pxPerMs, view.hitY, upscroll)
            : view.svTrack
              ? svYToTime(
                    view.svTrack,
                    y,
                    view.currentTime,
                    view.pxPerMs,
                    view.hitY,
                    upscroll,
                )
              : yToTime(y, view.currentTime, view.pxPerMs, view.hitY, upscroll);

    // The audio is only drawn while the scroll goes forward
    const audioScrolls = smFrame
        ? smFrame.track.scroll.monotonic && smFrame.speed > 0
        : !view.svTrack || view.svTrack.monotonic;

    // Lane field backdrop and separators
    const fieldAlpha = Math.min(1, Math.max(0, view.fieldOpacity ?? 0.84));
    if (fieldAlpha > 0) {
        ctx.fillStyle = `rgba(20, 20, 26, ${fieldAlpha})`;
        ctx.fillRect(x0, 0, fieldWidth, height);
    }

    // Frequency spectrogram behind the lanes (left = low Hz, right = high Hz)
    if (
        view.spectrogram &&
        view.spectrogram.data.frameCount > 0 &&
        audioScrolls
    ) {
        drawFieldSpectrogram(
            ctx,
            view.spectrogram,
            x0,
            fieldWidth,
            height,
            view.currentTime,
            view.pxPerMs,
            view.hitY,
            upscroll,
            view.svTrack || smFrame ? toTime : undefined,
        );
    }

    // Symmetrical mono waveform behind the lanes (2-pass Peak + RMS with zero string allocs)
    if (
        view.waveform &&
        view.waveform.data.peaks.length > 0 &&
        audioScrolls
    ) {
        const wf = view.waveform;
        const cx = x0 + fieldWidth / 2;
        const halfW = fieldWidth * 0.48;
        const stepPx = 2;
        const useRgb =
            wf.colorMode === "rgb" &&
            wf.filterMode === "off" &&
            wf.data.low !== undefined &&
            wf.data.mid !== undefined &&
            wf.data.high !== undefined;
        const solidColor = filterSolidColor(wf.filterMode);
        const maxRows = Math.ceil(height / stepPx) + 1;
        ensureWfScratch(maxRows);

        let rowCount = 0;
        const hasSv = Boolean(view.svTrack || smFrame);
        const invPxPerMs = 1 / view.pxPerMs;
        const baseT = view.currentTime + wf.audioOffsetMs;

        for (let y = 0; y < height; y += stepPx) {
            const tA = hasSv
                ? toTime(y + stepPx) + wf.audioOffsetMs
                : baseT +
                  (upscroll
                      ? y + stepPx - view.hitY
                      : view.hitY - (y + stepPx)) *
                      invPxPerMs;
            const tB = hasSv
                ? toTime(y) + wf.audioOffsetMs
                : baseT +
                  (upscroll ? y - view.hitY : view.hitY - y) * invPxPerMs;

            if (
                !Number.isFinite(tA) ||
                !Number.isFinite(tB) ||
                Math.abs(tB - tA) > 10000
            ) {
                continue;
            }

            const slice = sampleWaveformSlice(wf.data, tA, tB);
            const peakW =
                applyGainAndThreshold(slice.peak, wf.gain, wf.threshold) *
                halfW;
            if (peakW < 0.5) continue;

            const rmsW =
                applyGainAndThreshold(slice.rms, wf.gain, wf.threshold) * halfW;

            wfScratchY[rowCount] = y;
            wfScratchPeak[rowCount] = peakW;
            wfScratchRms[rowCount] = rmsW;
            wfScratchColor[rowCount] = useRgb
                ? rgbBandColorIndex(slice.low, slice.mid, slice.high)
                : 0;
            rowCount++;
        }

        if (rowCount > 0) {
            if (!useRgb) {
                ctx.fillStyle = solidColor;
            }

            // Pass 1: outer peak layer (single globalAlpha switch)
            ctx.globalAlpha = wf.opacity * 0.45;
            let lastColorIdx = -1;
            for (let i = 0; i < rowCount; i++) {
                if (useRgb) {
                    const ci = wfScratchColor[i];
                    if (ci !== lastColorIdx) {
                        ctx.fillStyle = RGB_COLOR_LUT[ci];
                        lastColorIdx = ci;
                    }
                }
                const pw = wfScratchPeak[i];
                ctx.fillRect(cx - pw, wfScratchY[i], pw * 2, stepPx);
            }

            // Pass 2: inner RMS layer (single globalAlpha switch)
            ctx.globalAlpha = wf.opacity;
            lastColorIdx = -1;
            for (let i = 0; i < rowCount; i++) {
                const rw = wfScratchRms[i];
                if (rw < 0.5) continue;
                if (useRgb) {
                    const ci = wfScratchColor[i];
                    if (ci !== lastColorIdx) {
                        ctx.fillStyle = RGB_COLOR_LUT[ci];
                        lastColorIdx = ci;
                    }
                }
                ctx.fillRect(cx - rw, wfScratchY[i], rw * 2, stepPx);
            }
            ctx.globalAlpha = 1;
        }
    }

    ctx.strokeStyle = "#33333f";
    ctx.lineWidth = 1;
    for (let i = 0; i <= chart.keyCount; i++) {
        const x = x0 + i * view.laneWidth;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
    }

    const cullMargin = Math.max(view.noteHeight * 3, view.laneWidth * 3);
    const rangeParams: FieldVisibleRangeParams = {
        currentTime: view.currentTime,
        pxPerMs: view.pxPerMs,
        hitY: view.hitY,
        height,
        noteHeight: view.noteHeight,
        laneWidth: view.laneWidth,
        upscroll,
        svTrack: view.svTrack,
    };
    // Only used on a StepMania scroll
    const axisRanges = smFrame
        ? fieldVisibleAxisRanges(rangeParams, smFrame)
        : [];
    const visibleRanges: SvTimeRange[] = smFrame
        ? axisRangesToTimes(smFrame.track, axisRanges)
        : fieldVisibleTimeRanges(rangeParams);

    // .osu / .qua notes sit on whole ms: their snap, BPM and SV lines are drawn
    // there too, so a line goes through the notes placed on it
    const lineTimeMs = usesWholeMsNotes(chart)
        ? osuTimeMs
        : (t: number) => t;

    const timeVisible = (t: number) =>
        visibleRanges.some((r) => t >= r.start - 1 && t <= r.end + 1);
    const spanVisible = (start: number, end: number) =>
        visibleRanges.some((r) => end >= r.start && start <= r.end);
    const axisVisible = (start: number, end: number) =>
        axisRanges.some((r) => end >= r.start && start <= r.end);

    // Every label beside the field is collected here and placed in one pass
    // at the end, so labels of different kinds never overlap: breaks and
    // sections first, then the timing rows around them
    const fieldLabels: FieldLabel[] = [];
    const timingRows: FieldLabelRow[] = [];

    // Break period bands (tinted blue when clean, red when overlapping notes)
    if (chart.breaks.length > 0) {
        const rightEdge = x0 + fieldWidth;

        for (let bi = 0; bi < chart.breaks.length; bi++) {
            const br = chart.breaks[bi];
            if (!spanVisible(br.start, br.end)) continue;

            const yStart = toY(br.start);
            const yEnd = toY(br.end);
            const topY = Math.max(0, Math.min(yStart, yEnd));
            const botY = Math.min(height, Math.max(yStart, yEnd));
            if (botY <= topY) continue;

            const conflict = view.breakConflicts
                ? view.breakConflicts.has(bi)
                : breakHasConflict(chart.notes, br);

            ctx.fillStyle = conflict
                ? "rgba(224, 82, 82, 0.14)"
                : "rgba(110, 196, 255, 0.09)";
            ctx.fillRect(x0, topY, fieldWidth, botY - topY);

            ctx.save();
            ctx.strokeStyle = conflict ? "#e05252" : "#6ec4ff";
            ctx.lineWidth = 1.5;
            ctx.setLineDash([5, 4]);
            for (const edgeY of [yStart, yEnd]) {
                if (edgeY < 0 || edgeY > height) continue;
                ctx.beginPath();
                ctx.moveTo(x0, edgeY);
                ctx.lineTo(rightEdge, edgeY);
                ctx.stroke();
            }
            ctx.restore();

            const durSec = ((br.end - br.start) / 1000).toFixed(1);
            const label = conflict
                ? `BREAK ! (${durSec}s)`
                : `BREAK (${durSec}s)`;
            const labelY = Math.min(
                botY - 3,
                Math.max(topY + 12, upscroll ? yStart + 13 : yStart - 3),
            );
            fieldLabels.push({
                text: label,
                y: labelY,
                color: conflict ? "#ff8585" : "#8ad4ff",
                sizePx: 10,
            });
        }
    }

    // Named & lockable section bands
    if (view.sections && view.sections.length > 0) {
        const sectionFontPx = view.sectionLabelFontSize ?? 10;
        const rightEdge = x0 + fieldWidth;

        for (const sec of view.sections) {
            if (!spanVisible(sec.start, sec.end)) continue;

            const yStart = toY(sec.start);
            const yEnd = toY(sec.end);
            const topY = Math.max(0, Math.min(yStart, yEnd));
            const botY = Math.min(height, Math.max(yStart, yEnd));
            const bandH = botY - topY;
            if (bandH <= 0) continue;

            // Tinted fill + subtle diagonal hatch when locked
            ctx.save();
            ctx.fillStyle = sec.color;
            ctx.globalAlpha = sec.locked ? 0.1 : 0.04;
            ctx.fillRect(x0, topY, fieldWidth, bandH);

            if (sec.locked) {
                ctx.beginPath();
                ctx.rect(x0, topY, fieldWidth, bandH);
                ctx.clip();
                ctx.strokeStyle = sec.color;
                ctx.globalAlpha = 0.14;
                ctx.lineWidth = 1;
                const step = 14;
                for (let d = -bandH; d < fieldWidth + bandH; d += step) {
                    ctx.beginPath();
                    ctx.moveTo(x0 + d, topY);
                    ctx.lineTo(x0 + d + bandH, botY);
                    ctx.stroke();
                }
            }

            // Left accent stripe along the playfield edge
            ctx.globalAlpha = sec.locked ? 0.9 : 0.5;
            ctx.fillStyle = sec.color;
            ctx.fillRect(x0, topY, sec.locked ? 3 : 2, bandH);

            // Start & end boundary lines
            ctx.strokeStyle = sec.color;
            ctx.globalAlpha = sec.locked ? 0.85 : 0.45;
            ctx.lineWidth = sec.locked ? 1.5 : 1;
            if (!sec.locked) ctx.setLineDash([4, 4]);
            for (const edgeY of [yStart, yEnd]) {
                if (edgeY < 0 || edgeY > height) continue;
                ctx.beginPath();
                ctx.moveTo(x0, edgeY);
                ctx.lineTo(rightEdge, edgeY);
                ctx.stroke();
            }

            ctx.restore();

            // Section label
            const assigned =
                sec.assignees && sec.assignees.length > 0
                    ? ` · @${sec.assignees.map((a) => a.name).join(", @")}`
                    : "";
            const label =
                (sec.locked ? `[LOCKED] ${sec.name}` : sec.name) + assigned;
            const labelY = Math.min(
                botY - 3,
                Math.max(
                    topY + sectionFontPx + 2,
                    upscroll ? yStart + sectionFontPx + 3 : yStart - 3,
                ),
            );
            fieldLabels.push({
                text: label,
                y: labelY,
                color: sec.color,
                sizePx: sectionFontPx,
                alpha: sec.locked ? 0.95 : 0.7,
            });
        }
    }

    // Beat grid (binary-searched timing sections + cursor O(1) + row dedup + color-batched strokes)
    const snapColors = view.snapColors ?? DEFAULT_SNAP_COLORS;
    const measureYs: number[] = [];
    const beatYs: number[] = [];
    const subBatches = new Map<string, number[]>();
    const coarseBatches = new Map<string, number[]>();
    const coarseAlpha = Math.min(1, Math.max(0, view.coarseSnapOpacity ?? 1));
    const isCoarse = (lineDivisor: number) =>
        coarseAlpha < 1 && lineDivisor < view.snapDivisor - 1e-3;
    const drawnGridRows = new Set<number>();
    const tps = chartGridPoints(chart);
    const gridCursor: SvSegmentCursor = { segIdx: -1 };
    const MAX_GRID_LINES_FRAME = 1500;
    let totalGridEmitted = 0;
    const addGridLine = (
        y: number,
        kind: GridKind,
        lineDivisor: number,
        onHalfGrid: boolean,
    ) => {
        if (!Number.isFinite(y) || y < -2 || y > height + 2) return;
        const rowKey = Math.round(y);
        if (drawnGridRows.has(rowKey)) return;
        drawnGridRows.add(rowKey);
        totalGridEmitted++;

        if (kind === "measure") {
            measureYs.push(y);
        } else if (kind === "beat") {
            beatYs.push(y);
        } else {
            const color = resolveSnapLineColor(
                snapColors,
                "sub",
                lineDivisor,
                onHalfGrid,
            );
            const batches = isCoarse(lineDivisor) ? coarseBatches : subBatches;
            let batch = batches.get(color);
            if (!batch) {
                batch = [];
                batches.set(color, batch);
            }
            batch.push(y);
        }
    };
    // Lines are this far apart where #SCROLLS is 1x
    const smLinesFit = smFrame
        ? (Math.abs(smFrame.speed) * smFrame.track.msPerBeat * view.pxPerMs) /
              view.snapDivisor >=
          1.5
        : false;

    for (
        let rIdx = 0;
        rIdx < visibleRanges.length && totalGridEmitted < MAX_GRID_LINES_FRAME;
        rIdx++
    ) {
        const range = visibleRanges[rIdx];
        if (tps.length === 0) break;
        const firstIdx = Math.max(0, lowerBoundTime(tps, range.start) - 1);

        for (
            let idx = firstIdx;
            idx < tps.length && totalGridEmitted < MAX_GRID_LINES_FRAME;
            idx++
        ) {
            const tp = tps[idx];
            if (idx > 0 && tp.time > range.end) break;
            const absBpm = Math.abs(tp.bpm);
            if (!(absBpm > 0) || !Number.isFinite(absBpm)) continue;

            const spanStart =
                idx === 0 ? range.start : Math.max(range.start, tp.time);
            const spanEnd =
                idx + 1 < tps.length
                    ? Math.min(range.end, tps[idx + 1].time)
                    : range.end;
            if (spanEnd <= spanStart) continue;

            const step = 60000 / absBpm / view.snapDivisor;
            if (
                !Number.isFinite(step) ||
                step < 0.5 ||
                (spanEnd - spanStart) / step > MAX_GRID_LINES_FRAME
            ) {
                continue;
            }

            if (smFrame?.track.byBeats) {
                if (!smLinesFit) continue;
            } else {
                const ySampleA = toYWithCursor(spanStart, gridCursor);
                const ySampleB = toYWithCursor(spanStart + step, gridCursor);
                if (
                    !Number.isFinite(ySampleA) ||
                    !Number.isFinite(ySampleB) ||
                    Math.abs(ySampleB - ySampleA) < 1.5
                ) {
                    continue;
                }
            }

            // The first row of a warp is drawn below, with its other rows
            const section =
                tp.beat === undefined
                    ? [{ ...tp, bpm: absBpm }]
                    : tps
                          .slice(idx, idx + 2)
                          .map((p) =>
                              smFrame ? { ...p, warpBeat: undefined } : p,
                          );
            for (const line of detailedGridLines(
                section,
                spanStart,
                spanEnd,
                view.snapDivisor,
            )) {
                addGridLine(
                    toYWithCursor(lineTimeMs(line.time), gridCursor),
                    line.kind,
                    line.snapDivisor,
                    line.onHalfGrid,
                );
                if (totalGridEmitted >= MAX_GRID_LINES_FRAME) break;
            }
        }
    }

    // Beats inside a warp: no time passes there, so the lines above, which come
    // from the timing points, skip them
    if (smFrame && smLinesFit && chart.smTiming) {
        // Under #SCROLLS 0 every line falls on the same row and none is drawn
        const MAX_WARP_STEPS_FRAME = 10_000;
        let warpSteps = 0;
        const divisor = view.snapDivisor;
        for (const mk of getCachedSmGimmickMarkers(chart.smTiming)) {
            if (mk.kind !== "warp") continue;
            const warpEnd = mk.beat + mk.value;
            const span = smMarkerSpan(smFrame.track, mk);
            for (const r of axisRanges) {
                if (span.end < r.start || span.start > r.end) continue;
                const { toBeat } = smFrame.track.axis;
                const first = Math.ceil(
                    Math.max(mk.beat, toBeat(r.start)) * divisor - 1e-3,
                );
                const last = Math.min(
                    warpEnd * divisor - 1e-3,
                    toBeat(r.end) * divisor,
                );
                for (
                    let n = first;
                    n <= last &&
                    totalGridEmitted < MAX_GRID_LINES_FRAME &&
                    warpSteps < MAX_WARP_STEPS_FRAME;
                    n++, warpSteps++
                ) {
                    const lineDivisor = resolveGridLineDivisor(n, divisor);
                    const kind: GridKind =
                        lineDivisor !== 1
                            ? "sub"
                            : Math.abs(
                                    smBeatPositionOf(
                                        chart.smTiming,
                                        n / divisor,
                                    ).beat - 1,
                                ) < 1e-3
                              ? "measure"
                              : "beat";
                    addGridLine(
                        beatToY(n / divisor, smFrame, gridCursor),
                        kind,
                        lineDivisor,
                        isHalfGridLine(n, divisor),
                    );
                }
            }
        }
    }

    const strokeRowBatch = (ys: number[], color: string, lineWidth: number) => {
        if (ys.length === 0) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        const rightEdge = x0 + fieldWidth;
        for (let i = 0; i < ys.length; i++) {
            const y = ys[i];
            ctx.moveTo(x0, y);
            ctx.lineTo(rightEdge, y);
        }
        ctx.stroke();
    };
    for (const [color, ys] of subBatches) {
        strokeRowBatch(ys, color, 2);
    }
    ctx.globalAlpha = coarseAlpha;
    for (const [color, ys] of coarseBatches) {
        strokeRowBatch(ys, color, 2);
    }
    if (!isCoarse(1)) ctx.globalAlpha = 1;
    strokeRowBatch(beatYs, resolveSnapLineColor(snapColors, "beat", 1), 2);
    ctx.globalAlpha = 1;
    strokeRowBatch(measureYs, snapColors.measure, 4);
    ctx.lineWidth = 1;

    if (view.showTimingLines ?? true) {
        // Red-line BPM section markers
        const drawRedLine = (y: number) => {
            if (!Number.isFinite(y) || y < -20 || y > height + 20) return;
            ctx.strokeStyle = "#e05252";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x0, y);
            ctx.lineTo(x0 + fieldWidth, y);
            ctx.stroke();
        };
        if (smFrame) {
            for (const b of smFrame.track.bpms) {
                const pos = smFrame.track.axis.ofBeat(b.beat);
                if (axisVisible(pos, pos)) drawRedLine(axisToY(pos, smFrame));
            }
        } else {
            for (const tp of chart.timingPoints) {
                if (timeVisible(tp.time)) drawRedLine(toY(lineTimeMs(tp.time)));
            }
        }
        ctx.lineWidth = 1;

        // Green-line SV markers (strided + O(1) cursor + batched into <= 6 strokes)
        if (chart.svPoints.length > 0 && visibleRanges.length > 0) {
            const svs = chart.svPoints;
            const svSpans: { start: number; end: number }[] = [];
            let totalSvInView = 0;

            for (let r = 0; r < visibleRanges.length; r++) {
                const range = visibleRanges[r];
                const startIdx = lowerBoundTime(svs, range.start - 1);
                const endIdx = lowerBoundTime(svs, range.end + 1);
                if (endIdx > startIdx) {
                    svSpans.push({ start: startIdx, end: endIdx });
                    totalSvInView += endIdx - startIdx;
                }
            }

            if (totalSvInView > 0) {
                const svStride =
                    totalSvInView > 1600 ? Math.ceil(totalSvInView / 1600) : 1;
                const drawnRows = new Set<number>();
                const rightEdge = x0 + fieldWidth;
                const svCursor: SvSegmentCursor = { segIdx: -1 };

                const posSolid: number[] = [];
                const posDash: number[] = [];
                const negSolid: number[] = [];
                const negDash: number[] = [];
                const zeroSolid: number[] = [];
                const zeroDash: number[] = [];
                const multiRed = chart.timingPoints.length > 1;
                const singleRedTime = chart.timingPoints[0]?.time ?? -Infinity;

                for (let s = 0; s < svSpans.length; s++) {
                    const { start, end } = svSpans[s];
                    for (let idx = start; idx < end; idx += svStride) {
                        const sv = svs[idx];
                        const y = toYWithCursor(lineTimeMs(sv.time), svCursor);
                        if (!Number.isFinite(y) || y < -20 || y > height + 20) {
                            continue;
                        }

                        const rowKey = Math.round(y);
                        if (drawnRows.has(rowKey)) continue;
                        drawnRows.add(rowKey);

                        const sharesRed = multiRed
                            ? hasTimingNear(chart.timingPoints, sv.time, 0.5)
                            : Math.abs(sv.time - singleRedTime) < 0.5;

                        if (sv.multiplier < 0) {
                            (sharesRed ? negDash : negSolid).push(y);
                        } else if (sv.multiplier === 0) {
                            (sharesRed ? zeroDash : zeroSolid).push(y);
                        } else {
                            (sharesRed ? posDash : posSolid).push(y);
                        }
                    }
                }

                const strokeSvBatch = (
                    ys: number[],
                    color: string,
                    dashed: boolean,
                ) => {
                    if (ys.length === 0) return;
                    ctx.strokeStyle = color;
                    ctx.lineWidth = 1.5;
                    ctx.setLineDash(dashed ? [6, 4] : []);
                    ctx.beginPath();
                    for (let i = 0; i < ys.length; i++) {
                        const y = ys[i];
                        ctx.moveTo(x0, y);
                        ctx.lineTo(rightEdge, y);
                    }
                    ctx.stroke();
                };

                strokeSvBatch(posSolid, "#4cd964", false);
                strokeSvBatch(posDash, "#4cd964", true);
                strokeSvBatch(negSolid, "#ff9f43", false);
                strokeSvBatch(negDash, "#ff9f43", true);
                strokeSvBatch(zeroSolid, "#9a9ab0", false);
                strokeSvBatch(zeroDash, "#9a9ab0", true);
                ctx.setLineDash([]);
            }
        }
        ctx.lineWidth = 2;

        // StepMania / Etterna gimmick lines & bands (#STOPS, #DELAYS, #WARPS, #SCROLLS, #SPEEDS, #FAKES)
        if (chart.smTiming) {
            const markers = getCachedSmGimmickMarkers(chart.smTiming);
            if (markers.length > 0) {
                const rightEdge = x0 + fieldWidth;

                for (const mk of markers) {
                    const span = smFrame
                        ? smMarkerSpan(smFrame.track, mk)
                        : { start: mk.timeMs, end: mk.endTimeMs ?? mk.timeMs };
                    if (
                        !(smFrame
                            ? axisVisible(span.start, span.end)
                            : spanVisible(span.start, span.end))
                    ) {
                        continue;
                    }

                    const style = GIMMICK_STYLES[mk.kind];
                    const spanY = (pos: number) =>
                        smFrame ? axisToY(pos, smFrame) : toY(pos);
                    const yStart = spanY(span.start);
                    if (!Number.isFinite(yStart)) continue;

                    if (span.end > span.start) {
                        const yEnd = spanY(span.end);
                        if (Number.isFinite(yEnd)) {
                            const topY = Math.max(0, Math.min(yStart, yEnd));
                            const botY = Math.min(
                                height,
                                Math.max(yStart, yEnd),
                            );
                            if (botY > topY) {
                                ctx.fillStyle = style.fill;
                                ctx.fillRect(x0, topY, fieldWidth, botY - topY);
                            }
                        }
                    }

                    if (yStart < -20 || yStart > height + 20) continue;

                    ctx.save();
                    ctx.strokeStyle = style.line;
                    ctx.lineWidth = 1.5;
                    if (style.dashed) ctx.setLineDash([5, 3]);
                    ctx.beginPath();
                    ctx.moveTo(x0, yStart);
                    ctx.lineTo(rightEdge, yStart);
                    ctx.stroke();
                    ctx.restore();
                }
            }
        }

        // BPM / SV / gimmick labels: rows fixed to the chart, only moved
        const labelCursor: SvSegmentCursor = { segIdx: -1 };
        // A #SPEEDS ratio under 1 brings the rows closer: they are thinned for
        // the next lower power of two, so a ramp does not regroup every frame
        const smSqueeze = smFrame
            ? Math.min(1, 2 ** Math.floor(Math.log2(Math.abs(smFrame.speed))))
            : 1;
        const rows = smFrame
            ? timingLabelRows(
                  chart,
                  view.pxPerMs * smSqueeze,
                  smFrame.track.scroll,
                  smFrame.track,
              )
            : timingLabelRows(chart, view.pxPerMs, view.svTrack);
        const rowRanges = smFrame ? axisRanges : visibleRanges;
        for (const range of rowRanges) {
            for (
                let i = lowerBoundTime(rows, range.start - 1);
                i < rows.length && rows[i].time <= range.end + 1;
                i++
            ) {
                const y = smFrame
                    ? axisToY(rows[i].time, smFrame, labelCursor)
                    : toYWithCursor(rows[i].time, labelCursor);
                if (!Number.isFinite(y) || y < -20 || y > height + 20) continue;
                timingRows.push({
                    y: y - 2,
                    height: TIMING_LABEL_HEIGHT,
                    labels: rows[i].labels,
                });
            }
        }
    }

    drawFieldLabels(ctx, fieldLabels, x0 + fieldWidth, width, timingRows);

    // Judgment line
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(x0, view.hitY);
    ctx.lineTo(x0 + fieldWidth, view.hitY);
    ctx.stroke();

    if (!view.hideNotes) {
        // Notes sit above their snap line: bottom edge rests on yHead.
        // Partitioned into nonHolds (exact visibleRanges) + holds (those whose
        // body overlaps a range) with O(1) cursor projection and pixel-row
        // dedup on folded negative-SV charts.
        const skinCtx = view.skin ?? DEFAULT_SKIN_RENDER_CONTEXT;
        const notePart = getNotePartition(chart.notes);
        const { nonHolds, holds } = notePart;
        const nonMonotonic = smFrame
            ? !smFrame.track.scroll.monotonic || smFrame.speed === 0
            : Boolean(view.svTrack && !view.svTrack.monotonic);
        const drawnRiceCells = nonMonotonic ? new Set<number>() : null;
        const noteCursor: SvSegmentCursor = { segIdx: -1 };
        const headY = (note: Note) =>
            smFrame
                ? axisToY(
                      smTrackNoteAxis(smFrame.track, note).head,
                      smFrame,
                      noteCursor,
                  )
                : toYWithCursor(note.time, noteCursor);
        const tailY = (note: Note, release: number) =>
            smFrame
                ? axisToY(smTrackNoteAxis(smFrame.track, note).tail, smFrame)
                : toY(release);

        const drawVisibleNote = (note: Note, yHead: number, yTail?: number) => {
            const minY = yTail !== undefined ? Math.min(yHead, yTail) : yHead;
            const maxY = yTail !== undefined ? Math.max(yHead, yTail) : yHead;
            if (maxY + cullMargin < 0 || minY - cullMargin > height) return;

            const dimmed = view.dimNoteIds?.has(note.id) ?? false;
            const selected = view.selectedIds?.has(note.id) ?? false;

            if (drawnRiceCells && yTail === undefined && !selected && !dimmed) {
                const cellKey = (Math.round(yHead) + 10000) * 32 + note.lane;
                if (drawnRiceCells.has(cellKey)) return;
                drawnRiceCells.add(cellKey);
            }

            drawSkinNote(ctx, {
                skinCtx,
                keyCount: chart.keyCount,
                lane: note.lane,
                x0,
                laneWidth: view.laneWidth,
                baseNoteHeight: view.noteHeight,
                yHead,
                yTail,
                noteType: note.type,
                upscroll,
                selected,
                selectionColor,
                alpha: dimmed ? 0.25 : 1,
                fake: isChartNoteUnjudgeable(chart, note),
                viewportHeight: height,
            });

            // Collab: another mapper has this note selected
            const remoteColor = view.remoteSelection?.get(note.id);
            if (remoteColor !== undefined) {
                const top = upscroll ? minY : minY - view.noteHeight;
                const bottom = upscroll ? maxY + view.noteHeight : maxY;
                ctx.save();
                ctx.strokeStyle = remoteColor;
                ctx.lineWidth = 2;
                ctx.globalAlpha = 0.9;
                ctx.strokeRect(
                    x0 + note.lane * view.laneWidth + 1.5,
                    top + 1,
                    view.laneWidth - 3,
                    Math.max(2, bottom - top - 2),
                );
                ctx.restore();
            }
        };

        // 1. Holds (LNs / Rolls)
        if (holds.length > 0) {
            for (const i of holdIndicesInRanges(notePart, visibleRanges)) {
                const note = holds[i];
                const yHead = headY(note);
                const yTail = isHoldNote(note)
                    ? tailY(note, note.release)
                    : undefined;
                if (
                    !Number.isFinite(yHead) ||
                    (yTail !== undefined && !Number.isFinite(yTail))
                ) {
                    continue;
                }
                drawVisibleNote(note, yHead, yTail);
            }
        }

        // 2. Non-hold notes (Rice / Mine / Lift)
        noteCursor.segIdx = -1;
        for (let r = 0; r < visibleRanges.length; r++) {
            const nr = visibleRanges[r];
            const startIdx = lowerBoundTime(nonHolds, nr.start - 1);
            for (let i = startIdx; i < nonHolds.length; i++) {
                const note = nonHolds[i];
                if (note.time > nr.end + 1) break;
                const yHead = headY(note);
                if (!Number.isFinite(yHead)) continue;
                drawVisibleNote(note, yHead);
            }
        }

        // Ghosts under the mouse (placement preview, move preview, or resize preview)
        if (view.ghosts && view.ghosts.length > 0) {
            for (const ghost of view.ghosts) {
                const { lane, time, release, noteType, invalid } = ghost;
                const spotY = (ms: number, beat: number | undefined) =>
                    smFrame && beat !== undefined
                        ? beatToY(beat, smFrame)
                        : toY(ms);
                const yHead = ghost.at?.y ?? spotY(time, ghost.beat);
                const yTail =
                    release !== undefined
                        ? spotY(release, ghost.releaseBeat)
                        : undefined;
                if (
                    !Number.isFinite(yHead) ||
                    (yTail !== undefined && !Number.isFinite(yTail))
                ) {
                    continue;
                }

                drawSkinGhost(ctx, {
                    skinCtx,
                    keyCount: chart.keyCount,
                    lane,
                    x0: ghost.at
                        ? ghost.at.x - (lane + 0.5) * view.laneWidth
                        : x0,
                    laneWidth: view.laneWidth,
                    baseNoteHeight: view.noteHeight,
                    yHead,
                    yTail,
                    noteType,
                    upscroll,
                    viewportHeight: height,
                    invalid,
                });
            }
        }

        // Marquee selection box
        if (view.selectionBox) {
            const { x1, y1, x2, y2 } = view.selectionBox;
            const bx = Math.min(x1, x2);
            const by = Math.min(y1, y2);
            const bw = Math.abs(x2 - x1);
            const bh = Math.abs(y2 - y1);
            ctx.fillStyle = `rgba(${ACCENT_RGB}, 0.2)`;
            ctx.fillRect(bx, by, bw, bh);
            ctx.strokeStyle = ACCENT_HI;
            ctx.lineWidth = 1;
            ctx.strokeRect(bx + 0.5, by + 0.5, bw, bh);
        }

        // Two-point Ctrl+A selection anchor and live preview
        if (view.selectionAnchor) {
            const spotY = (spot: SelectionAnchor) =>
                smFrame && spot.beat !== undefined
                    ? beatToY(spot.beat, smFrame)
                    : toY(spot.time);
            const anchorY = spotY(view.selectionAnchor);
            const anchorX =
                x0 + (view.selectionAnchor.lane + 0.5) * view.laneWidth;

            if (view.pointerSpot) {
                const minLane = Math.min(
                    view.selectionAnchor.lane,
                    view.pointerSpot.lane,
                );
                const maxLane = Math.max(
                    view.selectionAnchor.lane,
                    view.pointerSpot.lane,
                );
                const pointerY = spotY(view.pointerSpot);
                const bx = x0 + minLane * view.laneWidth;
                const bw = (maxLane - minLane + 1) * view.laneWidth;
                const by = Math.min(anchorY, pointerY);
                const bh = Math.abs(pointerY - anchorY);

                ctx.save();
                ctx.globalAlpha *= 0.14;
                ctx.fillStyle = selectionColor;
                ctx.fillRect(bx, by, bw, bh);
                ctx.restore();
                ctx.save();
                ctx.setLineDash([5, 4]);
                ctx.strokeStyle = selectionColor;
                ctx.lineWidth = 1.5;
                ctx.strokeRect(bx + 0.5, by + 0.5, Math.max(1, bw - 1), bh);
                ctx.restore();
            }

            if (anchorY >= -10 && anchorY <= height + 10) {
                ctx.fillStyle = selectionColor;
                ctx.beginPath();
                ctx.arc(anchorX, anchorY, 5, 0, Math.PI * 2);
                ctx.fill();
                ctx.strokeStyle = "#111116";
                ctx.lineWidth = 1.5;
                ctx.stroke();
                ctx.lineWidth = 1;
            }
        }
    }

    // Collab: pings, under the cursors
    if (view.pings && view.pings.length > 0) {
        drawPings(
            ctx,
            view.pings,
            view.remoteLabelMode ?? "name",
            x0,
            view.laneWidth,
            fieldWidth,
            width,
            height,
            toY,
        );
    }

    // Collab: the other mappers' cursors
    if (view.remoteCursors && view.remoteCursors.length > 0) {
        drawRemoteCursors(
            ctx,
            view.remoteCursors,
            view.remoteLabelMode ?? "name",
            x0,
            view.laneWidth,
            width,
            height,
            toY,
        );
    }

    // Keyboard placement hints below the judgment line
    if (view.keyLabels && view.keyLabels.length > 0) {
        const active = new Set(view.activeLanes ?? []);
        const fontSize = Math.max(
            9,
            Math.min(13, Math.floor(view.laneWidth * 0.45)),
        );
        ctx.font = `bold ${fontSize}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        for (let i = 0; i < chart.keyCount; i++) {
            const label = view.keyLabels[i];
            if (!label) continue;
            const lx = x0 + i * view.laneWidth;
            const isHeld = active.has(i);

            if (isHeld) {
                ctx.fillStyle = `rgba(${ACCENT_RGB}, 0.25)`;
                ctx.fillRect(
                    lx + 1,
                    upscroll ? view.hitY : view.hitY - view.noteHeight,
                    view.laneWidth - 2,
                    view.noteHeight,
                );
            }

            ctx.fillStyle = isHeld ? "#ffffff" : "#8a8aa0";
            const labelY = upscroll
                ? Math.max(14, view.hitY - 32)
                : view.hitY + 32;
            ctx.fillText(label, lx + view.laneWidth / 2, labelY);
        }
    }
}
