import { describe, expect, it } from "vitest";
import { cloneDefaultDockLayout } from "./dockLayout";
import {
    activateDockedBlock,
    addQuickAction,
    closeDockedBlock,
    COLLAPSED_ZONE_WIDTH,
    clampFieldAnchor,
    clampZoneSplit,
    dockDropPreview,
    dockDropTarget,
    DOCK_DROP_EDGE_NARROW,
    MIN_STACK_HEIGHT,
    newInstallUiLayout,
    setZoneSplit,
    swapZoneStacks,
    zoneHasTabs,
    DEFAULT_ZONE_WIDTH,
    defaultUiLayout,
    deletePreset,
    DOCK_CHROME_WIDTH,
    dockBlock,
    dockDropSide,
    dockedTabs,
    findPreset,
    floatingWindowsFromLayout,
    MAX_LAYOUT_PRESETS,
    MAX_QUICK_ACTIONS,
    MAX_ZONE_WIDTH,
    migrateFromDockLayout,
    MIN_STAGE_WIDTH,
    MIN_ZONE_WIDTH,
    moveStripItem,
    moveStripItemToOtherSide,
    removeStripItem,
    renamePreset,
    renameQuickAction,
    resolveZoneWidths,
    sameUiLayout,
    sanitizeActivePresetId,
    sanitizeLayoutPresets,
    sanitizeUiLayout,
    savePreset,
    sanitizeFpsPosition,
    sanitizeMinimapLayout,
    setFieldAnchor,
    setFpsPosition,
    setMinimapLayout,
    setSidePaneSide,
    setZoneWidth,
    snapFieldAnchor,
    stripDropIndex,
    stripSideOf,
    suggestQuickLabel,
    syncFloatingBlocks,
    toggleDockedBlock,
    undockBlock,
    updatePreset,
    visibleDockBlocks,
} from "./uiLayout";
import { fieldLeft } from "./view";

const VIEWPORT = { width: 1600, height: 900 };

function stripIds(layout: ReturnType<typeof defaultUiLayout>, side: "left" | "right") {
    return layout.strips[side].map((i) =>
        i.kind === "block" ? i.id : `cmd:${i.commandId}`,
    );
}

describe("default layout & migration", () => {
    it("starts from the dock block sides with nothing open", () => {
        const layout = defaultUiLayout();
        expect(stripIds(layout, "left")).toEqual([
            "compose",
            "hitsounds",
            "timing",
            "structure",
            "history",
        ]);
        expect(stripIds(layout, "right")).toEqual([
            "setup",
            "checks",
            "view",
            "collab",
            "plugins",
        ]);
        expect(layout.blocks).toHaveLength(9);
        expect(layout.blocks.every((b) => !b.open)).toBe(true);
        expect(layout.zones.left.stacks.top.activeId).toBeNull();
        expect(layout.zones.left.stacks.bottom.activeId).toBeNull();
        expect(layout.zones.left.split).toBe(0.5);
        expect(layout.fieldAnchor).toEqual({
            editor: 0.5,
            editorSplit: 0.5,
            reference: 0.5,
            playtest: 0.5,
        });
        expect(layout.fpsPosition).toBeNull();
    });

    it("migrates legacy dock windows into floating open blocks", () => {
        const dock = cloneDefaultDockLayout();
        dock.windows = [
            { id: "timing", x: 112, y: 50, collapsed: true },
            { id: "setup", x: 900, y: 80, collapsed: false },
        ];
        const layout = migrateFromDockLayout(dock);
        expect(layout.blocks.slice(0, 2)).toEqual([
            {
                id: "timing",
                placement: "floating",
                slot: "top",
                open: true,
                x: 112,
                y: 50,
                collapsed: true,
            },
            {
                id: "setup",
                placement: "floating",
                slot: "top",
                open: true,
                x: 900,
                y: 80,
                collapsed: false,
            },
        ]);
        expect(layout.blocks.filter((b) => b.open)).toHaveLength(2);
    });

    it("equals the default layout when migrating the default dock layout", () => {
        expect(sameUiLayout(sanitizeUiLayout(undefined), defaultUiLayout())).toBe(
            true,
        );
        expect(sanitizeUiLayout(undefined)).toEqual(defaultUiLayout());
    });
});

