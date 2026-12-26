import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type Dispatch,
    type RefObject,
    type SetStateAction,
} from "react";
import {
    addNote,
    isRangeOccupied,
    rangeRows,
    stackedNote,
    noteAtTime,
    removeNote,
    toggleNote,
    type ClipboardNote,
} from "../core/edit";
import { editorEscapeStep } from "../core/editorEscape";
import {
    keyLabel,
    laneForKey,
    matchesShortcut,
    sameCombo,
    type ShortcutAction,
    type ShortcutCombo,
} from "../core/keybinds";
import type { Chart, NoteType } from "../core/model";
import {
    isNoteLocked,
    isRangeLocked,
    isTimeLocked,
    type ChartSection,
} from "../core/sections";
import { stepRateOnGrid, type Settings } from "../core/settings";
import { snapForKeyEvent, type SnapKeybind } from "../core/snapKeybinds";
import { chartGridPoints } from "../core/smGrid";
import { snapTime } from "../core/timing";
import {
    nextBookmark,
    prevBookmark,
    toggleBookmark,
} from "../core/timelineOverview";
import { installBrowserGuard } from "../platform/browserGuard";
import type { FieldGhost, SelectionAnchor } from "../render/field";
import type { ToolMode } from "../ui/Field";
import {
    EMPTY_GHOSTS,
    EMPTY_LANES,
    type AppView,
    type EditorSideMode,
} from "./storage";
import { isModalLayerOpen, modalLayerCount } from "./modalLayer";
import type { PlaybackClock } from "./playbackClock";
import { usePlaybackSelector } from "./playbackTime";
import type { UseChartSessionResult } from "./useChartSession";

export interface UseEditorShortcutsOptions {
    settings: Settings;
    // Rices can go on top of LN bodies (setting on, and the format allows it)
    riceOnLn: boolean;
    chart: Chart;
    sections: readonly ChartSection[];
    clock: PlaybackClock;
    divisor: number;
    mode: ToolMode;
    // Values watched by the held-lanes reset effect
    playing: boolean;
    optionsOpen: boolean;
    keybinds: string[];
    // The snap keys that work (see activeSnapKeybinds)
    snapKeybinds: readonly SnapKeybind[];

    refs: {
        viewRef: RefObject<AppView>;
        sideModeRef: RefObject<EditorSideMode>;
        shortcutsRef: RefObject<Record<ShortcutAction, ShortcutCombo | null>>;
        keybindsRef: RefObject<string[]>;
        playingRef: RefObject<boolean>;
        chartRef: RefObject<Chart>;
        divisorRef: RefObject<number>;
        modeRef: RefObject<ToolMode>;
        allowedNoteTypesRef: RefObject<readonly NoteType[]>;
        selectedIdsRef: RefObject<ReadonlySet<number>>;
        refSelectedIdsRef: RefObject<ReadonlySet<number>>;
        clipboardRef: RefObject<ClipboardNote[]>;
        selectAnchorRef: RefObject<SelectionAnchor | null>;
        // Pane that received the last click (Select All targets it)
        activePaneRef: RefObject<"editor" | "reference">;
        notesHiddenRef: RefObject<boolean>;
        playfieldHiddenRef: RefObject<boolean>;
        // Layout customize mode: Esc leaves it and note placement is locked
        customizingRef: RefObject<boolean>;
        rangeSelectArmedRef: RefObject<boolean>;
        selectionToolbarOpenRef: RefObject<boolean>;
        optionsOpenRef: RefObject<boolean>;
        commandPaletteOpenRef: RefObject<boolean>;
        saveRef: RefObject<() => Promise<boolean>>;
    };

    // Open modals are tracked by the modal layer stack (app/modalLayer.ts)
    modals: {
        isVolumeHudHovered: () => boolean;
    };

