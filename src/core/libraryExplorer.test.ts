import { describe, expect, it } from "vitest";
import {
    buildExplorerRows,
    groupBeatmapSets,
    packGroupId,
    sortBeatmapSets,
    type LibraryMapEntry,
    computeLibraryDelta,
} from "./library";
import { DEFAULT_SETTINGS, parseSettings } from "./settings";

function makeEntry(
    overrides: Partial<LibraryMapEntry> & {
        folderName: string;
        title: string;
    },
): LibraryMapEntry {
    return {
        libraryId: "stepmania",
        libraryName: "StepMania / Etterna",
        libraryKind: "stepmania",
        mapPath: `D:\\SM\\Songs\\${overrides.packName ?? "Pack"}\\${overrides.folderName}\\song.sm`,
        titleUnicode: "",
        artist: "Artist",
        artistUnicode: "",
        mapper: "Mapper",
        diffName: "Challenge",
        keyCount: 4,
        minBpm: 180,
        maxBpm: 180,
        modifiedMs: 1000,
        ...overrides,
    };
}

describe("Library Explorer random sort and collapsible packs", () => {
    const sets = groupBeatmapSets([
        makeEntry({ folderName: "A", title: "Alpha", packName: "Pack One" }),
        makeEntry({ folderName: "B", title: "Beta", packName: "Pack One" }),
        makeEntry({ folderName: "C", title: "Gamma", packName: "Pack Two" }),
        makeEntry({
            libraryId: "osu-stable",
            libraryName: "osu! stable",
            libraryKind: "osu-stable",
            folderName: "OsuSet",
            title: "Delta",
            packName: undefined,
        }),
    ]);

    it("produces deterministic random order for a given seed and changes with a new seed", () => {
        const order1 = sortBeatmapSets(sets, "random", 42).map((s) => s.id);
        const order1Again = sortBeatmapSets(sets, "random", 42).map(
            (s) => s.id,
        );
        expect(order1).toEqual(order1Again);

        const differentSeeds = [1, 7, 99, 1337, 99999].some(
            (seed) =>
                sortBeatmapSets(sets, "random", seed)
                    .map((s) => s.id)
                    .join(",") !== order1.join(","),
        );
        expect(differentSeeds).toBe(true);
    });

    it("groups pack maps under collapsible pack headers with indented child sets", () => {
        const p1 = packGroupId("stepmania", "Pack One");
        const collapsed = buildExplorerRows(sets, {
            groupByPack: true,
            expandedPackIds: new Set(),
            autoExpandAll: false,
            sortBy: "title",
            randomSeed: 0,
        });
        // Two collapsed packs + 1 standalone osu! set
        expect(collapsed.map((r) => r.kind)).toEqual(["pack", "pack", "set"]);

        const expanded = buildExplorerRows(sets, {
            groupByPack: true,
            expandedPackIds: new Set([p1]),
            autoExpandAll: false,
            sortBy: "title",
            randomSeed: 0,
        });
        expect(expanded.map((r) => r.kind)).toEqual([
            "pack",
            "set",
            "set",
            "pack",
            "set",
        ]);
        expect(expanded[1].kind === "set" && expanded[1].indented).toBe(true);
        expect(expanded[4].kind === "set" && expanded[4].indented).toBe(false);
    });

    it("enables both library preview toggles by default and allows toggling independently", () => {
        expect(DEFAULT_SETTINGS.libraryAutoPreviewSet).toBe(true);
        expect(DEFAULT_SETTINGS.libraryAutoPreviewDiff).toBe(true);

        const parsed = parseSettings(
            JSON.stringify({
                libraryAutoPreviewSet: false,
                libraryAutoPreviewDiff: true,
            }),
        );
        expect(parsed.libraryAutoPreviewSet).toBe(false);
        expect(parsed.libraryAutoPreviewDiff).toBe(true);
    });

    it("interleaves packs with standalone sets when sorting randomly", () => {
        const hasStandaloneBeforePack = [1, 2, 3, 7, 13, 42, 99, 512].some(
            (seed) => {
                const rows = buildExplorerRows(sets, {
                    groupByPack: true,
                    expandedPackIds: new Set(),
                    autoExpandAll: false,
                    sortBy: "random",
                    randomSeed: seed,
                });
                const firstSetIdx = rows.findIndex((r) => r.kind === "set");
                let lastPackIdx = -1;
                for (let i = rows.length - 1; i >= 0; i--) {
                    if (rows[i].kind === "pack") {
                        lastPackIdx = i;
                        break;
                    }
                }
                return firstSetIdx !== -1 && firstSetIdx < lastPackIdx;
            },
        );
        expect(hasStandaloneBeforePack).toBe(true);
    });

    it("computes added and removed chart counts accurately", () => {
        const initial = [
            makeEntry({ folderName: "A", title: "Alpha", packName: "P1" }),
            makeEntry({ folderName: "B", title: "Beta", packName: "P1" }),
            makeEntry({
                libraryId: "osu-stable",
                libraryName: "osu! stable",
                libraryKind: "osu-stable",
                folderName: "OsuSet",
                title: "Delta",
                packName: undefined,
            }),
        ];
        const updated = [
            initial[0],
            makeEntry({ folderName: "C", title: "Gamma", packName: "P2" }),
            makeEntry({ folderName: "D", title: "Epsilon", packName: "P2" }),
            initial[2],
        ];

        expect(computeLibraryDelta(initial, updated)).toEqual({
            added: 2,
            removed: 1,
        });
        expect(
            computeLibraryDelta(initial, updated, new Set(["osu-stable"])),
        ).toEqual({
            added: 0,
            removed: 0,
        });
    });
});
