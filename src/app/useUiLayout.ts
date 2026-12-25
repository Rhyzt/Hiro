import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type Dispatch,
    type RefObject,
    type SetStateAction,
} from "react";
import {
    clampFloatingPos,
    freeDockWindowPos,
    isWindowSpotTaken,
    type DockSide,
    type DockWindowState,
} from "../core/dockLayout";
import type { Settings } from "../core/settings";
import {
    addQuickAction,
    blockLayout,
    cloneUiLayout,
    closeDockedBlock,
    activateDockedBlock,
    deletePreset,
    dockBlock,
    dockedTabs,
    DOCK_SLOTS,
    findPreset,
    floatingWindowsFromLayout,
    hasQuickActions,
    isBlockDocked,
    moveStripItem,
    moveStripItemToOtherSide,
    quickActionCount,
    MAX_QUICK_ACTIONS,
    newInstallUiLayout,
    removeStripItem,
    renamePreset,
    renameQuickAction,
    resolveZoneWidths,
    sameUiLayout,
    savePreset,
    setFieldAnchor,
    setSidePaneSide,
    setFpsPosition,
    setMinimapLayout,
    setPlaytestHitPosition,
    setPlaytestHudElement,
    updateShowcaseLayout,
    setZoneSplit,
    setZoneWidth,
    stripSideOf,
    swapZoneStacks,
    suggestQuickLabel,
    syncFloatingBlocks,
    toggleDockedBlock,
    undockBlock,
    updatePreset,
    type DockableBlockId,
    type DockSlot,
    type FieldPane,
    type FpsPosition,
    type LayoutPreset,
    type MinimapPane,
    type ResolvedZoneWidths,
    type StripSlot,
    type UiLayout,
} from "../core/uiLayout";
import type { MinimapLayout } from "../core/minimap";
import type { HudElementLayout } from "../core/hudLayout";
import type { PlaytestHudElementId } from "../core/playtestHud";
import type { ShowcaseLayout } from "../core/showcase";
import { nextFloatingZ, takenWindowRects } from "../ui/FloatingWindow";
import type { StripDropMarker } from "../ui/DockStrip";

export interface UseUiLayoutOptions {
    settings: Settings;
    setSettings: Dispatch<SetStateAction<Settings>>;
    dockWindows: DockWindowState[];
    setDockWindows: Dispatch<SetStateAction<DockWindowState[]>>;
    setInspectorOpen: Dispatch<SetStateAction<boolean>>;
}

export interface UseUiLayoutResult {
    uiLayout: UiLayout;
    presets: readonly LayoutPreset[];
    activePreset: LayoutPreset | undefined;
    presetModified: boolean;
    customizing: boolean;
    customizingRef: RefObject<boolean>;
    enterCustomize: () => void;
    exitCustomize: () => void;
    presetsModalOpen: boolean;
    setPresetsModalOpen: Dispatch<SetStateAction<boolean>>;
    zoneWidths: ResolvedZoneWidths;
    // A folded zone that fits once the other one folds instead
    canExpandZone: (side: DockSide) => boolean;
    viewportWidth: number;
    hasQuickActions: boolean;
    canAddQuickAction: boolean;
    // Strip side that is currently picking a command to pin (null = none)
    quickActionPickSide: DockSide | null;
    beginQuickActionPick: (side: DockSide) => void;
    cancelQuickActionPick: () => void;
    addQuickActionFromCommand: (
        side: DockSide,
        command: { id: string; title: string },
    ) => void;
    stripDropMarker: StripDropMarker | null;
    setStripDropMarker: Dispatch<SetStateAction<StripDropMarker | null>>;
    moveStrip: (from: StripSlot, to: StripSlot) => void;
    moveStripToOtherSide: (side: DockSide, index: number) => void;
    removeStrip: (side: DockSide, index: number) => void;
    renameQuickLabel: (commandId: string, label: string) => void;
    isDocked: (id: DockableBlockId) => boolean;
    stripSideFor: (id: DockableBlockId) => DockSide;
    toggleDocked: (id: DockableBlockId) => void;
    activateTab: (id: DockableBlockId) => void;
    closeTab: (id: DockableBlockId) => void;
    dockFloating: (
        id: DockableBlockId,
        side: DockSide,
        slot: DockSlot,
    ) => void;
    // Docks a floating window on the side of its strip button
    dockToStripSide: (id: DockableBlockId) => void;
    floatDocked: (id: DockableBlockId) => void;
    resizeZone: (side: DockSide, width: number) => void;
    resizeZoneSplit: (side: DockSide, split: number) => void;
    swapZoneGroups: (side: DockSide) => void;
    setFieldAnchorFor: (pane: FieldPane, anchor: number) => void;
    // Swaps the mapping field and the playtest / reference pane
    swapSidePane: () => void;
    setMinimapLayoutFor: (
        pane: MinimapPane,
        patch: Partial<MinimapLayout>,
    ) => void;
    toggleMinimapHidden: (pane: MinimapPane) => void;
    // Editor FPS counter position (null = default spot)
    setFpsPositionInLayout: (position: FpsPosition | null) => void;
    // Playtest judgment line position (null = default spot)
    setPlaytestHitPositionInLayout: (position: number | null) => void;
    // Playtest HUD element (null = back to its default)
    setPlaytestHudElementInLayout: (
        id: PlaytestHudElementId,
        patch: Partial<HudElementLayout> | null,
    ) => void;
    // Showcase mode layout (elements, background, map info, stickers)
    updateShowcase: (change: (prev: ShowcaseLayout) => ShowcaseLayout) => void;
    savePresetAs: (name: string) => void;
    importPreset: (name: string, layout: UiLayout) => boolean;
    applyPresetById: (id: string) => void;
    updateActivePreset: () => void;
    renamePresetById: (id: string, name: string) => void;
    deletePresetById: (id: string) => void;
    resetLayout: () => void;
}

