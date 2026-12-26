import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
    isHoldNote,
    type Chart,
    type Note,
    type NoteType,
} from "../core/model";
import { osuTimeMs, usesWholeMsNotes } from "../core/formats/osu";
import {
    isPastSongEnd,
    lastHoldEndInSong,
    movesPastSongEnd,
} from "../core/songEnd";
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
// One rise of an AFK mapper's z's, and how often they are drawn while paused
const AFK_LOOP_MS = 3600;
const AFK_FRAME_MS = 66;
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
    isInsideBody,
    isRangeOccupied,
    isRangeOccupiedIndexed,
    noteMover,
    notesInBox,
    rangeRows,
    stackedNote,
    type StackedNote,
} from "../core/edit";
import { chartGridPoints } from "../core/smGrid";
import {
    smMoveClock,
    smSnapSpot,
    smSnapSpotsInRange,
    smSpotBeat,
    smTouchesWarp,
    smWarpClock,
    type SmPlacedBeats,
    type SmSpot,
} from "../core/smNotes";
import {
    createSmScrollFrame,
    smAxisToY,
    smBeatToY,
    smNoteBeats,
    smNotesInBox,
    smTimeToY,
    smTrackNoteAxis,
    smYToBeat,
    smYToTime,
    type SmScrollFrame,
    type SmScrollTrack,
} from "../core/smScroll";
import { svTimeToY, svYToTime, type SvScrollTrack } from "../core/svEdit";
import { selectionContextAction } from "../core/selectionMenu";

const EPS = 1;
// Extra px around a drawn note that still count as clicking it
const CLICK_PAD_PX = 3;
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

