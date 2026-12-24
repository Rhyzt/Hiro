import { describe, expect, it } from "vitest";
import {
    isMapPack,
    showsDifficultyName,
    type PackCandidate,
} from "./homeMapNames";

function set(
    title: string,
    artist: string,
    diffs: [diffName: string, lengthSec: number, bpm: number][],
): PackCandidate[] {
    return diffs.map(([diffName, lengthSec, maxBpm]) => ({
        title,
        artist,
        diffName,
        lengthMs: lengthSec * 1000,
        maxBpm,
    }));
}

const NAMED_PACK = set("Full LN Collection", "FELT", [
    ["Lost in the Abyss", 120, 174],
    ["Katsukusa", 95, 150],
]);

describe("isMapPack", () => {
    it("detects packs by title or artist when they have several songs", () => {
        expect(isMapPack(NAMED_PACK)).toBe(true);
        expect(
            isMapPack(
                set("Mastery III", "Various Artists", [
                    ["Dying Scarlet", 110, 200],
                    ["Outbreaker", 140, 175],
                ]),
            ),
        ).toBe(true);
    });

    it("detects packs without a telling name by their songs", () => {
        expect(
            isMapPack(
                set("Serenade's Appendicitis", "???", [
                    ["Raccoon", 90, 170],
                    ["Think You", 121, 180],
                    ["NS18", 150, 195],
                    ["Triangles", 200, 160],
                ]),
            ),
        ).toBe(true);
    });

    it("does not take the difficulties of one song for a pack", () => {
        expect(
            isMapPack(
                set("Ghost", "Camellia", [
                    ["Easy", 200, 220],
                    ["Normal", 200, 220],
                    ["Hard", 201, 220],
                    ["Insane", 202, 220],
                ]),
            ),
        ).toBe(false);
    });

    it("does not take the rates of one song for a pack", () => {
        const rates = [0.8, 0.9, 1, 1.1, 1.2, 1.3];
        expect(
            isMapPack(
                set(
                    "Practice Pack",
                    "Various Artists",
                    rates.map((r) => [`Jack ${r}x`, 120 / r, 180 * r]),
                ),
            ),
        ).toBe(false);
    });

    it("keeps the set title when difficulties are only numbers", () => {
        expect(
            isMapPack(
                set("Crankin", "Barely Alive", [
                    ["1", 10, 150],
                    ["2", 20, 150],
                    ["3", 30, 150],
                    ["4", 40, 150],
                ]),
            ),
        ).toBe(false);
    });

    it("needs known lengths and more than one difficulty", () => {
        expect(isMapPack([])).toBe(false);
        expect(isMapPack(NAMED_PACK.slice(0, 1))).toBe(false);
        expect(
            isMapPack(NAMED_PACK.map((e) => ({ ...e, lengthMs: undefined }))),
        ).toBe(false);
    });
});

describe("showsDifficultyName", () => {
    it("follows the mode", () => {
        expect(showsDifficultyName("set", NAMED_PACK)).toBe(false);
        expect(showsDifficultyName("difficulty", [])).toBe(true);
        expect(showsDifficultyName("smart", NAMED_PACK)).toBe(true);
        // Not in the library index
        expect(showsDifficultyName("smart", [])).toBe(false);
    });
});
