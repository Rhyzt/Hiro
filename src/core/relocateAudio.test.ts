import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { parseOsu, writeOsu } from "./formats/osu";
import { MemoryFs } from "./memoryFs";
import { MissingAudioError, openMap } from "./openMap";
import {
    applyRelocatedAudio,
    listFolderAudioCandidates,
    listSiblingsWithSameMissingAudio,
    updateChartAudioFile,
} from "./relocateAudio";

describe("relocateAudio", () => {
    it("attaches map context to MissingAudioError when audio is absent", async () => {
        const fs = new MemoryFs();
        const mapPath = "songs/Set/diff.osu";
        const chart = {
            ...demoChart,
            audioFile: "missing.mp3",
            metadata: {
                ...demoChart.metadata,
                title: "Lost Track",
                diffName: "4K Hard",
            },
        };
        fs.files.set(mapPath, writeOsu(chart));

        try {
            await openMap(fs, mapPath);
            expect.unreachable("Should have thrown MissingAudioError");
        } catch (err) {
            expect(err).toBeInstanceOf(MissingAudioError);
            const missing = err as MissingAudioError;
            expect(missing.fileName).toBe("missing.mp3");
            expect(missing.mapPath).toBe(mapPath);
            expect(missing.title).toBe("Lost Track");
            expect(missing.diffName).toBe("4K Hard");
        }
    });

    it("lists audio files already in the beatmapset folder and matching sibling diffs", async () => {
        const fs = new MemoryFs();
        const dir = "songs/100 Set";
        const diffA = `${dir}/a.osu`;
        const diffB = `${dir}/b.osu`;
        const diffC = `${dir}/c.osu`;

        fs.files.set(
            diffA,
            writeOsu({
                ...demoChart,
                audioFile: "old.mp3",
                metadata: { ...demoChart.metadata, diffName: "4K Easy" },
            }),
        );
        fs.files.set(
            diffB,
            writeOsu({
                ...demoChart,
                keyCount: 7,
                audioFile: "OLD.MP3",
                metadata: { ...demoChart.metadata, diffName: "7K Insane" },
            }),
        );
        fs.files.set(
            diffC,
            writeOsu({
                ...demoChart,
                audioFile: "other.ogg",
                metadata: { ...demoChart.metadata, diffName: "4K Remix" },
            }),
        );
        fs.files.set(`${dir}/audio.ogg`, "fake-ogg");
        fs.files.set(`${dir}/song.mp3`, "fake-mp3");
        fs.files.set(`${dir}/bg.jpg`, "fake-img");

        const candidates = await listFolderAudioCandidates(fs, diffA);
        expect(candidates).toEqual(["audio.ogg", "song.mp3"]);

        const siblings = await listSiblingsWithSameMissingAudio(
            fs,
            diffA,
            "old.mp3",
        );
        expect(siblings).toHaveLength(1);
        expect(siblings[0]).toMatchObject({
            mapPath: diffB,
            diffName: "7K Insane",
            keyCount: 7,
        });
    });

    it("updates AudioFilename safely with backups so openMap succeeds immediately", async () => {
        const fs = new MemoryFs();
        const dir = "songs/100 Set";
        const diffA = `${dir}/a.osu`;
        const diffB = `${dir}/b.osu`;

        const base = {
            ...demoChart,
            audioFile: "missing.mp3",
        };
        expect(updateChartAudioFile(base, "missing.mp3")).toBe(base);

        fs.files.set(diffA, writeOsu(base));
        fs.files.set(
            diffB,
            writeOsu({
                ...base,
                metadata: { ...base.metadata, diffName: "4K Extra" },
            }),
        );
        fs.files.set(`${dir}/replacement.ogg`, "audio-bytes");

        const summary = await applyRelocatedAudio(
            fs,
            [
                { mapPath: diffA, backupDir: "backups/a" },
                { mapPath: diffB, backupDir: "backups/b" },
            ],
            "replacement.ogg",
            new Date(2026, 10, 30, 3, 45, 0),
        );

        expect(summary.errors).toEqual([]);
        expect(summary.updatedPaths).toEqual([diffA, diffB]);
        expect(await fs.list("backups/a")).toHaveLength(2); // original + save
        expect(await fs.list("backups/b")).toHaveLength(2);

        const opened = await openMap(fs, diffA);
        expect(opened.chart.audioFile).toBe("replacement.ogg");
        expect(opened.audioPath).toBe(`${dir}/replacement.ogg`);

        const parsedB = parseOsu(fs.files.get(diffB)!);
        expect(parsedB.audioFile).toBe("replacement.ogg");
    });
});
