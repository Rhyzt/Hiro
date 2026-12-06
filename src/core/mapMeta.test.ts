import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseQua, writeQua } from "./formats/qua";
import { exportSscCharts, parseSmCharts } from "./formats/sm";
import {
    applySharedMetadata,
    applyTagsOperation,
    batchApplyMetadata,
    batchEditLibraryMetadata,
    formatTags,
    listSiblingMaps,
    listSiblingOsuMaps,
    parseTags,
    updateDifficulty,
    updateMetadata,
} from "./mapMeta";
import { MemoryFs } from "./memoryFs";
import { createNewChart } from "./newChart";

describe("mapMeta", () => {
    it("updates metadata immutably and returns the same chart on no-op", () => {
        const updated = updateMetadata(demoChart, {
            title: "  New Title ",
            tags: parseTags("vsrg  mania   4k"),
        });
        expect(updated.metadata.title).toBe("New Title");
        expect(formatTags(updated.metadata.tags)).toBe("vsrg mania 4k");
        expect(updateMetadata(updated, { title: "New Title" })).toBe(updated);
    });

    it("clamps HP and OD to [0, 10] with 0.1 precision", () => {
        const updated = updateDifficulty(demoChart, { hp: 12.4, od: -2 });
        expect(updated.difficulty).toEqual({ hp: 10, od: 0 });

        const fine = updateDifficulty(updated, { hp: 7.36, od: 8.24 });
        expect(fine.difficulty).toEqual({ hp: 7.4, od: 8.2 });
        expect(updateDifficulty(fine, { hp: 7.4 })).toBe(fine);
    });

    it("applies only selected shared fields without touching diffName or notes", () => {
        const target = {
            ...demoChart,
            metadata: {
                ...demoChart.metadata,
                title: "Old",
                artist: "Old Artist",
                diffName: "7K Insane",
                source: "Old Source",
            },
        };
        const source = {
            ...demoChart.metadata,
            title: "New Song",
            artist: "New Artist",
            mapper: "New Mapper",
            diffName: "4K Easy",
            source: "New Source",
            tags: ["tag1", "tag2"],
        };

        const applied = applySharedMetadata(target, source, ["title", "tags"]);
        expect(applied.metadata.title).toBe("New Song");
        expect(applied.metadata.tags).toEqual(["tag1", "tag2"]);
        // Unselected fields and diffName stay intact
        expect(applied.metadata.artist).toBe("Old Artist");
        expect(applied.metadata.diffName).toBe("7K Insane");
        expect(applied.notes).toBe(target.notes);
    });

    it("lists sibling mania diffs and batch-applies metadata safely with backups", async () => {
        const fs = new MemoryFs();
        const dir = "songs/100 Set";
        const currentPath = `${dir}/easy.osu`;
        const hardPath = `${dir}/hard.osu`;
        const stdPath = `${dir}/std.osu`;

        const easy = {
            ...demoChart,
            metadata: {
                ...demoChart.metadata,
                title: "Updated Song",
                artist: "Updated Artist",
                diffName: "4K Easy",
            },
        };
        const hard = {
            ...demoChart,
            keyCount: 7,
            difficulty: { hp: 8.5, od: 9 },
            metadata: {
                ...demoChart.metadata,
                title: "Old Song",
                artist: "Old Artist",
                diffName: "7K Hard",
            },
        };

        fs.files.set(currentPath, writeOsu(easy));
        fs.files.set(hardPath, writeOsu(hard));
        // Non-mania diff should be skipped cleanly
        fs.files.set(stdPath, writeOsu(hard).replace("Mode: 3", "Mode: 0"));

        const siblings = await listSiblingOsuMaps(fs, currentPath);
        expect(siblings).toHaveLength(1);
        expect(siblings[0]).toMatchObject({
            mapPath: hardPath,
            diffName: "7K Hard",
            keyCount: 7,
        });

        const summary = await batchApplyMetadata(
            fs,
            [{ mapPath: hardPath, backupDir: "backups/hard" }],
            easy.metadata,
            ["title", "artist"],
            new Date(2026, 10, 27, 12, 0, 0),
        );

        expect(summary.updatedPaths).toEqual([hardPath]);
        expect(summary.errors).toEqual([]);

        const reread = parseOsu(fs.files.get(hardPath)!);
        expect(reread.metadata.title).toBe("Updated Song");
        expect(reread.metadata.artist).toBe("Updated Artist");
        expect(reread.metadata.diffName).toBe("7K Hard");
        expect(reread.difficulty).toEqual({ hp: 8.5, od: 9 });
        expect(reread.keyCount).toBe(7);

        // Original + 1 backup were created for the sibling map
        expect(await fs.list("backups/hard")).toHaveLength(2);
    });

    it("supports add, remove, and replace tag operations case-insensitively", () => {
        expect(
            applyTagsOperation(["4k", "LN"], ["ln", "vibro", "4K"], "add"),
        ).toEqual(["4k", "LN", "vibro"]);
        expect(
            applyTagsOperation(
                ["4k", "LN", "vibro"],
                ["ln", "missing"],
                "remove",
            ),
        ).toEqual(["4k", "vibro"]);
        expect(applyTagsOperation(["4k", "LN"], ["fresh"], "replace")).toEqual([
            "fresh",
        ]);
    });

    it("lists and batch-applies metadata across .osu, .qua, and .ssc with optional HP/OD", async () => {
        const fs = new MemoryFs();
        const dir = "songs/MixedSet";
        const osuCurrent = `${dir}/main.osu`;
        const osuSibling = `${dir}/hard.osu`;
        const quaSibling = `${dir}/quaver.qua`;
        const sscSibling = `${dir}/steps.ssc`;

        const mainOsu = {
            ...demoChart,
            difficulty: { hp: 7.5, od: 8.8 },
            metadata: {
                title: "Unified Song",
                artist: "Unified Artist",
                mapper: "Unified Mapper",
                diffName: "Main",
                source: "OST",
                tags: ["pack2026"],
            },
        };
        const hardOsu = {
            ...demoChart,
            difficulty: { hp: 5, od: 6 },
            metadata: {
                title: "Old",
                artist: "Old",
                mapper: "Old",
                diffName: "Hard",
                source: "",
                tags: ["legacy"],
            },
        };
        const qua = createNewChart({
            format: "qua",
            title: "Old Qua",
            artist: "Old Artist",
            mapper: "Old Mapper",
            diffName: "4K Qua",
            keyCount: 4,
            bpm: 150,
            meter: 4,
            hp: 8,
            od: 8,
            audioFile: "audio.mp3",
        });
        const sscA = createNewChart({
            format: "ssc",
            title: "Old SSC",
            artist: "Old Artist",
            mapper: "Stepper A",
            diffName: "Chart A",
            keyCount: 4,
            bpm: 150,
            meter: 4,
            hp: 8,
            od: 8,
            smDifficultySlot: "Hard",
            smMeter: 10,
            audioFile: "audio.mp3",
        });
        const sscB = createNewChart({
            format: "ssc",
            title: "Old SSC",
            artist: "Old Artist",
            mapper: "Stepper B",
            diffName: "Chart B",
            keyCount: 4,
            bpm: 150,
            meter: 4,
            hp: 8,
            od: 8,
            smDifficultySlot: "Challenge",
            smMeter: 14,
            audioFile: "audio.mp3",
        });

        fs.files.set(osuCurrent, writeOsu(mainOsu));
        fs.files.set(osuSibling, writeOsu(hardOsu));
        fs.files.set(quaSibling, writeQua(qua));
        fs.files.set(sscSibling, exportSscCharts([sscA, sscB]));

        const siblings = await listSiblingMaps(fs, osuCurrent);
        expect(siblings.map((s) => s.format).sort()).toEqual([
            "osu",
            "qua",
            "ssc",
        ]);

        const summary = await batchApplyMetadata(
            fs,
            [
                { mapPath: osuSibling, backupDir: "b/osu" },
                { mapPath: quaSibling, backupDir: "b/qua" },
                { mapPath: sscSibling, backupDir: "b/ssc" },
            ],
            mainOsu.metadata,
            ["title", "artist", "mapper", "tags"],
            new Date(2026, 11, 5, 12, 0, 0),
            {
                tagsMode: "add",
                difficulty: mainOsu.difficulty,
                applyHp: true,
                applyOd: true,
            },
        );

        expect(summary.errors).toEqual([]);
        expect(summary.updatedPaths).toHaveLength(3);

        const rereadOsu = parseOsu(fs.files.get(osuSibling)!);
        expect(rereadOsu.difficulty).toEqual({ hp: 7.5, od: 8.8 });
        expect(rereadOsu.metadata.tags).toEqual(["legacy", "pack2026"]);

        const rereadQua = parseQua(fs.files.get(quaSibling)!);
        expect(rereadQua.metadata.title).toBe("Unified Song");
        expect(rereadQua.metadata.tags).toEqual(["pack2026"]);

        const rereadSsc = parseSmCharts(fs.files.get(sscSibling)!);
        expect(rereadSsc).toHaveLength(2);
        expect(rereadSsc[0].chart.metadata.title).toBe("Unified Song");
        expect(rereadSsc[0].chart.metadata.mapper).toBe("Unified Mapper");
        expect(rereadSsc[1].chart.metadata.mapper).toBe("Unified Mapper");
        // Only 1 original + 1 dated backup even though the .ssc had 2 charts
        expect(await fs.list("b/ssc")).toHaveLength(2);
    });

    it("batch-edits multiple library sets, deduplicating .ssc files and skipping read-only/dirty maps", async () => {
        const fs = new MemoryFs();
        const osuPath = "lib/SetA/diff.osu";
        const sscPath = "lib/SetB/song.ssc";

        fs.files.set(osuPath, writeOsu(demoChart));
        fs.files.set(
            sscPath,
            exportSscCharts([
                createNewChart({
                    format: "ssc",
                    title: "S",
                    artist: "Old",
                    mapper: "OldM",
                    diffName: "A",
                    keyCount: 4,
                    bpm: 120,
                    meter: 4,
                    hp: 8,
                    od: 8,
                    smDifficultySlot: "Hard",
                    smMeter: 10,
                    audioFile: "a.ogg",
                }),
            ]),
        );

        const res = await batchEditLibraryMetadata(
            fs,
            [
                { mapPath: osuPath, backupDir: "b/a", libraryId: "hiro" },
                { mapPath: sscPath, backupDir: "b/b", libraryId: "sm" },
                // Duplicate entry representing a second difficulty inside the same .ssc
                { mapPath: sscPath, backupDir: "b/b", libraryId: "sm" },
                {
                    mapPath: "lazer/hash",
                    backupDir: "b/l",
                    libraryId: "lazer",
                    readOnly: true,
                },
                {
                    mapPath: "lib/dirty.osu",
                    backupDir: "b/d",
                    libraryId: "hiro",
                    skipActiveDirty: true,
                },
            ],
            {
                artist: "Batch Artist",
                tags: ["tournament"],
                tagsMode: "add",
            },
            new Date(2026, 11, 5, 13, 0, 0),
        );

        expect(res.errors).toEqual([]);
        expect(res.skippedReadOnly).toBe(1);
        expect(res.skippedActiveDirty).toBe(1);
        expect(res.updatedFiles).toHaveLength(2);

        const rereadOsu = parseOsu(fs.files.get(osuPath)!);
        expect(rereadOsu.metadata.artist).toBe("Batch Artist");
        expect(rereadOsu.metadata.tags).toContain("tournament");

        const rereadSsc = parseSmCharts(fs.files.get(sscPath)!);
        expect(rereadSsc[0].chart.metadata.artist).toBe("Batch Artist");
    });
});
