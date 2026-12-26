import { describe, expect, it } from "vitest";
import {
    deleteChartsInTurn,
    planSmChartDeletion,
    removeSmChartOnDisk,
    twinsToDelete,
    type ChartCut,
    type SmTwin,
} from "./deleteChart";
import { parseSmCharts, removeSmChartFromText } from "./formats/sm";
import {
    canDeleteDifficultyAlone,
    removeChartFromEntries,
    type LibraryMapEntry,
} from "./library";
import { remapChartIndexKey, shiftChartIndexKeys } from "./mapData";
import type { FileOps } from "./saveMap";

const SM_HEADER = `#TITLE:Song;
#ARTIST:Artist;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
`;

function smChart(slot: string, meter: number, rows: string): string {
    return `//---------------dance-single - ${slot}----------------
#NOTES:
     dance-single:
     :
     ${slot}:
     ${meter}:
     0,0,0,0,0:
${rows}
;
`;
}

const SM_TEXT =
    SM_HEADER +
    "\n" +
    smChart("Easy", 3, "1000\n0000\n0000\n0000") +
    smChart("Hard", 9, "1100\n0011\n0000\n0000") +
    smChart("Challenge", 12, "1111\n1111\n0000\n0000");

const SSC_TEXT = `#TITLE:Split;
#MUSIC:track.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;

//--- first ---
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Easy;
#METER:2;
#NOTES:
1000
0000
0000
0000
;

//--- second ---
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:8;
#BPMS:0.000=240.000;
#NOTES:
1100
0011
0000
0000
;
`;

describe("twinsToDelete", () => {
    const pair = (smChartIndex: number, chartIndex: number): SmTwin => ({
        smPath: "a/song.sm",
        smChartIndex,
        twin: {
            mapPath: "a/song.ssc",
            chartIndex,
            keyCount: 4,
            diffName: `Diff ${chartIndex}`,
        },
    });

    it("takes the copies of the deleted chart only", () => {
        const found = [pair(0, 2), pair(1, 0)];
        expect(
            twinsToDelete(found, { kind: "chart", chartIndex: 1 }).map(
                (t) => t.chartIndex,
            ),
        ).toEqual([0]);
        expect(twinsToDelete([], { kind: "file" })).toEqual([]);
    });

    it("lists each copy once, the later charts of a file first", () => {
        const found = [pair(0, 0), pair(0, 3), pair(1, 3), pair(0, 1)];
        expect(
            twinsToDelete(found, { kind: "file" }).map((t) => t.chartIndex),
        ).toEqual([3, 1, 0]);
    });
});

describe("removeSmChartFromText", () => {
    it("cuts a .sm chart and its comment line, keeping the rest byte for byte", () => {
        const out = removeSmChartFromText(SM_TEXT, 1);
        expect(out).toBe(
            SM_HEADER +
                "\n" +
                smChart("Easy", 3, "1000\n0000\n0000\n0000") +
                smChart("Challenge", 12, "1111\n1111\n0000\n0000"),
        );
        const charts = parseSmCharts(out!);
        expect(charts.map((c) => c.difficultySlot)).toEqual([
            "Easy",
            "Challenge",
        ]);
    });

    it("removes the first and the last .sm chart", () => {
        expect(
            parseSmCharts(removeSmChartFromText(SM_TEXT, 0)!).map(
                (c) => c.difficultySlot,
            ),
        ).toEqual(["Hard", "Challenge"]);
        const withoutLast = removeSmChartFromText(SM_TEXT, 2)!;
        expect(withoutLast.endsWith(";\n")).toBe(true);
        expect(parseSmCharts(withoutLast).map((c) => c.difficultySlot)).toEqual(
            ["Easy", "Hard"],
        );
    });

    it("cuts a whole .ssc chart block with its own timing tags", () => {
        const withoutFirst = removeSmChartFromText(SSC_TEXT, 0)!;
        expect(withoutFirst).not.toContain("--- first ---");
        expect(withoutFirst).toContain("--- second ---");
        const charts = parseSmCharts(withoutFirst);
        expect(charts).toHaveLength(1);
        expect(charts[0].difficultySlot).toBe("Hard");
        expect(charts[0].chart.smTiming?.splitTiming).toBe(true);

        const withoutLast = removeSmChartFromText(SSC_TEXT, 1)!;
        expect(withoutLast).not.toContain("#BPMS:0.000=240.000;");
        expect(parseSmCharts(withoutLast).map((c) => c.difficultySlot)).toEqual(
            ["Easy"],
        );
    });

    it("keeps CRLF files intact and returns null for a missing chart", () => {
        const crlf = SM_TEXT.replace(/\n/g, "\r\n");
        const out = removeSmChartFromText(crlf, 1)!;
        expect(out.includes("\n") && !/[^\r]\n/.test(out)).toBe(true);
        expect(parseSmCharts(out)).toHaveLength(2);
        expect(removeSmChartFromText(SM_TEXT, 3)).toBeNull();
    });
});

