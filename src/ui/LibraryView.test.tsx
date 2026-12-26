// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DIFF_FILTER_MIN_DIFFS, type LibraryMapEntry } from "../core/library";
import type { ChartPreviewPane } from "./ChartPreviewPane";
import { LibraryView } from "./LibraryView";
import { pressKey, render, type Rendered } from "./renderTest";

const paneProps = vi.hoisted(() => ({
    last: null as ComponentProps<typeof ChartPreviewPane> | null,
}));

vi.mock("./ChartPreviewPane", () => ({
    ChartPreviewPane: (props: ComponentProps<typeof ChartPreviewPane>) => {
        paneProps.last = props;
        return null;
    },
}));
vi.mock("../platform/thumbnailCache", () => ({
    getCachedThumbnail: () => null,
    loadBannerThumbnail: async () => null,
    loadCardThumbnail: async () => null,
    subscribeThumbnailInvalidation: () => () => {},
    retainThumbnailUrl: () => {},
    releaseThumbnailUrl: () => {},
}));
vi.mock("../platform/audioPreview", () => ({
    AudioPreviewPlayer: class {
        setVolume() {}
        stop() {}
        play = async (mapPath: string) => ({
            status: "playing",
            previewTimeMs: 0,
            audioPath: `${mapPath}.mp3`,
        });
    },
}));

function entry(folder: string, diff: number): LibraryMapEntry {
    return {
        libraryId: "lib",
        libraryName: "Library",
        libraryKind: "hiro",
        mapPath: `C:/maps/${folder}/${diff}.osu`,
        folderName: folder,
        title: folder,
        titleUnicode: "",
        artist: "Artist",
        artistUnicode: "",
        mapper: "Mapper",
        diffName: `Diff ${diff}`,
        keyCount: 4,
        minBpm: 120,
        maxBpm: 120,
        modifiedMs: 0,
    };
}

const MAPS = ["Alpha", "Beta", "Gamma"].flatMap((folder) =>
    Array.from({ length: DIFF_FILTER_MIN_DIFFS + 1 }, (_, i) =>
        entry(folder, i),
    ),
);

type Props = ComponentProps<typeof LibraryView>;

function propsWith(overrides: Partial<Props>): Props {
    const noop = () => {};
    return {
        libraries: [
            { id: "lib", name: "Library", kind: "hiro", rootPath: "C:/maps" },
        ],
        maps: MAPS,
        libraryLoaded: true,
        initialLibraryId: "all",
        scanning: false,
        scanProgress: null,
        scansWaiting: 0,
        scanError: null,
        openingPath: null,
        activeSession: null,
        viewStateRef: { current: null },
        autoPreviewDiff: false,
        previewVolume: 1,
        chartPreview: { shortcut: null } as Props["chartPreview"],
        toggleChartPreviewRef: { current: null },
        onCreateRatesForDiff: noop,
        onCreateRatesForDiffs: noop,
        onBatchEditSets: noop,
        onExportSet: noop,
        onCloneLazerSet: noop,
        onCopyToLibrary: noop,
        onFindUnusedFiles: noop,
        onOpenFolder: noop,
        onDeleteSet: noop,
        onDeleteDifficulty: noop,
        onDeleteDifficulties: noop,
        onSaveAndCloseSession: noop,
        onGoHome: noop,
        onResumeEditor: noop,
        onAddLibrary: noop,
        onRescan: noop,
        onImport: noop,
        onNewChart: noop,
        onOpenMap: noop,
        pinnedMaps: { sets: [], diffs: [] },
        onTogglePinSet: noop,
        onTogglePinDiff: noop,
        ...overrides,
    };
}

describe("LibraryView", () => {
    let view: Rendered;
    const show = async (overrides: Partial<Props> = {}) => {
        const props = propsWith(overrides);
        view = await render(<LibraryView {...props} />);
        return props;
    };
    const selectedTitle = () =>
        view.container.querySelector(".set-card.selected .set-title")
            ?.textContent;
    const blurAll = () =>
        act(async () => (document.activeElement as HTMLElement).blur());

    beforeEach(() => {
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
        Element.prototype.scrollIntoView = () => {};
        // jsdom focuses inert elements, browsers do not
        const focus = HTMLElement.prototype.focus;
        vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
            this: HTMLElement,
        ) {
            if (!this.closest("[inert]")) focus.call(this);
        });
    });
    afterEach(async () => {
        await view.unmount();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("opens the selected map with Enter, unless something else used the key", async () => {
        const onOpenMap = vi.fn();
        await show({ onOpenMap });
        // The command palette closes with the same Enter that runs a command
        const used = (e: Event) => e.preventDefault();
        document.addEventListener("keydown", used);
        await pressKey({ key: "Enter", code: "Enter" });
        document.removeEventListener("keydown", used);
        expect(onOpenMap).not.toHaveBeenCalled();

        await pressKey({ key: "Enter", code: "Enter" });
        expect(onOpenMap).toHaveBeenCalledOnce();
    });

    it("moves the selection only once the set is being deleted", async () => {
        const onDeleteSet = vi.fn<Props["onDeleteSet"]>();
        await show({ onDeleteSet });
        await blurAll();
        await pressKey({ key: "ArrowDown", code: "ArrowDown" });
        expect(selectedTitle()).toBe("Beta");

        await pressKey({ key: "Delete", code: "Delete", shiftKey: true });
        expect(onDeleteSet).toHaveBeenCalledOnce();
        const [set, onDeleting] = onDeleteSet.mock.calls[0];
        expect(set.title).toBe("Beta");
        // Still asking: it may be cancelled
        expect(selectedTitle()).toBe("Beta");
        await act(async () => onDeleting());
        expect(selectedTitle()).toBe("Gamma");
    });

    it("gives the focus back to the box it was on when the preview closes", async () => {
        const { toggleChartPreviewRef } = await show();
        const toggle = () => act(async () => toggleChartPreviewRef.current?.());
        const [search, filter] = [
            ...view.container.querySelectorAll<HTMLInputElement>(
                "input.explorer-search",
            ),
        ];
        for (const box of [filter, search]) {
            await act(async () => box.focus());
            expect(document.activeElement).toBe(box);
            await toggle();
            expect(document.activeElement).toBe(document.body);
            await toggle();
            expect(document.activeElement).toBe(box);
        }
        // Nothing to go back to
        await blurAll();
        await toggle();
        await toggle();
        expect(document.activeElement).toBe(document.body);
    });

    it("tells the map preview which file is playing", async () => {
        const { toggleChartPreviewRef } = await show();
        await act(async () => toggleChartPreviewRef.current?.());
        expect(paneProps.last).toMatchObject({
            audioStatus: "playing",
            audioPath: "C:/maps/Alpha/0.osu.mp3",
        });
    });
});
