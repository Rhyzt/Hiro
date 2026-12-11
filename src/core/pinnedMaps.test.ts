import { describe, expect, it } from "vitest";
import { groupBeatmapSets, mapEntryKey, type LibraryMapEntry } from "./library";
import {
    emptyPinnedMaps,
    isDiffPinned,
    isSetPinned,
    parsePinnedMaps,
    pinnedEntries,
    removePins,
    serializePinnedMaps,
    setPinKey,
    shiftPinsAfterChartRemoval,
    togglePinnedDiff,
    togglePinnedSet,
} from "./pinnedMaps";

function entry(
    folderName: string,
    file: string,
    keyCount = 4,
    chartIndex?: number,
): LibraryMapEntry {
    return {
        libraryId: "lib",
        libraryName: "Lib",
        libraryKind: "osu-stable",
        mapPath: `C:/songs/${folderName}/${file}`,
        folderName,
        title: folderName,
        titleUnicode: "",
        artist: "A",
        artistUnicode: "",
        mapper: "M",
        diffName: file,
        keyCount,
        minBpm: 120,
        maxBpm: 120,
        modifiedMs: 0,
        ...(chartIndex !== undefined ? { chartIndex } : {}),
    };
}

const a1 = entry("SetA", "easy.osu");
const a2 = entry("SetA", "hard.osu", 7);
const b1 = entry("SetB", "only.osu");
const maps = [a1, a2, b1];
const setA = setPinKey(a1);

describe("pinned maps", () => {
    it("pins a single difficulty and shows its set with just it", () => {
        const pins = togglePinnedDiff(emptyPinnedMaps(), a2, [a1, a2]);
        expect(isDiffPinned(pins, a2)).toBe(true);
        expect(isDiffPinned(pins, a1)).toBe(false);
        const sets = groupBeatmapSets(pinnedEntries(maps, pins));
        expect(sets).toHaveLength(1);
        expect(sets[0].difficulties).toEqual([a2]);
        expect(sets[0].keyCounts).toEqual([7]);
    });

    it("pins a whole set, replacing its single pins", () => {
        let pins = togglePinnedDiff(emptyPinnedMaps(), a1, [a1, a2]);
        pins = togglePinnedSet(pins, setA, [a1, a2]);
        expect(pins).toEqual({ sets: [setA], diffs: [] });
        expect(isSetPinned(pins, setA)).toBe(true);
        expect(pinnedEntries(maps, pins)).toEqual([a1, a2]);
        expect(togglePinnedSet(pins, setA, [a1, a2])).toEqual(emptyPinnedMaps());
    });

    it("unpins one difficulty of a pinned set, keeping the others", () => {
        const pins = togglePinnedDiff(
            { sets: [setA], diffs: [] },
            a1,
            [a1, a2],
        );
        expect(pins).toEqual({ sets: [], diffs: [mapEntryKey(a2)] });
    });

    it("forgets deleted maps and follows chart index shifts", () => {
        const pins = { sets: [setA], diffs: [mapEntryKey(b1)] };
        expect(removePins(pins, [setA], [])).toEqual({
            sets: [],
            diffs: [mapEntryKey(b1)],
        });
        expect(removePins(pins, [], [])).toBe(pins);
        const sm0 = entry("SetC", "song.ssc", 4, 0);
        const sm2 = entry("SetC", "song.ssc", 4, 2);
        const shifted = shiftPinsAfterChartRemoval(
            { sets: [], diffs: [mapEntryKey(sm0), mapEntryKey(sm2)] },
            "C:/songs/SetC/song.ssc",
            0,
        );
        expect(shifted.diffs).toEqual([
            mapEntryKey(entry("SetC", "song.ssc", 4, 1)),
        ]);
    });

    it("round-trips and sanitizes storage", () => {
        const pins = { sets: [setA], diffs: [mapEntryKey(b1)] };
        expect(parsePinnedMaps(serializePinnedMaps(pins))).toEqual(pins);
        expect(parsePinnedMaps('{"sets":[1,"x","x"],"diffs":"no"}')).toEqual({
            sets: ["x"],
            diffs: [],
        });
        expect(parsePinnedMaps("not json")).toEqual(emptyPinnedMaps());
    });
});
