import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { pasteNotes } from "./edit";
import { writeOsu } from "./formats/osu";
import { resolveShortcuts, formatShortcut } from "./keybinds";
import type { LibraryMapEntry } from "./library";
import type { Chart } from "./model";
import { writeQua } from "./formats/qua";
import { exportSmCharts } from "./formats/sm";
import {
    clampRefOffset,
    clampRefOpacity,
    computeRedLineAlignOffset,
    copyReferenceSelection,
    createReferenceSyncState,
    effectiveReferenceTime,
    filterReferenceCandidates,
    listExternalFileCharts,
    listSiblingReferenceMaps,
    loadReferenceChart,
    setReferenceOffset,
    stepIndependentReferenceTime,
    toggleReferenceSyncState,
    referenceAutoOffsetMs,
    referenceChartMaxTime,
} from "./reference";

describe("reference sync and independent scrolling", () => {
    it("follows editor time + offset when synced, freezes on unsync, and snaps back to editor on re-sync", () => {
        let state = createReferenceSyncState(250);
        expect(effectiveReferenceTime(state, 1000)).toBe(1250);

        // Unsync freezes at the current effective reference time (1250 ms)
        state = toggleReferenceSyncState(state, 1000);
        expect(state.synced).toBe(false);
        expect(state.independentTimeMs).toBe(1250);
        // Editor moving to 3000 ms does NOT move the unsynced reference
        expect(effectiveReferenceTime(state, 3000)).toBe(1250);

        // Step reference independently forward 1 snap (1/4 at 120 BPM = +125 ms)
        state = stepIndependentReferenceTime(state, demoChart, 4, 1, 10_000);
        expect(state.independentTimeMs).toBe(1375);

        // Re-sync snaps back to mapping field (editorTime + offsetMs), NOT reference time
        state = toggleReferenceSyncState(state, 3000);
        expect(state.synced).toBe(true);
        expect(effectiveReferenceTime(state, 3000)).toBe(3250);
    });

    it("ignores independent steps while synced and clamps offset/opacity", () => {
        const synced = createReferenceSyncState(0);
        expect(
            stepIndependentReferenceTime(synced, demoChart, 4, 1, 10_000),
        ).toBe(synced);

        const shifted = setReferenceOffset(synced, 1_000_000);
        expect(shifted.offsetMs).toBe(600_000);
        expect(clampRefOffset(Number.NaN)).toBe(0);
        expect(clampRefOpacity(0.1)).toBe(0.25);
        expect(clampRefOpacity(2)).toBe(1);
    });

    it("computes exact offset to align first red lines", () => {
        const editor: Chart = {
            ...demoChart,
            timingPoints: [{ time: 1000, bpm: 180, meter: 4 }],
        };
        const ref: Chart = {
            ...demoChart,
            timingPoints: [{ time: 2450, bpm: 180, meter: 4 }],
        };
        const offset = computeRedLineAlignOffset(editor, ref);
        expect(offset).toBe(1450);

        const state = createReferenceSyncState(offset);
        expect(effectiveReferenceTime(state, 1000)).toBe(2450);
    });

    it("adds the automatic audio offset to synced time and to the frozen unsync time", () => {
        let state = createReferenceSyncState(250);
        expect(effectiveReferenceTime(state, 1000, 26)).toBe(1276);

        state = toggleReferenceSyncState(state, 1000, 26);
        expect(state.independentTimeMs).toBe(1276);
        expect(effectiveReferenceTime(state, 3000, 26)).toBe(1276);

        state = toggleReferenceSyncState(state, 3000, 26);
        expect(effectiveReferenceTime(state, 3000, 26)).toBe(3276);
    });

    it("derives the reference auto offset from the active chart and the reference's own compensation", () => {
        // .sm main (-51) with an .sm reference of the same MP3 (-51): they cancel out
        expect(referenceAutoOffsetMs(-51, { autoAudioOffsetMs: -51 })).toBe(0);
        // .osu main (0) with an .sm reference (-25): reference moves by +25
        expect(referenceAutoOffsetMs(0, { autoAudioOffsetMs: -25 })).toBe(25);
        // .sm main (-25) with an .osu reference (none): reference moves by -25
        expect(referenceAutoOffsetMs(-25, {})).toBe(-25);
        expect(referenceAutoOffsetMs(-25, null)).toBe(-25);
    });
});