    actions: {
        setOptionsOpen: Dispatch<SetStateAction<boolean>>;
        setCommandPaletteOpen: Dispatch<SetStateAction<boolean>>;
        setPlayfieldHidden: Dispatch<SetStateAction<boolean>>;
        setNotesHidden: Dispatch<SetStateAction<boolean>>;
        armRangeSelect: () => void;
        cancelRangeSelect: () => void;
        closeSelectionToolbar: () => void;
        exitCustomize: () => void;
        setMode: Dispatch<SetStateAction<ToolMode>>;
        // Snap changes go through the app: on .sm / .ssc a snap StepMania
        // cannot store asks to insert a BPM segment
        requestSnap: (divisor: number) => void;
        // Must only read refs: the wheel listener keeps the first render's copy
        cycleSnap: (direction: 1 | -1) => void;
        setRefSelectedIds: Dispatch<SetStateAction<ReadonlySet<number>>>;
        isEditingLocked: () => boolean;
        requestNewChart: () => void;
        edit: UseChartSessionResult["edit"];
        changeSelection: (nextIds: ReadonlySet<number>) => void;
        recordActiveSnapIfCustom: (d?: number) => void;
        deleteSelected: () => void;
        copySelected: () => void;
        copyReferenceNotes: () => void;
        // Returns false when no reference map is loaded
        selectAllReferenceNotes: () => boolean;
        cutSelected: () => void;
        pasteAtCurrent: () => void;
        mirrorSelected: () => void;
        nudgeSelectedBySnap: (direction: 1 | -1) => void;
        toggleSelectedHoldType: () => void;
        toggleSelectedFake: () => void;
        handleUndo: () => void;
        handleRedo: () => void;
        togglePlay: () => void;
        scrollStep: (direction: 1 | -1) => void;
        setPlaybackRate: (rate: number) => void;
        togglePreservePitch: () => void;
        // Minimap of the editor pane in use (alone / split)
        toggleEditorMinimap: () => void;
        toggleRiceOnLn: () => void;
        toggleFreeGhost: () => void;
        setPreviewHere: () => void;
        seek: (ms: number) => void;
        seekToEnd: () => void;
        jumpTimingPoint: (direction: -1 | 1) => void;
        zoomStep: (direction: 1 | -1) => void;
        startPlaytest: (fromMs: number) => void;
        toggleReferenceMode: () => void;
        toggleReferenceSync: () => void;
        requestCloseMap: () => void;
        navigateTo: (next: AppView) => void;
        // Collab: a ping where the mouse is (or at the current time)
        collabPing: () => void;
    };
}

export interface UseEditorShortcutsResult {
    keyboardMode: boolean;
    setKeyboardMode: Dispatch<SetStateAction<boolean>>;
    clearHeldLanes: () => void;
    keyboardKeyLabels: string[] | undefined;
    keyboardGhosts: FieldGhost[];
    activeLanes: number[];
}

