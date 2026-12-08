import { describe, expect, it } from "vitest";
import {
    addSection,
    normalizeMapSectionKey,
    parseSectionStore,
    serializeSectionStore,
    type ChartSection,
} from "../core/sections";
import { lookupSavedSections, mapSectionStoreKey } from "./storage";

describe("section store save -> reopen", () => {
    const sections: ChartSection[] = addSection([], {
        name: "Drop",
        start: 1000,
        end: 5000,
        locked: true,
    });

    // Mirrors persistSectionsForMap + loadSavedSectionStore
    function persistAndReload(saveKey: string): Record<string, ChartSection[]> {
        const store = { [normalizeMapSectionKey(saveKey)]: sections };
        return parseSectionStore(serializeSectionStore(store));
    }

    it("finds sections saved for a single-chart map with mixed case/slashes", () => {
        const path = "D:/Osu/Songs/Set/Map.osu";
        const reloaded = persistAndReload(path);
        expect(lookupSavedSections(reloaded, path)).toEqual(sections);
    });

    it("finds sections saved for a multi-chart entry", () => {
        const path = "C:\\Songs\\Pack\\Song.SSC";
        const reloaded = persistAndReload(mapSectionStoreKey(path, 2));
        expect(lookupSavedSections(reloaded, path, 2)).toEqual(sections);
        expect(lookupSavedSections(reloaded, path, 1)).toBeUndefined();
    });

    it("matches regardless of slash style or case on reopen", () => {
        const reloaded = persistAndReload("C:\\Songs\\Set\\Map.osu");
        expect(lookupSavedSections(reloaded, "c:/songs/SET/map.osu")).toEqual(
            sections,
        );
    });
});