describe("new install layout", () => {
    it("starts closed, with every panel docked on the side of its button", () => {
        const layout = newInstallUiLayout();
        expect(layout.strips).toEqual(defaultUiLayout().strips);
        for (const block of layout.blocks) {
            expect(block.open).toBe(false);
            expect(block.placement).toBe(stripSideOf(layout, block.id));
        }
        expect(resolveZoneWidths(layout, 1600)).toMatchObject({
            left: 0,
            right: 0,
        });
        expect(floatingWindowsFromLayout(layout, VIEWPORT, () => 1)).toEqual([]);
    });

    it("opens the panels of a side as tabs, in the order of their buttons", () => {
        let layout = toggleDockedBlock(newInstallUiLayout(), "timing");
        layout = toggleDockedBlock(layout, "compose");
        expect(dockedTabs(layout, "left", "top")).toEqual(["compose", "timing"]);
        expect(layout.zones.left.stacks.top.activeId).toBe("compose");
        layout = toggleDockedBlock(layout, "setup");
        expect(dockedTabs(layout, "right", "top")).toEqual(["setup"]);
    });

    it("saves and loads unchanged", () => {
        const layout = toggleDockedBlock(newInstallUiLayout(), "view");
        expect(sanitizeUiLayout(JSON.parse(JSON.stringify(layout)))).toEqual(
            layout,
        );
    });

    it("leaves nothing of an arranged layout behind on reset", () => {
        // What Reset layout applies is this value, whatever was there before
        let arranged = dockBlock(defaultUiLayout(), "timing", "right", "bottom");
        arranged = setFieldAnchor(arranged, "editor", 0.2);
        const reset = newInstallUiLayout();
        expect(sameUiLayout(reset, arranged)).toBe(false);
        expect(reset.fieldAnchor).toEqual(defaultUiLayout().fieldAnchor);
        expect(sameUiLayout(reset, newInstallUiLayout())).toBe(true);
        // A new object each time: applying it never shares state
        expect(reset).not.toBe(newInstallUiLayout());
    });
});

describe("layouts saved before panels opened docked", () => {
    it("keeps floating, docked and unknown panels as they were", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "right", "bottom");
        layout = syncFloatingBlocks(layout, [
            { id: "view", x: 500, y: 90, collapsed: true },
        ]);
        const saved = JSON.parse(JSON.stringify(layout));
        expect(sanitizeUiLayout(saved)).toEqual(layout);

        // A panel the saved layout does not list yet
        saved.blocks = saved.blocks.filter(
            (b: { id: string }) => b.id !== "history",
        );
        const history = sanitizeUiLayout(saved).blocks.find(
            (b) => b.id === "history",
        );
        expect(history).toMatchObject({ placement: "floating", open: false });
    });

    it("keeps presets as they were", () => {
        const layout = dockBlock(defaultUiLayout(), "view", "left");
        const saved = JSON.parse(
            JSON.stringify([
                { id: "a", name: "Mine", layout },
                { id: "b", name: "Old", layout: defaultUiLayout() },
            ]),
        );
        expect(sanitizeLayoutPresets(saved)).toEqual(saved);
    });

    it("migrates the old dock windows without docking the closed panels", () => {
        const dock = cloneDefaultDockLayout();
        dock.windows = [{ id: "timing", x: 130, y: 60, collapsed: false }];
        const layout = sanitizeUiLayout(undefined, dock);
        expect(layout.blocks.every((b) => b.placement === "floating")).toBe(
            true,
        );
        expect(layout.blocks[0]).toMatchObject({ id: "timing", x: 130, y: 60 });
    });
});

describe("sanitizeUiLayout", () => {
    it("drops invalid data, restores missing blocks and clamps values", () => {
        const layout = sanitizeUiLayout({
            strips: {
                left: [
                    { kind: "block", id: "timing" },
                    { kind: "block", id: "timing" },
                    { kind: "block", id: "bogus" },
                    { kind: "command", commandId: " audio.metronome ", label: "" },
                    { kind: "command", commandId: "audio.metronome", label: "x" },
                    { kind: "command", commandId: "", label: "x" },
                ],
                right: [{ kind: "block", id: "view" }],
            },
            zones: {
                left: { width: 9999, order: ["timing", "nope"], activeId: "x" },
            },
            blocks: [
                {
                    id: "timing",
                    placement: "left",
                    open: true,
                    x: 10.6,
                    y: "a",
                },
                { id: "timing", placement: "right", open: true },
                { id: "plugins", placement: "left", open: true },
            ],
            fieldAnchor: { editor: 5, reference: "a", playtest: -2 },
        });

        // Unknown, duplicate and empty strip items are dropped; missing blocks return
        expect(stripIds(layout, "left")).toEqual([
            "timing",
            "cmd:audio.metronome",
            "compose",
            "hitsounds",
            "structure",
            "history",
        ]);
        expect(stripIds(layout, "right")).toEqual([
            "view",
            "setup",
            "checks",
            "collab",
            "plugins",
        ]);
        const quick = layout.strips.left[1];
        expect(quick).toMatchObject({ label: "audio.metron" });

        expect(layout.blocks).toHaveLength(9);
        expect(layout.blocks.find((b) => b.id === "timing")).toEqual({
            id: "timing",
            placement: "left",
            slot: "top",
            open: true,
            x: 11,
            y: 0,
            collapsed: false,
        });
        // The zone is given in the format saved before stacked groups
        // existed: its tab list becomes the top group
        expect(layout.zones.left).toEqual({
            width: MAX_ZONE_WIDTH,
            split: 0.5,
            stacks: {
                top: { order: ["timing"], activeId: "timing" },
                bottom: { order: [], activeId: null },
            },
        });
        expect(layout.fieldAnchor).toEqual({
            editor: 1,
            // Older layouts have no split position: it starts centered
            editorSplit: 0.5,
            reference: 0.5,
            playtest: 0,
        });
    });

    it("limits the number of quick actions", () => {
        const commands = Array.from({ length: MAX_QUICK_ACTIONS + 4 }, (_, i) => ({
            kind: "command",
            commandId: `cmd.${i}`,
            label: `c${i}`,
        }));
        const layout = sanitizeUiLayout({ strips: { left: commands } });
        const count = layout.strips.left.filter((i) => i.kind === "command");
        expect(count).toHaveLength(MAX_QUICK_ACTIONS);
    });
});

