import { useEffect, useRef, useState } from "react";
import {
    chartFormat,
    isHoldNote,
    type Chart,
    type Note,
    type NoteType,
} from "../core/model";
import { osuTimeMs } from "../core/formats/osu";
import type { SnapColorConfig } from "../core/snapColors";
import {
    drawField,
    fieldVisibleTimeRanges,
    forEachNoteInRanges,
    type FieldGhost,
    type FieldPing,
    type FieldRemoteCursor,
    type SelectionAnchor,
    type SelectionBox,
    type WaveformRenderState,
    type SpectrogramRenderState,
} from "../render/field";
import type { Player } from "../platform/player";
import { CursorSmoother } from "../core/collab/cursorSmoothing";
import { pingProgress, type PingStore } from "../core/collab/pings";

// One pulse of a ping's ring or band
const PING_PULSE_MS = 1000;
import {
    cursorXFromPointer,
    type PresenceStore,
    type RemoteCursor,
} from "../core/collab/presence";
import type { CollabCursor } from "../core/collab/protocol";
import {
    DEFAULT_SKIN_RENDER_CONTEXT,
    skinLnTailCapHeight,
    skinNoteHeadHeight,
    type SkinRenderContext,
} from "../render/skinDraw";
import {
    filterUnlockedIds,
    isNoteLocked,
    isRangeLocked,
    isTimeLocked,
    type ChartSection,
} from "../core/sections";
import {
    computeFieldLayout,
    fieldLeft,
    timeToY,
    xToLane,
    yToTime,
} from "../core/view";
import { snapTime } from "../core/timing";
import { snapTimesInRange } from "../core/grid";
import {
    canMoveNotes,
    getLaneIndex,
    isRangeOccupied,
    isRangeOccupiedIndexed,
    notesInBox,
} from "../core/edit";
import {
    createSmScrollFrame,
    smBeatToY,
    smNotesInBox,
    smTimeToY,
    smTrackNoteBeats,
    smYToBeat,
    smYToTime,
    type SmScrollFrame,
    type SmScrollTrack,
} from "../core/smScroll";
import { svTimeToY, svYToTime, type SvScrollTrack } from "../core/svEdit";
import { selectionContextAction } from "../core/selectionMenu";

const EPS = 1;
const NO_GHOSTS: FieldGhost[] = [];

// Same truncation osuWholeMsNotes applies to the note once it is placed
function osuWholeMsGhosts(ghosts: FieldGhost[]): FieldGhost[] {
    if (ghosts.length === 0) return ghosts;
    return ghosts.map((g) => {
        const time = osuTimeMs(g.time);
        if (g.release === undefined) {
            return time === g.time ? g : { ...g, time };
        }
        const release = Math.max(time + 1, osuTimeMs(g.release));
        return time === g.time && release === g.release
            ? g
            : { ...g, time, release };
    });
}

function sameGhosts(
    a: readonly FieldGhost[],
    b: readonly FieldGhost[],
): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i];
        const y = b[i];
        if (
            x.lane !== y.lane ||
            x.time !== y.time ||
            x.release !== y.release ||
            x.noteType !== y.noteType ||
            Boolean(x.invalid) !== Boolean(y.invalid)
        ) {
            return false;
        }
    }
    return true;
}

export type ToolMode = "edit" | "rice" | "ln" | "roll" | "mine" | "lift";

export interface FieldPointer {
    lane: number;
    time: number;
    halfMs: number;
    // The same in StepMania beats, when the field scrolls by them
    beat?: number;
    halfBeats?: number;
}

type MouseEv = React.MouseEvent<HTMLCanvasElement>;
type CursorKind = "default" | "grab" | "grabbing" | "ns-resize";

type DragState =
    | {
          kind: "moveGroup";
          anchor: Note;
          notes: Note[];
          ids: Set<number>;
          grabOffsetMs: number;
          startX: number;
          startY: number;
          moved: boolean;
          narrowOnClick: boolean;
          // Last previewed offset: an unchanged offset skips the collision check
          lastDelta?: { lane: number; time: number };
      }
    | {
          kind: "boxSelect";
          startX: number;
          startY: number;
          startTime: number;
          // Set when the field scrolls by beats
          startBeat?: number;
          additive: boolean;
          baseSelection: Set<number>;
          moved: boolean;
      }
    | {
          kind: "singleDrag";
          lane: number;
          // Last lane under the pointer with Ctrl held (grid fill)
          endLane: number;
          startTime: number;
          noteType: "rice" | "mine" | "lift";
      }
    | {
          kind: "newHold";
          lane: number;
          startTime: number;
          holdType: "ln" | "roll";
      }
    | {
          kind: "resize";
          note: Note;
          holdType: "ln" | "roll";
          selectOnClick?: boolean;
          startX?: number;
          startY?: number;
          moved?: boolean;
      };

interface FieldProps {
    chart: Chart;
    currentTime: number;
    pxPerMs: number;
    snapDivisor: number;
    mode: ToolMode;
    selectedIds: ReadonlySet<number>;
    background?: HTMLImageElement;
    backgroundDim?: number;
    extraGhosts?: FieldGhost[];
    keyLabels?: string[];
    activeLanes?: number[];
    upscroll?: boolean;
    hideNotes?: boolean;
    // Blocks pointer editing (layout customize mode) without hiding notes
    interactionLocked?: boolean;
    preferredLaneWidth?: number;
    // Field center as a fraction of the pane width (0.5 = centered)
    fieldAnchor?: number;
    player?: Player;
    playing?: boolean;
    snapColors?: SnapColorConfig;
    showTimingLines?: boolean;
    fieldOpacity?: number;
    spectrogram?: SpectrogramRenderState;
    sections?: readonly ChartSection[];
    sectionLabelFontSize?: number;
    svTrack?: SvScrollTrack;
    // StepMania charts scroll by beats instead (svTrack is not used then)
    smScroll?: SmScrollTrack;
    skin?: SkinRenderContext;
    waveform?: WaveformRenderState;
    selectionAnchor?: SelectionAnchor;
    // Ctrl+A range select armed: the next left click sets the first point
    rangeSelectArmed?: boolean;
    transparentBackdrop?: boolean;
    // Indices of chart.breaks that overlap notes, computed once per edit
    breakConflictIndices?: ReadonlySet<number>;
    onSelect: (ids: Set<number>) => void;
    onPlace: (
        lane: number,
        start: number,
        end: number,
        noteType?: NoteType,
    ) => void;
    // One or more columns (Ctrl+drag grid fill) × the snapped times
    onPlaceRices: (
        lanes: number[],
        times: number[],
        noteType?: "rice" | "mine" | "lift",
    ) => void;
    onResize: (
        id: number,
        releaseTime: number,
        holdType?: "ln" | "roll",
    ) => void;
    // `origins`: the moved notes as they were when the drag started (the
    // move lands relative to them, see moveNotesFrom)
    onMoveNotes: (
        origins: readonly Note[],
        deltaLane: number,
        deltaTime: number,
    ) => void;
    // Collab: the other mappers' cursors and selections, drawn every frame
    presence?: PresenceStore;
    // Collab: where this mapper's mouse is (null: it left the playfield)
    onPointerMove?: (cursor: CollabCursor | null) => void;
    // Collab: show the other mappers' names or pictures by their cursors
    remoteLabelMode?: "name" | "picture";
    // Collab: pings on the map (read every frame while one shows)
    pings?: PingStore;
    // Color of the selected notes (collab: this mapper's own color)
    selectionColor?: string;
    onRemove: (id: number) => void;
    onScroll: (direction: 1 | -1) => void;
    onZoom: (direction: 1 | -1) => void;
    onBeginAnchorSelect?: (point: FieldPointer) => void;
    onCompleteAnchorSelect?: (point: FieldPointer) => void;
    // Right-click with an active selection (viewport coordinates)
    onOpenSelectionToolbar?: (clientX: number, clientY: number) => void;
    onDraggingChange?: (dragging: boolean) => void;
}

