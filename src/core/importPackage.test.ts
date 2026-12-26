import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { writeOsu } from "./formats/osu";
import {
    classifyImportPath,
    finalizeExtractedPackage,
    indexImportedChartSource,
    siblingEntry,
} from "./importPackage";
import { parseQua } from "./formats/qua";
import { parseSmCharts } from "./formats/sm";
import {
    groupBeatmapSets,
    HIRO_LIBRARY_ID,
    type LibrarySource,
} from "./library";
import { MemoryFs } from "./memoryFs";

const HIRO_LIB: LibrarySource = {
    id: HIRO_LIBRARY_ID,
    name: "Hiro Workspace",
    kind: "hiro",
    rootPath: "maps",
};

describe("importPackage", () => {
    it("classifies supported package and chart extensions accurately", () => {
        expect(classifyImportPath("song.osz")).toBe("package");
        expect(classifyImportPath("pack.QP")).toBe("package");
        expect(classifyImportPath("charts.zip")).toBe("package");
        expect(classifyImportPath("diff.osu")).toBe("osu");
        expect(classifyImportPath("chart.qua")).toBe("qua");
        expect(classifyImportPath("song.sm")).toBe("sm");
        expect(classifyImportPath("song.SSC")).toBe("sm");
        expect(classifyImportPath("audio.mp3")).toBeNull();
    });

    it("indexes only Mode 3 charts from an extracted .osz folder", async () => {
        const fs = new MemoryFs();
        const dir = "maps/Artist - Song";
        const maniaPath = `${dir}/mania.osu`;
        const stdPath = `${dir}/std.osu`;

        fs.files.set(maniaPath, writeOsu(demoChart));
        fs.files.set(
            stdPath,
            writeOsu(demoChart).replace("Mode: 3", "Mode: 0"),
        );

        const result = await finalizeExtractedPackage(
            fs,
            HIRO_LIB,
            {
                folderName: "Artist - Song",
                folderPath: dir,
                osuPaths: [maniaPath, stdPath],
                quaPaths: [],
                smPaths: [],
                audioFiles: ["audio.mp3"],
            },
            5000,
        );

        expect(result.entries).toHaveLength(1);
        expect(result.entries[0].mapPath).toBe(maniaPath);
        expect(result.skippedNonMania).toBe(1);
    });

    describe("packages with several songs", () => {
        const sm = (title: string) => `#TITLE:${title};
#ARTIST:A;
#CREDIT:C;
#MUSIC:song.ogg;
#OFFSET:0;
#BPMS:0=180;
#NOTES:
     dance-single:
     :
     Challenge:
     12:
     0,0,0,0,0:
1000
0100
0010
0001
;
`;
        const paths = ["maps/Pack/Song A/a.sm", "maps/Pack/Song B/b.sm"];
        function packFs() {
            const fs = new MemoryFs();
            fs.files.set(paths[0], sm("First"));
            fs.files.set(paths[1], sm("Second"));
            return fs;
        }
        const extracted = {
            folderName: "Pack",
            folderPath: "maps/Pack",
            osuPaths: [],
            quaPaths: [],
            smPaths: paths,
            audioFiles: [],
        };

        it("lists each song in its own folder, like the scanner", async () => {
            const result = await finalizeExtractedPackage(
                packFs(),
                { ...HIRO_LIB, id: "stepmania", kind: "stepmania" },
                extracted,
            );
            // Same difficulty and note count: still two songs
            expect(
                result.entries.map((e) => [e.title, e.folderName, e.packName]),
            ).toEqual([
                ["First", "Pack/Song A", "Pack"],
                ["Second", "Pack/Song B", "Pack"],
            ]);
            expect(result.folderName).toBe("Pack/Song A");
        });

        it("adds a new difficulty to the set of its siblings", async () => {
            const library = {
                ...HIRO_LIB,
                id: "stepmania",
                kind: "stepmania",
            } as const;
            const [listed] = (
                await finalizeExtractedPackage(packFs(), library, extracted)
            ).entries;
            const { chart } = parseSmCharts(sm("First"))[0];
            const added = siblingEntry(
                library,
                "maps/Pack/Song A/a.ssc",
                chart,
                1,
            );
            expect(added.chartIndex).toBe(1);
            const sets = groupBeatmapSets([listed, added]);
            expect(sets).toHaveLength(1);
            expect(sets[0].difficulties).toHaveLength(2);
            expect(sets[0].folderName).toBe("Pack/Song A");
            expect(added.packName).toBe("Pack");
        });

        it("has no packs in the Hiro Workspace", async () => {
            const result = await indexImportedChartSource(packFs(), HIRO_LIB, {
                ...extracted,
                importedWholeFolder: true,
                primaryMapPath: paths[1],
            });
            expect(
                result.entries.map((e) => [e.folderName, e.packName]),
            ).toEqual([
                ["Pack/Song B", undefined],
                ["Pack/Song A", undefined],
            ]);
            expect(result.folderName).toBe("Pack/Song B");
        });
    });

    it("preserves native .qua and .sm files inside extracted packages without generating duplicate .osu files", async () => {
        const fs = new MemoryFs();
        const dir = "maps/Pack Set";
        const quaPath = `${dir}/diff.qua`;
        const smPath = `${dir}/song.sm`;

        fs.files.set(
            quaPath,
            `AudioFile: song.ogg
Mode: Keys4
Title: Quaver Track
Artist: QArtist
Creator: QMapper
DifficultyName: 4K Hard
TimingPoints:
- StartTime: 0
  Bpm: 150
HitObjects:
- StartTime: 500
  Lane: 1
- StartTime: 750
  Lane: 2
  Type: Mine
`,
        );

        fs.files.set(
            smPath,
            `#TITLE:SM Track;
#ARTIST:SArtist;
#CREDIT:Stepper;
#MUSIC:;
#OFFSET:0;
#BPMS:0=180;
#NOTES:
     dance-single:
     :
     Challenge:
     12:
     0,0,0,0,0:
1000
0100
0010
0001
;
`,
        );

        const result = await finalizeExtractedPackage(
            fs,
            HIRO_LIB,
            {
                folderName: "Pack Set",
                folderPath: dir,
                osuPaths: [],
                quaPaths: [quaPath],
                smPaths: [smPath],
                audioFiles: ["fallback.ogg"],
            },
            7000,
        );

        expect(result.entries).toHaveLength(2);
        expect(result.entries[0].mapPath).toBe(quaPath);
        expect(result.entries[1].mapPath).toBe(smPath);
        expect(result.entries[1].chartIndex).toBe(0);
        expect(result.quaMapPaths).toEqual([quaPath]);

        // Zero duplicate .osu files should be written into the folder
        const osuFiles = [...fs.files.keys()].filter((p) =>
            p.toLowerCase().endsWith(".osu"),
        );
        expect(osuFiles).toEqual([]);

        const parsedQua = parseQua(fs.files.get(quaPath)!);
        expect(parsedQua.metadata.title).toBe("Quaver Track");
        expect(parsedQua.audioFile).toBe("song.ogg");
        expect(parsedQua.notes).toHaveLength(2);

        // Empty #MUSIC in .sm falls back to extracted audio in-place
        const parsedSm = parseSmCharts(fs.files.get(smPath)!)[0].chart;
        expect(parsedSm.metadata.title).toBe("SM Track");
        expect(parsedSm.audioFile).toBe("fallback.ogg");
        expect(parsedSm.notes).toHaveLength(4);
    });
});