describe("docking blocks", () => {
    it("docks a block as the active tab and keeps its tab order", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = dockBlock(layout, "compose", "left");
        const top = layout.zones.left.stacks.top;
        expect(top.order).toEqual(["timing", "compose"]);
        expect(top.activeId).toBe("compose");
        expect(dockedTabs(layout, "left", "top")).toEqual(["timing", "compose"]);
        expect(dockedTabs(layout, "left", "bottom")).toEqual([]);
        expect(layout.blocks.find((b) => b.id === "timing")).toMatchObject({
            placement: "left",
            slot: "top",
            open: true,
        });
    });

    it("moves a docked block to the other zone", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = dockBlock(layout, "timing", "right");
        expect(layout.zones.left.stacks.top.order).toEqual([]);
        expect(layout.zones.left.stacks.top.activeId).toBeNull();
        expect(layout.zones.right.stacks.top.order).toEqual(["timing"]);
    });

    it("hides the active tab, activates inactive tabs and reopens hidden ones", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = dockBlock(layout, "compose", "left");

        // timing is not the active tab: it becomes active
        layout = toggleDockedBlock(layout, "timing");
        expect(layout.zones.left.stacks.top.activeId).toBe("timing");
        // timing is active: it is hidden and compose takes over
        layout = toggleDockedBlock(layout, "timing");
        expect(layout.blocks.find((b) => b.id === "timing")?.open).toBe(false);
        expect(layout.zones.left.stacks.top.activeId).toBe("compose");
        // hidden blocks reopen where they were
        layout = toggleDockedBlock(layout, "timing");
        expect(layout.zones.left.stacks.top.activeId).toBe("timing");
        expect(layout.blocks.find((b) => b.id === "timing")?.placement).toBe(
            "left",
        );
    });

    it("tells the open blocks on screen from the ones out of sight", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = dockBlock(layout, "compose", "left");
        layout = dockBlock(layout, "structure", "left", "bottom");
        layout = dockBlock(layout, "view", "right");
        const windows = [
            { id: "setup", collapsed: false },
            { id: "checks", collapsed: true },
        ] as const;

        // timing is behind compose, checks is collapsed
        const unfolded = { left: false, right: false };
        expect([...visibleDockBlocks(layout, windows, unfolded)].sort()).toEqual(
            ["compose", "setup", "structure", "view"],
        );
        const folded = { left: false, right: true };
        expect(visibleDockBlocks(layout, windows, folded).has("view")).toBe(
            false,
        );
    });

    it("closes the last tab and empties the zone", () => {
        let layout = dockBlock(defaultUiLayout(), "view", "right");
        layout = closeDockedBlock(layout, "view");
        expect(layout.zones.right.stacks.top.activeId).toBeNull();
        expect(layout.zones.right.stacks.top.order).toEqual(["view"]);
        expect(zoneHasTabs(layout, "right")).toBe(false);
        layout = activateDockedBlock(layout, "view");
        expect(layout.zones.right.stacks.top.activeId).toBe("view");
        expect(zoneHasTabs(layout, "right")).toBe(true);
    });

    it("floats a docked block again, optionally at a position", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = undockBlock(layout, "timing", { x: 300.4, y: 90 });
        expect(layout.blocks.find((b) => b.id === "timing")).toEqual({
            id: "timing",
            placement: "floating",
            slot: "top",
            open: true,
            x: 300,
            y: 90,
            collapsed: false,
        });
        expect(layout.zones.left.stacks.top.order).toEqual([]);
        // Floating blocks are not affected by docked toggles
        expect(toggleDockedBlock(layout, "timing")).toBe(layout);
    });

    it("ignores unknown blocks", () => {
        const layout = defaultUiLayout();
        expect(toggleDockedBlock(layout, "setup")).toBe(layout);
        expect(closeDockedBlock(layout, "setup")).toBe(layout);
    });
});

describe("syncFloatingBlocks & restoring windows", () => {
    it("mirrors live windows, marks missing floating blocks closed", () => {
        let layout = syncFloatingBlocks(defaultUiLayout(), [
            { id: "setup", x: 900, y: 60, collapsed: false },
            { id: "timing", x: 120, y: 50, collapsed: true },
        ]);
        expect(layout.blocks.slice(0, 2).map((b) => b.id)).toEqual([
            "setup",
            "timing",
        ]);
        layout = syncFloatingBlocks(layout, [
            { id: "timing", x: 130, y: 55, collapsed: true },
        ]);
        expect(layout.blocks.find((b) => b.id === "setup")).toMatchObject({
            open: false,
            x: 900,
        });
        expect(layout.blocks.find((b) => b.id === "timing")).toMatchObject({
            open: true,
            x: 130,
        });
    });

    it("keeps docked blocks untouched and rebuilds floating windows", () => {
        let layout = dockBlock(defaultUiLayout(), "compose", "left");
        layout = syncFloatingBlocks(layout, [
            { id: "view", x: 1200, y: 70, collapsed: false },
        ]);
        expect(layout.blocks.find((b) => b.id === "compose")).toMatchObject({
            placement: "left",
            open: true,
        });
        let z = 0;
        const windows = floatingWindowsFromLayout(layout, VIEWPORT, () => ++z);
        expect(windows).toHaveLength(1);
        expect(windows[0]).toMatchObject({ id: "view", x: 1200, y: 70, z: 1 });
    });

    it("compares layouts regardless of block order", () => {
        const a = syncFloatingBlocks(defaultUiLayout(), [
            { id: "setup", x: 1, y: 2, collapsed: false },
        ]);
        const b = { ...a, blocks: [...a.blocks].reverse() };
        expect(sameUiLayout(a, b)).toBe(true);
        expect(sameUiLayout(a, defaultUiLayout())).toBe(false);
    });
});

