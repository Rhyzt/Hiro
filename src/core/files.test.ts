import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { writeOsu } from "./formats/osu";
import { MemoryFs } from "./memoryFs";
import { MissingAudioError, openMap } from "./openMap";
import { ensureOriginal, saveMap } from "./saveMap";

const mapPath = "songs/set/diff.osu";
const backupDir = "backups/map1";
const oldText = writeOsu(demoChart);
const newChart = { ...demoChart, notes: demoChart.notes.slice(1) }; // one note less
const newText = writeOsu(newChart);

// A disk where the map exists and its original copy was already made
async function diskWithMap(): Promise<MemoryFs> {
    const fs = new MemoryFs();
    fs.files.set(mapPath, oldText);
    await ensureOriginal(fs, mapPath, backupDir, demoChart);
    return fs;
}

describe("saveMap", () => {
    it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
        "never leaves the real file broken (crash at operation %i)",
        async (k) => {
            const fs = await diskWithMap();
            fs.count = 0;
            fs.failAt = k;
            try {
                await saveMap(fs, mapPath, backupDir, newChart, new Date(), { text: oldText });
            } catch {
                // the simulated crash
            }
            const now = fs.files.get(mapPath);
            expect(now === oldText || now === newText).toBe(true);
        },
    );

    it("keeps the original plus the 10 newest backups", async () => {
        const fs = await diskWithMap();
        const known = { text: oldText };
        for (let i = 0; i < 15; i++) {
            const chart = i % 2 === 0 ? newChart : demoChart; // every save is a real change
            await saveMap(fs, mapPath, backupDir, chart, new Date(2027, 0, 1, 12, 0, i), known);
        }
        expect(await fs.list(backupDir)).toHaveLength(11);
    });

    it("does nothing when nothing changed", async () => {
        const fs = await diskWithMap();
        const known = { text: oldText };
        expect(await saveMap(fs, mapPath, backupDir, newChart, new Date(2027, 0, 1, 12, 0, 0), known)).toBe("saved");
        for (let i = 1; i <= 5; i++) {
            const result = await saveMap(fs, mapPath, backupDir, newChart, new Date(2027, 0, 1, 12, 0, i), known);
            expect(result).toBe("unchanged");
        }
        expect(await fs.list(backupDir)).toHaveLength(2); // the original and one backup
    });

    it("detects an outside edit and keeps that version in the backups", async () => {
        const fs = await diskWithMap();
        const known = { text: oldText };
        fs.files.set(mapPath, "edited by another program");

        const first = await saveMap(fs, mapPath, backupDir, newChart, new Date(2027, 0, 1, 12, 0, 0), known);
        expect(first).toBe("conflict");
        expect(fs.files.get(mapPath)).toBe("edited by another program");

        const forced = await saveMap(fs, mapPath, backupDir, newChart, new Date(2027, 0, 1, 12, 0, 1), known, true);
        expect(forced).toBe("saved");
        const names = await fs.list(backupDir);
        expect(names).toHaveLength(2);
        const backup = names.find((n) => !n.includes("[original]"));
        expect(fs.files.get(`${backupDir}/${backup}`)).toBe("edited by another program");
    });
});

describe("openMap", () => {
    function disk(): MemoryFs {
        const fs = new MemoryFs();
        fs.files.set(mapPath, oldText);
        return fs;
    }

    it("fails with a recognizable error when the audio is missing", async () => {
        await expect(openMap(disk(), mapPath)).rejects.toBeInstanceOf(MissingAudioError);
    });

    it("opens with a black background when the image is missing", async () => {
        const fs = disk();
        fs.files.set("songs/set/audio.mp3", "audio");
        const opened = await openMap(fs, mapPath);
        expect(opened.audioPath).toBe("songs/set/audio.mp3");
        expect(opened.backgroundPath).toBeUndefined();
    });

    it("finds the background and remembers what the file contained", async () => {
        const fs = disk();
        fs.files.set("songs/set/audio.mp3", "audio");
        fs.files.set("songs/set/bg.jpg", "image");
        const opened = await openMap(fs, mapPath);
        expect(opened.backgroundPath).toBe("songs/set/bg.jpg");
        expect(opened.known.text).toBe(oldText);
    });
});