describe("read-only reference loading, copying, and search", () => {
    it("loads a .osu file purely in read-only mode", async () => {
        const osuText = writeOsu(demoChart);
        const loaded = await loadReferenceChart(
            { readText: async () => osuText },
            "D:\\osu!\\Songs\\Demo\\demo.osu",
        );
        expect(loaded.mapPath).toBe("D:\\osu!\\Songs\\Demo\\demo.osu");
        expect(loaded.chart.keyCount).toBe(demoChart.keyCount);
        expect(loaded.chart.notes).toHaveLength(demoChart.notes.length);
        expect(loaded.maxTimeMs).toBe(referenceChartMaxTime(demoChart));
    });

    it("copies patterns from reference without mutating it and pastes cleanly onto active chart", () => {
        const beforeNotes = [...demoChart.notes];
        // Note 5 is LN (lane 0, 1500..2000) and note 6 is rice (lane 2, 1500)
        const clip = copyReferenceSelection(demoChart, new Set([5, 6]));
        expect(clip).toHaveLength(2);
        expect(demoChart.notes).toEqual(beforeNotes);

        const { chart: pasted, pastedIds } = pasteNotes(demoChart, clip, 4000);
        expect(pastedIds).toHaveLength(2);
        expect(pasted.notes.find((n) => n.id === pastedIds[0])).toMatchObject({
            type: "ln",
            lane: 0,
            time: 4000,
            release: 4500,
        });
    });

    it("filters reference candidates by multi-token query and excludes active map", () => {
        const sample: LibraryMapEntry[] = [
            {
                libraryId: "osu-stable",
                libraryName: "osu! stable",
                libraryKind: "osu-stable",
                mapPath: "D:\\Songs\\SetA\\4k.osu",
                folderName: "SetA",
                title: "Freedom Dive",
                titleUnicode: "",
                artist: "xi",
                artistUnicode: "",
                mapper: "MapperA",
                diffName: "4K Hard",
                keyCount: 4,
                minBpm: 222,
                maxBpm: 222,
                modifiedMs: 1,
            },
            {
                libraryId: "osu-stable",
                libraryName: "osu! stable",
                libraryKind: "osu-stable",
                mapPath: "D:\\Songs\\SetA\\7k.osu",
                folderName: "SetA",
                title: "Freedom Dive",
                titleUnicode: "",
                artist: "xi",
                artistUnicode: "",
                mapper: "MapperB",
                diffName: "7K Another",
                keyCount: 7,
                minBpm: 222,
                maxBpm: 222,
                modifiedMs: 2,
            },
        ];

        const filtered = filterReferenceCandidates(
            sample,
            "freedom 7k",
            "d:/songs/seta/4k.osu",
        );
        expect(filtered).toHaveLength(1);
        expect(filtered[0].diffName).toBe("7K Another");

        const withoutActive = filterReferenceCandidates(
            sample,
            "",
            "d:/songs/seta/4k.osu",
        );
        expect(withoutActive).toHaveLength(1);
    });

    it("registers default F6 and Shift+F6 shortcuts for reference mode", () => {
        const sc = resolveShortcuts(undefined);
        expect(formatShortcut(sc.toggleReference)).toBe("F6");
        expect(formatShortcut(sc.toggleReferenceSync)).toBe("Shift+F6");
    });

    it("loads .qua and multi-difficulty .sm reference charts by chartIndex", async () => {
        const quaText = writeQua(demoChart);
        const loadedQua = await loadReferenceChart(
            { readText: async () => quaText },
            "D:\\Quaver\\Songs\\Set1\\chart.qua",
        );
        expect(loadedQua.format).toBe("qua");
        expect(loadedQua.chart.notes).toHaveLength(demoChart.notes.length);

        const diffA: Chart = {
            ...demoChart,
            metadata: { ...demoChart.metadata, diffName: "Hard 10" },
        };
        const diffB: Chart = {
            ...demoChart,
            metadata: { ...demoChart.metadata, diffName: "Challenge 14" },
            notes: [
                { id: 1, type: "roll", lane: 1, time: 1000, release: 2000 },
            ],
        };
        const smText = exportSmCharts([diffA, diffB]);
        const smPath = "D:\\Etterna\\Songs\\PackA\\Song\\song.sm";

        const loadedSm = await loadReferenceChart(
            { readText: async () => smText },
            smPath,
            { chartIndex: 1 },
        );
        expect(loadedSm.format).toBe("sm");
        expect(loadedSm.chartIndex).toBe(1);
        expect(loadedSm.chart.notes[0]).toMatchObject({
            type: "roll",
            lane: 1,
        });

        const fileCharts = listExternalFileCharts(smPath, smText);
        expect(fileCharts).toHaveLength(2);

        const siblings = await listSiblingReferenceMaps(
            {
                list: async () => ["song.sm"],
                readText: async () => smText,
            },
            smPath,
            0,
        );
        expect(siblings).toHaveLength(1);
        expect(siblings[0].chartIndex).toBe(1);
    });

    it("excludes only the active entryKey for multi-chart .sm files and matches pack/format", () => {
        const smPath = "D:\\Etterna\\Songs\\PackX\\Track\\track.sm";
        const sample: LibraryMapEntry[] = [
            {
                libraryId: "sm-lib",
                libraryName: "Etterna",
                libraryKind: "stepmania",
                mapPath: smPath,
                chartIndex: 0,
                packName: "MinaPack",
                folderName: "Track",
                title: "Velocity",
                titleUnicode: "",
                artist: "Artist",
                artistUnicode: "",
                mapper: "StepAuthor",
                diffName: "Hard 12",
                keyCount: 4,
                minBpm: 180,
                maxBpm: 180,
                modifiedMs: 1,
            },
            {
                libraryId: "sm-lib",
                libraryName: "Etterna",
                libraryKind: "stepmania",
                mapPath: smPath,
                chartIndex: 1,
                packName: "MinaPack",
                folderName: "Track",
                title: "Velocity",
                titleUnicode: "",
                artist: "Artist",
                artistUnicode: "",
                mapper: "StepAuthor",
                diffName: "Challenge 16",
                keyCount: 4,
                minBpm: 180,
                maxBpm: 180,
                modifiedMs: 1,
            },
        ];

        const filtered = filterReferenceCandidates(
            sample,
            "minapack .sm",
            `${smPath}#0`,
        );
        expect(filtered).toHaveLength(1);
        expect(filtered[0].chartIndex).toBe(1);
    });

    it("respects smartAdapt when pasting rolls and fake notes into an .osu chart", () => {
        const smRef: Chart = {
            ...demoChart,
            notes: [
                { id: 1, type: "roll", lane: 0, time: 0, release: 500 },
                { id: 2, type: "rice", lane: 1, time: 0, fake: true },
                { id: 3, type: "mine", lane: 2, time: 0 },
                { id: 4, type: "rice", lane: 3, time: 0 },
            ],
        };
        const clip = copyReferenceSelection(smRef, new Set([1, 2, 3, 4]));
        const emptyOsu: Chart = { ...demoChart, notes: [] };

        const adapted = pasteNotes(emptyOsu, clip, 1000, undefined, {
            smartAdapt: true,
        });
        expect(adapted.pastedIds).toHaveLength(3);
        expect(adapted.chart.notes.find((n) => n.lane === 0)?.type).toBe("ln");
        expect(adapted.chart.notes.find((n) => n.lane === 1)).toMatchObject({
            type: "rice",
        });

        const strict = pasteNotes(emptyOsu, clip, 1000, undefined, {
            smartAdapt: false,
        });
        expect(strict.pastedIds).toHaveLength(1);
        expect(strict.chart.notes[0].lane).toBe(3);
    });
});
