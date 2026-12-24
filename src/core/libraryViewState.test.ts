import { describe, expect, it } from "vitest";
import {
    buildExplorerRows,
    groupBeatmapSets,
    type LibraryMapEntry,
} from "./library";
import {
    captureLibraryScroll,
    LIBRARY_SCROLL_TOP,
    restoreLibraryScroll,
    type ExplorerRowPosition,
} from "./libraryViewState";

function rowsOf(folders: readonly string[]): ExplorerRowPosition[] {
    const sets = groupBeatmapSets(
        folders.map(
            (folderName): LibraryMapEntry => ({
                libraryId: "osu-stable",
                libraryName: "osu! stable",
                libraryKind: "osu-stable",
                mapPath: `C:\\Songs\\${folderName}\\a.osu`,
                folderName,
                title: folderName,
                titleUnicode: "",
                artist: "Artist",
                artistUnicode: "",
                mapper: "Mapper",
                diffName: "Hard",
                keyCount: 4,
                minBpm: 180,
                maxBpm: 180,
                modifiedMs: 0,
            }),
        ),
    );
    return buildExplorerRows(sets, {
        groupByPack: false,
        expandedPackIds: new Set(),
        autoExpandAll: false,
        sortBy: "title",
        randomSeed: 0,
    }).map((row, i) => ({ row, top: i * 68, height: 62 }));
}

describe("Library Explorer scroll kept while it is closed", () => {
    it("comes back to the same position when nothing changed", () => {
        const rows = rowsOf(["A", "B", "C", "D"]);
        for (const top of [0, 10, 68, 150]) {
            const saved = captureLibraryScroll(rows, top);
            expect(restoreLibraryScroll(rows, saved)).toBe(top);
        }
    });

    it("follows the first row on screen when the list was reordered", () => {
        const saved = captureLibraryScroll(rowsOf(["A", "B", "C", "D"]), 78);
        // D was saved and moved to the top: B is one row lower
        expect(restoreLibraryScroll(rowsOf(["D", "A", "B", "C"]), saved)).toBe(
            146,
        );
    });

    it("falls back to the plain position when that row is gone", () => {
        const saved = captureLibraryScroll(rowsOf(["A", "B", "C", "D"]), 78);
        expect(restoreLibraryScroll(rowsOf(["A", "C", "D"]), saved)).toBe(78);
        expect(restoreLibraryScroll([], saved)).toBe(78);
    });

    it("stays at the top when it was there, whatever was added above", () => {
        const saved = captureLibraryScroll(rowsOf(["B", "C"]), 0);
        expect(saved).toBe(LIBRARY_SCROLL_TOP);
        expect(restoreLibraryScroll(rowsOf(["A", "B", "C"]), saved)).toBe(0);
    });
});
