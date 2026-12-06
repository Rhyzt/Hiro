import { describe, expect, it } from "vitest";
import type { Chart, Note } from "../../model";
import { runBuiltinPlugin } from "../runner";
import {
    analyzePatternSimilarity,
    patternSimilarityPlugin,
} from "./patternSimilarity";

function makeMeasureNotes(
    startId: number,
    startMs: number,
    msPerBeat: number,
    pattern: [number, number, ("rice" | "ln")?][],
): Note[] {
    return pattern.map(([beatOffset, lane, kind], i) => {
        const t = Math.round(startMs + beatOffset * msPerBeat);
        if (kind === "ln") {
            return {
                id: startId + i,
                type: "ln",
                lane,
                time: t,
                release: Math.round(t + msPerBeat * 0.5),
            };
        }
        return { id: startId + i, type: "rice", lane, time: t };
    });
}

function makePatternChart(): Chart {
    // 120 BPM (500ms/beat) for beats 0..16 (0..8000ms),
    // then 240 BPM (250ms/beat) starting at 8000ms.
    const stair: [number, number][] = [
        [0, 0],
        [0.5, 1],
        [1, 2],
        [1.5, 3],
        [2, 2],
        [2.5, 1],
    ];
    const mirroredStair: [number, number][] = stair.map(([b, l]) => [b, 3 - l]);
    const rotatedStair: [number, number][] = stair.map(([b, l]) => [
        b,
        (l + 1) % 4,
    ]);
    // 1 note shifted out of 6 -> 5/6 = 83.3% similarity
    const nearStair: [number, number][] = [
        [0, 0],
        [0.5, 1],
        [1, 2],
        [1.5, 3],
        [2, 2],
        [3, 0],
    ];

    return {
        keyCount: 4,
        metadata: {
            title: "Pattern Sim Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: "4K",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [
            { time: 0, bpm: 120, meter: 4 },
            { time: 8000, bpm: 240, meter: 4 },
        ],
        svPoints: [],
        breaks: [],
        notes: [
            // Measure 0 (0..2000ms, 120 BPM): original stair
            ...makeMeasureNotes(1, 0, 500, stair),
            // Measure 1 (2000..4000ms, 120 BPM): mirrored stair
            ...makeMeasureNotes(20, 2000, 500, mirroredStair),
            // Measure 2 (4000..6000ms, 120 BPM): rotated stair (+1)
            ...makeMeasureNotes(40, 4000, 500, rotatedStair),
            // Measure 3 (6000..8000ms, 120 BPM): near stair (83.3% exact)
            ...makeMeasureNotes(60, 6000, 500, nearStair),
            // Measure 4 (8000..9000ms, 240 BPM): exact stair repeated at double BPM!
            ...makeMeasureNotes(80, 8000, 250, stair),
        ],
    };
}

describe("Pattern Similarity Detector plugin", () => {
    it("detects exact matches across BPM changes and mirrored copies", () => {
        const chart = makePatternChart();

        const exactOnly = analyzePatternSimilarity(chart, {
            windowBeats: 4,
            stepBeats: 4,
            minSimilarityPct: 100,
            matchMode: "exact",
            matchNoteTypes: false,
            minNotes: 4,
        });
        // Measure 0 (0ms, 120 BPM) matches Measure 4 (8000ms, 240 BPM) at 100%
        expect(exactOnly.pairs).toHaveLength(1);
        expect(exactOnly.pairs[0]).toMatchObject({
            aStartMs: 0,
            bStartMs: 8000,
            similarity: 1,
            transformLabel: "Exact",
        });

        const withMirror = analyzePatternSimilarity(chart, {
            windowBeats: 4,
            stepBeats: 4,
            minSimilarityPct: 100,
            matchMode: "mirror",
            matchNoteTypes: false,
            minNotes: 4,
        });
        // Now Measure 0, Measure 1 (Mirror), and Measure 4 (Exact) form a 3x cluster
        expect(withMirror.clusters).toHaveLength(1);
        expect(withMirror.clusters[0].occurrences).toBe(3);
        expect(withMirror.clusters[0].transforms).toContain("Mirror");
    });

    it("detects rotated transforms and partial similarity >= 80%", () => {
        const chart = makePatternChart();

        const report = analyzePatternSimilarity(chart, {
            windowBeats: 4,
            stepBeats: 4,
            minSimilarityPct: 80,
            matchMode: "transform",
            matchNoteTypes: false,
            minNotes: 4,
        });

        // All 5 measures match the base stair (Exact, Mirror, Rot+1, 83.3% near, Exact @ 240 BPM)
        expect(report.activeWindows).toBe(5);
        expect(report.matchedWindows).toBe(5);
        expect(report.repetitionPct).toBeCloseTo(100, 5);
        expect(report.clusters[0].occurrences).toBe(5);
    });

    it("distinguishes Rice vs LN when matchNoteTypes is enabled", () => {
        const base: [number, number, ("rice" | "ln")?][] = [
            [0, 0, "rice"],
            [1, 1, "rice"],
            [2, 2, "rice"],
            [3, 3, "rice"],
        ];
        const lnCopy: [number, number, ("rice" | "ln")?][] = [
            [0, 0, "ln"],
            [1, 1, "ln"],
            [2, 2, "ln"],
            [3, 3, "ln"],
        ];
        const chart: Chart = {
            ...makePatternChart(),
            timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
            notes: [
                ...makeMeasureNotes(1, 0, 500, base),
                ...makeMeasureNotes(10, 2000, 500, lnCopy),
            ],
        };

        const ignoreTypes = analyzePatternSimilarity(chart, {
            windowBeats: 4,
            stepBeats: 4,
            minSimilarityPct: 100,
            matchMode: "exact",
            matchNoteTypes: false,
            minNotes: 4,
        });
        expect(ignoreTypes.pairs).toHaveLength(1);

        const strictTypes = analyzePatternSimilarity(chart, {
            windowBeats: 4,
            stepBeats: 4,
            minSimilarityPct: 100,
            matchMode: "exact",
            matchNoteTypes: true,
            minNotes: 4,
        });
        expect(strictTypes.pairs).toHaveLength(0);
    });

    it("runs cleanly through the plugin runner and emits interactive blocks", async () => {
        const res = await runBuiltinPlugin(
            patternSimilarityPlugin,
            {
                chart: makePatternChart(),
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 10000,
                playbackRate: 1,
            },
            {
                windowBeats: 4,
                stepBeats: 4,
                minSimilarityPct: 80,
                matchMode: "mirror",
            },
        );
        expect(res.type).toBe("analysis");
        if (res.type !== "analysis") return;
        expect(res.blocks.map((b) => b.type)).toEqual([
            "metrics",
            "series",
            "table",
            "table",
        ]);
    });
});
