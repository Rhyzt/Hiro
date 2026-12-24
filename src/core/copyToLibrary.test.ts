import { describe, expect, it } from "vitest";
import {
    copyDestinations,
    initialPack,
    isChartFileName,
    isolateSmChart,
} from "./copyToLibrary";
import { parseSmCharts } from "./formats/sm";
import type { LibraryKind, LibrarySource } from "./library";
import {
    assetsToTrash,
    initialAssetSelection,
    totalAssetBytes,
    type UnusedAsset,
} from "./unusedAssets";

function library(kind: LibraryKind): LibrarySource {
    return { id: kind, name: kind, kind, rootPath: `C:/${kind}` };
}

const LIBRARIES = (
    ["hiro", "osu-stable", "osu-lazer", "quaver", "stepmania"] as const
).map(library);

function destinationIds(...files: string[]): string[] {
    return copyDestinations(LIBRARIES, files).map((l) => l.id);
}

describe("copyDestinations", () => {
    it("offers only libraries that read every chart, never osu!lazer", () => {
        expect(destinationIds("a.osu")).toEqual(["hiro", "osu-stable"]);
        expect(destinationIds("a.QUA")).toEqual(["hiro", "quaver"]);
        expect(destinationIds("a.sm", "a.ssc")).toEqual(["hiro", "stepmania"]);
        expect(destinationIds("a.osu", "a.qua")).toEqual(["hiro"]);
    });

    it("knows chart files by their extension", () => {
        expect(["a.osu", "b.SSC", "a.osb", "sm"].map(isChartFileName)).toEqual([
            true,
            true,
            false,
            false,
        ]);
    });
});

describe("initialPack", () => {
    it("starts on the last pack while it exists", () => {
        const packs = { packs: ["A", "B"], hasLooseSongs: false };
        expect(initialPack(packs, "b")).toBe("B");
        expect(initialPack(packs, "Gone")).toBe("A");
        expect(initialPack(packs, "")).toBe("A");
        expect(initialPack(packs, undefined)).toBe("A");
        expect(initialPack({ ...packs, hasLooseSongs: true }, "")).toBe("");
    });

    it("has nothing to start on in an empty library", () => {
        expect(initialPack({ packs: [], hasLooseSongs: false }, "A")).toBeNull();
        expect(initialPack({ packs: [], hasLooseSongs: true }, "A")).toBe("");
    });
});

const SM_HEADER = "#TITLE:Song;\r\n#MUSIC:song.ogg;\r\n#OFFSET:0;\r\n#BPMS:0=120;\r\n";

function smNotes(slot: string, rows: string): string {
    return `\r\n//--- ${slot} ---\r\n#NOTES:\r\n     dance-single:\r\n     :\r\n     ${slot}:\r\n     5:\r\n     0:\r\n${rows}\r\n;\r\n`;
}

const EASY = smNotes("Easy", "1000\r\n0000\r\n0000\r\n0000");
const HARD = smNotes("Hard", "1000\r\n0100\r\n0010\r\n0000");
const EXPERT = smNotes("Challenge", "1111\r\n0100\r\n0010\r\n0001");

function isolate(text: string, chartIndex: number): string | null {
    const bytes = new TextEncoder().encode(text);
    const chart = parseSmCharts(text)[chartIndex].chart;
    return isolateSmChart(bytes, {
        chartIndex,
        keyCount: chart.keyCount,
        diffName: chart.metadata.diffName,
    });
}

describe("isolateSmChart", () => {
    it("keeps the header and one chart of a .sm", () => {
        const file = SM_HEADER + EASY + HARD + EXPERT;
        for (const [index, notes] of [EASY, HARD, EXPERT].entries()) {
            const cut = isolate(file, index)!;
            expect(cut.startsWith(SM_HEADER)).toBe(true);
            expect(cut).toContain(notes.trim());
            const left = parseSmCharts(cut);
            expect(left).toHaveLength(1);
            expect(left[0].chart.notes).toHaveLength(
                parseSmCharts(file)[index].chart.notes.length,
            );
        }
    });

    it("keeps one chart of a .ssc with its own tags", () => {
        const chart = (slot: string, rows: string) =>
            `#NOTEDATA:;\n#STEPSTYPE:dance-single;\n#DIFFICULTY:${slot};\n#METER:5;\n#CREDIT:${slot} mapper;\n#NOTES:\n${rows}\n;\n`;
        const file =
            "#VERSION:0.83;\n#TITLE:Song;\n#OFFSET:0;\n#BPMS:0=120;\n" +
            chart("Easy", "1000\n0000\n0000\n0000") +
            chart("Hard", "1100\n0011\n0000\n0000");
        const cut = isolate(file, 1)!;
        expect(cut).toContain("Hard mapper");
        expect(cut).not.toContain("Easy mapper");
        expect(cut).toContain("#BPMS:0=120;");
    });

    it("has nothing to cut in a file with one chart", () => {
        expect(isolate(SM_HEADER + HARD, 0)).toBeNull();
    });

    it("keeps every byte of a file that is not UTF-8", () => {
        const text = SM_HEADER.replace("Song", "S\u00e9ng") + EASY + HARD;
        const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
        const hard = parseSmCharts(text)[1].chart;
        const cut = isolateSmChart(bytes, {
            chartIndex: 1,
            keyCount: hard.keyCount,
            diffName: hard.metadata.diffName,
        })!;
        expect(cut).toContain("#TITLE:S\u00e9ng;");
        expect(cut).not.toContain("Easy");
    });

    it("refuses a chart that moved inside its file", () => {
        const bytes = new TextEncoder().encode(SM_HEADER + EASY + HARD);
        const hard = parseSmCharts(SM_HEADER + EASY + HARD)[1].chart;
        expect(() =>
            isolateSmChart(bytes, {
                chartIndex: 0,
                keyCount: 4,
                diffName: hard.metadata.diffName,
            }),
        ).toThrow(/different position/);
    });
});

describe("unused files", () => {
    const files: UnusedAsset[] = [
        { relPath: "a.png", size: 10, modifiedMs: 1, doubt: null },
        { relPath: "b.wav", size: 5, modifiedMs: 2, doubt: "Maybe" },
    ];

    it("checks only the files nothing points to", () => {
        expect([...initialAssetSelection(files)]).toEqual(["a.png"]);
    });

    it("sends the chosen files as they were listed", () => {
        const chosen = assetsToTrash(files, new Set(["b.wav", "gone"]));
        expect(chosen).toEqual([
            { relPath: "b.wav", size: 5, modifiedMs: 2, doubtful: true },
        ]);
        expect(totalAssetBytes(files)).toBe(15);
    });
});
