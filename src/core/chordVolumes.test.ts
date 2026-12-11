import { describe, expect, it } from "vitest";
import {
    chordLineVolume,
    chordVolumeMultiplier,
    sanitizeChordVolumes,
    setChordVolume,
} from "./hitsounds";
import type { Chart, Note } from "./model";
import { parseSettings } from "./settings";

function chartWithLines(): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "T",
            artist: "A",
            mapper: "M",
            diffName: "D",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [
            {
                time: 0,
                bpm: 120,
                meter: 4,
                sound: { sampleSet: 1, sampleIndex: 0, volume: 40, effects: 0 },
            },
        ],
        svPoints: [
            {
                time: 1000,
                multiplier: 1,
                sound: { sampleSet: 1, sampleIndex: 0, volume: 80, effects: 0 },
            },
        ],
        breaks: [],
        notes: [],
    };
}

const rice = (id: number, time: number, sound?: string): Note => ({
    id,
    time,
    lane: id % 4,
    type: "rice",
    ...(sound ? { sound } : {}),
});

describe("chord volumes", () => {
    it("defaults every chord size to 1", () => {
        expect(chordVolumeMultiplier({}, 4, 1)).toBe(1);
        expect(chordVolumeMultiplier({}, 7, 6)).toBe(1);
    });

    it("reads the slot of the chord size, 5+ sharing the last one", () => {
        const map = { 7: [0.5, 1, 1.5, 2, 2.5] };
        expect(chordVolumeMultiplier(map, 7, 1)).toBe(0.5);
        expect(chordVolumeMultiplier(map, 7, 4)).toBe(2);
        expect(chordVolumeMultiplier(map, 7, 7)).toBe(2.5);
        expect(chordVolumeMultiplier(map, 4, 1)).toBe(1);
    });

    it("sets slots and drops keymodes back at the default", () => {
        const a = setChordVolume({}, 4, 0, 2);
        expect(a).toEqual({ 4: [2, 1, 1, 1, 1] });
        expect(setChordVolume(a, 4, 0, 1)).toEqual({});
        expect(setChordVolume({}, 4, 1, 9)[4][1]).toBe(3);
    });

    it("sanitizes stored values", () => {
        expect(
            sanitizeChordVolumes({
                4: [0.5, "x", -1],
                99: [2],
                7: [1, 1, 1, 1, 1],
                bad: [2],
            }),
        ).toEqual({ 4: [0.5, 1, 0, 1, 1] });
        expect(sanitizeChordVolumes(null)).toEqual({});
    });
});

describe("chordLineVolume", () => {
    it("averages the line volume of the chord's notes", () => {
        const chart = chartWithLines();
        expect(chordLineVolume(chart, [rice(1, 500)])).toBeCloseTo(0.4);
        expect(
            chordLineVolume(chart, [rice(1, 1500), rice(2, 1500)]),
        ).toBeCloseTo(0.8);
    });

    it("uses a note's own sample volume first", () => {
        const chart = chartWithLines();
        expect(chordLineVolume(chart, [rice(1, 500, "0:0:0:100:")])).toBe(1);
    });
});

describe("hitsound volume settings", () => {
    it("allow hitsounds up to 300% and keep the new toggles", () => {
        const parsed = parseSettings(
            JSON.stringify({
                clickVolume: 2.5,
                defaultHitsoundLineVolume: true,
                chordVolumes: { 4: [1, 2, 1, 1, 1] },
            }),
        );
        expect(parsed.clickVolume).toBe(2.5);
        expect(parsed.defaultHitsoundLineVolume).toBe(true);
        expect(parsed.chordVolumes).toEqual({ 4: [1, 2, 1, 1, 1] });
        expect(parseSettings(JSON.stringify({ clickVolume: 9 })).clickVolume).toBe(3);
        expect(parseSettings("{}").defaultHitsoundLineVolume).toBe(false);
    });
});
