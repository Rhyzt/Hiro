import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import {
    chartToLibraryEntry,
    ensureHiroLibrary,
    HIRO_LIBRARY_ID,
    parseLibraries,
    upsertLibraryMap,
    type LibrarySource,
    removeLibraryMapByPath,
    removeLibrarySetMaps,
    removeRecentMapsByPaths,
} from "./library";

describe("Hiro workspace library helpers", () => {
    it("removes deleted sets and single difficulties from index and recents", () => {
        const hiro = ensureHiroLibrary([], "C:\\AppData\\hiro\\maps")[0];
        const a1 = chartToLibraryEntry(
            hiro,
            "C:\\AppData\\hiro\\maps\\SetA\\diff1.osu",
            "SetA",
            demoChart,
        );
        const a2 = chartToLibraryEntry(
            hiro,
            "C:\\AppData\\hiro\\maps\\SetA\\diff2.osu",
            "SetA",
            demoChart,
        );
        const b1 = chartToLibraryEntry(
            hiro,
            "C:\\AppData\\hiro\\maps\\SetB\\diff1.osu",
            "SetB",
            demoChart,
        );

        const afterSingle = removeLibraryMapByPath([a1, a2, b1], a1.mapPath);
        expect(afterSingle.map((m) => m.mapPath)).toEqual([
            a2.mapPath,
            b1.mapPath,
        ]);

        const afterSet = removeLibrarySetMaps([a1, a2, b1], hiro.id, "seta");
        expect(afterSet.map((m) => m.mapPath)).toEqual([b1.mapPath]);

        const recents = removeRecentMapsByPaths(
            [
                {
                    mapPath: a1.mapPath,
                    libraryId: hiro.id,
                    libraryName: hiro.name,
                    libraryKind: hiro.kind,
                    title: "A",
                    artist: "X",
                    mapper: "M",
                    diffName: "1",
                    keyCount: 4,
                    openedAt: 100,
                },
                {
                    mapPath: b1.mapPath,
                    libraryId: hiro.id,
                    libraryName: hiro.name,
                    libraryKind: hiro.kind,
                    title: "B",
                    artist: "X",
                    mapper: "M",
                    diffName: "1",
                    keyCount: 4,
                    openedAt: 200,
                },
            ],
            [a1.mapPath],
        );
        expect(recents.map((r) => r.mapPath)).toEqual([b1.mapPath]);
    });

    it("always ensures a single Hiro Workspace entry at the start", () => {
        const osu: LibrarySource = {
            id: "osu-stable",
            name: "osu! stable",
            kind: "osu-stable",
            rootPath: "D:\\osu!\\Songs",
        };
        const merged = ensureHiroLibrary([osu], "C:\\AppData\\hiro\\maps");
        expect(merged).toHaveLength(2);
        expect(merged[0]).toEqual({
            id: HIRO_LIBRARY_ID,
            name: "Hiro Workspace",
            kind: "hiro",
            rootPath: "C:\\AppData\\hiro\\maps",
        });

        // Calling again updates path cleanly without duplicating
        const updated = ensureHiroLibrary(merged, "C:\\NewData\\hiro\\maps");
        expect(updated).toHaveLength(2);
        expect(updated[0].rootPath).toBe("C:\\NewData\\hiro\\maps");
    });

    it("round-trips hiro libraries through parseLibraries", () => {
        const libs = ensureHiroLibrary([], "C:\\AppData\\hiro\\maps");
        const parsed = parseLibraries(JSON.stringify(libs), null);
        expect(parsed).toEqual(libs);
    });

    it("builds and upserts a LibraryMapEntry from an open chart", () => {
        const hiro = ensureHiroLibrary([], "C:\\AppData\\hiro\\maps")[0];
        const entry = chartToLibraryEntry(
            hiro,
            "C:\\AppData\\hiro\\maps\\Demo\\test.osu",
            "Demo",
            demoChart,
            1234,
        );
        expect(entry.libraryId).toBe(HIRO_LIBRARY_ID);
        expect(entry.keyCount).toBe(demoChart.keyCount);
        expect(entry.minBpm).toBe(120);
        expect(entry.maxBpm).toBe(120);

        const list1 = upsertLibraryMap([], entry);
        expect(list1).toHaveLength(1);
        const list2 = upsertLibraryMap(list1, { ...entry, title: "Renamed" });
        expect(list2).toHaveLength(1);
        expect(list2[0].title).toBe("Renamed");
    });
});