describe("dock strips", () => {
    it("moves an item within a strip using the pre-removal insertion index", () => {
        const layout = defaultUiLayout();
        const down = moveStripItem(
            layout,
            { side: "left", index: 0 },
            { side: "left", index: 3 },
        );
        expect(stripIds(down, "left")).toEqual([
            "hitsounds",
            "timing",
            "compose",
            "structure",
            "history",
        ]);
        const up = moveStripItem(
            layout,
            { side: "left", index: 3 },
            { side: "left", index: 0 },
        );
        expect(stripIds(up, "left")[0]).toBe("structure");
        // Dropping an item where it already is changes nothing
        expect(
            moveStripItem(
                layout,
                { side: "left", index: 1 },
                { side: "left", index: 2 },
            ),
        ).toBe(layout);
    });

    it("moves an item across strips and to the other side", () => {
        const layout = defaultUiLayout();
        const moved = moveStripItem(
            layout,
            { side: "left", index: 1 },
            { side: "right", index: 0 },
        );
        expect(stripIds(moved, "right")[0]).toBe("hitsounds");
        expect(stripSideOf(moved, "hitsounds")).toBe("right");

        const other = moveStripItemToOtherSide(layout, "right", 0);
        const leftIds = stripIds(other, "left");
        expect(leftIds[leftIds.length - 1]).toBe("setup");
    });

    it("takes the docked panel along when its button changes side", () => {
        const layout = newInstallUiLayout();
        const moved = moveStripItemToOtherSide(layout, "left", 2);
        expect(stripSideOf(moved, "timing")).toBe("right");
        const opened = toggleDockedBlock(moved, "timing");
        expect(dockedTabs(opened, "right", "top")).toEqual(["timing"]);
        expect(zoneHasTabs(opened, "left")).toBe(false);

        // A panel docked away from its button stays where it was put
        const apart = dockBlock(layout, "timing", "right", "bottom");
        const back = moveStripItemToOtherSide(apart, "left", 2);
        expect(back.blocks).toEqual(apart.blocks);
        expect(back.zones).toEqual(apart.zones);
    });

    it("adds, renames and removes quick actions but never block buttons", () => {
        let layout = addQuickAction(
            defaultUiLayout(),
            "left",
            "audio.metronome",
            "  Metronome  ",
        );
        expect(layout.strips.left[layout.strips.left.length - 1]).toEqual({
            kind: "command",
            commandId: "audio.metronome",
            label: "Metronome",
        });
        // Duplicate command ids are ignored
        expect(addQuickAction(layout, "right", "audio.metronome", "x")).toBe(
            layout,
        );

        layout = renameQuickAction(layout, "audio.metronome", "Metro");
        expect(layout.strips.left[layout.strips.left.length - 1]).toMatchObject({
            label: "Metro",
        });

        const index = layout.strips.left.length - 1;
        layout = removeStripItem(layout, "left", index);
        expect(stripIds(layout, "left")).not.toContain("cmd:audio.metronome");
        expect(removeStripItem(layout, "left", 0)).toBe(layout);
    });

    it("stops adding quick actions at the limit", () => {
        let layout = defaultUiLayout();
        for (let i = 0; i < MAX_QUICK_ACTIONS + 2; i++) {
            layout = addQuickAction(layout, "left", `cmd.${i}`, `c${i}`);
        }
        expect(layout.strips.left.filter((i) => i.kind === "command")).toHaveLength(
            MAX_QUICK_ACTIONS,
        );
    });

    it("suggests short labels from command titles", () => {
        expect(suggestQuickLabel("Toggle Metronome (Beats)")).toBe("Metronome");
        expect(suggestQuickLabel("Open Options…")).toBe("Options");
        expect(suggestQuickLabel("Reset Playback Rate to 1.00x")).toBe(
            "Playback",
        );
    });

    it("finds the drop index from item centers", () => {
        expect(stripDropIndex([10, 30, 50], 5)).toBe(0);
        expect(stripDropIndex([10, 30, 50], 35)).toBe(2);
        expect(stripDropIndex([10, 30, 50], 99)).toBe(3);
        expect(stripDropIndex([], 5)).toBe(0);
    });
});

