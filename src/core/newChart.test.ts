import { describe, expect, it } from "vitest";
import { parseOsu, writeOsu } from "./formats/osu";
import {
    buildOsuFileName,
    buildSetFolderName,
    createNewChart,
    titleFromAudioFile,
} from "./newChart";

describe("newChart", () => {
    it("creates a valid chart that round-trips cleanly through writeOsu and parseOsu", () => {
        const chart = createNewChart({
            title: "Freedom Dive",
            artist: "xi",
            mapper: "Rhyzt",
            diffName: "4K Another",
            keyCount: 4,
            bpm: 222.22,
            meter: 4,
            hp: 7.5,
            od: 8.2,
            audioFile: "audio.mp3",
            backgroundFile: "bg.jpg",
        });

        const text = writeOsu(chart);
        const reparsed = parseOsu(text);

        expect(reparsed.keyCount).toBe(4);
        expect(reparsed.metadata).toMatchObject({
            title: "Freedom Dive",
            artist: "xi",
            mapper: "Rhyzt",
            diffName: "4K Another",
        });
        expect(reparsed.difficulty).toEqual({ hp: 7.5, od: 8.2 });
        expect(reparsed.audioFile).toBe("audio.mp3");
        expect(reparsed.backgroundFile).toBe("bg.jpg");
        expect(reparsed.timingPoints).toHaveLength(1);
        expect(reparsed.timingPoints[0].bpm).toBeCloseTo(222.22, 2);
        expect(reparsed.notes).toEqual([]);
    });

    it("clamps stats and rejects an empty audio file", () => {
        expect(() =>
            createNewChart({
                title: "Test",
                artist: "",
                mapper: "",
                diffName: "",
                keyCount: 4,
                bpm: 120,
                meter: 4,
                hp: 5,
                od: 5,
                audioFile: "   ",
            }),
        ).toThrow();

        const clamped = createNewChart({
            title: "",
            artist: "",
            mapper: "",
            diffName: "",
            keyCount: 25,
            bpm: -50,
            meter: 0,
            hp: 14,
            od: -2,
            audioFile: "My Song.ogg",
        });

        expect(clamped.keyCount).toBe(18);
        expect(clamped.timingPoints[0]).toMatchObject({ bpm: 120, meter: 1 });
        expect(clamped.difficulty).toEqual({ hp: 10, od: 0 });
        expect(clamped.metadata.title).toBe("My Song");
        expect(clamped.metadata.diffName).toBe("18K");
        expect(clamped.backgroundFile).toBeUndefined();
    });

    it("sanitizes folder and .osu file names for Windows", () => {
        expect(buildSetFolderName("A/B", "Song: *1*?")).toBe(
            "A_B - Song_ _1__",
        );
        expect(buildOsuFileName("xi", "Title?", "User:1", "4K/HD")).toBe(
            "xi - Title_ (User_1) [4K_HD].osu",
        );
        expect(titleFromAudioFile("track_01.final.mp3")).toBe("track_01.final");
    });
});
