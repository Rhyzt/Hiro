import { describe, expect, it } from "vitest";
import { addNote } from "../edit";
import { formatModTimestamp } from "../modTimestamp";
import { saveMap, type FileOps } from "../saveMap";
import { snapTime } from "../timing";
import {
    formatHitObject,
    osuTimeMs,
    osuWholeMsNotes,
    parseOsu,
    writeOsu,
} from "./osu";

// 185 BPM: beatLength 324.324..., 1/4 lines at 81.081 ms steps, so most
// lines fall between whole ms. osu! stores 486.486 -> 486, 567.568 -> 567.
const OSU_185 = `osu file format v14

[General]
AudioFilename: audio.mp3
Mode: 3

[Metadata]
Title:Song
Artist:Artist
Creator:Mapper
Version:4K

[Difficulty]
HPDrainRate:8
CircleSize:4
OverallDifficulty:8

[Events]

[TimingPoints]
0,324.324324324324,4,1,0,100,1,0

[HitObjects]
64,192,486,1,0,0:0:0:0:
64,192,567,1,0,0:0:0:0:
64,192,648,1,0,0:0:0:0:
`;

function hitObjectLines(text: string): string[] {
    const start = text.indexOf("[HitObjects]");
    return text
        .slice(start)
        .split(/\r?\n/)
        .slice(1)
        .filter((l) => l.trim() !== "");
}

describe("osu! hit object times", () => {
    it("truncates to whole ms like osu! does", () => {
        expect(osuTimeMs(567.568)).toBe(567);
        expect(osuTimeMs(648.649)).toBe(648);
        expect(osuTimeMs(81)).toBe(81);
        // Float noise just under a whole ms still means that ms
        expect(osuTimeMs(299.9999999)).toBe(300);
    });

    it("truncates long note tails too", () => {
        expect(
            formatHitObject(
                { id: 1, type: "ln", lane: 0, time: 567.568, release: 648.649 },
                4,
            ),
        ).toBe("64,192,567,128,0,648:0:0:0:0:");
    });

    it("rewrites an untouched .osu with the same hit object times", () => {
        const chart = parseOsu(OSU_185);
        expect(hitObjectLines(writeOsu(chart))).toEqual(hitObjectLines(OSU_185));
    });

    it("saves a note placed in Hiro on the same ms as osu!'s note on that line", () => {
        const chart = parseOsu(OSU_185);
        // Lane 2 on the line osu! stored as 567 (the real line is 567.568)
        const t = snapTime(chart.timingPoints, 567, 4);
        expect(t).toBeCloseTo(567.568, 2);
        const edited = addNote(chart, 2, t, t);
        const lines = hitObjectLines(writeOsu(edited));
        expect(lines).toContain("64,192,567,1,0,0:0:0:0:");
        expect(lines).toContain("320,192,567,1,0,0:0:0:0:");
    });

    it("passes the save read-back check with truncated times", async () => {
        const path = "lib/Song/song.osu";
        const files = new Map<string, string>([[path, OSU_185]]);
        const ops: FileOps = {
            exists: async (p) => files.has(p),
            makeDir: async () => {},
            list: async () => [],
            readText: async (p) => files.get(p) ?? "",
            writeText: async (p, c) => {
                files.set(p, c);
            },
            copy: async (a, b) => {
                files.set(b, files.get(a) ?? "");
            },
            rename: async (a, b) => {
                files.set(b, files.get(a) ?? "");
                files.delete(a);
            },
            remove: async (p) => {
                files.delete(p);
            },
        };
        const chart = parseOsu(OSU_185);
        const edited = addNote(
            chart,
            3,
            snapTime(chart.timingPoints, 729, 4),
            snapTime(chart.timingPoints, 729, 4),
        );
        const res = await saveMap(ops, path, "backups/song", edited, new Date(2026, 11, 9), {
            text: OSU_185,
        });
        expect(res.status).toBe("saved");
        expect(hitObjectLines(files.get(path) ?? "")).toContain(
            "448,192,729,1,0,0:0:0:0:",
        );
    });
});

describe(".osu notes in memory", () => {
    it("puts a note placed on a snap line on the same ms as osu!'s note", () => {
        const chart = parseOsu(OSU_185);
        const t = snapTime(chart.timingPoints, 567, 4);
        const placed = osuWholeMsNotes(addNote(chart, 2, t, t));
        const onLine = placed.notes.filter((n) => n.time === 567);
        expect(onLine.map((n) => n.lane).sort()).toEqual([0, 2]);
    });

    it("returns the same chart when every time is already whole", () => {
        const chart = parseOsu(OSU_185);
        expect(osuWholeMsNotes(chart)).toBe(chart);
    });

    it("loads fractional times (osu!lazer files) on whole ms", () => {
        const lazer = OSU_185.replace("64,192,567,1", "64,192,567.568,1");
        const chart = parseOsu(lazer);
        expect(chart.notes.map((n) => n.time)).toEqual([486, 567, 648]);
    });

    it("keeps a very short LN at least 1 ms long", () => {
        const chart = parseOsu(OSU_185);
        const withLn = {
            ...chart,
            notes: [
                ...chart.notes,
                {
                    id: 99,
                    type: "ln" as const,
                    lane: 3,
                    time: 700.2,
                    release: 700.9,
                },
            ],
        };
        const ln = osuWholeMsNotes(withLn).notes.find((n) => n.id === 99);
        expect(ln).toMatchObject({ time: 700, release: 701 });
    });
});

describe("modding timestamps", () => {
    const notes = [{ time: 567.568, lane: 1 }];

    it("truncates times for .osu maps", () => {
        expect(formatModTimestamp(notes, true)).toBe("00:00:567 (567|1) - ");
    });

    it("keeps rounding for other formats", () => {
        expect(formatModTimestamp(notes)).toBe("00:00:568 (568|1) - ");
    });
});