describe("zone widths", () => {
    it("clamps the stored width", () => {
        const layout = defaultUiLayout();
        expect(setZoneWidth(layout, "left", 50).zones.left.width).toBe(
            MIN_ZONE_WIDTH,
        );
        expect(setZoneWidth(layout, "left", 5000).zones.left.width).toBe(
            MAX_ZONE_WIDTH,
        );
        expect(setZoneWidth(layout, "left", DEFAULT_ZONE_WIDTH)).toBe(layout);
    });

    it("gives no space to zones without open tabs", () => {
        const widths = resolveZoneWidths(defaultUiLayout(), 1600);
        expect(widths).toMatchObject({ left: 0, right: 0 });
    });

    it("keeps the stage wide enough by shrinking the wider zone first", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = dockBlock(layout, "view", "right");
        layout = setZoneWidth(layout, "left", 560);
        layout = setZoneWidth(layout, "right", 300);

        const roomy = resolveZoneWidths(layout, 1600);
        expect(roomy).toMatchObject({ left: 560, right: 300 });

        const tight = resolveZoneWidths(layout, 1200);
        expect(tight.left + tight.right).toBeLessThanOrEqual(
            1200 - DOCK_CHROME_WIDTH - MIN_STAGE_WIDTH,
        );
        expect(tight.left).toBeGreaterThanOrEqual(tight.right);
        expect(tight.right).toBeGreaterThanOrEqual(MIN_ZONE_WIDTH);
        expect(tight.collapsed).toEqual({ left: false, right: false });
    });

    it("folds a zone into its tab bar when minimum widths do not fit", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = dockBlock(layout, "view", "right");
        const widths = resolveZoneWidths(layout, 960);
        expect(widths.collapsed.right).toBe(true);
        expect(widths.right).toBe(COLLAPSED_ZONE_WIDTH);
        expect(widths.left + widths.right).toBeLessThanOrEqual(
            960 - DOCK_CHROME_WIDTH - MIN_STAGE_WIDTH,
        );
    });

    it("folds the zone that was not used last", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = dockBlock(layout, "view", "right");
        expect(resolveZoneWidths(layout, 960, "right")).toEqual({
            left: COLLAPSED_ZONE_WIDTH,
            right: DEFAULT_ZONE_WIDTH,
            collapsed: { left: true, right: false },
        });
        // Left by default, as before the last used one counted
        expect(resolveZoneWidths(layout, 960)).toEqual(
            resolveZoneWidths(layout, 960, "left"),
        );
        // A single zone fits whatever the last used one was
        const single = dockBlock(defaultUiLayout(), "timing", "left");
        expect(resolveZoneWidths(single, 960, "right")).toEqual({
            left: DEFAULT_ZONE_WIDTH,
            right: 0,
            collapsed: { left: false, right: false },
        });
    });

    it("shows both zones from 1008 px, at full width from 1128 px", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left");
        layout = dockBlock(layout, "view", "right");
        const unfolded = { left: false, right: false };
        expect(resolveZoneWidths(layout, 1007).collapsed.right).toBe(true);
        expect(resolveZoneWidths(layout, 1008)).toEqual({
            left: MIN_ZONE_WIDTH,
            right: MIN_ZONE_WIDTH,
            collapsed: unfolded,
        });
        expect(resolveZoneWidths(layout, 1128)).toEqual({
            left: DEFAULT_ZONE_WIDTH,
            right: DEFAULT_ZONE_WIDTH,
            collapsed: unfolded,
        });
    });

    it("folds even a single zone below 768 px", () => {
        const layout = dockBlock(defaultUiLayout(), "view", "right");
        expect(resolveZoneWidths(layout, 768, "right").collapsed.right).toBe(
            false,
        );
        expect(resolveZoneWidths(layout, 767, "right").collapsed.right).toBe(
            true,
        );
    });
});

describe("playfield position", () => {
    it("clamps and snaps the anchor", () => {
        expect(clampFieldAnchor(2)).toBe(1);
        expect(clampFieldAnchor(-1)).toBe(0);
        expect(clampFieldAnchor(Number.NaN)).toBe(0.5);
        expect(snapFieldAnchor(0.51)).toBe(0.5);
        expect(snapFieldAnchor(0.34)).toBe(0.333);
        expect(snapFieldAnchor(0.66)).toBe(0.667);
        expect(snapFieldAnchor(0.42)).toBe(0.42);
    });

    it("updates a single pane and keeps identity when unchanged", () => {
        const layout = defaultUiLayout();
        const next = setFieldAnchor(layout, "reference", 0.25);
        expect(next.fieldAnchor).toEqual({
            editor: 0.5,
            editorSplit: 0.5,
            reference: 0.25,
            playtest: 0.5,
        });
        expect(setFieldAnchor(layout, "editor", 0.5)).toBe(layout);
    });

    it("keeps the split view editor position apart from the solo one", () => {
        const layout = setFieldAnchor(defaultUiLayout(), "editor", 0.2);
        const split = setFieldAnchor(layout, "editorSplit", 0.7);
        expect(split.fieldAnchor.editor).toBe(0.2);
        expect(split.fieldAnchor.editorSplit).toBe(0.7);
        expect(sanitizeUiLayout(split).fieldAnchor.editorSplit).toBe(0.7);
    });

    it("keeps the centered formula at 0.5 and never leaves the pane", () => {
        expect(fieldLeft(600, 4, 70)).toBe((600 - 280) / 2);
        expect(fieldLeft(600, 4, 70, 0.5)).toBe((600 - 280) / 2);
        expect(fieldLeft(600, 4, 70, 0)).toBe(0);
        expect(fieldLeft(600, 4, 70, 1)).toBe(600 - 280);
        expect(fieldLeft(600, 4, 70, 0.25)).toBe(0.25 * 600 - 140);
        // A field wider than the pane stays centered like before
        expect(fieldLeft(200, 4, 70, 0.1)).toBe((200 - 280) / 2);
    });

    it("detects the window edge for dock drops", () => {
        expect(dockDropSide(40, 1600)).toBe("left");
        expect(dockDropSide(1590, 1600)).toBe("right");
        expect(dockDropSide(800, 1600)).toBeNull();
    });
});

