import { describe, expect, it } from "vitest";
import {
    defaultDifficulty,
    filterBeatmapSets,
    filteredDifficultyKeys,
    groupBeatmapSets,
    mapEntryKey,
    matchesFirst,
    matchingDifficultyKeys,
    type BeatmapSetGroup,
    type LibraryMapEntry,
} from "./library";

function setOf(diffs: readonly [string, number][]): BeatmapSetGroup {
    return groupBeatmapSets(
        diffs.map(
            ([diffName, keyCount]): LibraryMapEntry => ({
                libraryId: "osu-stable",
                libraryName: "osu! stable",
                libraryKind: "osu-stable",
                mapPath: `C:\\Songs\\Set\\${diffName}-${keyCount}.osu`,
                folderName: "Set",
                title: "Galaxy Collapse",
                titleUnicode: "",
                artist: "Kurokotei",
                artistUnicode: "",
                mapper: "Mapper",
                diffName,
                keyCount,
                minBpm: 180,
                maxBpm: 180,
                modifiedMs: 0,
            }),
        ),
    )[0];
}

const set = setOf([
    ["Easy", 4],
    ["Hard", 4],
    ["Insane", 4],
    ["Hard", 7],
]);

function matches(query: string, of = set): string[] | null {
    const keys = matchingDifficultyKeys(of, query);
    return (
        keys &&
        of.difficulties
            .filter((d) => keys.has(mapEntryKey(d)))
            .map((d) => `${d.diffName} ${d.keyCount}K`)
    );
}

describe("difficulties matched by the library search", () => {
    it("singles out nothing when the search is about the song", () => {
        expect(matches("")).toBeNull();
        expect(matches("  ")).toBeNull();
        expect(matches("galaxy kurokotei")).toBeNull();
        expect(matches("nothing like this")).toBeNull();
    });

    it("matches by name and keymode, with or without words of the song", () => {
        expect(matches("hard")).toEqual(["Hard 4K", "Hard 7K"]);
        expect(matches("galaxy HARD")).toEqual(["Hard 4K", "Hard 7K"]);
        expect(matches("hard 7k")).toEqual(["Hard 7K"]);
    });

    it("takes any word when no difficulty has them all, like the set list", () => {
        const query = "easy insane";
        expect(filterBeatmapSets([set], filterFor(query))).toHaveLength(1);
        expect(matches(query)).toEqual(["Easy 4K", "Insane 4K"]);
    });

    it("only looks at the difficulties the keymode filter left", () => {
        const [only4k] = filterBeatmapSets([set], {
            ...filterFor("hard"),
            keymode: 4,
        });
        expect(matches("hard", only4k)).toEqual(["Hard 4K"]);
    });

    it("selects the first match, or the first of the set without one", () => {
        expect(defaultDifficulty(set, "insane")?.diffName).toBe("Insane");
        expect(defaultDifficulty(set, "galaxy")?.diffName).toBe("Easy");
        expect(defaultDifficulty(set, "")?.diffName).toBe("Easy");
    });
});

describe("difficulty filter of the detail panel", () => {
    const names = (diffs: readonly LibraryMapEntry[]) =>
        diffs.map((d) => `${d.diffName} ${d.keyCount}K`);

    it("matches the difficulties with every word", () => {
        const matched = (query: string) => {
            const keys = filteredDifficultyKeys(set, query);
            return (
                keys &&
                names(set.difficulties.filter((d) => keys.has(mapEntryKey(d))))
            );
        };
        expect(matched("hard 4k")).toEqual(["Hard 4K"]);
        expect(matched("easy insane")).toEqual([]);
        // The song is not looked at here
        expect(matched("galaxy")).toEqual([]);
        expect(matched(" ")).toBeNull();
    });

    it("puts the matches on top without hiding or reordering the rest", () => {
        const order = (query: string) =>
            names(
                matchesFirst(
                    set.difficulties,
                    filteredDifficultyKeys(set, query),
                ),
            );
        expect(order("hard")).toEqual([
            "Hard 4K",
            "Hard 7K",
            "Easy 4K",
            "Insane 4K",
        ]);
        expect(order("nothing")).toEqual(names(set.difficulties));
        expect(order("")).toEqual(names(set.difficulties));
    });

    it("ranks by the filter first and the library search second", () => {
        const searched = matchesFirst(
            set.difficulties,
            matchingDifficultyKeys(set, "hard"),
        );
        expect(
            names(matchesFirst(searched, filteredDifficultyKeys(set, "4k"))),
        ).toEqual(["Hard 4K", "Easy 4K", "Insane 4K", "Hard 7K"]);
    });
});

function filterFor(query: string) {
    return { query, libraryId: "all", keymode: "all" as const };
}