// Where the notes of these ghosts will land: on the whole ms of a .osu / .qua
// (see usesWholeMsNotes) and inside the song (see keepNotesInSong)
function ghostsAsPlaced(
    raw: FieldGhost[],
    chart: Chart,
    songEndMs: number,
): FieldGhost[] {
    const ghosts = usesWholeMsNotes(chart) ? osuWholeMsGhosts(raw) : raw;
    if (
        !ghosts.some((g) => isPastSongEnd(g.release ?? g.time, songEndMs))
    ) {
        return ghosts;
    }
    return ghosts.map((g) => {
        if (isPastSongEnd(g.time, songEndMs)) return { ...g, invalid: true };
        if (g.release === undefined || !isPastSongEnd(g.release, songEndMs)) {
            return g;
        }
        return { ...g, release: lastHoldEndInSong(chart, songEndMs) };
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
            x.beat !== y.beat ||
            x.releaseBeat !== y.releaseBeat ||
            x.noteType !== y.noteType ||
            x.at?.x !== y.at?.x ||
            x.at?.y !== y.at?.y ||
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
type CursorKind = "default" | "grab" | "grabbing" | "ns-resize" | "pointer";

type DragState =
    | {
          kind: "moveGroup";
          anchor: Note;
          notes: Note[];
          ids: Set<number>;
          grabOffsetMs: number;
          // The same in beats, on a chart with StepMania warps
          grabOffsetBeats?: number;
          startX: number;
          startY: number;
          moved: boolean;
          narrowOnClick: boolean;
          // Last previewed offset: an unchanged offset skips the collision check
          lastDelta?: { lane: number; time: number; beats?: number };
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
          start: SmSpot;
          noteType: "rice" | "mine" | "lift";
      }
    | {
          kind: "newHold";
          lane: number;
          start: SmSpot;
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
    // Kept at the current width (px) of the pane
    paneWidthRef?: RefObject<number | undefined>;
    // Length of the song (0: no song): ghosts past it show as not placeable
    songEndMs?: number;
    // Field center as a fraction of the pane width (0.5 = centered)
    fieldAnchor?: number;
    player?: Player;
    playing?: boolean;
    snapColors?: SnapColorConfig;
    coarseSnapOpacity?: number;
    showTimingLines?: boolean;
    // Rices can go on top of LN bodies
    riceOnLn?: boolean;
    // The placement ghost follows the mouse instead of the snap (only the
    // ghost: notes land on the snap either way)
    freeGhost?: boolean;
    fieldOpacity?: number;
    spectrogram?: SpectrogramRenderState;
    sections?: readonly ChartSection[];
    sectionLabelFontSize?: number;
    svTrack?: SvScrollTrack;
    // StepMania charts: by beats, or by time with their warps open (svTrack is
    // not used then)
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
        // Beats of the ends, when one is on a StepMania warp
        at?: SmPlacedBeats,
    ) => void;
    // One or more columns (Ctrl+drag grid fill) × the snapped times
    onPlaceRices: (
        lanes: number[],
        spots: SmSpot[],
        noteType?: "rice" | "mine" | "lift",
    ) => void;
    onResize: (
        id: number,
        releaseTime: number,
        holdType?: "ln" | "roll",
        // Beat of the new end, on a chart with StepMania warps
        releaseBeat?: number,
    ) => void;
    // Rice tool: click on the head of a hold
    onConvertToRice: (id: number) => void;
    // `origins`: the moved notes as they were when the drag started (the
    // move lands relative to them, see moveNotesFrom)
    onMoveNotes: (
        origins: readonly Note[],
        deltaLane: number,
        deltaTime: number,
        // The same shift in beats, on a chart with StepMania warps
        deltaBeats?: number,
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

// Two snapped spots in order. `at` is set when one is on a StepMania warp.
interface SpotRange {
    start: number;
    end: number;
    isTap: boolean;
    at?: SmPlacedBeats;
}

// Ghost covering the range between two snapped spots. If both are the same
// one, it is a plain single-note ghost.
function rangeGhost(
    lane: number,
    range: SpotRange,
    invalid: boolean,
    holdType: "ln" | "roll" = "ln",
): FieldGhost {
    return {
        lane,
        time: range.start,
        release: range.isTap ? undefined : range.end,
        beat: range.at?.beat,
        releaseBeat: range.isTap ? undefined : range.at?.endBeat,
        noteType: range.isTap ? "rice" : holdType,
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
    extraGhosts: rawExtraGhosts,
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
    paneWidthRef,
    songEndMs = 0,
    fieldAnchor,
    player,
    playing = false,
    snapColors,
    coarseSnapOpacity,
    showTimingLines = true,
    riceOnLn = false,
    freeGhost = false,
    fieldOpacity = 0.84,
    spectrogram,
    breakConflictIndices,
    onSelect,
    onPlace,
    onPlaceRices,
    onResize,
    onConvertToRice,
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
    // `endMs`: 0 for a group being moved, which is refused as a whole
    function setGhosts(raw: FieldGhost[], endMs: number = songEndMs) {
        const next = ghostsAsPlaced(raw, chart, endMs);
        if (sameGhosts(ghostsRef.current, next)) return;
        ghostsRef.current = next;
        requestCanvasRedraw();
    }
    const extraGhosts = useMemo(
        () =>
            rawExtraGhosts && ghostsAsPlaced(rawExtraGhosts, chart, songEndMs),
        [rawExtraGhosts, chart, songEndMs],
    );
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
        const axis = smTrackNoteAxis(frame.track, note);
        const toY = (pos: number) =>
            smAxisToY(frame, pos, pxPerMs, layout.hitY, upscroll);
        return { head: toY(axis.head), tail: toY(axis.tail) };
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
                if (paneWidthRef) paneWidthRef.current = width;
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
        coarseSnapOpacity,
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
        coarseSnapOpacity,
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
                coarseSnapOpacity: st.coarseSnapOpacity,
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
        const now = performance.now();
        return smoothed.map((c) => ({
            ...c,
            ...(c.afk
                ? { afkPhase: (now % AFK_LOOP_MS) / AFK_LOOP_MS }
                : {}),
            ...(labelMode === "picture" && c.avatar !== undefined
                ? { image: avatarImage(c.avatar) }
                : {}),
        }));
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
        let afkTimer = 0;
        const tick = () => {
            frame = 0;
            window.clearTimeout(afkTimer);
            redrawRef.current();
            const now = performance.now();
            if (
                smootherRef.current?.isAnimating(now) ||
                (pingsRef.current?.active(now).length ?? 0) > 0
            ) {
                frame = requestAnimationFrame(tick);
            } else if (
                presenceRef.current?.snapshot().cursors.some((c) => c.afk)
            ) {
                // The AFK marks move slowly: a few frames per second do
                afkTimer = window.setTimeout(wake, AFK_FRAME_MS);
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
            window.clearTimeout(afkTimer);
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
        coarseSnapOpacity,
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

    // So does an edit (the note just placed is under the mouse) and toggling
    // these with a key
    useEffect(() => {
        refreshHover();
    }, [chart, riceOnLn, freeGhost]);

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
    // Only notes inside the ranges drawField draws can be under the mouse.
    // `riceFirst`: a rice right under the mouse goes before the LN it is on.
    function hitTestNote(
        lane: number,
        mouseY: number,
        riceFirst: boolean = false,
    ): Note | undefined {
        if (lane < 0 || lane >= chart.keyCount) return undefined;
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

            if (visualOutDist > CLICK_PAD_PX && !inTailZone) return;

            let score: number;
            if (visualOutDist === 0) {
                const distHead = Math.abs(mouseY - headCenter);
                const distTail = tailMetrics
                    ? Math.abs(mouseY - tailMetrics.center)
                    : Infinity;
                score = Math.min(distHead, distTail);
                if (riceFirst && n.type === "rice") score -= size.height;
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

    // On the drawn head of a hold (not its body or tail)
    function isOnHoldHeadPx(note: Note, mouseY: number): boolean {
        if (!isHoldNote(note)) return false;
        const { head: yHead } = noteYs(note);
        if (!Number.isFinite(yHead)) return false;
        const headH = visualHeadHeight(note.lane, note.type);
        const headTop = upscroll ? yHead : yHead - headH;
        return (
            mouseY >= headTop - CLICK_PAD_PX &&
            mouseY <= headTop + headH + CLICK_PAD_PX
        );
    }

    // What a click of the current tool does on a note already there: the Rice
    // tool turns a hold into a rice from its head and, with `riceOnLn`, puts a
    // rice on its body
    function placeActionOn(
        existing: Note,
        spot: SmSpot,
        mouseY: number,
    ): "convert" | "place" | "none" {
        if (mode !== "rice" || !isHoldNote(existing)) return "none";
        if (isOnHoldHeadPx(existing, mouseY)) {
            return isNoteLocked(sections, existing) ? "none" : "convert";
        }
        const free =
            riceOnLn &&
            isInsideBody(spot.time, existing.time, existing.release) &&
            !isRangeOccupied(
                chart.notes,
                existing.lane,
                spot.time,
                spot.time,
                undefined,
                undefined,
                "rice",
            );
        return free ? "place" : "none";
    }

    // Null without StepMania warps: the time says it all then
    const warpClock = smWarpClock(chart.smTiming);
    const grid = chartGridPoints(chart);

    // Snap line closest to a height of the canvas
    function snappedSpotAtY(y: number): SmSpot {
        const time = mapYToTime(y);
        const beat = warpClock ? mapYToBeat(y) : undefined;
        return warpClock && beat !== undefined
            ? smSnapSpot(warpClock, grid, snapDivisor, time, beat)
            : { time: snapTime(grid, time, snapDivisor) };
    }

    function snappedSpotAt(e: MouseEv): SmSpot {
        return snappedSpotAtY(mouseYAt(e));
    }

    // Range between two spots, in any order
    function spotRange(a: SmSpot, b: SmSpot): SpotRange {
        if (!warpClock || (a.beat === undefined && b.beat === undefined)) {
            const start = Math.min(a.time, b.time);
            const end = Math.max(a.time, b.time);
            return { start, end, isTap: end - start < EPS };
        }
        const beatA = smSpotBeat(warpClock, a);
        const beatB = smSpotBeat(warpClock, b);
        const [first, last] = beatA <= beatB ? [a, b] : [b, a];
        return {
            start: first.time,
            end: Math.max(first.time, last.time),
            isTap: Math.abs(beatA - beatB) < 1e-3,
            at: {
                beat: Math.min(beatA, beatB),
                endBeat: Math.max(beatA, beatB),
            },
        };
    }

    function isSpotRangeOccupied(
        lane: number,
        range: SpotRange,
        excludeId?: number,
        stacked?: StackedNote,
    ): boolean {
        return isRangeOccupied(
            chart.notes,
            lane,
            range.start,
            range.end,
            excludeId,
            rangeRows(chart, range.start, range.end, range.at),
            stacked,
        );
    }

    // How far a drag moves its notes: the snapped place of the grabbed one
    function dragDelta(
        drag: Extract<DragState, { kind: "moveGroup" }>,
        e: MouseEv,
    ): { time: number; beats?: number } {
        const beat = warpClock ? mapYToBeat(mouseYAt(e)) : undefined;
        if (
            !warpClock ||
            beat === undefined ||
            drag.grabOffsetBeats === undefined
        ) {
            const target = snapTime(
                grid,
                timeAt(e) - drag.grabOffsetMs,
                snapDivisor,
            );
            const time = target - drag.anchor.time;
            // Stops and delays: the group moves by beats around them
            const clock = smMoveClock(chart.smTiming);
            if (!clock) return { time };
            return {
                time,
                beats:
                    smSpotBeat(clock, { time: target }) -
                    smNoteBeats(clock, drag.anchor).head,
            };
        }
        const raw = beat - drag.grabOffsetBeats;
        const spot = smSnapSpot(
            warpClock,
            grid,
            snapDivisor,
            warpClock.beatToMs(raw),
            raw,
        );
        return {
            time: spot.time - drag.anchor.time,
            beats:
                smSpotBeat(warpClock, spot) -
                smNoteBeats(warpClock, drag.anchor).head,
        };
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
    function singleDragEnd(
        drag: Extract<DragState, { kind: "singleDrag" }>,
        e: MouseEv,
    ): SmSpot {
        return e.ctrlKey || e.metaKey ? snappedSpotAt(e) : drag.start;
    }

    // Every snap line between two spots
    function spotsBetween(a: SmSpot, b: SmSpot): SmSpot[] {
        if (warpClock) {
            return smSnapSpotsInRange(warpClock, grid, snapDivisor, a, b);
        }
        return snapTimesInRange(grid, a.time, b.time, snapDivisor).map(
            (time) => ({ time }),
        );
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
        start: SmSpot,
        end: SmSpot,
        noteType: "rice" | "mine" | "lift",
    ): FieldGhost[] {
        const spots = spotsBetween(start, end);
        const index = getLaneIndex(chart.notes);
        const stacked = stackedNote(noteType, riceOnLn);
        const ghosts: FieldGhost[] = [];
        for (const lane of lanes) {
            for (const { time: t, beat } of spots) {
                if (
                    t >= 0 &&
                    !isTimeLocked(sections, t) &&
                    !isRangeOccupiedIndexed(
                        index,
                        lane,
                        t,
                        t,
                        undefined,
                        rangeRows(chart, t, t, { beat }),
                        stacked,
                    )
                ) {
                    ghosts.push({ lane, time: t, beat, noteType });
                }
            }
        }
        return ghosts;
    }

    function resizeGhost(
        note: Note,
        target: SmSpot,
        holdType: "ln" | "roll",
    ): FieldGhost {
        const head = warpClock ? smNoteBeats(warpClock, note).head : 0;
        const targetBeat = warpClock ? smSpotBeat(warpClock, target) : 0;
        const onWarp =
            warpClock !== null &&
            smTouchesWarp(warpClock, head, Math.max(head, targetBeat));
        const beat = onWarp ? head : undefined;
        if (onWarp ? targetBeat <= head : target.time - note.time < EPS) {
            return { lane: note.lane, time: note.time, beat, noteType: "rice" };
        }
        const range: SpotRange = {
            start: note.time,
            end: Math.max(note.time, target.time),
            isTap: false,
            ...(onWarp ? { at: { beat: head, endBeat: targetBeat } } : {}),
        };
        const invalid =
            isRangeLocked(sections, range.start, range.end) ||
            isSpotRangeOccupied(
                note.lane,
                range,
                note.id,
                stackedNote(holdType, riceOnLn),
            );
        return rangeGhost(note.lane, range, invalid, holdType);
    }

    function resizeTo(id: number, spot: SmSpot, holdType: "ln" | "roll") {
        onResize(
            id,
            spot.time,
            holdType,
            warpClock ? smSpotBeat(warpClock, spot) : undefined,
        );
    }

    // Ghost of the note a click would place on `spot`, shown only where one
    // fits. A free ghost stays under the mouse all over the lanes instead.
    function setPlacementGhost(
        lane: number,
        spot: SmSpot,
        px: { x: number; y: number },
        noteType: NoteType,
        placeable: boolean,
    ) {
        const ghost: FieldGhost = {
            lane,
            time: spot.time,
            beat: spot.beat,
            noteType,
            invalid: spot.time < 0 || isTimeLocked(sections, spot.time),
        };
        if (freeGhost) {
            setGhosts([{ ...ghost, at: px }]);
            return;
        }
        // The closest snap may be on a note the mouse is not over, such as
        // the release of the LN right before it
        const fits =
            placeable &&
            spot.time >= 0 &&
            !isSpotRangeOccupied(
                lane,
                spotRange(spot, spot),
                undefined,
                newNoteStacked(noteType, true),
            );
        setGhosts(fits ? [ghost] : []);
    }

    // A hold tool places a rice when it is not dragged
    function newNoteStacked(
        noteType: NoteType,
        isTap: boolean,
    ): StackedNote | undefined {
        const isHold = noteType === "ln" || noteType === "roll";
        return stackedNote(isHold && isTap ? "rice" : noteType, riceOnLn);
    }

    function isNewHoldInvalid(
        lane: number,
        range: SpotRange,
        holdType: "ln" | "roll",
    ): boolean {
        return (
            range.start < 0 ||
            isRangeLocked(sections, range.start, range.end) ||
            isSpotRangeOccupied(
                lane,
                range,
                undefined,
                newNoteStacked(holdType, range.isTap),
            )
        );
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
            const spot = snappedSpotAtY(mouseY);
            const action = existing
                ? placeActionOn(existing, spot, mouseY)
                : "place";
            setPlacementGhost(lane, spot, px, mode, action === "place");
            setCursor(action === "convert" ? "pointer" : "default");
            return;
        }

        // LN / Roll mode
        setPlacementGhost(lane, snappedSpotAtY(mouseY), px, mode, !existing);
        if (existing) {
            const canResize =
                !isNoteLocked(sections, existing) &&
                (existing.type === "rice" || isOnLnTailPx(existing, mouseY));
            setCursor(canResize ? "ns-resize" : "default");
        } else {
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
                const grabBeat = warpClock ? mapYToBeat(mouseY) : undefined;
                setDrag({
                    kind: "moveGroup",
                    anchor: existing,
                    notes,
                    ids: movableIds,
                    grabOffsetMs,
                    ...(warpClock && grabBeat !== undefined
                        ? {
                              grabOffsetBeats:
                                  grabBeat -
                                  smNoteBeats(warpClock, existing).head,
                          }
                        : {}),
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
            const start = snappedSpotAtY(mouseY);
            if (existing) {
                const action = placeActionOn(existing, start, mouseY);
                // Ctrl is for filling, not for converting
                if (action === "convert" && !e.ctrlKey && !e.metaKey) {
                    onConvertToRice(existing.id);
                    setCursor("default");
                }
                if (action !== "place") return;
            }
            if (start.time < 0) return;
            if (isTimeLocked(sections, start.time)) return;
            setDrag({
                kind: "singleDrag",
                lane,
                endLane: lane,
                start,
                noteType: mode,
            });
            setGhosts(singleDragGhosts([lane], start, start, mode));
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
                setGhosts([resizeGhost(existing, snappedSpotAt(e), holdType)]);
                setCursor("ns-resize");
            }
            return;
        }

        const start = snappedSpotAtY(mouseY);
        if (start.time < 0) return;
        if (isTimeLocked(sections, start.time)) return;
        setDrag({
            kind: "newHold",
            lane,
            start,
            holdType: activeHoldType,
        });
        setGhosts([
            {
                lane,
                ...start,
                noteType: activeHoldType,
                invalid: isNewHoldInvalid(
                    lane,
                    spotRange(start, start),
                    activeHoldType,
                ),
            },
        ]);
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
            const deltaLane = targetLane - drag.anchor.lane;
            const { time: deltaTime, beats: deltaBeats } = dragDelta(drag, e);
            if (
                drag.lastDelta &&
                drag.lastDelta.lane === deltaLane &&
                drag.lastDelta.time === deltaTime &&
                drag.lastDelta.beats === deltaBeats
            ) {
                return;
            }
            drag.lastDelta = {
                lane: deltaLane,
                time: deltaTime,
                beats: deltaBeats,
            };
            const move = noteMover(
                chart,
                drag.ids,
                deltaLane,
                deltaTime,
                deltaBeats,
            );
            const invalid =
                !canMoveNotes(
                    chart,
                    drag.ids,
                    deltaLane,
                    deltaTime,
                    sections,
                    deltaBeats,
                    riceOnLn,
                ) || movesPastSongEnd(drag.notes, move, songEndMs);

            setGhosts(
                drag.notes.map((n) => {
                    const moved = move(n);
                    const beats = warpClock
                        ? smNoteBeats(warpClock, moved)
                        : null;
                    const onWarp =
                        warpClock !== null &&
                        beats !== null &&
                        smTouchesWarp(warpClock, beats.head, beats.tail);
                    return {
                        lane: moved.lane,
                        time: moved.time,
                        release: isHoldNote(moved) ? moved.release : undefined,
                        ...(onWarp
                            ? { beat: beats.head, releaseBeat: beats.tail }
                            : {}),
                        noteType: n.type,
                        invalid,
                    };
                }),
                0,
            );
            return;
        }

        if (drag.kind === "singleDrag") {
            setGhosts(
                singleDragGhosts(
                    singleDragLanes(drag, e),
                    drag.start,
                    singleDragEnd(drag, e),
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
                resizeGhost(drag.note, snappedSpotAt(e), drag.holdType),
            ]);
            return;
        }

        // newHold
        const range = spotRange(drag.start, snappedSpotAt(e));
        const invalid = isNewHoldInvalid(drag.lane, range, drag.holdType);
        setGhosts([rangeGhost(drag.lane, range, invalid, drag.holdType)]);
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
                    const deltaLane = targetLane - drag.anchor.lane;
                    const delta = dragDelta(drag, e);
                    onMoveNotes(drag.notes, deltaLane, delta.time, delta.beats);
                }
            } else if (drag.narrowOnClick) {
                onSelect(new Set([drag.anchor.id]));
            }
            updateHover(e);
            return;
        }

        const spot = snappedSpotAt(e);

        if (drag.kind === "singleDrag") {
            const spots = spotsBetween(drag.start, singleDragEnd(drag, e));
            onPlaceRices(singleDragLanes(drag, e), spots, drag.noteType);
            updateHover(e);
            return;
        }

        if (drag.kind === "resize") {
            if (drag.selectOnClick && !drag.moved) {
                onSelect(new Set([drag.note.id]));
            } else {
                resizeTo(drag.note.id, spot, drag.holdType);
            }
            updateHover(e);
            return;
        }

        // newHold
        const range = spotRange(drag.start, spot);
        if (range.start >= 0) {
            onPlace(
                drag.lane,
                range.start,
                range.end,
                drag.holdType,
                range.at,
            );
        }
        updateHover(e);
    }

    function handleContextMenu(e: MouseEv) {
        if (hideNotes || interactionLocked) return;
        e.preventDefault(); // hide the browser's own right-click menu
        const lane = laneAt(e);
        const existing =
            lane === -1 ? undefined : hitTestNote(lane, mouseYAt(e), true);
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