export function useEditorShortcuts(
    options: UseEditorShortcutsOptions,
): UseEditorShortcutsResult {
    const {
        settings,
        riceOnLn,
        chart,
        sections,
        clock,
        divisor,
        mode,
        playing,
        optionsOpen,
        keybinds,
        snapKeybinds,
    } = options;
    const {
        viewRef,
        sideModeRef,
        shortcutsRef,
        keybindsRef,
        playingRef,
        chartRef,
        divisorRef,
        modeRef,
        allowedNoteTypesRef,
        selectedIdsRef,
        refSelectedIdsRef,
        clipboardRef,
        selectAnchorRef,
        activePaneRef,
        notesHiddenRef,
        playfieldHiddenRef,
        customizingRef,
        rangeSelectArmedRef,
        selectionToolbarOpenRef,
        optionsOpenRef,
        commandPaletteOpenRef,
        saveRef,
    } = options.refs;
    const { isVolumeHudHovered } = options.modals;
    const {
        setOptionsOpen,
        setCommandPaletteOpen,
        setPlayfieldHidden,
        setNotesHidden,
        armRangeSelect,
        cancelRangeSelect,
        closeSelectionToolbar,
        exitCustomize,
        setMode,
        requestSnap,
        cycleSnap,
        setRefSelectedIds,
        isEditingLocked,
        requestNewChart,
        edit,
        changeSelection,
        recordActiveSnapIfCustom,
        deleteSelected,
        copySelected,
        copyReferenceNotes,
        selectAllReferenceNotes,
        cutSelected,
        pasteAtCurrent,
        mirrorSelected,
        nudgeSelectedBySnap,
        toggleSelectedHoldType,
        toggleSelectedFake,
        handleUndo,
        handleRedo,
        togglePlay,
        scrollStep,
        setPlaybackRate,
        togglePreservePitch,
        toggleEditorMinimap,
        toggleRiceOnLn,
        toggleFreeGhost,
        setPreviewHere,
        seek,
        seekToEnd,
        jumpTimingPoint,
        zoomStep,
        startPlaytest,
        toggleReferenceMode,
        toggleReferenceSync,
        requestCloseMap,
        navigateTo,
        collabPing,
    } = options.actions;

    const [keyboardMode, setKeyboardMode] = useState(false);
    const keyboardModeRef = useRef(keyboardMode);
    keyboardModeRef.current = keyboardMode;

    // Lanes currently held down while paused: lane -> start time (ms)
    const [heldLanes, setHeldLanes] = useState<Record<number, number>>({});
    const heldLanesRef = useRef<Record<number, number>>({});

    function clearHeldLanes() {
        if (Object.keys(heldLanesRef.current).length === 0) return;
        heldLanesRef.current = {};
        setHeldLanes({});
    }

    // Live preview for lanes currently held down in keyboard mode (stable refs when empty)
    const keyboardKeyLabels = useMemo(
        () => (keyboardMode ? keybinds.map(keyLabel) : undefined),
        [keyboardMode, keybinds],
    );
    const heldLaneEntries = useMemo(
        () => Object.entries(heldLanes),
        [heldLanes],
    );
    // Subscribes to the playback time only while lanes are held, so App does
    // not re-render on every published time
    const holdingLanes = heldLaneEntries.length > 0;
    const snappedNow = usePlaybackSelector(
        (t) =>
            holdingLanes ? snapTime(chartGridPoints(chart), t, divisor) : 0,
        clock,
    );
    const keyboardGhosts: FieldGhost[] = useMemo(() => {
        if (heldLaneEntries.length === 0) return EMPTY_GHOSTS;
        return heldLaneEntries.map(([laneKey, startTime]) => {
            const lane = Number(laneKey);
            const start = Math.min(startTime, snappedNow);
            const end = Math.max(startTime, snappedNow);
            const noteType =
                end - start < 1 ? "rice" : mode === "roll" ? "roll" : "ln";
            const invalid =
                start < 0 ||
                isRangeLocked(sections, start, end) ||
                isRangeOccupied(
                    chart.notes,
                    lane,
                    start,
                    end,
                    undefined,
                    rangeRows(chart, start, end),
                    stackedNote(noteType, riceOnLn),
                );
            return {
                lane,
                time: start,
                release: end - start < 1 ? undefined : end,
                noteType,
                invalid,
            };
        });
    }, [
        heldLaneEntries,
        snappedNow,
        sections,
        chart.notes,
        chart.smTiming,
        mode,
        riceOnLn,
    ]);
    const activeLanes = useMemo(
        () =>
            heldLaneEntries.length === 0
                ? EMPTY_LANES
                : heldLaneEntries.map(([laneKey]) => Number(laneKey)),
        [heldLaneEntries],
    );

    // Cancel pending keyboard holds if mode changes, playback starts, modal opens, or keybinds change
    useEffect(() => {
        clearHeldLanes();
    }, [keyboardMode, playing, chart.keyCount, optionsOpen, keybinds]);

    // Shift + Wheel cycles common snaps (1/1..1/32) anywhere in the editor
    useEffect(() => {
        let accumulated = 0;
        function onShiftWheel(e: WheelEvent) {
            if (viewRef.current !== "editor") return;
            if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
            if (
                isVolumeHudHovered() ||
                (e.target as HTMLElement | null)?.closest?.(".volume-hud")
            ) {
                return;
            }
            // Windows/Chromium often maps Shift+Wheel to deltaX
            const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
            if (delta === 0) return;

            e.preventDefault();
            e.stopPropagation();
            accumulated += delta;
            while (Math.abs(accumulated) >= 100) {
                const dir: 1 | -1 = accumulated < 0 ? 1 : -1;
                cycleSnap(dir);
                accumulated -= Math.sign(accumulated) * 100;
            }
        }
        window.addEventListener("wheel", onShiftWheel, {
            passive: false,
            capture: true,
        });
        return () =>
            window.removeEventListener("wheel", onShiftWheel, {
                capture: true,
            });
    }, []);

    function isTextInput(target: HTMLElement): boolean {
        if (target.tagName === "TEXTAREA") return true;
        if (target.tagName !== "INPUT") return false;
        const type = (target as HTMLInputElement).type;
        return type !== "checkbox" && type !== "range" && type !== "button";
    }

    function isBoundToAny(
        e: KeyboardEvent,
        sc: Record<ShortcutAction, ShortcutCombo | null>,
    ): boolean {
        // The Library Explorer's own keys are free in the editor
        const inEditor = { ...sc, libraryPreview: null };
        for (const combo of Object.values(inEditor)) {
            if (matchesShortcut(e, combo)) return true;
        }
        return snapForKeyEvent(e, snapKeybinds) !== null;
    }

    // Map and reference selections, and a pending range select
    function clearSelection() {
        cancelRangeSelect();
        changeSelection(new Set());
        setRefSelectedIds(new Set());
    }

    function onKeyDown(e: KeyboardEvent) {
        // Options and the Command Palette are modal layers too, but their own
        // shortcut toggles them, so only a layer beyond them blocks it
        const ownLayers =
            (optionsOpenRef.current ? 1 : 0) +
            (commandPaletteOpenRef.current ? 1 : 0);
        const otherModalOpen =
            modalLayerCount() > ownLayers ||
            sideModeRef.current === "playtest";

        if (
            !otherModalOpen &&
            !commandPaletteOpenRef.current &&
            !e.defaultPrevented &&
            matchesShortcut(e, shortcutsRef.current.openOptions)
        ) {
            e.preventDefault();
            setOptionsOpen((openNow) => !openNow);
            return;
        }

        if (
            !otherModalOpen &&
            !optionsOpenRef.current &&
            !e.defaultPrevented &&
            matchesShortcut(e, shortcutsRef.current.commandPalette)
        ) {
            e.preventDefault();
            setCommandPaletteOpen((openNow) => !openNow);
            return;
        }

        if (
            otherModalOpen ||
            optionsOpenRef.current ||
            commandPaletteOpenRef.current ||
            e.defaultPrevented
        ) {
            return;
        }

        const target = e.target as HTMLElement;
        const inText = isTextInput(target);
        const sc = shortcutsRef.current;

        const match = (
            action: ShortcutAction,
            allowModifiedInText = false,
        ): boolean => {
            const combo = sc[action];
            if (!combo || !matchesShortcut(e, combo)) return false;
            if (inText) {
                return allowModifiedInText && Boolean(combo.ctrl || combo.alt);
            }
            return true;
        };

        // Global shortcuts (work from Home, Library Explorer, and Editor
        if (match("newChart", true)) {
            e.preventDefault();
            requestNewChart();
            return;
        }

        if (viewRef.current !== "editor") return;

        // Toggle keyboard placement mode
        if (match("toggleKeyboardMode")) {
            e.preventDefault();
            target.blur();
            setKeyboardMode((on) => !on);
            return;
        }

        if (match("toggleHidePlayfield")) {
            e.preventDefault();
            target.blur();
            setPlayfieldHidden((hidden) => {
                const next = !hidden;
                if (next) {
                    clearHeldLanes();
                    cancelRangeSelect();
                }
                return next;
            });
            return;
        }

        if (match("toggleMinimap")) {
            e.preventDefault();
            target.blur();
            toggleEditorMinimap();
            return;
        }

        if (match("toggleRiceOnLn")) {
            e.preventDefault();
            target.blur();
            toggleRiceOnLn();
            return;
        }

        if (match("toggleFreeGhost")) {
            e.preventDefault();
            target.blur();
            toggleFreeGhost();
            return;
        }

        if (match("collabPing")) {
            e.preventDefault();
            collabPing();
            return;
        }

        if (match("toggleHideNotes") && !playfieldHiddenRef.current) {
            e.preventDefault();
            target.blur();
            setNotesHidden((hidden) => !hidden);
            return;
        }

        // Shift+Space fallback for Play/Pause (handy when Space is a lane key, e.g. 7K).
        // The playtest pause has the same key, but only works in playtest.
        if (
            e.code === "Space" &&
            e.shiftKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !inText &&
            !isBoundToAny(e, { ...sc, playtestPause: null })
        ) {
            e.preventDefault();
            target.blur();
            togglePlay();
            return;
        }

        // Escape steps back one thing at a time (core/editorEscape.ts) until
        // Library Explorer. One step per press: a held key does not go on
        if (e.code === "Escape" && !inText) {
            e.preventDefault();
            if (e.repeat) return;
            const step = editorEscapeStep({
                customizing: customizingRef.current,
                selectionToolbarOpen: selectionToolbarOpenRef.current,
                playfieldHidden: playfieldHiddenRef.current,
                rangeSelectPending:
                    rangeSelectArmedRef.current ||
                    selectAnchorRef.current !== null,
                selectedCount: selectedIdsRef.current.size,
                referenceOpen: sideModeRef.current === "reference",
                refSelectedCount: refSelectedIdsRef.current.size,
            });
            if (step === "exitCustomize") exitCustomize();
            else if (step === "closeSelectionToolbar") closeSelectionToolbar();
            else if (step === "showPlayfield") setPlayfieldHidden(false);
            else if (step === "cancelRangeSelect") cancelRangeSelect();
            else if (step === "clearSelection") clearSelection();
            else navigateTo("library");
            return;
        }

        // Save (commits focused text field first if triggered with Ctrl/Alt)
        if (match("save", true)) {
            e.preventDefault();
            if (inText) {
                target.blur();
                window.setTimeout(() => void saveRef.current(), 0);
            } else {
                void saveRef.current();
            }
            return;
        }

        // Close active map
        if (match("closeMap", true)) {
            e.preventDefault();
            requestCloseMap();
            return;
        }

        // Lane keys take precedence over plain keys when keyboard mode is ON
        if (
            keyboardModeRef.current &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !notesHiddenRef.current &&
            !customizingRef.current &&
            !e.shiftKey &&
            !inText
        ) {
            const lane = laneForKey(keybindsRef.current, e.code);
            if (lane !== -1) {
                e.preventDefault();
                if (e.code === "Space") target.blur();
                if (e.repeat) return;

                const current = clock.getNow();
                const t = snapTime(
                    chartGridPoints(chartRef.current),
                    current,
                    divisorRef.current,
                );
                if (t < 0) return;

                const activeMode = modeRef.current;
                const singlePlaceType: "rice" | "mine" | "lift" =
                    activeMode === "mine" || activeMode === "lift"
                        ? activeMode
                        : "rice";

                if (playingRef.current) {
                    recordActiveSnapIfCustom();
                    edit((c) =>
                        toggleNote(
                            c,
                            lane,
                            t,
                            c.sections,
                            singlePlaceType,
                            riceOnLn,
                        ),
                    );
                    return;
                }

                const existing = noteAtTime(
                    chartRef.current,
                    lane,
                    t,
                    stackedNote(singlePlaceType, riceOnLn),
                );
                if (existing) {
                    if (!isNoteLocked(chartRef.current.sections, existing)) {
                        edit((c) => removeNote(c, existing.id, c.sections));
                    }
                    return;
                }
                if (isTimeLocked(chartRef.current.sections, t)) return;

                if (activeMode === "mine" || activeMode === "lift") {
                    recordActiveSnapIfCustom();
                    edit((c) => addNote(c, lane, t, t, c.sections, activeMode));
                    return;
                }

                const next = { ...heldLanesRef.current, [lane]: t };
                heldLanesRef.current = next;
                setHeldLanes(next);
                return;
            }
        }

        if (inText) return;

        // Delete selected notes (+ Backspace fallback when Delete is default)
        if (
            !isEditingLocked() &&
            (match("deleteSelected") ||
                (e.code === "Backspace" &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.altKey &&
                    !e.shiftKey &&
                    sameCombo(sc.deleteSelected, { code: "Delete" }) &&
                    !isBoundToAny(e, sc)))
        ) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                deleteSelected();
            }
            return;
        }

        // Step forward / backward 1 snap
        if (target.tagName !== "SELECT" && target.tagName !== "INPUT") {
            if (match("stepForward")) {
                e.preventDefault();
                scrollStep(1);
                return;
            }
            if (match("stepBackward")) {
                e.preventDefault();
                scrollStep(-1);
                return;
            }
        }

        // Play / Pause
        if (target.tagName !== "SELECT" && match("playPause")) {
            e.preventDefault();
            target.blur();
            togglePlay();
            return;
        }

        // Playback rate (Ctrl+Numpad +/- fallbacks while those keys are free)
        const ctrlOnly =
            (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;
        if (
            match("rateUp") ||
            (ctrlOnly && e.code === "NumpadAdd" && !isBoundToAny(e, sc))
        ) {
            e.preventDefault();
            setPlaybackRate(
                stepRateOnGrid(settings.playbackRate, 1, settings.rateStep),
            );
            return;
        }
        if (
            match("rateDown") ||
            (ctrlOnly && e.code === "NumpadSubtract" && !isBoundToAny(e, sc))
        ) {
            e.preventDefault();
            setPlaybackRate(
                stepRateOnGrid(settings.playbackRate, -1, settings.rateStep),
            );
            return;
        }
        if (match("rateReset")) {
            e.preventDefault();
            setPlaybackRate(1);
            return;
        }
        if (match("togglePreservePitch")) {
            e.preventDefault();
            togglePreservePitch();
            return;
        }

        // Playtest shortcuts
        if (match("playtestFromStart")) {
            e.preventDefault();
            target.blur();
            startPlaytest(0);
            return;
        }
        if (match("playtestFromCursor")) {
            e.preventDefault();
            target.blur();
            startPlaytest(clock.getNow());
            return;
        }

        // Reference map shortcuts
        if (match("toggleReferenceSync")) {
            if (sideModeRef.current === "reference") {
                e.preventDefault();
                target.blur();
                toggleReferenceSync();
            }
            return;
        }
        if (match("toggleReference")) {
            e.preventDefault();
            target.blur();
            toggleReferenceMode();
            return;
        }

        // Tool modes
        if (target.tagName !== "SELECT") {
            if (match("modeEdit")) {
                e.preventDefault();
                setMode("edit");
                return;
            }
            if (match("modeRice")) {
                e.preventDefault();
                setMode("rice");
                return;
            }
            if (match("modeLn")) {
                e.preventDefault();
                setMode("ln");
                return;
            }

            if (match("modeRoll")) {
                if (allowedNoteTypesRef.current.includes("roll")) {
                    e.preventDefault();
                    setMode("roll");
                }
                return;
            }
            if (match("modeMine")) {
                if (allowedNoteTypesRef.current.includes("mine")) {
                    e.preventDefault();
                    setMode("mine");
                }
                return;
            }
            if (match("modeLift")) {
                if (allowedNoteTypesRef.current.includes("lift")) {
                    e.preventDefault();
                    setMode("lift");
                }
                return;
            }
        }

        // History
        if (match("undo")) {
            e.preventDefault();
            handleUndo();
            return;
        }
        if (
            match("redo") ||
            ((e.ctrlKey || e.metaKey) &&
                e.shiftKey &&
                !e.altKey &&
                e.code === "KeyZ" &&
                sameCombo(sc.redo, { code: "KeyY", ctrl: true }) &&
                !isBoundToAny(e, sc))
        ) {
            e.preventDefault();
            handleRedo();
            return;
        }

        // Bookmarks
        if (match("toggleBookmark")) {
            e.preventDefault();
            const now = clock.getNow();
            edit((c) => toggleBookmark(c, now));
            return;
        }
        if (match("setPreviewPoint")) {
            e.preventDefault();
            setPreviewHere();
            return;
        }
        if (match("prevBookmark")) {
            e.preventDefault();
            const now = clock.getNow();
            const bm = prevBookmark(chartRef.current.bookmarks, now);
            if (bm !== null) seek(bm);
            return;
        }
        if (match("nextBookmark")) {
            e.preventDefault();
            const now = clock.getNow();
            const bm = nextBookmark(chartRef.current.bookmarks, now);
            if (bm !== null) seek(bm);
            return;
        }

        // Navigation & zoom (focused selects and sliders keep these keys)
        if (target.tagName !== "SELECT" && target.tagName !== "INPUT") {
            if (match("jumpToStart")) {
                e.preventDefault();
                seek(0);
                return;
            }
            if (match("jumpToEnd")) {
                e.preventDefault();
                seekToEnd();
                return;
            }
            if (match("prevTimingPoint")) {
                e.preventDefault();
                jumpTimingPoint(-1);
                return;
            }
            if (match("nextTimingPoint")) {
                e.preventDefault();
                jumpTimingPoint(1);
                return;
            }
            if (match("zoomIn")) {
                e.preventDefault();
                zoomStep(1);
                return;
            }
            if (match("zoomOut")) {
                e.preventDefault();
                zoomStep(-1);
                return;
            }
        }

        // Selection & batch editing
        if (match("selectAll") && !isEditingLocked()) {
            e.preventDefault();
            if (
                sideModeRef.current === "reference" &&
                activePaneRef.current === "reference" &&
                selectAllReferenceNotes()
            ) {
                return;
            }
            cancelRangeSelect();
            changeSelection(new Set(chartRef.current.notes.map((n) => n.id)));
            return;
        }

        if (match("deselect")) {
            e.preventDefault();
            clearSelection();
            return;
        }

        // Arms two-click range select; pressing it again cancels
        if (match("selectRange") && !isEditingLocked()) {
            e.preventDefault();
            if (
                rangeSelectArmedRef.current ||
                selectAnchorRef.current !== null
            ) {
                cancelRangeSelect();
            } else {
                armRangeSelect();
            }
            return;
        }

        if (match("copy")) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                copySelected();
            } else if (
                sideModeRef.current === "reference" &&
                refSelectedIdsRef.current.size > 0
            ) {
                e.preventDefault();
                copyReferenceNotes();
            }
            return;
        }

        if (match("cut") && !isEditingLocked()) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                cutSelected();
            }
            return;
        }
        if (match("paste") && !isEditingLocked()) {
            if (clipboardRef.current.length > 0) {
                e.preventDefault();
                pasteAtCurrent();
            }
            return;
        }
        if (match("mirror") && !isEditingLocked()) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                mirrorSelected();
            }
            return;
        }
        if (match("nudgeNotesUp") && !isEditingLocked()) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                nudgeSelectedBySnap(settings.upscroll ? -1 : 1);
            }
            return;
        }
        if (match("nudgeNotesDown") && !isEditingLocked()) {
            if (selectedIdsRef.current.size > 0) {
                e.preventDefault();
                nudgeSelectedBySnap(settings.upscroll ? 1 : -1);
            }
            return;
        }
        if (match("toggleHoldType") && !isEditingLocked()) {
            if (
                selectedIdsRef.current.size > 0 &&
                allowedNoteTypesRef.current.includes("roll")
            ) {
                e.preventDefault();
                toggleSelectedHoldType();
            }
            return;
        }
        if (match("toggleFake") && !isEditingLocked()) {
            if (
                selectedIdsRef.current.size > 0 &&
                allowedNoteTypesRef.current.includes("roll")
            ) {
                e.preventDefault();
                toggleSelectedFake();
            }
            return;
        }

        // Direct snap shortcuts (Shift+1..9 and Shift+0 by default)
        const snapTarget = snapForKeyEvent(e, snapKeybinds);
        if (snapTarget !== null) {
            e.preventDefault();
            requestSnap(snapTarget);
        }
    }

    function onKeyUp(e: KeyboardEvent) {
        if (
            isModalLayerOpen() ||
            playfieldHiddenRef.current ||
            sideModeRef.current === "playtest" ||
            viewRef.current !== "editor"
        ) {
            return;
        }
        const lane = laneForKey(keybindsRef.current, e.code);
        if (lane === -1) return;

        const startTime = heldLanesRef.current[lane];
        if (startTime === undefined) return;

        const next = { ...heldLanesRef.current };
        delete next[lane];
        heldLanesRef.current = next;
        setHeldLanes(next);

        const endTime = snapTime(
            chartGridPoints(chartRef.current),
            clock.getNow(),
            divisorRef.current,
        );
        const start = Math.min(startTime, endTime);
        const end = Math.max(startTime, endTime);
        if (start >= 0) {
            const holdType = modeRef.current === "roll" ? "roll" : undefined;
            recordActiveSnapIfCustom();
            edit((c) =>
                addNote(
                    c,
                    lane,
                    start,
                    end,
                    c.sections,
                    holdType,
                    undefined,
                    riceOnLn,
                ),
            );
        }
    }

    const onKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
    onKeyDownRef.current = onKeyDown;
    const onKeyUpRef = useRef<(e: KeyboardEvent) => void>(() => {});
    onKeyUpRef.current = onKeyUp;

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => onKeyDownRef.current(e);
        const handleKeyUp = (e: KeyboardEvent) => onKeyUpRef.current(e);
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", clearHeldLanes);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", clearHeldLanes);
        };
    }, []);

    // Suppress native browser shortcuts & context menus not handled by Hiro.
    // Registered after the Hiro key handlers so it only sees the events they
    // left unhandled.
    useEffect(() => installBrowserGuard(), []);

    return {
        keyboardMode,
        setKeyboardMode,
        clearHeldLanes,
        keyboardKeyLabels,
        keyboardGhosts,
        activeLanes,
    };
}
