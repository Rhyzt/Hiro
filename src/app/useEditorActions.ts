import {
    useRef,
    useState,
    type Dispatch,
    type RefObject,
    type SetStateAction,
} from "react";
import {
    copyNotes,
    mirrorNotes,
    notesInBox,
    nudgeNotesBySnap,
    pasteNotes,
    removeNotes,
    toggleFakeNotes,
    toggleHoldType,
    type ClipboardNote,
} from "../core/edit";
import {
    chartFormat,
    isNoteTypeSupported,
    type Chart,
    type Note,
} from "../core/model";
import { formatModTimestamp } from "../core/modTimestamp";
import { swapLanes } from "../core/patterns";
import { writeClipboardText } from "../platform/clipboard";
import {
    copyReferenceSelection,
    type LoadedReferenceMap,
} from "../core/reference";
import type { Settings } from "../core/settings";
import { chartGridPoints } from "../core/smGrid";
import { smNotesInBox } from "../core/smScroll";
import { getCachedSmBeatClock } from "../core/smTiming";
import { snapTime } from "../core/timing";
import type { SelectionAnchor } from "../render/field";
import type { FieldPointer } from "../ui/Field";
import type { PlaybackClock } from "./playbackClock";
import type { UseChartSessionResult } from "./useChartSession";

export interface UseEditorActionsOptions {
    clock: PlaybackClock;
    settings: Settings;
    // Rices can go on top of LN bodies (setting on, and the format allows it)
    riceOnLn: boolean;
    isEditingLocked: () => boolean;
    edit: UseChartSessionResult["edit"];
    changeSelection: (nextIds: ReadonlySet<number>) => void;
    undoHistory: () => void;
    redoHistory: () => void;
    commitChartWithSelection: UseChartSessionResult["commitChartWithSelection"];
    recordActiveSnapIfCustom: (d?: number) => void;
    setRefSelectedIds: Dispatch<SetStateAction<ReadonlySet<number>>>;
    setSelectAnchor: Dispatch<SetStateAction<SelectionAnchor | null>>;
    // First range-select point when it was clicked in the reference pane
    setRefSelectAnchor: Dispatch<SetStateAction<SelectionAnchor | null>>;
    // Clears both the armed range-select mode and its first point
    cancelRangeSelect: () => void;
    refs: {
        chartRef: RefObject<Chart>;
        selectedIdsRef: RefObject<ReadonlySet<number>>;
        divisorRef: RefObject<number>;
        refMapRef: RefObject<LoadedReferenceMap | null>;
        refSelectedIdsRef: RefObject<ReadonlySet<number>>;
        selectAnchorRef: RefObject<SelectionAnchor | null>;
        refSelectAnchorRef: RefObject<SelectionAnchor | null>;
    };
}

export interface UseEditorActionsResult {
    clipboard: ClipboardNote[];
    clipboardRef: RefObject<ClipboardNote[]>;
    handleUndo: () => void;
    handleRedo: () => void;
    deleteSelected: () => void;
    mirrorSelected: () => void;
    swapSelectedLanes: (laneA: number, laneB: number) => void;
    nudgeSelectedBySnap: (direction: 1 | -1) => void;
    toggleSelectedHoldType: () => void;
    toggleSelectedFake: () => void;
    copySelected: () => void;
    selectEditorNotes: (ids: ReadonlySet<number>) => void;
    selectReferenceNotes: (ids: ReadonlySet<number>) => void;
    copyReferenceNotes: () => void;
    cutSelected: () => void;
    pasteAtCurrent: () => void;
    beginAnchorSelect: (point: FieldPointer) => void;
    completeAnchorSelect: (point: FieldPointer) => void;
    referenceRangeSelectPoint: (point: FieldPointer) => void;
    selectAllReferenceNotes: () => boolean;
}

function anchorOf(point: FieldPointer): SelectionAnchor {
    return {
        lane: point.lane,
        time: point.time,
        ...(point.beat !== undefined ? { beat: point.beat } : {}),
    };
}

