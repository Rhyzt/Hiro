import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { writeOsu } from "./formats/osu";
import { MemoryFs } from "./memoryFs";
import { MissingAudioError, openMap, relativePathInside } from "./openMap";
import { ensureOriginal, saveMap, type DiskState } from "./saveMap";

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
                await saveMap(fs, mapPath, backupDir, newChart, new Date(), {
                    text: oldText,
                });
            } catch {
                // the simulated crash
            }
            const now = fs.files.get(mapPath);
            expect(now === oldText || now === newText).toBe(true);
        },
    );

    it("keeps the original plus the 10 newest backups", async () => {
        const fs = await diskWithMap();
        let known: DiskState = { text: oldText };
        for (let i = 0; i < 15; i++) {
            const chart = i % 2 === 0 ? newChart : demoChart; // every save is a real change
            const result = await saveMap(
                fs,
                mapPath,
                backupDir,
                chart,
                new Date(2027, 0, 1, 12, 0, i),
                known,
            );
            expect(result.status).toBe("saved");
            if (result.status !== "conflict") known = result.known;
        }
        expect(await fs.list(backupDir)).toHaveLength(11);
    });

    it("does nothing when nothing changed", async () => {
        const fs = await diskWithMap();
        let known: DiskState = { text: oldText };
        const first = await saveMap(
            fs,
            mapPath,
            backupDir,
            newChart,
            new Date(2027, 0, 1, 12, 0, 0),
            known,
        );
        expect(first.status).toBe("saved");
        if (first.status !== "conflict") known = first.known;

        for (let i = 1; i <= 5; i++) {
            const result = await saveMap(
                fs,
                mapPath,
                backupDir,
                newChart,
                new Date(2027, 0, 1, 12, 0, i),
                known,
            );
            expect(result.status).toBe("unchanged");
        }
        expect(await fs.list(backupDir)).toHaveLength(2); // the original and one backup
    });

    it("detects an outside edit and keeps that version in the backups", async () => {
        const fs = await diskWithMap();
        const known: DiskState = { text: oldText };
        fs.files.set(mapPath, "edited by another program");

        const first = await saveMap(
            fs,
            mapPath,
            backupDir,
            newChart,
            new Date(2027, 0, 1, 12, 0, 0),
            known,
        );
        expect(first.status).toBe("conflict");
        expect(fs.files.get(mapPath)).toBe("edited by another program");

        const forced = await saveMap(
            fs,
            mapPath,
            backupDir,
            newChart,
            new Date(2027, 0, 1, 12, 0, 1),
            known,
            true,
        );
        expect(forced.status).toBe("saved");
        const names = await fs.list(backupDir);
        expect(names).toHaveLength(2);
        const backup = names.find((n) => !n.includes("[original]"));
        expect(fs.files.get(`${backupDir}/${backup}`)).toBe(
            "edited by another program",
        );
    });
});

describe("openMap", () => {
    function disk(): MemoryFs {
        const fs = new MemoryFs();
        fs.files.set(mapPath, oldText);
        return fs;
    }

    it("fails with a recognizable error when the audio is missing", async () => {
        await expect(openMap(disk(), mapPath)).rejects.toBeInstanceOf(
            MissingAudioError,
        );
    });

    it("says that the map has no audio and cannot be opened", () => {
        const missing = new MissingAudioError("song.mp3").message;
        expect(missing).toContain("has no audio");
        expect(missing).toContain('"song.mp3"');
        expect(missing).toContain("cannot open a map from the library");
        // A map that names no file does not show empty quotes
        const unnamed = new MissingAudioError("").message;
        expect(unnamed).toContain("has no audio");
        expect(unnamed).not.toContain('""');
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

    it("preserves Windows backslashes when resolving sibling files", async () => {
        const fs = new MemoryFs();
        const winMap = "C:\\osu!\\Songs\\123 Set\\diff.osu";
        fs.files.set(winMap, oldText);
        fs.files.set("C:\\osu!\\Songs\\123 Set\\audio.mp3", "audio");
        const opened = await openMap(fs, winMap);
        expect(opened.audioPath).toBe("C:\\osu!\\Songs\\123 Set\\audio.mp3");
    });
});

describe("relativePathInside", () => {
    it("handles Windows case-insensitivity and trailing slashes", () => {
        expect(
            relativePathInside(
                "C:\\osu!\\Songs\\",
                "c:\\osu!\\songs\\123 Set\\diff.osu",
            ),
        ).toBe("123 Set/diff.osu");
    });

    it("rejects sibling folders that share the same prefix", () => {
        expect(
            relativePathInside("C:\\osu!\\Songs", "C:\\osu!\\Songs2\\diff.osu"),
        ).toBeNull();
    });
});
