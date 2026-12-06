import { describe, expect, it } from "vitest";
import {
    pickRandomMap,
    pushShuffleHistory,
    shuffleSetKey,
    type ShuffleCandidate,
} from "./homeShuffle";

function map(lib: string, folder: string, diff: string): ShuffleCandidate {
    return {
        libraryId: lib,
        folderName: folder,
        mapPath: `C:/Songs/${folder}/${diff}.osu`,
    };
}

function sequence(values: number[]): () => number {
    let i = 0;
    return () => values[Math.min(i++, values.length - 1)];
}

describe("homeShuffle", () => {
    const maps = [
        map("stable", "A", "easy"),
        map("stable", "A", "hard"),
        map("stable", "B", "normal"),
        map("quaver", "C", "insane"),
    ];

    it("returns null for an empty pool", () => {
        expect(pickRandomMap([], [], () => 0.5)).toBeNull();
    });

    it("groups difficulties of the same set under one key", () => {
        expect(shuffleSetKey(maps[0])).toBe(shuffleSetKey(maps[1]));
        expect(shuffleSetKey(maps[0])).not.toBe(shuffleSetKey(maps[2]));
    });

    it("picks the rolled index when its set is not recent", () => {
        expect(pickRandomMap(maps, [], () => 0.6)).toBe(maps[2]);
    });

    it("rerolls away from recently shown sets", () => {
        const recent = [shuffleSetKey(maps[0])];
        // First two rolls land on set A, third lands on set C
        const picked = pickRandomMap(maps, recent, sequence([0, 0.3, 0.9]));
        expect(picked).toBe(maps[3]);
    });

    it("falls back to the first roll when every set is recent", () => {
        const recent = maps.map(shuffleSetKey);
        expect(pickRandomMap(maps, recent, () => 0.6)).toBe(maps[2]);
    });

    it("never indexes past the end even if rng returns 1", () => {
        expect(pickRandomMap(maps, [], () => 1)).toBe(maps[3]);
    });

    it("keeps a capped, de-duplicated history", () => {
        let history: string[] = [];
        for (const key of ["a", "b", "c", "b", "d"]) {
            history = pushShuffleHistory(history, key, 3);
        }
        expect(history).toEqual(["c", "b", "d"]);
    });
});