describe("planSmChartDeletion", () => {
    it("deletes the file when it holds a single chart", () => {
        const single = SM_HEADER + smChart("Easy", 3, "1000\n0000\n0000\n0000");
        expect(
            planSmChartDeletion(single, {
                chartIndex: 0,
                keyCount: 4,
                diffName: "Easy 3",
            }),
        ).toEqual({ kind: "file" });
    });

    it("cuts the chart when the library position matches the file", () => {
        const [, hard] = parseSmCharts(SM_TEXT);
        expect(
            planSmChartDeletion(SM_TEXT, {
                chartIndex: 1,
                keyCount: 4,
                diffName: hard.chart.metadata.diffName,
            }),
        ).toEqual({ kind: "chart", chartIndex: 1 });
    });

    it("finds by its name a chart the library lists at another position", () => {
        // Etterna's cache.db keeps its own order
        const [, hard] = parseSmCharts(SM_TEXT);
        expect(
            planSmChartDeletion(SM_TEXT, {
                chartIndex: 2,
                keyCount: 4,
                diffName: hard.chart.metadata.diffName,
            }),
        ).toEqual({ kind: "chart", chartIndex: 1 });
    });

    it("refuses it when the name does not tell which one it is", () => {
        const twice = SM_TEXT + smChart("Hard", 9, "0011\n1100\n0000\n0000");
        for (const diffName of ["Hard 9", "Hard"]) {
            expect(() =>
                planSmChartDeletion(twice, {
                    chartIndex: 0,
                    keyCount: 4,
                    diffName,
                }),
            ).toThrow(/different position/);
        }
    });
});

function memoryFs(files: Record<string, string>): FileOps & {
    files: Record<string, string>;
} {
    const store = { ...files };
    return {
        files: store,
        exists: async (p) => p in store,
        makeDir: async () => {},
        list: async (dir) =>
            Object.keys(store)
                .filter((p) => p.startsWith(`${dir}/`))
                .map((p) => p.slice(dir.length + 1)),
        readText: async (p) => {
            if (!(p in store)) throw new Error(`missing ${p}`);
            return store[p];
        },
        writeText: async (p, c) => {
            store[p] = c;
        },
        copy: async (from, to) => {
            store[to] = store[from];
        },
        rename: async (from, to) => {
            store[to] = store[from];
            delete store[from];
        },
        remove: async (p) => {
            delete store[p];
        },
    };
}

describe("removeSmChartOnDisk", () => {
    it("rewrites the file without the chart and keeps backups", async () => {
        const fs = memoryFs({ "C:/Songs/Set/song.sm": SM_TEXT });
        const now = new Date(2026, 11, 8, 12, 0, 0);
        const next = await removeSmChartOnDisk(
            fs,
            "C:/Songs/Set/song.sm",
            "C:/backups/set",
            1,
            now,
        );
        expect(fs.files["C:/Songs/Set/song.sm"]).toBe(next);
        expect(parseSmCharts(next).map((c) => c.difficultySlot)).toEqual([
            "Easy",
            "Challenge",
        ]);
        const backups = Object.keys(fs.files).filter((p) =>
            p.startsWith("C:/backups/set/"),
        );
        // [original] plus the dated copy of the previous version
        expect(backups).toHaveLength(2);
        for (const b of backups) expect(fs.files[b]).toBe(SM_TEXT);
        expect(Object.keys(fs.files).some((p) => p.endsWith(".hiro-tmp"))).toBe(
            false,
        );
    });

    it("refuses to remove the only chart and leaves the file untouched", async () => {
        const single = SM_HEADER + smChart("Easy", 3, "1000\n0000\n0000\n0000");
        const fs = memoryFs({ "C:/Songs/Set/one.sm": single });
        await expect(
            removeSmChartOnDisk(fs, "C:/Songs/Set/one.sm", "C:/backups/one", 0),
        ).rejects.toThrow(/only chart/);
        expect(fs.files["C:/Songs/Set/one.sm"]).toBe(single);
    });
});

describe("deleteChartsInTurn", () => {
    it("deletes the chosen charts of a .sm and their .ssc copies", async () => {
        // The .ssc holds the same charts in another order, and one of its own
        const files: Record<string, string[]> = {
            "a/song.sm": ["Easy", "Hard", "Challenge"],
            "a/song.ssc": ["Challenge", "Easy", "Hard", "Edit"],
        };
        const cut = (mapPath: string, chartIndex: number): ChartCut => {
            files[mapPath].splice(chartIndex, 1);
            return { mapPath, chartIndex };
        };
        const chosen = [
            { mapPath: "a/song.sm", chartIndex: 0, name: "Easy" },
            { mapPath: "a/song.sm", chartIndex: 2, name: "Challenge" },
            { mapPath: "a/song.ssc", chartIndex: 3, name: "Edit" },
        ];
        await deleteChartsInTurn(chosen, async (chart) => {
            // Each one is still where its position says
            expect(files[chart.mapPath][chart.chartIndex]).toBe(chart.name);
            const cuts: ChartCut[] = [];
            const twin = files["a/song.ssc"].indexOf(chart.name);
            if (chart.mapPath === "a/song.sm" && twin >= 0) {
                cuts.push(cut("a/song.ssc", twin));
            }
            cuts.push(cut(chart.mapPath, chart.chartIndex));
            return cuts;
        });
        expect(files).toEqual({ "a/song.sm": ["Hard"], "a/song.ssc": ["Hard"] });
    });

    it("goes on after one that could not be deleted", async () => {
        const seen: number[] = [];
        await deleteChartsInTurn(
            [0, 1, 2].map((chartIndex) => ({ mapPath: "a.sm", chartIndex })),
            async ({ mapPath, chartIndex }) => {
                seen.push(chartIndex);
                return seen.length === 1 ? [] : [{ mapPath, chartIndex }];
            },
        );
        expect(seen).toEqual([0, 1, 1]);
    });
});