describe("side pane order", () => {
    it("opens the playtest / reference pane on the right by default", () => {
        expect(defaultUiLayout().sidePaneSide).toBe("right");
        // Layouts saved before the swap existed, and bad values
        const legacy = JSON.parse(JSON.stringify(defaultUiLayout()));
        delete legacy.sidePaneSide;
        expect(sanitizeUiLayout(legacy).sidePaneSide).toBe("right");
        expect(
            sanitizeUiLayout({ ...legacy, sidePaneSide: "top" }).sidePaneSide,
        ).toBe("right");
    });

    it("swaps sides, survives presets and keeps identity when unchanged", () => {
        const layout = defaultUiLayout();
        expect(setSidePaneSide(layout, "right")).toBe(layout);
        const swapped = setSidePaneSide(layout, "left");
        expect(swapped.sidePaneSide).toBe("left");
        expect(sameUiLayout(swapped, layout)).toBe(false);
        expect(
            sanitizeUiLayout(JSON.parse(JSON.stringify(swapped))).sidePaneSide,
        ).toBe("left");
    });
});

describe("minimap layout", () => {
    const DEFAULT_MM = { position: "left", width: 54, hidden: false };

    it("starts attached left at 54 px on every minimap pane", () => {
        expect(defaultUiLayout().minimap).toEqual({
            editor: DEFAULT_MM,
            editorSplit: DEFAULT_MM,
            reference: DEFAULT_MM,
        });
    });

    it("gives layouts saved before the movable minimap the default", () => {
        const legacy = { ...defaultUiLayout() } as Record<string, unknown>;
        delete legacy.minimap;
        const layout = sanitizeUiLayout(legacy);
        expect(layout.minimap.editor).toEqual(DEFAULT_MM);
        expect(layout.minimap.reference).toEqual(DEFAULT_MM);
        expect(sameUiLayout(layout, defaultUiLayout())).toBe(true);
    });

    it("sanitizes stored minimap layouts", () => {
        const layout = sanitizeUiLayout({
            ...defaultUiLayout(),
            minimap: {
                editor: { position: "right", width: 400, hidden: true },
                editorSplit: { position: 1.7, width: "a" },
                reference: { position: "top", width: 10, hidden: "yes" },
            },
        });
        expect(layout.minimap).toEqual({
            editor: { position: "right", width: 160, hidden: true },
            editorSplit: { position: 1, width: 54, hidden: false },
            reference: { position: "left", width: 26, hidden: false },
        });
        expect(sanitizeMinimapLayout(null)).toEqual(DEFAULT_MM);
        expect(
            sanitizeMinimapLayout({ position: Number.NaN }).position,
        ).toBe("left");
        expect(sanitizeMinimapLayout({ position: 0.12345 }).position).toBe(
            0.123,
        );
    });

    it("patches one pane at a time and keeps identity when unchanged", () => {
        const layout = defaultUiLayout();
        const moved = setMinimapLayout(layout, "reference", {
            position: 0.2,
            width: 80,
        });
        expect(moved.minimap.reference).toEqual({
            position: 0.2,
            width: 80,
            hidden: false,
        });
        expect(moved.minimap.editor).toBe(layout.minimap.editor);
        expect(moved.minimap.editorSplit).toBe(layout.minimap.editorSplit);
        expect(setMinimapLayout(moved, "reference", { width: 80 })).toBe(moved);

        const hidden = setMinimapLayout(moved, "editorSplit", { hidden: true });
        expect(hidden.minimap.editorSplit.hidden).toBe(true);
        expect(hidden.minimap.editor.hidden).toBe(false);
        // Moving the minimap counts as a layout change (marks presets modified)
        expect(sameUiLayout(hidden, layout)).toBe(false);
    });
});

describe("FPS counter position", () => {
    it("stores a clamped stage fraction and keeps identity when unchanged", () => {
        const layout = defaultUiLayout();
        const moved = setFpsPosition(layout, { x: 1.4, y: 0.25 });
        expect(moved.fpsPosition).toEqual({ x: 1, y: 0.25 });
        expect(setFpsPosition(moved, { x: 1, y: 0.25 })).toBe(moved);
        expect(setFpsPosition(moved, null).fpsPosition).toBeNull();
    });

    it("drops invalid stored positions", () => {
        expect(sanitizeFpsPosition({ x: "a", y: 0 })).toBeNull();
        expect(sanitizeFpsPosition(null)).toBeNull();
        expect(sanitizeFpsPosition({ x: 0.1, y: 0.9 })).toEqual({
            x: 0.1,
            y: 0.9,
        });
    });
});

