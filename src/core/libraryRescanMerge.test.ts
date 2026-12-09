import { describe, expect, it } from "vitest";
import { mergeRescannedLibraries, type LibraryMapEntry } from "./library";

function entry(libraryId: string, mapPath: string): LibraryMapEntry {
    return {
        libraryId,
        libraryName: libraryId,
        libraryKind: "folder" as LibraryMapEntry["libraryKind"],
        mapPath,
        folderName: mapPath.split("/")[0],
        title: mapPath,
        titleUnicode: mapPath,
        artist: "",
        artistUnicode: "",
        mapper: "",
        diffName: "",
        keyCount: 4,
        minBpm: 120,
        maxBpm: 120,
        modifiedMs: 1,
    };
}

const paths = (list: readonly LibraryMapEntry[]) =>
    list.map((m) => `${m.libraryId}:${m.mapPath}`).sort();

describe("mergeRescannedLibraries", () => {
    it("keeps sets imported and deletions made while the scan ran", () => {
        const a1 = entry("a", "s1/x.osu");
        const a2 = entry("a", "s2/x.osu");
        const b1 = entry("b", "t1/x.osu");
        const snapshot = [a1, a2, b1];
        // During the scan: s2 was deleted, s3 imported into "a", t2 into "b"
        const a3 = entry("a", "s3/x.osu");
        const b2 = entry("b", "t2/x.osu");
        const current = [a1, a3, b1, b2];
        // The scanner still saw s2 (before the delete) and missed s3
        const rescanned = [entry("a", "s1/x.osu"), entry("a", "s2/x.osu")];

        const merged = mergeRescannedLibraries(
            snapshot,
            current,
            rescanned,
            new Set(["a"]),
        );
        expect(paths(merged)).toEqual([
            "a:s1/x.osu",
            "a:s3/x.osu",
            "b:t1/x.osu",
            "b:t2/x.osu",
        ]);
    });

    it("drops sets the scan no longer finds", () => {
        const a1 = entry("a", "s1/x.osu");
        const a2 = entry("a", "s2/x.osu");
        const merged = mergeRescannedLibraries(
            [a1, a2],
            [a1, a2],
            [entry("a", "s1/x.osu")],
            new Set(["a"]),
        );
        expect(paths(merged)).toEqual(["a:s1/x.osu"]);
    });
});