// Ghost covering the range between two snapped times, in any order.
// If both are the same time, it is a plain single-note ghost.
function rangeGhost(
    lane: number,
    a: number,
    b: number,
    invalid: boolean,
    holdType: "ln" | "roll" = "ln",
): FieldGhost {
    const time = Math.min(a, b);
    const release = Math.max(a, b);
    return {
        lane,
        time,
        release: release - time < EPS ? undefined : release,
        noteType: release - time < EPS ? "rice" : holdType,
        invalid,
    };
}

export function Field({
    chart,
    currentTime,
    pxPerMs,
    snapDivisor,
    mode,
    selectedIds,
    background,
    backgroundDim,
    extraGhosts,
    keyLabels,
    activeLanes,
    svTrack,
    smScroll,
    selectionAnchor,
    rangeSelectArmed = false,
    waveform,
    upscroll = false,
    sections,
    sectionLabelFontSize,
    transparentBackdrop = false,
    skin,
    hideNotes,
    interactionLocked = false,
    preferredLaneWidth,
    fieldAnchor,
    player,
    playing = false,
    snapColors,
    showTimingLines = true,
    fieldOpacity = 0.84,
    spectrogram,
    breakConflictIndices,
    onSelect,
    onPlace,
    onPlaceRices,
    onResize,
    onMoveNotes,
    onRemove,
    onScroll,
    onZoom,
    onBeginAnchorSelect,
    onCompleteAnchorSelect,
    onOpenSelectionToolbar,
    onDraggingChange,
    presence,
    onPointerMove,
    remoteLabelMode = "name",
    pings,
    selectionColor,
}: FieldProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const dragRef = useRef<DragState | null>(null);
    function setDrag(next: DragState | null) {
        const wasDragging = dragRef.current !== null;
        dragRef.current = next;
        const isDragging = next !== null;
        if (wasDragging !== isDragging) {
            onDraggingChange?.(isDragging);
        }
    }
    const pointerRef = useRef<{ x: number; y: number } | null>(null);
    const [pointerPx, setPointerPx] = useState<{ x: number; y: number } | null>(
        null,
    );
    const [size, setSize] = useState({ width: 600, height: 500 });
    // Ghost previews live outside React state: hovering redraws the canvas
    // directly, and only when the ghosts actually changed
    const ghostsRef = useRef<FieldGhost[]>(NO_GHOSTS);
    function setGhosts(raw: FieldGhost[]) {
        // .osu: the preview sits on the whole ms the note will get (see
        // osuWholeMsNotes), so it shows exactly where the note lands
        const next = chartFormat(chart) === "osu" ? osuWholeMsGhosts(raw) : raw;
        if (sameGhosts(ghostsRef.current, next)) return;
        ghostsRef.current = next;
        requestCanvasRedraw();
    }
    const [dimNoteIds, setDimNoteIds] = useState<
        ReadonlySet<number> | undefined
    >(undefined);
    const [selectionBox, setSelectionBox] = useState<SelectionBox | undefined>(
        undefined,
    );
    const [boxPreviewIds, setBoxPreviewIds] = useState<
        ReadonlySet<number> | undefined
    >(undefined);
    const boxPreviewRef = useRef<Set<number> | undefined>(undefined);
    const effectiveSelectedIds = boxPreviewIds ?? selectedIds;

    const [cursor, setCursor] = useState<CursorKind>("default");

    const layout = computeFieldLayout(
        size.width,
        size.height,
        chart.keyCount,
        upscroll,
        preferredLaneWidth,
    );
    const halfMs = layout.noteHeight / 2 / pxPerMs;

    const liveTimeRef = useRef(currentTime);
    if (!playing) {
        liveTimeRef.current = currentTime;
    }

    const liveNow = () =>
        playing && player ? player.visualTimeMs() : liveTimeRef.current;
    const smFrameNow = (): SmScrollFrame | null =>
        smScroll ? createSmScrollFrame(smScroll, liveNow()) : null;

    const mapTimeToY = (t: number) => {
        const now = liveNow();
        const frame = smFrameNow();
        if (frame) return smTimeToY(frame, t, pxPerMs, layout.hitY, upscroll);
        return svTrack
            ? svTimeToY(svTrack, t, now, pxPerMs, layout.hitY, upscroll)
            : timeToY(t, now, pxPerMs, layout.hitY, upscroll);
    };
    const mapYToTime = (y: number) => {
        const now = liveNow();
        const frame = smFrameNow();
        if (frame) return smYToTime(frame, y, pxPerMs, layout.hitY, upscroll);
        return svTrack
            ? svYToTime(svTrack, y, now, pxPerMs, layout.hitY, upscroll)
            : yToTime(y, now, pxPerMs, layout.hitY, upscroll);
    };

    const mapYToBeat = (y: number): number | undefined => {
        const frame = smFrameNow();
        return frame
            ? smYToBeat(frame, y, pxPerMs, layout.hitY, upscroll)
            : undefined;
    };
    // Where a note's head and end are drawn: the notes of a warp share one
    // time, but not their beats
    const noteYs = (
        note: Note,
        frame: SmScrollFrame | null = smFrameNow(),
    ): { head: number; tail: number } => {
        const end = isHoldNote(note) ? note.release : note.time;
        if (!frame) return { head: mapTimeToY(note.time), tail: mapTimeToY(end) };
        const beats = smTrackNoteBeats(frame.track, note);
        const toY = (beat: number) =>
            smBeatToY(frame, beat, pxPerMs, layout.hitY, upscroll);
        return { head: toY(beats.head), tail: toY(beats.tail) };
    };

    function pointerAtPx(px: { x: number; y: number }): FieldPointer {
        const x0 = fieldLeft(
            size.width,
            chart.keyCount,
            layout.laneWidth,
            fieldAnchor,
        );
        const lane = Math.max(
            0,
            Math.min(
                chart.keyCount - 1,
                Math.floor((px.x - x0) / layout.laneWidth),
            ),
        );
        const time = mapYToTime(px.y);
        const beat = mapYToBeat(px.y);
        return {
            lane,
            time,
            halfMs,
            ...(smScroll && beat !== undefined
                ? { beat, halfBeats: halfMs / smScroll.msPerBeat }
                : {}),
        };
    }

    useEffect(() => {
        setPointerPx(selectionAnchor ? pointerRef.current : null);
    }, [selectionAnchor]);

    const pointerSpot =
        selectionAnchor && pointerPx ? pointerAtPx(pointerPx) : undefined;

    // Keep the canvas matched to whatever space the window gives it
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

    // Switching tool modes cancels any in-progress drag
    useEffect(() => {
        setDrag(null);
        setGhosts([]);
        setDimNoteIds(undefined);
        setSelectionBox(undefined);
        boxPreviewRef.current = undefined;
        setBoxPreviewIds(undefined);
        setCursor("default");
    }, [mode, hideNotes, interactionLocked]);

    const drawStateRef = useRef({
        size,
        layout,
        fieldAnchor,
        chart,
        pxPerMs,
        spectrogram,
        background,
        backgroundDim,
        extraGhosts,
        breakConflictIndices,
        dimNoteIds,
        selectedIds: effectiveSelectedIds,
        selectionBox,
        keyLabels,
        activeLanes,
        snapColors,
        showTimingLines,
        snapDivisor,
        selectionAnchor,
        pointerSpot,
        svTrack,
        smScroll,
        waveform,
        upscroll,
        sections,
        sectionLabelFontSize,
        transparentBackdrop,
        skin,
        hideNotes,
        fieldOpacity,
        remoteLabelMode,
        selectionColor,
    });
    drawStateRef.current = {
        size,
        layout,
        fieldAnchor,
        chart,
        pxPerMs,
        background,
        backgroundDim,
        extraGhosts,
        breakConflictIndices,
        dimNoteIds,
        selectedIds: effectiveSelectedIds,
        selectionBox,
        spectrogram,
        keyLabels,
        activeLanes,
        snapDivisor,
        selectionAnchor,
        snapColors,
        showTimingLines,
        pointerSpot,
        svTrack,
        smScroll,
        waveform,
        upscroll,
        sections,
        sectionLabelFontSize,
        transparentBackdrop,
        skin,
        hideNotes,
        fieldOpacity,
        remoteLabelMode,
        selectionColor,
    };

    function computeLiveBoxSelection(
        st: typeof drawStateRef.current,
        drag: Extract<DragState, { kind: "boxSelect" }>,
        px: { x: number; y: number },
        timeMs: number,
    ): { box: SelectionBox; ids: Set<number> } {
        const smFrame = st.smScroll
            ? createSmScrollFrame(st.smScroll, timeMs)
            : null;
        const y1 = smFrame
            ? smBeatToY(
                  smFrame,
                  drag.startBeat ??
                      smFrame.track.clock.msToBeat(drag.startTime),
                  st.pxPerMs,
                  st.layout.hitY,
                  st.upscroll,
              )
            : st.svTrack
              ? svTimeToY(
                    st.svTrack,
                    drag.startTime,
                    timeMs,
                    st.pxPerMs,
                    st.layout.hitY,
                    st.upscroll,
                )
              : timeToY(
                    drag.startTime,
                    timeMs,
                    st.pxPerMs,
                    st.layout.hitY,
                    st.upscroll,
                );
        const tNow = st.svTrack
            ? svYToTime(
                  st.svTrack,
                  px.y,
                  timeMs,
                  st.pxPerMs,
                  st.layout.hitY,
                  st.upscroll,
              )
            : yToTime(px.y, timeMs, st.pxPerMs, st.layout.hitY, st.upscroll);
        const box: SelectionBox = {
            x1: drag.startX,
            y1,
            x2: px.x,
            y2: px.y,
        };

        const x0 = fieldLeft(
            st.size.width,
            st.chart.keyCount,
            st.layout.laneWidth,
            st.fieldAnchor,
        );
        const minX = Math.min(drag.startX, px.x);
        const maxX = Math.max(drag.startX, px.x);
        const minLane = Math.max(
            0,
            Math.floor((minX - x0) / st.layout.laneWidth),
        );
        const maxLane = Math.min(
            st.chart.keyCount - 1,
            Math.ceil((maxX - x0) / st.layout.laneWidth) - 1,
        );
        const half = st.layout.noteHeight / 2 / st.pxPerMs;
        const notesInside = (): Note[] => {
            if (minLane > maxLane) return [];
            if (smFrame) {
                const { clock, msPerBeat } = smFrame.track;
                const beatA =
                    drag.startBeat ?? clock.msToBeat(drag.startTime);
                const beatB = smYToBeat(
                    smFrame,
                    px.y,
                    st.pxPerMs,
                    st.layout.hitY,
                    st.upscroll,
                );
                const halfBeats = half / msPerBeat;
                return smNotesInBox(
                    clock,
                    st.chart.notes,
                    minLane,
                    maxLane,
                    Math.min(beatA, beatB) - halfBeats,
                    Math.max(beatA, beatB) - halfBeats,
                    halfBeats,
                );
            }
            return notesInBox(
                st.chart.notes,
                minLane,
                maxLane,
                Math.min(drag.startTime, tNow) - half,
                Math.max(drag.startTime, tNow) - half,
                half,
            );
        };
        const ids = drag.additive
            ? new Set(drag.baseSelection)
            : new Set<number>();
        for (const n of notesInside()) ids.add(n.id);
        return { box, ids };
    }

    function renderCanvasAt(timeMs: number) {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        const st = drawStateRef.current;
        if (!canvas || !ctx || st.size.width <= 0 || st.size.height <= 0)
            return;

        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(st.size.width * dpr);
        const pixelH = Math.round(st.size.height * dpr);
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const ghosts = ghostsRef.current;
        const allGhosts =
            st.extraGhosts && st.extraGhosts.length > 0
                ? [...ghosts, ...st.extraGhosts]
                : ghosts;

        let activeSelectionBox = st.selectionBox;
        let activeSelectedIds = st.selectedIds;
        const activeDrag = dragRef.current;
        if (
            activeDrag?.kind === "boxSelect" &&
            activeDrag.moved &&
            pointerRef.current
        ) {
            const live = computeLiveBoxSelection(
                st,
                activeDrag,
                pointerRef.current,
                timeMs,
            );
            activeSelectionBox = live.box;
            activeSelectedIds = live.ids;
            boxPreviewRef.current = live.ids;
        }

        const remote = presenceRef.current?.snapshot();
        const remoteCursors =
            remote === undefined
                ? undefined
                : resolveRemoteCursors(
                      remote.cursors,
                      st.pxPerMs,
                      st.layout.laneWidth,
                      st.remoteLabelMode,
                  );
        drawField(
            ctx,
            st.chart,
            {
                ...st.layout,
                remoteCursors,
                remoteSelection: remote?.selection,
                selectionColor: st.selectionColor,
                remoteLabelMode: st.remoteLabelMode,
                pings: resolvePings(st.remoteLabelMode),
                fieldAnchor: st.fieldAnchor,
                pxPerMs: st.pxPerMs,
                currentTime: timeMs,
                background: st.background,
                backgroundDim: st.backgroundDim,
                fieldOpacity: st.fieldOpacity,
                ghosts: allGhosts,
                breakConflicts: st.breakConflictIndices,
                dimNoteIds: st.dimNoteIds,
                selectedIds: activeSelectedIds,
                selectionBox: activeSelectionBox,
                keyLabels: st.keyLabels,
                activeLanes: st.activeLanes,
                snapDivisor: st.snapDivisor,
                snapColors: st.snapColors,
                showTimingLines: st.showTimingLines,
                selectionAnchor: st.selectionAnchor,
                pointerSpot: st.pointerSpot,
                svTrack: st.svTrack,
                smScroll: st.smScroll,
                waveform: st.waveform,
                spectrogram: st.spectrogram,
                upscroll: st.upscroll,
                sections: st.sections,
                sectionLabelFontSize: st.sectionLabelFontSize,
                transparentBackdrop: st.transparentBackdrop,
                skin: st.skin,
                hideNotes: st.hideNotes,
            },
            st.size.width,
            st.size.height,
        );
    }

    // Redraws the paused canvas now (e.g. new ghosts). While playing, the
    // frame loop below draws the next frame anyway.
    function requestCanvasRedraw() {
        if (playing && player) return;
        renderCanvasAt(liveTimeRef.current);
    }

    // Collab: the other mappers' cursors glide between their updates
    const smootherRef = useRef<CursorSmoother | null>(null);
    smootherRef.current ??= new CursorSmoother();
    // Pictures by data URL (loaded once; a redraw follows the load)
    const avatarImagesRef = useRef(new Map<string, HTMLImageElement>());

    function avatarImage(src: string): HTMLImageElement {
        const cache = avatarImagesRef.current;
        let image = cache.get(src);
        if (image === undefined) {
            if (cache.size >= 32) cache.clear();
            image = new Image();
            image.onload = () => redrawRef.current();
            image.src = src;
            cache.set(src, image);
        }
        return image;
    }

    function resolveRemoteCursors(
        cursors: readonly RemoteCursor[],
        pxPerMsNow: number,
        laneWidth: number,
        labelMode: "name" | "picture",
    ): FieldRemoteCursor[] {
        const smoother = smootherRef.current as CursorSmoother;
        const smoothed = smoother.resolve(
            cursors,
            performance.now(),
            pxPerMsNow,
            laneWidth,
        );
        if (labelMode !== "picture") return smoothed;
        return smoothed.map((c) =>
            c.avatar !== undefined ? { ...c, image: avatarImage(c.avatar) } : c,
        );
    }

    // Collab: the pings showing at this frame
    const pingsRef = useRef(pings);
    pingsRef.current = pings;
    function resolvePings(labelMode: "name" | "picture"): FieldPing[] | undefined {
        const store = pingsRef.current;
        if (!store) return undefined;
        const now = performance.now();
        const active = store.active(now);
        if (active.length === 0) return undefined;
        return active.map((p) => ({
            clientId: p.clientId,
            time: p.time,
            ...(p.x !== undefined ? { x: p.x } : {}),
            color: p.color,
            label: p.label,
            ...(labelMode === "picture" && p.avatar !== undefined
                ? { image: avatarImage(p.avatar) }
                : {}),
            progress: pingProgress(p, now),
            phase: ((now - p.shownAt) % PING_PULSE_MS) / PING_PULSE_MS,
        }));
    }

    // Collab: redraw when another mapper's cursor or selection changes or a
    // ping arrives, and on every frame while a cursor glides or a ping
    // shows (playback draws every frame anyway)
    const presenceRef = useRef(presence);
    presenceRef.current = presence;
    const redrawRef = useRef(requestCanvasRedraw);
    redrawRef.current = requestCanvasRedraw;
    useEffect(() => {
        if (!presence && !pings) return;
        let frame = 0;
        const tick = () => {
            frame = 0;
            redrawRef.current();
            const now = performance.now();
            if (
                smootherRef.current?.isAnimating(now) ||
                (pingsRef.current?.active(now).length ?? 0) > 0
            ) {
                frame = requestAnimationFrame(tick);
            }
        };
        // Many updates in one frame: draw once
        const wake = () => {
            if (frame === 0) frame = requestAnimationFrame(tick);
        };
        const stopPresence = presence?.subscribe(wake);
        const stopPings = pings?.subscribe(wake);
        return () => {
            stopPresence?.();
            stopPings?.();
            if (frame !== 0) cancelAnimationFrame(frame);
            smootherRef.current?.clear();
        };
    }, [presence, pings]);

    // Collab: tells the others where this mapper's mouse is (in lane
    // widths, so each of them sees it at the same spot of their own lanes;
    // far from the lanes it counts as off the playfield)
    function reportPointer(px: { x: number; y: number } | null) {
        if (!onPointerMove) return;
        if (px === null) {
            onPointerMove(null);
            return;
        }
        const x0 = fieldLeft(
            size.width,
            chart.keyCount,
            layout.laneWidth,
            fieldAnchor,
        );
        const x = cursorXFromPointer(px.x, x0, layout.laneWidth, chart.keyCount);
        const time = mapYToTime(px.y);
        onPointerMove(
            x !== null && Number.isFinite(time) ? { time, x } : null,
        );
    }

    // Immediate redraw whenever chart or visual settings change
    useEffect(() => {
        const t = playing && player ? player.visualTimeMs() : currentTime;
        liveTimeRef.current = t;
        renderCanvasAt(t);
    }, [
        size,
        fieldAnchor,
        layout.laneWidth,
        layout.hitY,
        layout.noteHeight,
        pointerSpot?.lane,
        pointerSpot?.time,
        pointerSpot?.beat,
        breakConflictIndices,
        dimNoteIds,
        selectionBox,
        effectiveSelectedIds,
        spectrogram,
        fieldOpacity,
        snapColors,
        showTimingLines,
        hideNotes,
        skin,
        transparentBackdrop,
        sections,
        sectionLabelFontSize,
        background,
        backgroundDim,
        extraGhosts,
        chart,
        pxPerMs,
        keyLabels,
        activeLanes,
        snapDivisor,
        selectionAnchor,
        upscroll,
        svTrack,
        smScroll,
        remoteLabelMode,
        selectionColor,
        waveform,
        playing,
        player,
    ]);

    // The hover ghost under a still mouse follows the map as it moves (the
    // latest closure: the loops below only restart when playback toggles)
    const hoverAtRef = useRef(updateHoverAt);
    hoverAtRef.current = updateHoverAt;
    function refreshHover() {
        const px = pointerRef.current;
        if (px !== null && dragRef.current === null) hoverAtRef.current(px);
    }

    // Redraw on currentTime changes only while paused (during playback the loop below drives the canvas)
    useEffect(() => {
        if (playing && player) return;
        liveTimeRef.current = currentTime;
        refreshHover();
        renderCanvasAt(currentTime);
    }, [currentTime, playing, player]);

    // Dedicated zero-React-render canvas loop synced to display refresh rate
    useEffect(() => {
        if (!playing || !player) return;
        let rafId = 0;
        const step = () => {
            const nowMs = player.visualTimeMs();
            liveTimeRef.current = nowMs;
            refreshHover();
            renderCanvasAt(nowMs);
            rafId = window.requestAnimationFrame(step);
        };
        rafId = window.requestAnimationFrame(step);
        return () => window.cancelAnimationFrame(rafId);
    }, [playing, player]);

    // Plain wheel steps one snap per notch; Ctrl+wheel zooms scroll speed.
    // Needs a native non-passive listener so we can prevent browser zoom/scroll.
    const scrollRef = useRef(onScroll);
    scrollRef.current = onScroll;
    const zoomRef = useRef(onZoom);
    zoomRef.current = onZoom;
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        let accumulated = 0;
        function onWheel(e: WheelEvent) {
            if (e.altKey) return; // handled globally by Alt+Wheel volume HUD
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) {
                if (e.deltaY !== 0) zoomRef.current(e.deltaY < 0 ? 1 : -1);
                return;
            }
            accumulated += e.deltaY;
            // A mouse notch is about 100; a trackpad sends many small values
            while (Math.abs(accumulated) >= 100) {
                // wheel up (negative deltaY) = forward in time
                scrollRef.current(accumulated < 0 ? 1 : -1);
                accumulated -= Math.sign(accumulated) * 100;
            }
        }
        canvas.addEventListener("wheel", onWheel, { passive: false });
        return () => canvas.removeEventListener("wheel", onWheel);
    }, []);

    // Unsnapped time under the mouse (ms)
    function timeAt(e: MouseEv): number {
        const rect = e.currentTarget.getBoundingClientRect();
        return mapYToTime(e.clientY - rect.top);
    }

    function mouseYAt(e: MouseEv): number {
        const rect = e.currentTarget.getBoundingClientRect();
        return e.clientY - rect.top;
    }

    function visualHeadHeight(lane: number, noteType: NoteType): number {
        const skinCtx = skin ?? DEFAULT_SKIN_RENDER_CONTEXT;
        return skinNoteHeadHeight(
            skinCtx,
            chart.keyCount,
            lane,
            layout.laneWidth,
            layout.noteHeight,
            noteType,
        );
    }

    function visualTailCapHeight(lane: number, noteType: NoteType): number {
        const skinCtx = skin ?? DEFAULT_SKIN_RENDER_CONTEXT;
        return skinLnTailCapHeight(
            skinCtx,
            chart.keyCount,
            lane,
            layout.laneWidth,
            layout.noteHeight,
            noteType,
        );
    }

    function lnTailHitMetrics(note: Note, yHead: number, yTail: number) {
        const visualUpscroll =
            Math.abs(yTail - yHead) > 0.5 ? yTail > yHead : upscroll;
        const capH = visualTailCapHeight(note.lane, note.type);
        const capTop = visualUpscroll ? yTail : yTail - capH;
        const capBot = visualUpscroll ? yTail + capH : yTail;
        const center = (capTop + capBot) / 2;
        const halfZone = Math.max(16, capH / 2 + 8);
        return {
            visualUpscroll,
            capTop,
            capBot,
            center,
            halfZone,
            hitTop: center - halfZone,
            hitBot: center + halfZone,
        };
    }

    // Pixel-accurate hit-test against the exact drawn note head/body/tail in `lane`.
    // Only notes inside the ranges drawField draws can be under the mouse
    function hitTestNote(lane: number, mouseY: number): Note | undefined {
        if (lane < 0 || lane >= chart.keyCount) return undefined;
        const clickPadPx = 3;
        let best: Note | undefined;
        let bestScore = Infinity;

        const frame = smFrameNow();
        const ranges = fieldVisibleTimeRanges({
            currentTime: liveNow(),
            pxPerMs,
            hitY: layout.hitY,
            height: size.height,
            noteHeight: layout.noteHeight,
            laneWidth: layout.laneWidth,
            upscroll,
            svTrack,
            smScroll,
        });
        forEachNoteInRanges(chart.notes, ranges, (n) => {
            if (n.lane !== lane) return;
            const { head: yHead, tail: yTail } = noteYs(n, frame);
            if (!Number.isFinite(yHead)) return;

            const headH = visualHeadHeight(lane, n.type);
            const headTop = upscroll ? yHead : yHead - headH;
            const headBot = headTop + headH;
            const headCenter = (headTop + headBot) / 2;

            let visualMinY = headTop;
            let visualMaxY = headBot;
            let tailMetrics: ReturnType<typeof lnTailHitMetrics> | null = null;

            if (isHoldNote(n)) {
                if (Number.isFinite(yTail)) {
                    tailMetrics = lnTailHitMetrics(n, yHead, yTail);
                    visualMinY = Math.min(visualMinY, tailMetrics.capTop);
                    visualMaxY = Math.max(visualMaxY, tailMetrics.capBot);
                }
            }

            const visualOutDist =
                mouseY < visualMinY
                    ? visualMinY - mouseY
                    : mouseY > visualMaxY
                      ? mouseY - visualMaxY
                      : 0;

            const inTailZone =
                tailMetrics !== null &&
                mouseY >= tailMetrics.hitTop &&
                mouseY <= tailMetrics.hitBot;

            if (visualOutDist > clickPadPx && !inTailZone) return;

            let score: number;
            if (visualOutDist === 0) {
                const distHead = Math.abs(mouseY - headCenter);
                const distTail = tailMetrics
                    ? Math.abs(mouseY - tailMetrics.center)
                    : Infinity;
                score = Math.min(distHead, distTail);
            } else if (inTailZone && tailMetrics) {
                // Enlarged tail grab margin: beats empty space, never steals a direct
                // click on an adjacent note's drawn head.
                score = 500 + Math.abs(mouseY - tailMetrics.center);
            } else {
                score = 1000 + visualOutDist;
            }

            if (score < bestScore) {
                best = n;
                bestScore = score;
            }
        });
        return best;
    }

    function isOnLnTailPx(note: Note, mouseY: number): boolean {
        if (!isHoldNote(note)) return false;
        const { head: yHead, tail: yTail } = noteYs(note);
        if (!Number.isFinite(yHead) || !Number.isFinite(yTail)) return false;

        const headH = visualHeadHeight(note.lane, note.type);
        const headTop = upscroll ? yHead : yHead - headH;
        const headBot = headTop + headH;
        const headCenter = (headTop + headBot) / 2;

        const tail = lnTailHitMetrics(note, yHead, yTail);
        const distTail = Math.abs(mouseY - tail.center);
        if (distTail > tail.halfZone) return false;

        const onTailSideOfHead = tail.visualUpscroll
            ? mouseY > headBot
            : mouseY < headTop;
        const distHead = Math.abs(mouseY - headCenter);
        return onTailSideOfHead || distTail < distHead;
    }

    function snappedTimeAt(e: MouseEv): number {
        return snapTime(chart.timingPoints, timeAt(e), snapDivisor);
    }

    // Lane under the mouse, or -1 if outside the field
    function laneAt(e: MouseEv): number {
        const rect = e.currentTarget.getBoundingClientRect();
        const x0 = fieldLeft(
            size.width,
            chart.keyCount,
            layout.laneWidth,
            fieldAnchor,
        );
        return xToLane(
            e.clientX - rect.left,
            x0,
            layout.laneWidth,
            chart.keyCount,
        );
    }

    // Painting several notes along a column requires Ctrl held while dragging;
    // without it the drag places a single note where the press happened
    function singleDragEndTime(
        drag: Extract<DragState, { kind: "singleDrag" }>,
        e: MouseEv,
    ): number {
        return e.ctrlKey || e.metaKey ? snappedTimeAt(e) : drag.startTime;
    }

    // With Ctrl held the fill also spreads sideways: every lane between the
    // pressed one and the one under the pointer (outside the lanes, the last
    // lane reached is kept)
    function singleDragLanes(
        drag: Extract<DragState, { kind: "singleDrag" }>,
        e: MouseEv,
    ): number[] {
        if (!(e.ctrlKey || e.metaKey)) return [drag.lane];
        const lane = laneAt(e);
        if (lane !== -1) drag.endLane = lane;
        const lo = Math.min(drag.lane, drag.endLane);
        const hi = Math.max(drag.lane, drag.endLane);
        const lanes: number[] = [];
        for (let l = lo; l <= hi; l++) lanes.push(l);
        return lanes;
    }

    function singleDragGhosts(
        lanes: readonly number[],
        start: number,
        end: number,
        noteType: "rice" | "mine" | "lift",
    ): FieldGhost[] {
        const times = snapTimesInRange(
            chart.timingPoints,
            start,
            end,
            snapDivisor,
        );
        const index = getLaneIndex(chart.notes);
        const ghosts: FieldGhost[] = [];
        for (const lane of lanes) {
            for (const t of times) {
                if (
                    t >= 0 &&
                    !isTimeLocked(sections, t) &&
                    !isRangeOccupiedIndexed(index, lane, t, t)
                ) {
                    ghosts.push({ lane, time: t, noteType });
                }
            }
        }
        return ghosts;
    }

    function resizeGhost(
        note: Note,
        targetTime: number,
        holdType: "ln" | "roll",
    ): FieldGhost {
        if (targetTime - note.time < EPS) {
            return { lane: note.lane, time: note.time, noteType: "rice" };
        }
        const invalid =
            isRangeLocked(sections, note.time, targetTime) ||
            isRangeOccupied(
                chart.notes,
                note.lane,
                note.time,
                targetTime,
                note.id,
            );
        return {
            lane: note.lane,
            time: note.time,
            release: targetTime,
            noteType: holdType,
            invalid,
        };
    }

    function updateHover(e: MouseEv) {
        const rect = e.currentTarget.getBoundingClientRect();
        updateHoverAt({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    }

    // Hover ghost and cursor for a canvas-local pointer position. Also run
    // on every playback frame (and paused scrolls), since the time under a
    // still mouse changes as the map moves.
    function updateHoverAt(px: { x: number; y: number }) {
        if (hideNotes || interactionLocked) return;
        const lane = xToLane(
            px.x,
            fieldLeft(size.width, chart.keyCount, layout.laneWidth, fieldAnchor),
            layout.laneWidth,
            chart.keyCount,
        );
        if (lane === -1) {
            setGhosts([]);
            setCursor("default");
            return;
        }

        const rawTime = mapYToTime(px.y);
        const mouseY = px.y;
        const existing = hitTestNote(lane, mouseY);

        if (mode === "edit") {
            setGhosts([]);
            if (!existing || isNoteLocked(sections, existing)) {
                setCursor("default");
            } else if (isOnLnTailPx(existing, mouseY)) {
                setCursor("ns-resize");
            } else {
                setCursor("grab");
            }
            return;
        }

        if (mode === "rice" || mode === "mine" || mode === "lift") {
            if (existing) {
                setGhosts([]);
            } else {
                const t = snapTime(chart.timingPoints, rawTime, snapDivisor);
                setGhosts(
                    t >= 0
                        ? [
                              {
                                  lane,
                                  time: t,
                                  noteType: mode,
                                  invalid: isTimeLocked(sections, t),
                              },
                          ]
                        : [],
                );
            }
            setCursor("default");
            return;
        }

        // LN / Roll mode
        if (existing) {
            const canResize =
                !isNoteLocked(sections, existing) &&
                (existing.type === "rice" || isOnLnTailPx(existing, mouseY));
            setGhosts([]);
            setCursor(canResize ? "ns-resize" : "default");
        } else {
            const t = snapTime(chart.timingPoints, rawTime, snapDivisor);
            setGhosts(
                t >= 0
                    ? [
                          {
                              lane,
                              time: t,
                              noteType: mode,
                              invalid: isTimeLocked(sections, t),
                          },
                      ]
                    : [],
            );
            setCursor("default");
        }
    }

    function handleMouseDown(e: MouseEv) {
        if (e.button !== 0) return; // left button only
        if (hideNotes || interactionLocked) return;

        // Armed Ctrl+A range select: the first click only sets the first point
        if (rangeSelectArmed && !selectionAnchor && onBeginAnchorSelect) {
            const rect = e.currentTarget.getBoundingClientRect();
            const px = {
                x: e.clientX - rect.left,
                y: e.clientY - rect.top,
            };
            pointerRef.current = px;
            onBeginAnchorSelect(pointerAtPx(px));
            return;
        }

        // The second click completes the two-point selection
        if (selectionAnchor && onCompleteAnchorSelect) {
            const rect = e.currentTarget.getBoundingClientRect();
            onCompleteAnchorSelect(
                pointerAtPx({
                    x: e.clientX - rect.left,
                    y: e.clientY - rect.top,
                }),
            );
            return;
        }

        const lane = laneAt(e);
        const rawTime = timeAt(e);
        const mouseY = mouseYAt(e);

        if (mode === "edit") {
            const existing =
                lane === -1 ? undefined : hitTestNote(lane, mouseY);

            if (existing) {
                const additive = e.shiftKey || e.ctrlKey || e.metaKey;
                if (additive) {
                    const next = new Set(selectedIds);
                    if (next.has(existing.id)) next.delete(existing.id);
                    else next.add(existing.id);
                    onSelect(next);
                    return;
                }

                if (
                    !isNoteLocked(sections, existing) &&
                    isOnLnTailPx(existing, mouseY)
                ) {
                    const holdType: "ln" | "roll" =
                        existing.type === "roll" ? "roll" : "ln";
                    setDrag({
                        kind: "resize",
                        note: existing,
                        holdType,
                        selectOnClick: true,
                        startX: e.clientX,
                        startY: e.clientY,
                        moved: false,
                    });
                    setCursor("ns-resize");
                    return;
                }

                // Dragging an already-selected note moves the entire selection;
                // dragging an unselected note selects just that note.
                const alreadySelected = selectedIds.has(existing.id);
                const ids = alreadySelected
                    ? new Set(selectedIds)
                    : new Set([existing.id]);
                if (!alreadySelected) onSelect(ids);

                if (isNoteLocked(sections, existing)) {
                    if (alreadySelected && ids.size > 1) {
                        onSelect(new Set([existing.id]));
                    }
                    return;
                }
                const movableIds = new Set(
                    filterUnlockedIds(chart.notes, ids, sections),
                );
                if (movableIds.size === 0) return;

                const notes = chart.notes.filter((n) => movableIds.has(n.id));
                const grabOffsetMs = rawTime - existing.time;
                setDrag({
                    kind: "moveGroup",
                    anchor: existing,
                    notes,
                    ids: movableIds,
                    grabOffsetMs,
                    startX: e.clientX,
                    startY: e.clientY,
                    moved: false,
                    narrowOnClick: alreadySelected && ids.size > 1,
                });
                setCursor("grabbing");
                return;
            }

            // Empty space (even outside the lanes): start marquee box selection
            const rect = e.currentTarget.getBoundingClientRect();
            const startX = e.clientX - rect.left;
            const startY = e.clientY - rect.top;
            pointerRef.current = { x: startX, y: startY };
            setDrag({
                kind: "boxSelect",
                startX,
                startY,
                startTime: rawTime,
                startBeat: mapYToBeat(startY),
                additive: e.shiftKey || e.ctrlKey || e.metaKey,
                baseSelection: new Set(selectedIds),
                moved: false,
            });
            return;
        }

        if (lane === -1) return;
        const existing = hitTestNote(lane, mouseY);

        if (mode === "rice" || mode === "mine" || mode === "lift") {
            if (existing) return;
            const t = snapTime(chart.timingPoints, rawTime, snapDivisor);
            if (t < 0) return;
            if (isTimeLocked(sections, t)) return;
            setDrag({
                kind: "singleDrag",
                lane,
                endLane: lane,
                startTime: t,
                noteType: mode,
            });
            setGhosts(singleDragGhosts([lane], t, t, mode));
            return;
        }

        // LN / Roll mode: stretch a rice, resize a hold from its tail, or create a new hold
        const activeHoldType: "ln" | "roll" = mode === "roll" ? "roll" : "ln";
        if (existing) {
            if (
                !isNoteLocked(sections, existing) &&
                (existing.type === "rice" || isOnLnTailPx(existing, mouseY))
            ) {
                const holdType: "ln" | "roll" = isHoldNote(existing)
                    ? existing.type
                    : activeHoldType;
                setDrag({ kind: "resize", note: existing, holdType });
                setDimNoteIds(new Set([existing.id]));
                setGhosts([resizeGhost(existing, snappedTimeAt(e), holdType)]);
                setCursor("ns-resize");
            }
            return;
        }

        const t = snapTime(chart.timingPoints, rawTime, snapDivisor);
        if (t < 0) return;
        if (isTimeLocked(sections, t)) return;
        setDrag({
            kind: "newHold",
            lane,
            startTime: t,
            holdType: activeHoldType,
        });
        setGhosts([{ lane, time: t, noteType: activeHoldType }]);
    }

    function handleMouseMove(e: MouseEv) {
        const rect = e.currentTarget.getBoundingClientRect();
        const px = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        pointerRef.current = px;
        reportPointer(px);
        if (hideNotes || interactionLocked) return;
        if (selectionAnchor) setPointerPx(px);

        const drag = dragRef.current;
        if (!drag) {
            updateHover(e);
            return;
        }

        if (drag.kind === "boxSelect") {
            const x = px.x;
            const y = px.y;
            if (!drag.moved) {
                const dx = x - drag.startX;
                const dy = y - drag.startY;
                if (dx * dx + dy * dy < 9) return;
                drag.moved = true;
            }
            const nowMs =
                playing && player ? player.visualTimeMs() : liveTimeRef.current;
            const live = computeLiveBoxSelection(
                drawStateRef.current,
                drag,
                px,
                nowMs,
            );
            boxPreviewRef.current = live.ids;
            if (!playing || !player) {
                setSelectionBox(live.box);
                setBoxPreviewIds(live.ids);
            }
            return;
        }

        if (drag.kind === "moveGroup") {
            if (!drag.moved) {
                const dx = e.clientX - drag.startX;
                const dy = e.clientY - drag.startY;
                if (dx * dx + dy * dy < 9) return; // tiny click jitter
                drag.moved = true;
                setDimNoteIds(drag.ids);
            }
            const targetLane = laneAt(e);
            if (targetLane === -1) {
                drag.lastDelta = undefined;
                setGhosts([]);
                return;
            }
            const newAnchorTime = snapTime(
                chart.timingPoints,
                timeAt(e) - drag.grabOffsetMs,
                snapDivisor,
            );
            const deltaLane = targetLane - drag.anchor.lane;
            const deltaTime = newAnchorTime - drag.anchor.time;
            if (
                drag.lastDelta &&
                drag.lastDelta.lane === deltaLane &&
                drag.lastDelta.time === deltaTime
            ) {
                return;
            }
            drag.lastDelta = { lane: deltaLane, time: deltaTime };
            const invalid = !canMoveNotes(
                chart,
                drag.ids,
                deltaLane,
                deltaTime,
                sections,
            );

            setGhosts(
                drag.notes.map((n) => ({
                    lane: n.lane + deltaLane,
                    time: n.time + deltaTime,
                    release: isHoldNote(n) ? n.release + deltaTime : undefined,
                    noteType: n.type,
                    invalid,
                })),
            );
            return;
        }

        if (drag.kind === "singleDrag") {
            setGhosts(
                singleDragGhosts(
                    singleDragLanes(drag, e),
                    drag.startTime,
                    singleDragEndTime(drag, e),
                    drag.noteType,
                ),
            );
            return;
        }

        if (drag.kind === "resize") {
            if (drag.selectOnClick && !drag.moved) {
                const dx = e.clientX - (drag.startX ?? e.clientX);
                const dy = e.clientY - (drag.startY ?? e.clientY);
                if (dx * dx + dy * dy < 9) return;
                drag.moved = true;
                setDimNoteIds(new Set([drag.note.id]));
            }
            setGhosts([
                resizeGhost(drag.note, snappedTimeAt(e), drag.holdType),
            ]);
            return;
        }

        // newHold
        const t = snappedTimeAt(e);
        const start = Math.min(drag.startTime, t);
        const end = Math.max(drag.startTime, t);
        const invalid =
            start < 0 ||
            isRangeLocked(sections, start, end) ||
            isRangeOccupied(chart.notes, drag.lane, start, end);
        setGhosts([
            rangeGhost(drag.lane, drag.startTime, t, invalid, drag.holdType),
        ]);
    }

    function handleMouseUp(e: MouseEv) {
        if (hideNotes || interactionLocked) return;
        if (e.button !== 0) return;
        const drag = dragRef.current;
        setDrag(null);
        setDimNoteIds(undefined);
        setSelectionBox(undefined);
        if (!drag) return;

        if (drag.kind === "boxSelect") {
            let preview = boxPreviewRef.current;
            if (drag.moved && pointerRef.current) {
                const nowMs =
                    playing && player ? player.visualTimeMs() : liveTimeRef.current;
                preview = computeLiveBoxSelection(
                    drawStateRef.current,
                    drag,
                    pointerRef.current,
                    nowMs,
                ).ids;
            }
            boxPreviewRef.current = undefined;
            setBoxPreviewIds(undefined);
            if (drag.moved && preview) {
                onSelect(preview);
            } else if (!drag.moved && !drag.additive && selectedIds.size > 0) {
                onSelect(new Set());
            }
            updateHover(e);
            return;
        }

        if (drag.kind === "moveGroup") {
            if (drag.moved) {
                const targetLane = laneAt(e);
                if (targetLane !== -1) {
                    const newAnchorTime = snapTime(
                        chart.timingPoints,
                        timeAt(e) - drag.grabOffsetMs,
                        snapDivisor,
                    );
                    const deltaLane = targetLane - drag.anchor.lane;
                    const deltaTime = newAnchorTime - drag.anchor.time;
                    onMoveNotes(drag.notes, deltaLane, deltaTime);
                }
            } else if (drag.narrowOnClick) {
                onSelect(new Set([drag.anchor.id]));
            }
            updateHover(e);
            return;
        }

        const t = snappedTimeAt(e);

        if (drag.kind === "singleDrag") {
            const times = snapTimesInRange(
                chart.timingPoints,
                drag.startTime,
                singleDragEndTime(drag, e),
                snapDivisor,
            );
            onPlaceRices(singleDragLanes(drag, e), times, drag.noteType);
            updateHover(e);
            return;
        }

        if (drag.kind === "resize") {
            if (drag.selectOnClick && !drag.moved) {
                onSelect(new Set([drag.note.id]));
            } else {
                onResize(drag.note.id, t, drag.holdType);
            }
            updateHover(e);
            return;
        }

        // newHold
        const start = Math.min(drag.startTime, t);
        const end = Math.max(drag.startTime, t);
        if (start >= 0) onPlace(drag.lane, start, end, drag.holdType);
        updateHover(e);
    }

    function handleContextMenu(e: MouseEv) {
        if (hideNotes || interactionLocked) return;
        e.preventDefault(); // hide the browser's own right-click menu
        const lane = laneAt(e);
        const existing =
            lane === -1 ? undefined : hitTestNote(lane, mouseYAt(e));
        const action = selectionContextAction({
            ctrlKey: e.ctrlKey || e.metaKey,
            overNote: existing !== undefined,
            selectedCount: selectedIds.size,
        });
        if (action === "delete-note" && existing) {
            onRemove(existing.id);
        } else if (action === "open-toolbar") {
            onOpenSelectionToolbar?.(e.clientX, e.clientY);
        }
    }

    return (
        <div
            ref={containerRef}
            style={{
                flex: 1,
                minHeight: 0,
                width: "100%",
                overflow: "hidden",
                background: "transparent",
            }}
        >
            <canvas
                ref={canvasRef}
                style={{
                    display: "block",
                    width: size.width,
                    height: size.height,
                    cursor:
                        rangeSelectArmed || selectionAnchor
                            ? "crosshair"
                            : cursor,
                }}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={() => {
                    const drag = dragRef.current;
                    const preview = boxPreviewRef.current;
                    boxPreviewRef.current = undefined;
                    setBoxPreviewIds(undefined);
                    if (drag?.kind === "boxSelect" && drag.moved && preview) {
                        onSelect(preview);
                    }
                    setDrag(null); // cancel an unfinished drag
                    setDimNoteIds(undefined);
                    setSelectionBox(undefined);
                    setGhosts([]);
                    setCursor("default");
                    pointerRef.current = null;
                    setPointerPx(null);
                    reportPointer(null);
                }}
                onContextMenu={handleContextMenu}
            />
        </div>
    );
}