describe("layout presets", () => {
    it("saves, renames, updates and deletes presets", () => {
        const layout = dockBlock(defaultUiLayout(), "timing", "left");
        const saved = savePreset([], "  Timing   mode ", layout);
        expect(saved).not.toBeNull();
        const { presets, id } = saved!;
        expect(presets[0].name).toBe("Timing mode");
        expect(findPreset(presets, id)?.layout).toEqual(layout);

        const second = savePreset(presets, "timing MODE", defaultUiLayout());
        expect(second!.presets[1].name).toBe("timing MODE (2)");
        expect(second!.id).toBe("preset-2");

        const renamed = renamePreset(second!.presets, "preset-2", "Review");
        expect(renamed[1].name).toBe("Review");
        expect(renamePreset(renamed, "preset-2", "   ")[1].name).toBe("Review");

        const updated = updatePreset(renamed, "preset-2", layout);
        expect(updated[1].layout).toEqual(layout);

        expect(deletePreset(updated, "preset-1").map((p) => p.id)).toEqual([
            "preset-2",
        ]);
    });

    it("rejects empty names and stops at the preset limit", () => {
        expect(savePreset([], "   ", defaultUiLayout())).toBeNull();
        let presets = [] as ReturnType<typeof sanitizeLayoutPresets>;
        for (let i = 0; i < MAX_LAYOUT_PRESETS; i++) {
            presets = savePreset(presets, `P${i}`, defaultUiLayout())!.presets;
        }
        expect(savePreset(presets, "One more", defaultUiLayout())).toBeNull();
    });

    it("sanitizes persisted presets and the active preset id", () => {
        const presets = sanitizeLayoutPresets([
            { id: "a", name: "One", layout: defaultUiLayout() },
            { id: "a", name: "Dup id", layout: defaultUiLayout() },
            { id: "b", name: "", layout: defaultUiLayout() },
            { id: "c", name: "One", layout: {} },
            { id: "d", name: "No layout" },
            "nope",
        ]);
        expect(presets.map((p) => [p.id, p.name])).toEqual([
            ["a", "One"],
            ["c", "One (2)"],
        ]);
        expect(sanitizeLayoutPresets("x")).toEqual([]);
        expect(sanitizeActivePresetId("c", presets)).toBe("c");
        expect(sanitizeActivePresetId("zzz", presets)).toBeNull();
        expect(sanitizeActivePresetId(3, presets)).toBeNull();
    });
});

