import { describe, expect, it } from "vitest";
import { addNote, removeNote } from "../edit";
import { openMap } from "../openMap";
import { ensureOriginal, saveMap, type FileOps } from "../saveMap";
import { listBackupVersions, loadBackupVersion } from "../versionHistory";
import { parseSmCharts, writeSm, parseSmChartAt } from "./sm";

function createMemoryFs(initial: Record<string, string>): {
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
            const prefix = `${norm(dir).replace(/\/+$/, "")}/`;
            const out = new Set<string>();
            for (const key of files.keys()) {
                if (key.startsWith(prefix)) {
                    const rest = key.slice(prefix.length);
                    if (!rest.includes("/")) out.add(rest);
                }
            }
            return [...out];
        },
        async readText(path) {
            const val = files.get(norm(path));
            if (val === undefined) throw new Error(`Missing file: ${path}`);
            return val;
        },
        async writeText(path, content) {
            files.set(norm(path), content);
        },
        async copy(from, to) {
            const val = files.get(norm(from));
            if (val === undefined) throw new Error(`Missing file: ${from}`);
            files.set(norm(to), val);
        },
        async rename(from, to) {
            const val = files.get(norm(from));
            if (val === undefined) throw new Error(`Missing file: ${from}`);
            files.set(norm(to), val);
            files.delete(norm(from));
        },
        async remove(path) {
            files.delete(norm(path));
        },
    };
    return { ops, files };
}

const MULTI_DIFF_SM = `#TITLE:Dual Chart;
#ARTIST:Tester;
#CREDIT:Mapper;
#MUSIC:song.ogg;
#BACKGROUND:bg.png;
#OFFSET:0.000;
#BPMS:0.000=120.000;
// Keep this comment untouched
#NOTES:
     dance-single:
     :
     Hard:
     10:
     0,0,0,0,0:
1000
0100
0010
0001
;
#NOTES:
     dance-single:
     Stream:
     Challenge:
     15:
     0,0,0,0,0:
1000
0000
0100
0000
0010
0000
0001
0000
;
`;

