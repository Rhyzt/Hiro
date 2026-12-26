import { describe, expect, it } from "vitest";
import {
    copyChartKeys,
    emptyMapData,
    findGoneMapPaths,
    libraryRootFor,
    mapDataKeyPath,
    mapDataPaths,
    parseMapDataFile,
    removeMapDataPaths,
    serializeMapDataFile,
    type MapData,
} from "./mapData";
import { addSection, parseSectionStore } from "./sections";

const sections = addSection([], { name: "Drop", start: 1000, end: 5000 });

function sample(): MapData {
    return {
        sections: { "c:/songs/a/map.osu": sections },
        checkPrefs: {
            "c:/songs/b/song.ssc#1": {
                ignoredKeys: ["k"],
                allowedSnaps: [],
                disabledAutoSnaps: [],
            },
        },
        audioOffsets: { "c:/songs/b/song.ssc": 12 },
        workTime: { "c:/songs/a/map.osu": 60000, "d:/other/x.qua": 1000 },
        usage: { appMs: 7200000, editingMs: 3600000 },
    };
}

describe("map data file", () => {
    it("round-trips every slice", () => {
        const data = sample();
        expect(parseMapDataFile(serializeMapDataFile(data))).toEqual(data);
    });

    it("rejects damaged or foreign files", () => {
        expect(parseMapDataFile("not json")).toBeNull();
        expect(parseMapDataFile("[]")).toBeNull();
        expect(parseMapDataFile('{"version":99}')).toBeNull();
        expect(parseMapDataFile('{"version":1}')).toEqual(emptyMapData());
    });

    it("drops invalid entries the same way the old stores did", () => {
        const raw = JSON.stringify({
            version: 1,
            sections: { "c:/a.osu": "nope" },
            checkPrefs: [],
            audioOffsets: { "c:/a.osu": "12" },
            workTime: { "c:/a.osu": -5, "c:/b.osu": 2000 },
        });
        expect(parseMapDataFile(raw)).toEqual({
            ...emptyMapData(),
            workTime: { "c:/b.osu": 2000 },
        });
    });

    it("converts legacy backslash section keys to the shared key form", () => {
        const legacy = JSON.stringify({ "c:\\songs\\set\\map.osu#2": sections });
        expect(Object.keys(parseSectionStore(legacy))).toEqual([
            "c:/songs/set/map.osu#2",
        ]);
    });
});

describe("copyChartKeys", () => {
    const slice = {
        "c:/maps/set/a.osu": "a",
        "c:/maps/set/s.ssc#0": "s0",
        "c:/maps/set/s.ssc#2": "s2",
        "c:/maps/set/s.ssc.osu": "other",
        "d:/songs/set/a.osu": "old",
        "d:/songs/set/b.osu": "old",
    };

    it("gives the copies what their originals have", () => {
        const next = copyChartKeys(slice, [
            { from: "C:\\maps\\Set\\a.osu", to: "D:\\Songs\\Set\\a.osu" },
            { from: "C:\\maps\\Set\\b.osu", to: "D:\\Songs\\Set\\b.osu" },
            { from: "C:\\maps\\Set\\s.ssc", to: "D:\\Songs\\Set\\s.ssc" },
        ]);
        expect(next).toEqual({
            "c:/maps/set/a.osu": "a",
            "c:/maps/set/s.ssc#0": "s0",
            "c:/maps/set/s.ssc#2": "s2",
            "c:/maps/set/s.ssc.osu": "other",
            "d:/songs/set/a.osu": "a",
            "d:/songs/set/s.ssc#0": "s0",
            "d:/songs/set/s.ssc#2": "s2",
        });
    });

    it("takes only the chart that was cut out, now the first one", () => {
        const next = copyChartKeys(slice, [
            { from: "C:/maps/Set/s.ssc", to: "D:/Songs/One/s.ssc", cutIndex: 2 },
        ]);
        expect(next).toEqual({ ...slice, "d:/songs/one/s.ssc#0": "s2" });
    });
});

describe("map data cleanup", () => {
    it("lists and removes map paths, ignoring the chart index", () => {
        const data = sample();
        expect(mapDataKeyPath("c:/x/song #1.ssc#3")).toBe("c:/x/song #1.ssc");
        expect(mapDataPaths(data).sort()).toEqual([
            "c:/songs/a/map.osu",
            "c:/songs/b/song.ssc",
            "d:/other/x.qua",
        ]);

        const pruned = removeMapDataPaths(data, new Set(["c:/songs/b/song.ssc"]));
        expect(pruned.checkPrefs).toEqual({});
        expect(pruned.audioOffsets).toEqual({});
        expect(pruned.sections).toBe(data.sections);
        expect(pruned.workTime).toBe(data.workTime);
        expect(removeMapDataPaths(data, new Set())).toBe(data);
    });

    it("finds the deepest library root, matching drive paths case-insensitively", () => {
        const roots = ["C:\\Songs", "C:\\Songs\\Packs"];
        expect(libraryRootFor("c:/songs/packs/set/map.osu", roots)).toEqual({
            root: "C:\\Songs\\Packs",
            relative: "set/map.osu",
        });
        expect(libraryRootFor("d:/elsewhere/map.osu", roots)).toBeNull();
    });

    it("only deletes maps confirmed missing inside a reachable library", async () => {
        const onDisk = new Set(["C:\\Songs", "C:\\Songs/a/map.osu"]);
        const checked: string[] = [];
        const exists = async (p: string): Promise<boolean | null> => {
            checked.push(p);
            if (p.includes("broken")) return null;
            return onDisk.has(p);
        };
        const gone = await findGoneMapPaths(
            [
                "c:/songs/a/map.osu", // still there
                "c:/songs/b/map.osu", // deleted
                "c:/songs/broken/map.osu", // check failed
                "e:/unplugged/map.osu", // root unreachable
                "f:/no-library/map.osu", // outside every library
            ],
            ["C:\\Songs", "E:\\Unplugged"],
            exists,
        );
        expect([...gone]).toEqual(["c:/songs/b/map.osu"]);
        // Paths are checked with the library root as the user picked it
        expect(checked).toContain("C:\\Songs/b/map.osu");
        expect(checked).not.toContain("e:/unplugged/map.osu");
        expect(checked).not.toContain("f:/no-library/map.osu");
    });
});
