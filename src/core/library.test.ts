import { describe, expect, it } from "vitest";
import {
    changedLibraryMapPaths,
    createLibrarySource,
    DEFAULT_LIBRARY_FILTER,
    filterAndSortSets,
    findLibraryForPath,
    formatBpmRange,
    formatChartLength,
    groupBeatmapSets,
    groupRecentMaps,
    librarySetMaps,
    mapEntryKey,
    MAX_RECENT_MAPS,
    parseLibraries,
    recordRecentMap,
    removeLibrarySetMaps,
    removeRecentMaps,
    type LibraryMapEntry,
    type RecentMapEntry,
} from "./library";

describe("formatChartLength", () => {
    it("formats minutes and seconds", () => {
        expect(formatChartLength(154_000)).toBe("2:34");
        expect(formatChartLength(5_400)).toBe("0:05");
        expect(formatChartLength(59_600)).toBe("1:00");
    });

    it("adds hours past one hour", () => {
        expect(formatChartLength(3_725_000)).toBe("1:02:05");
    });

    it("shows a placeholder for unknown lengths", () => {
        expect(formatChartLength(undefined)).toBe("??:??");
        expect(formatChartLength(0)).toBe("??:??");
        expect(formatChartLength(Number.NaN)).toBe("??:??");
    });
});

function sampleEntries(): LibraryMapEntry[] {
    return [
        {
            libraryId: "osu-stable",
            libraryName: "osu! stable",
            libraryKind: "osu-stable",
            mapPath: "C:\\osu\\Songs\\1000 Camellia - Ghost\\ghost_4k.osu",
            folderName: "1000 Camellia - Ghost",
            title: "Ghost",
            titleUnicode: "Ghost",
            artist: "Camellia",
            artistUnicode: "かめりあ",
            mapper: "Rhyzt",
            diffName: "4K Hard",
            keyCount: 4,
            minBpm: 110,
            maxBpm: 220,
            modifiedMs: 2000,
        },
        {
            libraryId: "osu-stable",
            libraryName: "osu! stable",
            libraryKind: "osu-stable",
            mapPath: "C:\\osu\\Songs\\1000 Camellia - Ghost\\ghost_7k.osu",
            folderName: "1000 Camellia - Ghost",
            title: "Ghost",
            titleUnicode: "Ghost",
            artist: "Camellia",
            artistUnicode: "かめりあ",
            mapper: "Rhyzt",
            diffName: "7K Insane",
            keyCount: 7,
            minBpm: 220,
            maxBpm: 220,
            modifiedMs: 3000,
        },
        {
            libraryId: "osu-stable-2",
            libraryName: "osu! stable (Pack)",
            libraryKind: "osu-stable",
            mapPath: "D:\\Pack\\2000 XI - Freedom Dive\\fd.osu",
            folderName: "2000 XI - Freedom Dive",
            title: "Freedom Dive",
            titleUnicode: "Freedom Dive",
            artist: "xi",
            artistUnicode: "xi",
            mapper: "Nakagawa",
            diffName: "10K Another",
            keyCount: 10,
            minBpm: 222.2,
            maxBpm: 222.2,
            modifiedMs: 5000,
        },
    ];
}