// Notes between the two clicks of a range select: by beats when both have one
// (the notes of a warp share one time)
function notesBetween(
    chart: Chart,
    anchor: SelectionAnchor,
    point: FieldPointer,
): Note[] {
    const minLane = Math.min(anchor.lane, point.lane);
    const maxLane = Math.max(anchor.lane, point.lane);
    if (
        chart.smTiming &&
        anchor.beat !== undefined &&
        point.beat !== undefined
    ) {
        const halfBeats = point.halfBeats ?? 0;
        return smNotesInBox(
            getCachedSmBeatClock(chart.smTiming),
            chart.notes,
            minLane,
            maxLane,
            Math.min(anchor.beat, point.beat) - halfBeats,
            Math.max(anchor.beat, point.beat) - halfBeats,
            halfBeats,
        );
    }
    return notesInBox(
        chart.notes,
        minLane,
        maxLane,
        Math.min(anchor.time, point.time) - point.halfMs,
        Math.max(anchor.time, point.time) - point.halfMs,
        point.halfMs,
    );
}

export function useEditorActions(
    options: UseEditorActionsOptions,
): UseEditorActionsResult {
    const {
        clock,
        settings,
        riceOnLn,
        isEditingLocked,
        edit,
        changeSelection,
        undoHistory,
        redoHistory,
        commitChartWithSelection,
        recordActiveSnapIfCustom,
        setRefSelectedIds,
        setSelectAnchor,
        setRefSelectAnchor,
        cancelRangeSelect,
    } = options;
    const {
        chartRef,
        selectedIdsRef,
        divisorRef,
        refMapRef,
        refSelectedIdsRef,
        selectAnchorRef,
        refSelectAnchorRef,
    } = options.refs;

    const [clipboard, setClipboard] = useState<ClipboardNote[]>([]);
    const clipboardRef = useRef(clipboard);
    clipboardRef.current = clipboard;

    function handleUndo() {
        undoHistory();
        if (refSelectedIdsRef.current.size > 0) setRefSelectedIds(new Set());
    }

    function handleRedo() {
        redoHistory();
        if (refSelectedIdsRef.current.size > 0) setRefSelectedIds(new Set());
    }

    function deleteSelected() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        edit((c) => removeNotes(c, ids, c.sections), undefined, new Set());
    }

    function mirrorSelected() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        edit(
            (c) => mirrorNotes(c, ids, c.sections, riceOnLn),
            undefined,
            undefined,
            `Mirror ${ids.size} ${ids.size === 1 ? "note" : "notes"}`,
        );
    }

    function swapSelectedLanes(laneA: number, laneB: number) {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        edit(
            (c) => swapLanes(c, ids, laneA, laneB, c.sections, riceOnLn),
            undefined,
            undefined,
            `Swap K${laneA + 1} and K${laneB + 1}`,
        );
    }

    function nudgeSelectedBySnap(direction: 1 | -1) {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        const d = divisorRef.current;
        if (
            nudgeNotesBySnap(
                chartRef.current,
                ids,
                d,
                direction,
                chartRef.current.sections,
                riceOnLn,
            ) === chartRef.current
        ) {
            return;
        }
        recordActiveSnapIfCustom(d);
        edit((c) =>
            nudgeNotesBySnap(c, ids, d, direction, c.sections, riceOnLn),
        );
    }

    function toggleSelectedHoldType() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        if (!isNoteTypeSupported(chartFormat(chartRef.current), "roll")) return;
        edit((c) => toggleHoldType(c, ids, c.sections));
    }

    function toggleSelectedFake() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        const fmt = chartFormat(chartRef.current);
        if (fmt !== "sm" && fmt !== "ssc") return;
        edit((c) => toggleFakeNotes(c, ids, c.sections));
    }

    // Notes go to Hiro's own clipboard; their osu! modding timestamp goes to
    // the system clipboard, like the osu! editor does
    function copySelected() {
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        const notes = chartRef.current.notes;
        setClipboard(copyNotes(notes, ids, chartRef.current.smTiming));
        void writeClipboardText(
            formatModTimestamp(
                notes.filter((n) => ids.has(n.id)),
                chartFormat(chartRef.current) === "osu",
            ),
        );
    }

    function selectEditorNotes(ids: ReadonlySet<number>) {
        changeSelection(ids);
        if (ids.size > 0 && refSelectedIdsRef.current.size > 0) {
            setRefSelectedIds(new Set());
        }
    }

    function selectReferenceNotes(ids: ReadonlySet<number>) {
        setRefSelectedIds(ids);
        if (ids.size > 0) {
            if (selectedIdsRef.current.size > 0) changeSelection(new Set());
            cancelRangeSelect();
        }
    }

    function copyReferenceNotes() {
        const loaded = refMapRef.current;
        const ids = refSelectedIdsRef.current;
        if (!loaded || ids.size === 0) return;
        const clip = copyReferenceSelection(loaded.chart, ids);
        if (clip.length > 0) setClipboard(clip);
    }

    function cutSelected() {
        if (isEditingLocked()) return;
        const ids = selectedIdsRef.current;
        if (ids.size === 0) return;
        setClipboard(
            copyNotes(chartRef.current.notes, ids, chartRef.current.smTiming),
        );
        edit((c) => removeNotes(c, ids, c.sections), undefined, new Set());
    }

    function pasteAtCurrent() {
        if (isEditingLocked()) return;
        const items = clipboardRef.current;
        if (items.length === 0) return;
        const current = clock.getNow();
        const target = snapTime(
            chartGridPoints(chartRef.current),
            current,
            divisorRef.current,
        );
        if (target < 0) return;
        const { chart: nextChart, pastedIds } = pasteNotes(
            chartRef.current,
            items,
            target,
            chartRef.current.sections,
            { smartAdapt: settings.smartPasteAdapt, riceOnLn },
        );
        if (pastedIds.length === 0) return;
        recordActiveSnapIfCustom();
        commitChartWithSelection(nextChart, new Set(pastedIds));
    }

    function completeAnchorSelect(point: FieldPointer) {
        const anchor = selectAnchorRef.current;
        if (anchor === null) return;
        const inside = notesBetween(chartRef.current, anchor, point);
        changeSelection(new Set(inside.map((n) => n.id)));
        cancelRangeSelect();
    }

    // First click of an armed two-click range select
    function beginAnchorSelect(point: FieldPointer) {
        setRefSelectAnchor(null);
        setSelectAnchor(anchorOf(point));
    }

    // Range select inside the reference pane: the first click sets the
    // anchor, the second selects every reference note in between. Clicking
    // the other pane restarts the range there.
    function referenceRangeSelectPoint(point: FieldPointer) {
        const loaded = refMapRef.current;
        if (!loaded) return;
        const anchor = refSelectAnchorRef.current;
        if (anchor === null) {
            setSelectAnchor(null);
            setRefSelectAnchor(anchorOf(point));
            return;
        }
        const inside = notesBetween(loaded.chart, anchor, point);
        selectReferenceNotes(new Set(inside.map((n) => n.id)));
        cancelRangeSelect();
    }

    function selectAllReferenceNotes(): boolean {
        const loaded = refMapRef.current;
        if (!loaded) return false;
        cancelRangeSelect();
        selectReferenceNotes(new Set(loaded.chart.notes.map((n) => n.id)));
        return true;
    }

    return {
        clipboard,
        clipboardRef,
        handleUndo,
        handleRedo,
        deleteSelected,
        mirrorSelected,
        swapSelectedLanes,
        nudgeSelectedBySnap,
        toggleSelectedHoldType,
        toggleSelectedFake,
        copySelected,
        selectEditorNotes,
        selectReferenceNotes,
        copyReferenceNotes,
        cutSelected,
        pasteAtCurrent,
        beginAnchorSelect,
        completeAnchorSelect,
        referenceRangeSelectPoint,
        selectAllReferenceNotes,
    };
}