// State and operations of the configurable editor layout. The layout itself
// lives in Settings.uiLayout; live floating windows stay in App state and are
// mirrored into the layout so presets can store them.
export function useUiLayout(options: UseUiLayoutOptions): UseUiLayoutResult {
    const { settings, setSettings, dockWindows, setDockWindows } = options;
    const { setInspectorOpen } = options;
    const uiLayout = settings.uiLayout;
    const presets = settings.layoutPresets;

    const [customizing, setCustomizing] = useState(false);
    const customizingRef = useRef(customizing);
    customizingRef.current = customizing;
    const [presetsModalOpen, setPresetsModalOpen] = useState(false);
    const [quickActionPickSide, setQuickActionPickSide] =
        useState<DockSide | null>(null);
    const [stripDropMarker, setStripDropMarker] =
        useState<StripDropMarker | null>(null);
    const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
    // Last used zone: the one that stays unfolded when only one fits (not saved)
    const [keepSide, setKeepSide] = useState<DockSide>("left");

    useEffect(() => {
        const onResize = () => setViewportWidth(window.innerWidth);
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);

    const update = useCallback(
        (updater: (prev: UiLayout) => UiLayout) =>
            setSettings((prev) => {
                const next = updater(prev.uiLayout);
                return next === prev.uiLayout ||
                    sameUiLayout(prev.uiLayout, next)
                    ? prev
                    : { ...prev, uiLayout: next };
            }),
        [setSettings],
    );

    // Mirror live floating windows into the persisted block list
    useEffect(() => {
        update((prev) => syncFloatingBlocks(prev, dockWindows));
    }, [dockWindows, update]);

    const activePreset = findPreset(presets, settings.activeLayoutPresetId);
    const presetModified =
        activePreset !== undefined &&
        !sameUiLayout(activePreset.layout, uiLayout);

    const zoneWidths = useMemo(
        () => resolveZoneWidths(uiLayout, viewportWidth, keepSide),
        [uiLayout, viewportWidth, keepSide],
    );

    const applyLayout = useCallback(
        (layout: UiLayout, presetId: string | null) => {
            setKeepSide("left");
            setSettings((prev) => ({
                ...prev,
                uiLayout: layout,
                activeLayoutPresetId: presetId,
            }));
            setDockWindows(
                floatingWindowsFromLayout(
                    layout,
                    {
                        width: window.innerWidth,
                        height: window.innerHeight,
                    },
                    nextFloatingZ,
                ),
            );
        },
        [setSettings, setDockWindows],
    );

    function enterCustomize() {
        setInspectorOpen(true);
        setCustomizing(true);
    }

    function exitCustomize() {
        setCustomizing(false);
        setStripDropMarker(null);
        setQuickActionPickSide(null);
    }

    // --- Dock zones ---

    function isDocked(id: DockableBlockId): boolean {
        return isBlockDocked(uiLayout, id);
    }

    function stripSideFor(id: DockableBlockId): DockSide {
        return stripSideOf(uiLayout, id);
    }

    function canExpandZone(side: DockSide): boolean {
        return !resolveZoneWidths(uiLayout, viewportWidth, side).collapsed[side];
    }

    function toggleDocked(id: DockableBlockId) {
        const side = blockLayout(uiLayout, id)?.placement;
        if (!side || side === "floating") return;
        // Its tab may be the active one of a folded zone: show it, not hide it
        if (zoneWidths.collapsed[side] && canExpandZone(side)) {
            activateTab(id);
            return;
        }
        setKeepSide(side);
        update((prev) => toggleDockedBlock(prev, id));
    }

    function activateTab(id: DockableBlockId) {
        const side = blockLayout(uiLayout, id)?.placement;
        if (side && side !== "floating") setKeepSide(side);
        update((prev) => activateDockedBlock(prev, id));
    }

    function closeTab(id: DockableBlockId) {
        update((prev) => closeDockedBlock(prev, id));
    }

    // Floating window dropped at a screen edge becomes a tab of that group
    function dockFloating(
        id: DockableBlockId,
        side: DockSide,
        slot: DockSlot,
    ) {
        setKeepSide(side);
        update((prev) => dockBlock(prev, id, side, slot));
        setDockWindows((prev) => prev.filter((w) => w.id !== id));
    }

    function dockToStripSide(id: DockableBlockId) {
        dockFloating(
            id,
            stripSideOf(uiLayout, id),
            blockLayout(uiLayout, id)?.slot ?? "top",
        );
    }

    // Docked tab back to a floating window (last floating spot when known and
    // still free)
    function floatDocked(id: DockableBlockId) {
        const block = blockLayout(uiLayout, id);
        if (!block) return;
        const viewport = {
            width: window.innerWidth,
            height: window.innerHeight,
        };
        const side = stripSideOf(uiLayout, id);
        const sameSide = dockWindows.filter(
            (w) => stripSideOf(uiLayout, w.id) === side,
        );
        // A column goes away with its last tab, so it takes no space
        const zone = block.placement;
        const emptiesZone =
            zone !== "floating" &&
            DOCK_SLOTS.every((slot) =>
                dockedTabs(uiLayout, zone, slot).every((tab) => tab === id),
            );
        const taken = takenWindowRects(emptiesZone ? zone : null);
        const saved =
            block.y >= 42 ? clampFloatingPos(block.x, block.y, viewport) : null;
        const pos =
            saved && !isWindowSpotTaken(saved, taken)
                ? saved
                : freeDockWindowPos(side, sameSide.length, taken, viewport);
        update((prev) => undockBlock(prev, id, pos));
        setDockWindows((prev) => [
            ...prev.filter((w) => w.id !== id),
            {
                id,
                x: pos.x,
                y: pos.y,
                z: nextFloatingZ(),
                collapsed: false,
            },
        ]);
    }

    function resizeZone(side: DockSide, width: number) {
        update((prev) => setZoneWidth(prev, side, width));
    }

    function resizeZoneSplit(side: DockSide, split: number) {
        update((prev) => setZoneSplit(prev, side, split));
    }

    function swapZoneGroups(side: DockSide) {
        update((prev) => swapZoneStacks(prev, side));
    }

    function setFieldAnchorFor(pane: FieldPane, anchor: number) {
        update((prev) => setFieldAnchor(prev, pane, anchor));
    }

    function swapSidePane() {
        update((prev) =>
            setSidePaneSide(
                prev,
                prev.sidePaneSide === "left" ? "right" : "left",
            ),
        );
    }

    function setMinimapLayoutFor(
        pane: MinimapPane,
        patch: Partial<MinimapLayout>,
    ) {
        update((prev) => setMinimapLayout(prev, pane, patch));
    }

    function toggleMinimapHidden(pane: MinimapPane) {
        update((prev) =>
            setMinimapLayout(prev, pane, {
                hidden: !prev.minimap[pane].hidden,
            }),
        );
    }

    function setFpsPositionInLayout(position: FpsPosition | null) {
        update((prev) => setFpsPosition(prev, position));
    }

    function setPlaytestHitPositionInLayout(position: number | null) {
        update((prev) => setPlaytestHitPosition(prev, position));
    }

    // null: back to the element's default spot, size and visibility
    function setPlaytestHudElementInLayout(
        id: PlaytestHudElementId,
        patch: Partial<HudElementLayout> | null,
    ) {
        update((prev) => setPlaytestHudElement(prev, id, patch));
    }

    // --- Dock strips ---

    function moveStrip(from: StripSlot, to: StripSlot) {
        update((prev) => moveStripItem(prev, from, to));
    }

    function moveStripToOtherSide(side: DockSide, index: number) {
        update((prev) => moveStripItemToOtherSide(prev, side, index));
    }

    function removeStrip(side: DockSide, index: number) {
        update((prev) => removeStripItem(prev, side, index));
    }

    function renameQuickLabel(commandId: string, label: string) {
        update((prev) => renameQuickAction(prev, commandId, label));
    }

    function beginQuickActionPick(side: DockSide) {
        setQuickActionPickSide(side);
    }

    function cancelQuickActionPick() {
        setQuickActionPickSide(null);
    }

    function addQuickActionFromCommand(
        side: DockSide,
        command: { id: string; title: string },
    ) {
        setQuickActionPickSide(null);
        update((prev) =>
            addQuickAction(
                prev,
                side,
                command.id,
                suggestQuickLabel(command.title),
            ),
        );
    }

    // --- Presets ---

    function savePresetAs(name: string) {
        const saved = savePreset(presets, name, uiLayout);
        if (!saved) return;
        setSettings((prev) => ({
            ...prev,
            layoutPresets: saved.presets,
            activeLayoutPresetId: saved.id,
        }));
    }

    function updateShowcase(change: (prev: ShowcaseLayout) => ShowcaseLayout) {
        update((prev) => updateShowcaseLayout(prev, change));
    }

    // Adds a shared preset (renamed if the name is taken); false when the
    // preset limit is reached
    function importPreset(name: string, layout: UiLayout): boolean {
        const saved = savePreset(presets, name, layout);
        if (!saved) return false;
        setSettings((prev) => ({ ...prev, layoutPresets: saved.presets }));
        return true;
    }

    function applyPresetById(id: string) {
        const preset = findPreset(presets, id);
        if (!preset) return;
        applyLayout(cloneUiLayout(preset.layout), id);
    }

    function updateActivePreset() {
        const id = settings.activeLayoutPresetId;
        if (id === null || !findPreset(presets, id)) return;
        setSettings((prev) => ({
            ...prev,
            layoutPresets: updatePreset(prev.layoutPresets, id, prev.uiLayout),
        }));
    }

    function renamePresetById(id: string, name: string) {
        setSettings((prev) => ({
            ...prev,
            layoutPresets: renamePreset(prev.layoutPresets, id, name),
        }));
    }

    function deletePresetById(id: string) {
        setSettings((prev) => ({
            ...prev,
            layoutPresets: deletePreset(prev.layoutPresets, id),
            activeLayoutPresetId:
                prev.activeLayoutPresetId === id
                    ? null
                    : prev.activeLayoutPresetId,
        }));
    }

    function resetLayout() {
        applyLayout(newInstallUiLayout(), null);
    }

    return {
        uiLayout,
        presets,
        activePreset,
        presetModified,
        customizing,
        customizingRef,
        enterCustomize,
        exitCustomize,
        presetsModalOpen,
        setPresetsModalOpen,
        zoneWidths,
        canExpandZone,
        viewportWidth,
        hasQuickActions: hasQuickActions(uiLayout),
        canAddQuickAction: quickActionCount(uiLayout) < MAX_QUICK_ACTIONS,
        quickActionPickSide,
        beginQuickActionPick,
        cancelQuickActionPick,
        addQuickActionFromCommand,
        stripDropMarker,
        setStripDropMarker,
        moveStrip,
        moveStripToOtherSide,
        removeStrip,
        renameQuickLabel,
        isDocked,
        stripSideFor,
        toggleDocked,
        activateTab,
        closeTab,
        dockFloating,
        dockToStripSide,
        floatDocked,
        resizeZone,
        resizeZoneSplit,
        swapZoneGroups,
        setFieldAnchorFor,
        swapSidePane,
        setMinimapLayoutFor,
        toggleMinimapHidden,
        setFpsPositionInLayout,
        setPlaytestHitPositionInLayout,
        setPlaytestHudElementInLayout,
        updateShowcase,
        savePresetAs,
        importPreset,
        applyPresetById,
        updateActivePreset,
        renamePresetById,
        deletePresetById,
        resetLayout,
    };
}
