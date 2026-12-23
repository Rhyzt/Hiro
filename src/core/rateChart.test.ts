import { describe, expect, it } from "vitest";
import { parseOsu, writeOsu } from "./formats/osu";
import type { Chart } from "./model";
import { createNewChart } from "./newChart";
import {
    buildRateAudioFileName,
    buildRateDiffName,
    buildRateRangeList,
    formatRateTag,
    mergeRateList,
    scaleOsuChartForRate,
} from "./rateChart";

describe("rateChart", () => {
    it("formats rate tags and generates default 1.0–1.2 range cleanly", () => {
        expect(formatRateTag(1.0)).toBe("1.0x");
        expect(formatRateTag(1.1)).toBe("1.1x");
        expect(formatRateTag(1.05)).toBe("1.05x");
        expect(formatRateTag(1.2)).toBe("1.2x");

        expect(buildRateRangeList(1.0, 1.2, 0.05)).toEqual([
            1.05, 1.1, 1.15, 1.2,
        ]);
        expect(buildRateRangeList(1.0, 1.2, 0.05, true)).toEqual([
            1.0, 1.05, 1.1, 1.15, 1.2,
        ]);
        expect(mergeRateList([1.05, 1.2], 0.85)).toEqual([0.85, 1.05, 1.2]);
    });

    it("builds distinct MP3 filenames for pitch-shifted vs keep-pitch rates", () => {
        expect(buildRateAudioFileName("song.ogg", 1.1, false)).toBe(
            "song_1.1x.mp3",
        );
        expect(buildRateAudioFileName("song.ogg", 1.1, true)).toBe(
            "song_1.1x_kp.mp3",
        );
        expect(buildRateAudioFileName("audio.mp3", 1.0, false)).toBe(
            "audio.mp3",
        );
    });

    it("names pitch-shifted and keep-pitch rates differently", () => {
        expect(buildRateDiffName("Hard", 1.1, false)).toBe(
            "Hard 1.1x (Pitched)",
        );
        expect(buildRateDiffName("Hard", 1.1, true)).toBe("Hard 1.1x");
        // Nothing changes pitch at 1.0x
        expect(buildRateDiffName("Hard", 1.0, false)).toBe("Hard 1.0x");

        const source = createNewChart({
            format: "osu",
            title: "Track",
            artist: "Artist",
            mapper: "Mapper",
            diffName: "Hard",
            keyCount: 4,
            bpm: 160,
            meter: 4,
            hp: 8,
            od: 8,
            audioFile: "audio.mp3",
        });
        const names = [false, true].map(
            (keepPitch) =>
                scaleOsuChartForRate(source, 1.1, "a.mp3", { keepPitch })
                    .metadata.diffName,
        );
        expect(names).toEqual(["Hard 1.1x (Pitched)", "Hard 1.1x"]);
    });

    it("scales notes, LNs, BPM, SVs, breaks, bookmarks, and PreviewTime while keeping HP/OD", () => {
        const source: Chart = {
            ...createNewChart({
                format: "osu",
                title: "Track",
                artist: "Artist",
                mapper: "Mapper",
                diffName: "4K Hard",
                keyCount: 4,
                bpm: 160,
                meter: 4,
                hp: 7.5,
                od: 8.5,
                audioFile: "audio.mp3",
                backgroundFile: "bg.jpg",
            }),
            // As parseOsu reads the PreviewTime line below
            previewTimeMs: 40000,
            original: {
                format: "osu",
                sections: {
                    General: ["PreviewTime: 40000", "AudioLeadIn: 1000"],
                    Metadata: ["BeatmapID:555555", "BeatmapSetID:111111"],
                    Events: ['0,0,"bg.jpg",0,0', 'Video,500,"mv.mp4"'],
                },
            },
            svPoints: [{ time: 2000, multiplier: 1.5 }],
            breaks: [{ start: 10000, end: 14000 }],
            bookmarks: [4000, 8000],
            notes: [
                {
                    id: 1,
                    type: "rice",
                    lane: 0,
                    time: 2000,
                    hitSound: 4,
                    sound: "0:0:0:80:kick.wav",
                },
                {
                    id: 2,
                    type: "ln",
                    lane: 3,
                    time: 4000,
                    release: 6000,
                },
            ],
        };

        const scaled = scaleOsuChartForRate(source, 1.25, "audio_1.25x.mp3");
        const osuText = writeOsu(scaled);

        expect(osuText).toContain("AudioFilename: audio_1.25x.mp3");
        expect(osuText).toContain("PreviewTime: 32000");
        expect(osuText).toContain("AudioLeadIn: 800");
        expect(osuText).not.toContain("BeatmapID:555555");
        expect(osuText).not.toContain("mv.mp4");

        const reparsed = parseOsu(osuText);
        expect(reparsed.metadata.diffName).toBe("4K Hard 1.25x (Pitched)");
        expect(reparsed.difficulty).toEqual({ hp: 7.5, od: 8.5 });
        expect(reparsed.timingPoints[0].bpm).toBeCloseTo(200, 2);
        expect(reparsed.svPoints[0]).toMatchObject({
            time: 1600,
            multiplier: 1.5,
        });
        expect(reparsed.breaks).toEqual([{ start: 8000, end: 11200 }]);
        expect(reparsed.bookmarks).toEqual([3200, 6400]);
        expect(reparsed.notes[0]).toMatchObject({
            time: 1600,
            hitSound: 4,
            sound: "0:0:0:80:kick.wav",
        });
        expect(reparsed.notes[1]).toMatchObject({
            type: "ln",
            time: 3200,
            release: 4800,
        });
    });
});