describe("in-place multi-format open, save, and backups", () => {
    it("patches only the edited difficulty in a multi-chart .sm and preserves sibling charts", async () => {
        const mapPath = "lib/Pack/Dual/dual.sm";
        const backupDir = "backups/dual";
        const { ops, files } = createMemoryFs({
            [mapPath]: MULTI_DIFF_SM,
            "lib/Pack/Dual/song.ogg": "audio",
            "lib/Pack/Dual/bg.png": "image",
        });

        const opened = await openMap(ops, mapPath, {
            chartIndex: 1,
            keyCount: 4,
            diffName: "Challenge 15",
        });
        expect(opened.format).toBe("sm");
        expect(opened.readOnly).toBe(false);
        expect(opened.chart.notes).toHaveLength(4);

        await ensureOriginal(ops, mapPath, backupDir, opened.chart);

        // Add an LN at measure 1 (2000ms -> 2500ms) in lane 2
        const edited = addNote(opened.chart, 2, 2000, 2500);
        const saved = await saveMap(
            ops,
            mapPath,
            backupDir,
            edited,
            new Date(2026, 10, 30, 12, 0, 0, 0),
            opened.known,
        );
        expect(saved.status).toBe("saved");

        const written = files.get(mapPath)!;
        expect(written).toContain("// Keep this comment untouched");

        const reparsed = parseSmCharts(written);
        expect(reparsed).toHaveLength(2);
        // Sibling difficulty #0 (Hard 10) must be completely untouched
        expect(reparsed[0].chart.notes).toHaveLength(4);
        // Edited difficulty #1 (Challenge 15) has the new LN
        expect(reparsed[1].chart.notes).toHaveLength(5);
        expect(reparsed[1].chart.notes[4]).toMatchObject({
            type: "ln",
            lane: 2,
            time: 2000,
            release: 2500,
        });

        // Version history lists both dated backup and [original] for .sm
        const versions = await listBackupVersions(ops, backupDir, {
            chartIndex: 1,
        });
        expect(versions).toHaveLength(2);
        const origChart = await loadBackupVersion(
            ops,
            backupDir,
            versions[1].fileName,
            { chartIndex: 1 },
        );
        expect(origChart.notes).toHaveLength(4);
    });

    it("edits and saves a .qua chart in-place with atomic backups", async () => {
        const mapPath = "quaver/1001/diff.qua";
        const backupDir = "backups/qua";
        const quaText = `AudioFile: song.ogg
SongPreviewTime: 15000
Mode: Keys4
Title: Quaver Test
Artist: Artist
Creator: Mapper
DifficultyName: 4K
TimingPoints:
- StartTime: 0
  Bpm: 150
SliderVelocities:
- StartTime: 1000
  Multiplier: -1.5
HitObjects:
- StartTime: 1000
  Lane: 1
- StartTime: 1500
  Lane: 2
`;
        const { ops, files } = createMemoryFs({
            [mapPath]: quaText,
            "quaver/1001/song.ogg": "audio",
        });

        const opened = await openMap(ops, mapPath);
        expect(opened.format).toBe("qua");
        expect(opened.readOnly).toBe(false);

        const edited = removeNote(opened.chart, opened.chart.notes[1].id);
        const res = await saveMap(
            ops,
            mapPath,
            backupDir,
            edited,
            new Date(2026, 10, 30, 12, 5, 0, 0),
            opened.known,
        );
        expect(res.status).toBe("saved");
        expect(files.get(mapPath)).toContain("SongPreviewTime: 15000");
        expect(files.get(mapPath)).toContain("Multiplier: -1.5");

        const reopened = await openMap(ops, mapPath);
        expect(reopened.chart.notes).toHaveLength(1);
    });

    it("opens and saves .ssc in-place while preserving gimmicks and creating backups", async () => {
        const mapPath = "lib/Pack/Gimmick/chart.ssc";
        const backupDir = "backups/ssc";
        const sscText = `#TITLE:Gimmick;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0;
#BPMS:0=180;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:16;
#WARPS:4.000=2.000;
#NOTES:
1000
0100
0010
0001
;
`;
        const { ops, files } = createMemoryFs({
            [mapPath]: sscText,
            "lib/Pack/Gimmick/song.ogg": "audio",
        });

        const opened = await openMap(ops, mapPath, { chartIndex: 0 });
        expect(opened.format).toBe("ssc");
        expect(opened.readOnly).toBe(false);

        await ensureOriginal(ops, mapPath, backupDir, opened.chart);
        const edited = addNote(opened.chart, 0, 2000, 2000, undefined, "mine");
        const saved = await saveMap(
            ops,
            mapPath,
            backupDir,
            edited,
            new Date(2026, 10, 30, 12, 10, 0, 0),
            opened.known,
        );
        expect(saved.status).toBe("saved");

        const written = files.get(mapPath)!;
        expect(written).toContain("#WARPS:4.000=2.000;");

        const reopened = await openMap(ops, mapPath, { chartIndex: 0 });
        expect(reopened.chart.notes).toHaveLength(5);
        expect(reopened.chart.notes.some((n) => n.type === "mine")).toBe(true);
    });

    it("shifts beat 0 backward cleanly if notes sit before the first red line in .sm", () => {
        const parsed = parseSmCharts(MULTI_DIFF_SM)[0].chart;
        const shifted = {
            ...parsed,
            timingPoints: [{ time: 2000, bpm: 120, meter: 4 }],
            notes: [{ id: 1, type: "rice" as const, lane: 0, time: 500 }],
        };
        const out = writeSm(shifted);
        const back = parseSmCharts(out)[0].chart;
        expect(back.notes).toHaveLength(1);
        expect(back.notes[0].time).toBe(500);
    });

    it("opens the requested 15 instead of 16 even when cache.db order is reversed and slot uses legacy aliases", () => {
        const reversedSm = `#TITLE:Alias Order;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0;
#BPMS:0=180;
#NOTES:
     dance-single:
     :
     Oni:
     16:
     0,0,0,0,0:
1000
0000
0000
0000
;
#NOTES:
     dance-single:
     :
     Heavy:
     15:
     0,0,0,0,0:
0001
0000
0000
0000
;
`;
        // Simulates cache.db listing Hard 15 at index 0 while .sm has Oni 16 at index 0
        const picked = parseSmChartAt(reversedSm, 0, {
            keyCount: 4,
            diffName: "Hard 15",
        });
        expect(picked.chartIndex).toBe(1);
        expect(picked.meter).toBe(15);
        expect(picked.chart.notes[0].lane).toBe(3);
    });
});