describe("library core", () => {
    it("lists map files that are new or modified after a rescan", () => {
        const [a, b, c] = sampleEntries();
        const previous = [a, b];
        const next = [
            a,
            { ...b, mapPath: b.mapPath.toUpperCase(), modifiedMs: 9000 },
            c,
            { ...c, chartIndex: 1 },
        ];
        expect(changedLibraryMapPaths(previous, next)).toEqual([
            b.mapPath.toUpperCase(),
            c.mapPath,
        ]);
        expect(changedLibraryMapPaths(next, next)).toEqual([]);
    });

    it("migrates legacy libraryRoot and avoids duplicate paths on Windows", () => {
        const migrated = parseLibraries(null, "C:\\osu\\Songs");
        expect(migrated).toEqual([
            {
                id: "osu-stable",
                name: "osu! stable",
                kind: "osu-stable",
                rootPath: "C:\\osu\\Songs",
            },
        ]);

        // Duplicate with different casing/trailing slash is rejected
        expect(createLibrarySource(migrated, "c:/osu/Songs/")).toBeNull();

        const second = createLibrarySource(migrated, "D:\\CustomMaps");
        expect(second).toMatchObject({
            id: "osu-stable-2",
            kind: "osu-stable",
            rootPath: "D:\\CustomMaps",
        });
    });

    it("resolves the library containing a file path", () => {
        const libs = [
            {
                id: "osu-stable",
                name: "osu! stable",
                kind: "osu-stable" as const,
                rootPath: "C:\\osu\\Songs",
            },
        ];
        const match = findLibraryForPath(
            libs,
            "c:\\osu\\Songs\\1000 Camellia - Ghost\\ghost_4k.osu",
        );
        expect(match?.library.id).toBe("osu-stable");
        expect(match?.relativePath).toBe("1000 Camellia - Ghost/ghost_4k.osu");
        expect(findLibraryForPath(libs, "D:\\Other\\map.osu")).toBeNull();
    });

    it("groups difficulties by beatmapset and filters by query, library, and keymode", () => {
        const sets = groupBeatmapSets(sampleEntries());
        expect(sets).toHaveLength(2);

        const ghost = sets.find((s) => s.title === "Ghost")!;
        expect(ghost.keyCounts).toEqual([4, 7]);
        expect(formatBpmRange(ghost.minBpm, ghost.maxBpm)).toBe("110–220 BPM");

        // Multi-token search across artist + keymode
        const only7k = filterAndSortSets(sets, {
            ...DEFAULT_LIBRARY_FILTER,
            query: "camellia 7k",
            keymode: 7,
        });
        expect(only7k).toHaveLength(1);
        expect(only7k[0].difficulties).toHaveLength(1);
        expect(only7k[0].difficulties[0].diffName).toBe("7K Insane");

        // 10+ keymode filter + library filter
        const highKey = filterAndSortSets(sets, {
            ...DEFAULT_LIBRARY_FILTER,
            keymode: "10+",
            libraryId: "osu-stable-2",
        });
        expect(highKey.map((s) => s.title)).toEqual(["Freedom Dive"]);

        // Recent sort puts Freedom Dive (5000) before Ghost (3000)
        const byRecent = filterAndSortSets(sets, {
            ...DEFAULT_LIBRARY_FILTER,
            sortBy: "recent",
        });
        expect(byRecent.map((s) => s.title)).toEqual(["Freedom Dive", "Ghost"]);
    });

    it("finds the difficulties of a set that a filter hides", () => {
        const entries = sampleEntries();
        const [shown] = filterAndSortSets(groupBeatmapSets(entries), {
            ...DEFAULT_LIBRARY_FILTER,
            keymode: 7,
        });
        expect(shown.difficulties).toHaveLength(1);
        const inFolder = librarySetMaps(
            entries,
            shown.libraryId,
            shown.folderName.toUpperCase(),
        );
        expect(inFolder.map((m) => m.diffName)).toEqual([
            "4K Hard",
            "7K Insane",
        ]);
        expect(
            removeLibrarySetMaps(entries, shown.libraryId, shown.folderName),
        ).toEqual([entries[2]]);
    });

    it("filters low keymodes (1K–3K) like any single keymode", () => {
        const base = sampleEntries()[0];
        const sets = groupBeatmapSets([
            ...sampleEntries(),
            {
                ...base,
                mapPath: "C:\\osu\\Songs\\3000 Low\\low_1k.osu",
                folderName: "3000 Low",
                title: "Low",
                titleUnicode: "Low",
                diffName: "1K",
                keyCount: 1,
            },
            {
                ...base,
                mapPath: "C:\\osu\\Songs\\3000 Low\\low_3k.osu",
                folderName: "3000 Low",
                title: "Low",
                titleUnicode: "Low",
                diffName: "3K",
                keyCount: 3,
            },
        ]);

        for (const keymode of [1, 3]) {
            const filtered = filterAndSortSets(sets, {
                ...DEFAULT_LIBRARY_FILTER,
                keymode,
            });
            expect(filtered.map((s) => s.title)).toEqual(["Low"]);
            expect(filtered[0].difficulties.map((d) => d.keyCount)).toEqual([
                keymode,
            ]);
        }

        expect(
            filterAndSortSets(sets, { ...DEFAULT_LIBRARY_FILTER, keymode: 2 }),
        ).toEqual([]);
    });

    it("records recent maps in MRU order without duplicates", () => {
        const a = {
            mapPath: "C:\\osu\\Songs\\A\\a.osu",
            libraryId: "osu-stable",
            libraryName: "osu! stable",
            libraryKind: "osu-stable" as const,
            title: "A",
            artist: "Art",
            mapper: "Map",
            diffName: "4K",
            keyCount: 4,
            openedAt: 100,
        };
        const b = {
            ...a,
            mapPath: "C:\\osu\\Songs\\B\\b.osu",
            title: "B",
            openedAt: 200,
        };
        const aAgain = { ...a, mapPath: "c:/osu/Songs/A/a.osu", openedAt: 300 };

        let list = recordRecentMap([], a);
        list = recordRecentMap(list, b);
        list = recordRecentMap(list, aAgain);
        expect(list.map((r) => r.title)).toEqual(["A", "B"]);
        expect(list[0].openedAt).toBe(300);
    });

    it("keeps up to MAX_RECENT_MAPS recent entries by default", () => {
        let list: RecentMapEntry[] = [];
        for (let i = 0; i < MAX_RECENT_MAPS + 5; i++) {
            list = recordRecentMap(list, recent(`C:\\Songs\\S${i}\\x.osu`, i));
        }
        expect(list).toHaveLength(MAX_RECENT_MAPS);
        expect(list[0].openedAt).toBe(MAX_RECENT_MAPS + 4);
    });

    it("removes recent entries by key", () => {
        const a = recent("C:\\Songs\\A\\a.osu", 1);
        const b = recent("C:\\Songs\\B\\b.osu", 2);
        const c = { ...recent("C:\\Songs\\C\\c.sm", 3), chartIndex: 1 };
        const list = [c, b, a];
        expect(
            removeRecentMaps(list, [mapEntryKey(b), mapEntryKey(c)]).map(
                (r) => r.mapPath,
            ),
        ).toEqual([a.mapPath]);
        expect(removeRecentMaps(list, [])).toEqual(list);
    });

    it("groups recent difficulties by beatmapset in MRU order", () => {
        const a1 = recent("C:\\Songs\\A\\hard.osu", 5, "A");
        const b1 = recent("C:\\Songs\\B\\b.osu", 4, "B");
        const a2 = recent("c:/Songs/A/easy.osu", 3, "A");
        const groups = groupRecentMaps([a1, b1, a2]);
        expect(groups.map((g) => g.title)).toEqual(["A", "B"]);
        expect(groups[0].entries.map((e) => e.openedAt)).toEqual([5, 3]);
    });

    it("groups indexed entries by folder name and lazer entries by metadata", () => {
        const lazer = (path: string, openedAt: number): RecentMapEntry => ({
            ...recent(path, openedAt, "Song"),
            libraryId: "osu-lazer",
            libraryKind: "osu-lazer",
        });
        const l1 = lazer("C:\\lazer\\files\\a\\ab\\abc1", 3);
        const l2 = lazer("C:\\lazer\\files\\f\\fe\\fed2", 2);
        const other = {
            ...lazer("C:\\lazer\\files\\a\\ab\\abc9", 1),
            title: "Other",
        };
        expect(groupRecentMaps([l1, l2, other])).toHaveLength(2);

        const indexed = groupRecentMaps([l1, other], () => "Same Set");
        expect(indexed).toHaveLength(1);
    });
});

function recent(
    mapPath: string,
    openedAt: number,
    title: string = "T",
): RecentMapEntry {
    return {
        mapPath,
        libraryId: "osu-stable",
        libraryName: "osu! stable",
        libraryKind: "osu-stable",
        title,
        artist: "Art",
        mapper: "Map",
        diffName: "4K",
        keyCount: 4,
        openedAt,
    };
}