describe("stacked dock groups", () => {
    function stacked() {
        let layout = dockBlock(defaultUiLayout(), "timing", "left", "top");
        layout = dockBlock(layout, "compose", "left", "bottom");
        return layout;
    }

    it("docks into the top and bottom groups of the same column", () => {
        const layout = stacked();
        const { top, bottom } = layout.zones.left.stacks;
        expect(top).toEqual({ order: ["timing"], activeId: "timing" });
        expect(bottom).toEqual({ order: ["compose"], activeId: "compose" });
        expect(layout.blocks.find((b) => b.id === "compose")).toMatchObject({
            placement: "left",
            slot: "bottom",
        });
        // One column, so the zone takes a single width
        const widths = resolveZoneWidths(layout, 1600);
        expect(widths.left).toBe(DEFAULT_ZONE_WIDTH);
        expect(widths.right).toBe(0);
    });

    it("moves a docked block to the other group of its column", () => {
        let layout = dockBlock(defaultUiLayout(), "timing", "left", "top");
        layout = dockBlock(layout, "timing", "left", "bottom");
        expect(layout.zones.left.stacks.top.order).toEqual([]);
        expect(layout.zones.left.stacks.top.activeId).toBeNull();
        expect(layout.zones.left.stacks.bottom.order).toEqual(["timing"]);
    });

    it("keeps the other group when one group loses its last tab", () => {
        let layout = closeDockedBlock(stacked(), "compose");
        expect(layout.zones.left.stacks.bottom.activeId).toBeNull();
        expect(layout.zones.left.stacks.top.activeId).toBe("timing");
        expect(zoneHasTabs(layout, "left")).toBe(true);
        layout = closeDockedBlock(layout, "timing");
        expect(zoneHasTabs(layout, "left")).toBe(false);
        expect(resolveZoneWidths(layout, 1600).left).toBe(0);
    });

    it("toggles tabs inside their own group", () => {
        let layout = dockBlock(stacked(), "hitsounds", "left", "bottom");
        // compose is no longer the active tab of the bottom group
        layout = toggleDockedBlock(layout, "compose");
        expect(layout.zones.left.stacks.bottom.activeId).toBe("compose");
        expect(layout.zones.left.stacks.top.activeId).toBe("timing");
        layout = toggleDockedBlock(layout, "compose");
        expect(layout.zones.left.stacks.bottom.activeId).toBe("hitsounds");
    });

    it("clamps the split and keeps both groups tall enough", () => {
        expect(clampZoneSplit(0.05)).toBe(0.2);
        expect(clampZoneSplit(0.95)).toBe(0.8);
        expect(clampZoneSplit(Number.NaN)).toBe(0.5);
        // 400 px column: each group keeps MIN_STACK_HEIGHT (30%)
        expect(clampZoneSplit(0.1, 400)).toBe(MIN_STACK_HEIGHT / 400);
        expect(clampZoneSplit(0.9, 400)).toBe(0.7);
        // Too short for two groups: falls back to an even split
        expect(clampZoneSplit(0.3, 200)).toBe(0.5);

        const layout = stacked();
        expect(setZoneSplit(layout, "left", 0.9).zones.left.split).toBe(0.8);
        expect(setZoneSplit(layout, "left", 0.5)).toBe(layout);
    });

    it("swaps the groups of a column and mirrors the split", () => {
        const layout = setZoneSplit(stacked(), "left", 0.3);
        const swapped = swapZoneStacks(layout, "left");
        expect(swapped.zones.left.split).toBe(0.7);
        expect(swapped.zones.left.stacks.top.activeId).toBe("compose");
        expect(swapped.zones.left.stacks.bottom.activeId).toBe("timing");
        expect(swapped.blocks.find((b) => b.id === "timing")?.slot).toBe(
            "bottom",
        );
        expect(swapped.blocks.find((b) => b.id === "compose")?.slot).toBe(
            "top",
        );
        // Swapping twice restores the original arrangement
        expect(sameUiLayout(swapZoneStacks(swapped, "left"), layout)).toBe(
            true,
        );
        // The other column is untouched
        expect(swapped.zones.right).toEqual(layout.zones.right);
    });

    it("keeps the group when a block floats and docks back", () => {
        let layout = undockBlock(stacked(), "compose", { x: 400, y: 100 });
        layout = syncFloatingBlocks(layout, [
            { id: "compose", x: 410, y: 110, collapsed: false },
        ]);
        expect(layout.blocks.find((b) => b.id === "compose")).toMatchObject({
            placement: "floating",
            slot: "bottom",
            x: 410,
        });
    });

    it("migrates the pre-stack zone format and round-trips the new one", () => {
        const legacy = sanitizeUiLayout({
            zones: {
                right: { width: 320, order: ["view"], activeId: "view" },
            },
            blocks: [{ id: "view", placement: "right", open: true }],
        });
        expect(legacy.zones.right.stacks.top).toEqual({
            order: ["view"],
            activeId: "view",
        });
        expect(legacy.zones.right.stacks.bottom.activeId).toBeNull();
        expect(legacy.zones.right.width).toBe(320);

        const layout = setZoneSplit(stacked(), "left", 0.35);
        const roundTrip = sanitizeUiLayout(
            JSON.parse(JSON.stringify(layout)),
        );
        expect(roundTrip).toEqual(layout);

        const badSlot = sanitizeUiLayout({
            blocks: [
                { id: "view", placement: "right", slot: "middle", open: true },
            ],
        });
        expect(badSlot.blocks.find((b) => b.id === "view")?.slot).toBe("top");
    });
});

describe("dock drop target", () => {
    const viewport = { width: 1600, height: 900 };

    it("picks the side from the edge and the group from the vertical half", () => {
        expect(dockDropTarget(40, 100, viewport)).toEqual({
            side: "left",
            slot: "top",
        });
        expect(dockDropTarget(40, 800, viewport)).toEqual({
            side: "left",
            slot: "bottom",
        });
        expect(dockDropTarget(1590, 100, viewport)).toEqual({
            side: "right",
            slot: "top",
        });
        expect(dockDropTarget(1590, 800, viewport)).toEqual({
            side: "right",
            slot: "bottom",
        });
        expect(dockDropTarget(800, 100, viewport)).toBeNull();
    });

    it("only docks right at the edge outside customize mode", () => {
        const layout = newInstallUiLayout();
        const at = (x: number) =>
            dockDropPreview(layout, x, 100, viewport, DOCK_DROP_EDGE_NARROW);
        expect(at(56)?.side).toBe("left");
        expect(at(57)).toBeNull();
        expect(at(1544)?.side).toBe("right");
        expect(at(1543)).toBeNull();
        // The same spot docks while customizing
        expect(dockDropPreview(layout, 57, 100, viewport)?.side).toBe("left");
    });

    it("previews the whole column unless the other group is taken", () => {
        const empty = defaultUiLayout();
        expect(dockDropPreview(empty, 40, 100, viewport)).toEqual({
            side: "left",
            slot: "top",
            area: "full",
        });
        expect(dockDropPreview(empty, 800, 100, viewport)).toBeNull();

        const bottomTaken = dockBlock(empty, "timing", "left", "bottom");
        // The top half only gets half the column
        expect(dockDropPreview(bottomTaken, 40, 100, viewport)).toEqual({
            side: "left",
            slot: "top",
            area: "top",
        });
        // Joining the occupied group leaves the other one empty: full column
        expect(dockDropPreview(bottomTaken, 40, 800, viewport)).toEqual({
            side: "left",
            slot: "bottom",
            area: "full",
        });
        // The right column is still empty
        expect(dockDropPreview(bottomTaken, 1590, 100, viewport)?.area).toBe(
            "full",
        );
    });
});