describe("chart index migration", () => {
    it("drops the removed chart and moves later charts of the file down", () => {
        const base = {
            libraryId: "lib",
            libraryName: "Lib",
            libraryKind: "stepmania" as const,
            folderName: "Set",
            title: "Song",
            titleUnicode: "",
            artist: "",
            artistUnicode: "",
            mapper: "",
            keyCount: 4,
            minBpm: 120,
            maxBpm: 120,
            modifiedMs: 0,
        };
        const entries: LibraryMapEntry[] = [
            {
                ...base,
                mapPath: "C:\\Songs\\Set\\song.sm",
                chartIndex: 0,
                diffName: "A",
            },
            {
                ...base,
                mapPath: "C:\\Songs\\Set\\song.sm",
                chartIndex: 1,
                diffName: "B",
            },
            {
                ...base,
                mapPath: "c:/songs/set/SONG.sm",
                chartIndex: 2,
                diffName: "C",
            },
            {
                ...base,
                mapPath: "C:\\Songs\\Set\\other.sm",
                chartIndex: 2,
                diffName: "D",
            },
            { ...base, mapPath: "C:\\Songs\\Set\\x.osu", diffName: "E" },
        ];
        const out = removeChartFromEntries(entries, "C:/Songs/Set/song.sm", 1);
        expect(out.map((e) => [e.diffName, e.chartIndex])).toEqual([
            ["A", 0],
            ["C", 1],
            ["D", 2],
            ["E", undefined],
        ]);
    });

    it("renumbers per-chart data keys of the same file only", () => {
        expect(
            remapChartIndexKey("c:/s/song.ssc#3", "C:\\S\\Song.ssc", 1),
        ).toBe("c:/s/song.ssc#2");
        expect(
            remapChartIndexKey("c:/s/song.ssc#1", "C:/s/song.ssc", 1),
        ).toBeNull();
        expect(remapChartIndexKey("c:/s/song.ssc#0", "C:/s/song.ssc", 1)).toBe(
            "c:/s/song.ssc#0",
        );
        expect(remapChartIndexKey("c:/s/other.ssc#3", "C:/s/song.ssc", 1)).toBe(
            "c:/s/other.ssc#3",
        );
        expect(remapChartIndexKey("c:/s/song.ssc", "C:/s/song.ssc", 1)).toBe(
            "c:/s/song.ssc",
        );

        const slice = {
            "c:/s/song.ssc#0": "a",
            "c:/s/song.ssc#1": "b",
            "c:/s/song.ssc#2": "c",
            "c:/s/song.ssc#3": "d",
            "c:/s/x.osu": "e",
        };
        expect(shiftChartIndexKeys(slice, "C:/s/song.ssc", 1)).toEqual({
            "c:/s/song.ssc#0": "a",
            "c:/s/song.ssc#1": "c",
            "c:/s/song.ssc#2": "d",
            "c:/s/x.osu": "e",
        });
        const untouched = { "c:/s/x.osu": 1 };
        expect(shiftChartIndexKeys(untouched, "C:/s/song.ssc", 0)).toBe(
            untouched,
        );
    });

    it("allows deleting a difficulty alone only for editable multi-diff sets", () => {
        const diffs = [{ mapPath: "a.osu" }, { mapPath: "b.osu" }];
        const set = { libraryKind: "osu-stable" as const, difficulties: diffs };
        expect(
            canDeleteDifficultyAlone(set as never, { mapPath: "a.osu" }),
        ).toBe(true);
        expect(
            canDeleteDifficultyAlone(set as never, { mapPath: "A.QUA" }),
        ).toBe(true);
        expect(
            canDeleteDifficultyAlone(set as never, { mapPath: "a.ssc" }),
        ).toBe(true);
        expect(
            canDeleteDifficultyAlone(set as never, { mapPath: "a.mp3" }),
        ).toBe(false);
        expect(
            canDeleteDifficultyAlone(
                { libraryKind: "osu-lazer", difficulties: diffs } as never,
                { mapPath: "a.osu" },
            ),
        ).toBe(false);
        expect(
            canDeleteDifficultyAlone(
                { libraryKind: "quaver", difficulties: [diffs[0]] } as never,
                { mapPath: "a.osu" },
            ),
        ).toBe(false);
    });
});
