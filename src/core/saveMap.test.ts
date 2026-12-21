import { describe, expect, it } from "vitest";
import { demoChart, demoText } from "../demo";
import { writeOsu } from "./formats/osu";
import { parseSmCharts } from "./formats/sm";
import { removeNote } from "./edit";
import type { Chart } from "./model";
import {
    countUnstorableFakes,
    saveMap,
    UnsupportedNotesError,
    type FileOps,
} from "./saveMap";
import { setSmSplitTiming, updateSmOffset } from "./smTimingEdit";

const MAP_PATH = "lib/Demo/demo.osu";
const BACKUP_DIR = "backups/demo";
const NOW = new Date(2026, 11, 8, 12, 0, 0, 0);

interface TestFs {
    ops: FileOps;
    files: Map<string, string>;
    tempWrites: string[];
}

function createFs(overrides: Partial<FileOps> = {}): TestFs {
    const files = new Map<string, string>([[MAP_PATH, demoText]]);
    const tempWrites: string[] = [];
    const ops: FileOps = {
        exists: async (p) => files.has(p),
        makeDir: async () => {},
        list: async (dir) =>
            [...files.keys()]
                .filter((k) => k.startsWith(`${dir}/`))
                .map((k) => k.slice(dir.length + 1)),
        readText: async (p) => {
            const v = files.get(p);
            if (v === undefined) throw new Error(`Missing file: ${p}`);
            return v;
        },
        writeText: async (p, c) => {
            if (p.endsWith(".hiro-tmp")) tempWrites.push(p);
            files.set(p, c);
        },
        copy: async (a, b) => {
            files.set(b, files.get(a) as string);
        },
        rename: async (a, b) => {
            files.set(b, files.get(a) as string);
            files.delete(a);
        },
        remove: async (p) => {
            if (!files.delete(p)) throw new Error(`Missing file: ${p}`);
        },
        ...overrides,
    };
    return { ops, files, tempWrites };
}

function leftovers(files: Map<string, string>): string[] {
    return [...files.keys()].filter((k) => k.endsWith(".hiro-tmp"));
}

