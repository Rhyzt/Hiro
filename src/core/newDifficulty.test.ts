import { describe, expect, it } from "vitest";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseQua, writeQua } from "./formats/qua";
import { parseSmCharts, writeSm, writeSsc } from "./formats/sm";
import { MemoryFs } from "./memoryFs";
import type { Chart } from "./model";
import { createNewChart } from "./newChart";
import {
    appendSmOrSscDifficultyOnDisk,
    buildSiblingDifficultyChart,
    type NewDifficultyOptions,
} from "./newDifficulty";

function baseOptions(
    overrides: Partial<NewDifficultyOptions> = {},
): NewDifficultyOptions {
    return {
        diffName: "Another",
        mapper: "Rhyzt",
        keyCount: 4,
        hp: 7.5,
        od: 8.5,
        smDifficultySlot: "Hard",
        smMeter: 12,
        inheritTiming: true,
        includeSvs: false,
        includeNotes: false,
        initialBpm: 180,
        initialMeter: 4,
        ...overrides,
    };
}

describe("buildSiblingDifficultyChart", () => {
    it("creates empty, cloned, and fresh-timing .osu difficulties without copying BeatmapID", () => {
        const src: Chart = {
            ...createNewChart({
                format: "osu",
                title: "Song",
                artist: "Artist",
                mapper: "Creator",
                diffName: "4K Normal",
                keyCount: 4,
                bpm: 150,
                meter: 4,
                hp: 6,
                od: 7,
                audioFile: "audio.mp3",
                backgroundFile: "bg.jpg",
            }),
            // As parseOsu reads the Video line below
            videoFile: "mv.mp4",
            videoOffsetMs: 500,
            // ...and the PreviewTime line
            previewTimeMs: 42000,
            original: {
                format: "osu",
                sections: {
                    General: ["PreviewTime: 42000", "SampleSet: Soft"],
                    Metadata: ["BeatmapID:999999", "BeatmapSetID:123456"],
                    Events: ['Video,500,"mv.mp4"'],
                },
            },
            svPoints: [{ time: 1000, multiplier: 1.5 }],
            notes: [
                { id: 10, type: "rice", lane: 0, time: 1000 },
                { id: 11, type: "ln", lane: 3, time: 1500, release: 2000 },
            ],
        };

        // Inherit timing + notes + SVs
        const cloned = buildSiblingDifficultyChart(
            src,
            baseOptions({
                diffName: "4K Insane",
                inheritTiming: true,
                includeSvs: true,
                includeNotes: true,
                hp: 8.2,
                od: 9.1,
            }),
        );
        const clonedText = writeOsu(cloned);
        expect(clonedText).toContain("PreviewTime: 42000");
        expect(clonedText).toContain('Video,500,"mv.mp4"');
        expect(clonedText).not.toContain("BeatmapID:999999");

        const reparsedCloned = parseOsu(clonedText);
        expect(reparsedCloned.metadata.diffName).toBe("4K Insane");
        expect(reparsedCloned.difficulty).toEqual({ hp: 8.2, od: 9.1 });
        expect(reparsedCloned.notes).toHaveLength(2);
        expect(reparsedCloned.svPoints).toHaveLength(1);
        expect(reparsedCloned.timingPoints[0].bpm).toBeCloseTo(150, 2);

        // Fresh timing + different keymode (never copies notes)
        const fresh7k = buildSiblingDifficultyChart(
            src,
            baseOptions({
                diffName: "7K Fresh",
                keyCount: 7,
                inheritTiming: false,
                includeNotes: true,
                initialBpm: 200,
            }),
        );
        const reparsed7k = parseOsu(writeOsu(fresh7k));
        expect(reparsed7k.keyCount).toBe(7);
        expect(reparsed7k.notes).toHaveLength(0);
        expect(reparsed7k.svPoints).toHaveLength(0);
        expect(reparsed7k.timingPoints[0].bpm).toBeCloseTo(200, 2);
    });

    it("supports .qua sibling difficulties preserving song settings", () => {
        const src: Chart = {
            ...createNewChart({
                format: "qua",
                title: "Quaver Track",
                artist: "Composer",
                mapper: "Mapper",
                diffName: "4K Normal",
                keyCount: 4,
                bpm: 175,
                meter: 4,
                hp: 8,
                od: 8,
                audioFile: "song.mp3",
                backgroundFile: "cover.png",
            }),
            svPoints: [{ time: 500, multiplier: 0.75 }],
            notes: [{ id: 1, type: "mine", lane: 1, time: 1000 }],
        };

        const next = buildSiblingDifficultyChart(
            src,
            baseOptions({
                diffName: "4K Remix",
                keyCount: 4,
                inheritTiming: true,
                includeSvs: true,
                includeNotes: true,
            }),
        );
        const reparsed = parseQua(writeQua(next));
        expect(reparsed.metadata.diffName).toBe("4K Remix");
        expect(reparsed.audioFile).toBe("song.mp3");
        expect(reparsed.backgroundFile).toBe("cover.png");
        expect(reparsed.notes).toHaveLength(1);
        expect(reparsed.notes[0].type).toBe("mine");
        expect(reparsed.svPoints).toHaveLength(1);
    });

    it("appends a new difficulty to an existing .sm file preserving sibling charts and backups", async () => {
        const initial: Chart = {
            ...createNewChart({
                format: "sm",
                title: "Step Track",
                artist: "DJ",
                mapper: "Stepper",
                diffName: "Original",
                keyCount: 4,
                bpm: 160,
                meter: 4,
                hp: 8,
                od: 8,
                smDifficultySlot: "Challenge",
                smMeter: 15,
                audioFile: "audio.ogg",
            }),
            notes: [{ id: 1, type: "rice", lane: 0, time: 375 }],
        };
        const smText = writeSm(initial);
        const parsedInit = parseSmCharts(smText)[0].chart;

        const fs = new MemoryFs();
        const mapPath = "songs/pack/track/track.sm";
        const backupDir = "backups/track";
        fs.files.set(mapPath, smText);

        const newDiff = buildSiblingDifficultyChart(
            parsedInit,
            baseOptions({
                diffName: "Light",
                smDifficultySlot: "Easy",
                smMeter: 5,
                keyCount: 4,
                inheritTiming: true,
                includeNotes: true,
            }),
        );

        const res = await appendSmOrSscDifficultyOnDisk(
            fs,
            mapPath,
            backupDir,
            parsedInit,
            newDiff,
            { text: smText },
            new Date(2026, 11, 5, 10, 0, 0),
        );

        expect(res.chartIndex).toBe(1);
        const all = parseSmCharts(fs.files.get(mapPath)!);
        expect(all).toHaveLength(2);
        expect(all[0].difficultySlot).toBe("Challenge");
        expect(all[0].chart.notes).toHaveLength(1);
        expect(all[1].difficultySlot).toBe("Easy");
        expect(all[1].meter).toBe(5);
        expect(all[1].chart.notes).toHaveLength(1);
        expect((await fs.list(backupDir)).length).toBeGreaterThanOrEqual(2);
    });

    it("appends .ssc difficulties supporting both inherited timing and independent split-timing", async () => {
        const initial: Chart = {
            ...createNewChart({
                format: "ssc",
                title: "SSC Song",
                artist: "Artist",
                mapper: "Mapper",
                diffName: "Base",
                keyCount: 4,
                bpm: 140,
                meter: 4,
                hp: 8,
                od: 8,
                smDifficultySlot: "Challenge",
                smMeter: 14,
                audioFile: "song.ogg",
            }),
            notes: [{ id: 1, type: "rice", lane: 2, time: 0 }],
        };
        const sscText = writeSsc(initial);
        const parsedInit = parseSmCharts(sscText)[0].chart;

        const fs = new MemoryFs();
        const mapPath = "songs/pack/ssc/song.ssc";
        const backupDir = "backups/ssc";
        fs.files.set(mapPath, sscText);

        // 1) Independent timing + empty notes -> splitTiming enabled
        const customTimingDiff = buildSiblingDifficultyChart(
            parsedInit,
            baseOptions({
                diffName: "Split 200",
                smDifficultySlot: "Edit",
                smMeter: 18,
                keyCount: 4,
                inheritTiming: false,
                includeNotes: false,
                initialBpm: 200,
            }),
        );

        const res1 = await appendSmOrSscDifficultyOnDisk(
            fs,
            mapPath,
            backupDir,
            parsedInit,
            customTimingDiff,
            { text: sscText },
            new Date(2026, 11, 5, 10, 0, 1),
        );
        expect(res1.chartIndex).toBe(1);

        // A file changed outside Hiro since it was read is not overwritten
        await expect(
            appendSmOrSscDifficultyOnDisk(
                fs,
                mapPath,
                backupDir,
                parsedInit,
                customTimingDiff,
                { text: sscText },
                new Date(2026, 11, 5, 10, 0, 2),
            ),
        ).rejects.toThrow(/changed outside Hiro/);

        const all = parseSmCharts(fs.files.get(mapPath)!);
        expect(all).toHaveLength(2);
        expect(all[0].chart.timingPoints[0].bpm).toBeCloseTo(140, 2);
        expect(all[0].chart.smTiming?.splitTiming).toBe(false);
        expect(all[1].chart.timingPoints[0].bpm).toBeCloseTo(200, 2);
        expect(all[1].chart.smTiming?.splitTiming).toBe(true);
        expect(all[1].chart.notes).toHaveLength(0);
    });
});
