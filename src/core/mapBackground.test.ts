import { describe, expect, it } from "vitest";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseQua, writeQua } from "./formats/qua";
import { parseSmCharts, writeSm, writeSsc } from "./formats/sm";
import {
    applyBackgroundToSiblings,
    listSiblingBackgroundMaps,
    setChartBackground,
} from "./mapBackground";
import type { FileOps } from "./saveMap";

function makeMemoryFs(initial: Record<string, string>): {
    ops: FileOps;
    files: Map<string, string>;
} {
    const files = new Map<string, string>(Object.entries(initial));
    const norm = (p: string) => p.replace(/\\/g, "/");
    const ops: FileOps = {
        async exists(path) {
            return files.has(norm(path));
        },
        async makeDir() {},
        async list(dir) {
            const prefix = norm(dir).replace(/\/$/, "") + "/";
            const out: string[] = [];
            for (const key of files.keys()) {
                if (key.startsWith(prefix)) {
                    const rest = key.slice(prefix.length);
                    if (!rest.includes("/")) out.push(rest);
                }
            }
            return out;
        },
        async readText(path) {
            const val = files.get(norm(path));
            if (val === undefined) throw new Error(`Missing: ${path}`);
            return val;
        },
        async writeText(path, content) {
            files.set(norm(path), content);
        },
        async copy(from, to) {
            const val = files.get(norm(from));
            if (val === undefined) throw new Error(`Missing: ${from}`);
            files.set(norm(to), val);
        },
        async rename(from, to) {
            const val = files.get(norm(from));
            if (val === undefined) throw new Error(`Missing: ${from}`);
            files.delete(norm(from));
            files.set(norm(to), val);
        },
        async remove(path) {
            files.delete(norm(path));
        },
    };
    return { ops, files };
}

const SAMPLE_OSU = [
    "osu file format v14",
    "",
    "[General]",
    "AudioFilename: song.mp3",
    "Mode: 3",
    "",
    "[Metadata]",
    "Title:Demo",
    "Artist:Art",
    "Creator:Map",
    "Version:4K",
    "",
    "[Difficulty]",
    "HPDrainRate:8",
    "CircleSize:4",
    "OverallDifficulty:8",
    "",
    "[Events]",
    '0,0,"old.jpg",0,0',
    'Video,-500,"mv.mp4"',
    "2,1000,3000",
    "",
    "[TimingPoints]",
    "0,500,4,1,0,100,1,0",
    "",
    "[HitObjects]",
    "64,192,1000,1,0,0:0:0:0:",
    "",
].join("\r\n");

describe("map background management across formats", () => {
    it("replaces and removes background in .osu while preserving video and breaks", () => {
        const parsed = parseOsu(SAMPLE_OSU);
        expect(parsed.backgroundFile).toBe("old.jpg");
        expect(setChartBackground(parsed, "old.jpg")).toBe(parsed);

        const replaced = setChartBackground(parsed, "new.png");
        const reparsedReplaced = parseOsu(writeOsu(replaced));
        expect(reparsedReplaced.backgroundFile).toBe("new.png");
        expect(reparsedReplaced.videoFile).toBe("mv.mp4");
        expect(reparsedReplaced.breaks).toEqual([{ start: 1000, end: 3000 }]);

        const removed = setChartBackground(replaced, undefined);
        const osuNoBg = writeOsu(removed);
        const reparsedRemoved = parseOsu(osuNoBg);
        expect(reparsedRemoved.backgroundFile).toBeUndefined();
        expect(reparsedRemoved.videoFile).toBe("mv.mp4");
        expect(reparsedRemoved.breaks).toEqual([{ start: 1000, end: 3000 }]);
    });

    it("replaces and removes background in .qua", () => {
        const quaText = [
            "AudioFile: song.mp3",
            "BackgroundFile: old.jpg",
            "Mode: Keys4",
            "Title: Demo",
            "Artist: Art",
            "Creator: Map",
            "DifficultyName: 4K",
            "TimingPoints:",
            "- StartTime: 0",
            "  Bpm: 120",
            "SliderVelocities: []",
            "HitObjects: []",
        ].join("\n");

        const parsed = parseQua(quaText);
        const changed = parseQua(
            writeQua(setChartBackground(parsed, "bg.webp")),
        );
        expect(changed.backgroundFile).toBe("bg.webp");

        const cleared = parseQua(
            writeQua(setChartBackground(changed, undefined)),
        );
        expect(cleared.backgroundFile).toBeUndefined();
    });

    it("replaces and removes #BACKGROUND in .sm and .ssc", () => {
        const smText = [
            "#TITLE:Demo;",
            "#ARTIST:Art;",
            "#MUSIC:song.mp3;",
            "#BACKGROUND:old.jpg;",
            "#OFFSET:0;",
            "#BPMS:0=120;",
            "#NOTES:",
            "     dance-single:",
            "     :",
            "     Challenge:",
            "     10:",
            "     0,0,0,0,0:",
            "1000",
            "0000",
            "0000",
            "0000",
            ";",
        ].join("\n");

        const smChart = parseSmCharts(smText)[0].chart;
        const smUpdated = parseSmCharts(
            writeSm(setChartBackground(smChart, "fresh.png")),
        )[0].chart;
        expect(smUpdated.backgroundFile).toBe("fresh.png");

        const smRemoved = parseSmCharts(
            writeSm(setChartBackground(smUpdated, undefined)),
        )[0].chart;
        expect(smRemoved.backgroundFile).toBeUndefined();

        const sscText = [
            "#VERSION:0.83;",
            "#TITLE:Demo;",
            "#ARTIST:Art;",
            "#MUSIC:song.mp3;",
            "#BACKGROUND:old.jpg;",
            "#OFFSET:0;",
            "#BPMS:0=120;",
            "#NOTEDATA:;",
            "#STEPSTYPE:dance-single;",
            "#DIFFICULTY:Challenge;",
            "#METER:10;",
            "#NOTES:",
            "1000",
            "0000",
            "0000",
            "0000",
            ";",
        ].join("\n");

        const sscChart = parseSmCharts(sscText)[0].chart;
        const sscUpdated = parseSmCharts(
            writeSsc(setChartBackground(sscChart, "cover.jpg")),
        )[0].chart;
        expect(sscUpdated.backgroundFile).toBe("cover.jpg");

        const sscRemoved = parseSmCharts(
            writeSsc(setChartBackground(sscUpdated, undefined)),
        )[0].chart;
        expect(sscRemoved.backgroundFile).toBeUndefined();
    });

    it("applies background updates to sibling .osu maps safely", async () => {
        const { ops } = makeMemoryFs({
            "/lib/set/a.osu": SAMPLE_OSU,
            "/lib/set/b.osu": SAMPLE_OSU.replace(
                "Version:4K",
                "Version:4K Hard",
            ),
        });

        const siblings = await listSiblingBackgroundMaps(
            ops,
            "/lib/set/a.osu",
            "osu",
        );
        expect(siblings).toEqual(["/lib/set/b.osu"]);

        const summary = await applyBackgroundToSiblings(
            ops,
            [{ mapPath: "/lib/set/b.osu", backupDir: "/backups/b" }],
            "shared.png",
        );
        expect(summary.updatedPaths).toEqual(["/lib/set/b.osu"]);
        expect(summary.errors).toEqual([]);
        expect(
            parseOsu(await ops.readText("/lib/set/b.osu")).backgroundFile,
        ).toBe("shared.png");
    });
});