describe("saveMap safety", () => {
    it("saves normally and leaves no temporary file", async () => {
        const { ops, files } = createFs();
        const edited = removeNote(demoChart, demoChart.notes[0].id);
        const res = await saveMap(ops, MAP_PATH, BACKUP_DIR, edited, NOW, {
            text: demoText,
        });
        expect(res.status).toBe("saved");
        expect(res.status !== "conflict" && res.movedNotes).toBe(0);
        expect(leftovers(files)).toEqual([]);
        expect(files.get(MAP_PATH)).not.toBe(demoText);
    });

    it("writes the temporary file through the flushed writer when available", async () => {
        const syncedWrites: string[] = [];
        const fs = createFs();
        fs.ops.writeTextSynced = async (p, c) => {
            syncedWrites.push(p);
            fs.files.set(p, c);
        };
        const edited = removeNote(demoChart, demoChart.notes[0].id);
        const res = await saveMap(fs.ops, MAP_PATH, BACKUP_DIR, edited, NOW, {
            text: demoText,
        });
        expect(res.status).toBe("saved");
        expect(syncedWrites).toHaveLength(1);
        expect(syncedWrites[0].endsWith(".hiro-tmp")).toBe(true);
        // The plain writer is not used for the temporary file
        expect(fs.tempWrites).toEqual([]);
        expect(leftovers(fs.files)).toEqual([]);
    });

    it("returns how many .sm notes had to move to a free row", async () => {
        const smPath = "lib/Sm/chart.sm";
        const smText = `#TITLE:Overlap;\n#ARTIST:Tester;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=120;\n#NOTES:\n     dance-single:\n     :\n     Hard:\n     5:\n     0,0,0,0,0:\n1000\n0100\n0010\n0001\n;\n`;
        const fs = createFs();
        fs.files.set(smPath, smText);
        const chart = parseSmCharts(smText)[0].chart;
        const overlapping = {
            ...chart,
            notes: [...chart.notes, { ...chart.notes[0], id: 999 }],
        };
        const res = await saveMap(
            fs.ops,
            smPath,
            BACKUP_DIR,
            overlapping,
            NOW,
            { text: smText },
        );
        expect(res.status).toBe("saved");
        expect(res.status !== "conflict" && res.movedNotes).toBe(1);
    });

    it("checks .sm note times on read-back (snapped to the row grid)", async () => {
        const smPath = "lib/Sm/times.sm";
        const smText = `#TITLE:Times;\n#ARTIST:Tester;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=120;\n#NOTES:\n     dance-single:\n     :\n     Hard:\n     5:\n     0,0,0,0,0:\n1000\n0100\n0010\n0001\n;\n`;
        const chart = parseSmCharts(smText)[0].chart;
        // An off-grid note (503 ms) snaps to its row and still saves
        const offGrid = {
            ...chart,
            notes: chart.notes.map((n, i) => (i === 1 ? { ...n, time: 503 } : n)),
        };
        const okFs = createFs();
        okFs.files.set(smPath, smText);
        const ok = await saveMap(okFs.ops, smPath, BACKUP_DIR, offGrid, NOW, {
            text: smText,
        });
        expect(ok.status).toBe("saved");

        // A read-back whose notes landed elsewhere is refused
        const shifted = smText.replace("#BPMS:0=120;", "#BPMS:0=121;");
        const badFs = createFs();
        badFs.files.set(smPath, smText);
        const real = badFs.ops.readText;
        badFs.ops.readText = async (p) =>
            p.endsWith(".hiro-tmp") ? shifted : real(p);
        const edited = {
            ...chart,
            notes: chart.notes.map((n, i) => (i === 0 ? { ...n, lane: 0 } : n)),
            metadata: { ...chart.metadata, title: "Times 2" },
        };
        await expect(
            saveMap(badFs.ops, smPath, BACKUP_DIR, edited, NOW, { text: smText }),
        ).rejects.toThrow(/did not read back/);
    });

    it("rejects a read-back with the same note count but different lanes", async () => {
        const wrong = writeOsu({
            ...demoChart,
            notes: demoChart.notes.map((n, i) =>
                i === 0 ? { ...n, lane: (n.lane + 1) % demoChart.keyCount } : n,
            ),
        });
        const fs = createFs();
        const real = fs.ops.readText;
        fs.ops.readText = async (p) =>
            p.endsWith(".hiro-tmp") ? wrong : real(p);

        await expect(
            saveMap(
                fs.ops,
                MAP_PATH,
                BACKUP_DIR,
                demoChart,
                NOW,
                {
                    text: demoText,
                },
                true,
            ),
        ).rejects.toThrow(/did not read back/);
        expect(fs.files.get(MAP_PATH)).toBe(demoText);
        expect(leftovers(fs.files)).toEqual([]);
    });

    it("rejects a read-back with shifted note times in .osu", async () => {
        const wrong = writeOsu({
            ...demoChart,
            notes: demoChart.notes.map((n) =>
                n.type === "rice" ? { ...n, time: n.time + 40 } : n,
            ),
        });
        const fs = createFs();
        const real = fs.ops.readText;
        fs.ops.readText = async (p) =>
            p.endsWith(".hiro-tmp") ? wrong : real(p);

        await expect(
            saveMap(
                fs.ops,
                MAP_PATH,
                BACKUP_DIR,
                demoChart,
                NOW,
                {
                    text: demoText,
                },
                true,
            ),
        ).rejects.toThrow(/did not read back/);
        expect(leftovers(fs.files)).toEqual([]);
    });

    it("removes the temporary file when the backup copy fails", async () => {
        const fs = createFs({
            copy: async () => {
                throw new Error("disk full");
            },
        });
        const edited = removeNote(demoChart, demoChart.notes[0].id);
        await expect(
            saveMap(fs.ops, MAP_PATH, BACKUP_DIR, edited, NOW, {
                text: demoText,
            }),
        ).rejects.toThrow("disk full");
        expect(fs.files.get(MAP_PATH)).toBe(demoText);
        expect(leftovers(fs.files)).toEqual([]);
    });

    it("removes the temporary file when the final rename fails", async () => {
        const fs = createFs({
            rename: async () => {
                throw new Error("locked");
            },
        });
        const edited = removeNote(demoChart, demoChart.notes[0].id);
        await expect(
            saveMap(fs.ops, MAP_PATH, BACKUP_DIR, edited, NOW, {
                text: demoText,
            }),
        ).rejects.toThrow("locked");
        expect(leftovers(fs.files)).toEqual([]);
    });

    it("still reports saved when an old backup cannot be deleted", async () => {
        const fs = createFs();
        const realRemove = fs.ops.remove;
        let blockedRemovals = 0;
        fs.ops.remove = async (p) => {
            if (p.startsWith(`${BACKUP_DIR}/`)) {
                blockedRemovals++;
                throw new Error("locked by antivirus");
            }
            return realRemove(p);
        };
        let known = { text: demoText } as { text: string | undefined };
        let chart = demoChart;
        // Enough saves (one minute apart) for rotation to drop old backups
        for (let i = 0; i < 14; i++) {
            chart = {
                ...chart,
                notes: chart.notes.map((n, j) =>
                    j === 0 ? { ...n, time: n.time + 10 } : n,
                ),
            };
            const at = new Date(NOW.getTime() + i * 60_000);
            const res = await saveMap(fs.ops, MAP_PATH, BACKUP_DIR, chart, at, known);
            expect(res.status).toBe("saved");
            if (res.status === "conflict") return;
            known = res.known;
        }
        expect(blockedRemovals).toBeGreaterThan(0);
        expect(leftovers(fs.files)).toEqual([]);
    });

    it("uses a different temporary file for every save", async () => {
        const fs = createFs();
        const a = removeNote(demoChart, demoChart.notes[0].id);
        const b = removeNote(demoChart, demoChart.notes[1].id);
        // Same timestamp, started together: names must still not collide
        await Promise.allSettled([
            saveMap(
                fs.ops,
                MAP_PATH,
                BACKUP_DIR,
                a,
                NOW,
                { text: demoText },
                true,
            ),
            saveMap(
                fs.ops,
                MAP_PATH,
                BACKUP_DIR,
                b,
                NOW,
                { text: demoText },
                true,
            ),
        ]);
        expect(fs.tempWrites).toHaveLength(2);
        expect(new Set(fs.tempWrites).size).toBe(2);
    });
});

describe("per-chart timing in old .ssc files", () => {
    const path = "lib/Old/old.ssc";
    const text = `#VERSION:0.69;
#TITLE:Old;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:10;
#NOTES:
1000
0000
0000
0000
;
`;

    it("refuses to save it and leaves the file alone", async () => {
        const fs = createFs();
        fs.files.set(path, text);
        const opened = parseSmCharts(text)[0].chart;
        const split = setSmSplitTiming(opened, true);
        await expect(
            saveMap(fs.ops, path, BACKUP_DIR, split, NOW, { text }),
        ).rejects.toThrow(/older than 0\.70/);
        expect(fs.files.get(path)).toBe(text);
        expect(fs.tempWrites).toEqual([]);

        // With the song timing the same file saves as usual
        const edited = updateSmOffset(opened, -0.1);
        const saved = await saveMap(fs.ops, path, BACKUP_DIR, edited, NOW, {
            text,
        });
        expect(saved.status).toBe("saved");
    });
});

describe("note types a format cannot store", () => {
    const withExtras: Chart = {
        ...demoChart,
        notes: [
            ...demoChart.notes,
            { id: 901, type: "mine", lane: 0, time: 4000 },
            { id: 902, type: "mine", lane: 1, time: 4100 },
            { id: 903, type: "lift", lane: 2, time: 4200 },
        ],
    };

    it("names them and writes nothing", async () => {
        const fs = createFs();
        const attempt = saveMap(fs.ops, MAP_PATH, BACKUP_DIR, withExtras, NOW, {
            text: demoText,
        });
        await expect(attempt).rejects.toThrow(UnsupportedNotesError);
        await expect(attempt).rejects.toThrow(
            ".osu files cannot store 2 mines, 1 lift",
        );
        expect(fs.files.get(MAP_PATH)).toBe(demoText);
        expect(fs.tempWrites).toEqual([]);
        expect(leftovers(fs.files)).toEqual([]);
    });

    it("counts fakes stored as normal notes only where fakes do not exist", () => {
        const withFakes: Chart = {
            ...demoChart,
            notes: demoChart.notes.map((n, i) =>
                i < 2 && n.type === "rice" ? { ...n, fake: true } : n,
            ),
        };
        const fakes = withFakes.notes.filter((n) => n.fake).length;
        expect(fakes).toBeGreaterThan(0);
        expect(countUnstorableFakes(withFakes, "osu")).toBe(fakes);
        expect(countUnstorableFakes(withFakes, "qua")).toBe(fakes);
        expect(countUnstorableFakes(withFakes, "sm")).toBe(0);
        expect(countUnstorableFakes(withFakes, "ssc")).toBe(0);
    });

    it("still saves a .osu map with fakes (as normal notes)", async () => {
        const fs = createFs();
        const first = demoChart.notes.findIndex((n) => n.type === "rice");
        const withFake: Chart = {
            ...demoChart,
            notes: demoChart.notes.map((n, i) =>
                i === first ? { ...n, fake: true, time: n.time + 1 } : n,
            ),
        };
        const res = await saveMap(fs.ops, MAP_PATH, BACKUP_DIR, withFake, NOW, {
            text: demoText,
        });
        expect(res.status).toBe("saved");
    });
});
