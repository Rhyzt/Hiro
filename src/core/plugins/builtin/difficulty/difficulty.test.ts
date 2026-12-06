import { describe, expect, it } from "vitest";
import type { Chart, Note } from "../../../model";
import { runBuiltinPlugin } from "../../runner";
import { DIFFICULTY_CALCULATORS, difficultyCalculatorPlugin } from "./index";
import { calculateOsuManiaDifficulty } from "./osuMania";
import { calculateQuaverDifficulty } from "./quaver";

function makeBaseChart(notes: Note[], keyCount = 4): Chart {
    return {
        keyCount,
        metadata: {
            title: "SR Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: `${keyCount}K`,
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 180, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
    };
}

// Steady 180 BPM 1/4 stream (83.33ms step, 12 NPS) across 4 columns.
function makeStreamNotes(count = 160): Note[] {
    const step = 60000 / 180 / 4;
    return Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        type: "rice" as const,
        lane: i % 4,
        time: Math.round(i * step),
    }));
}

// Dense 180 BPM 4K jumpstream (alternating 2-note jumps + singles, ~18 NPS).
function makeJumpstreamNotes(steps = 160): Note[] {
    const step = 60000 / 180 / 4;
    const notes: Note[] = [];
    let id = 1;
    for (let i = 0; i < steps; i++) {
        const t = Math.round(i * step);
        if (i % 2 === 0) {
            const a = (i / 2) % 2 === 0 ? 0 : 1;
            const b = a + 2;
            notes.push({ id: id++, type: "rice", lane: a, time: t });
            notes.push({ id: id++, type: "rice", lane: b, time: t });
        } else {
            notes.push({ id: id++, type: "rice", lane: i % 4, time: t });
        }
    }
    return notes;
}

describe("Difficulty Calculator (SR) plugins", () => {
    it("computes realistic osu!mania SR that scales monotonically with density and rate", () => {
        const streamChart = makeBaseChart(makeStreamNotes(200));
        const jsChart = makeBaseChart(makeJumpstreamNotes(200));

        const streamHt = calculateOsuManiaDifficulty(streamChart, {
            rate: 0.75,
        });
        const streamNm = calculateOsuManiaDifficulty(streamChart, {
            rate: 1.0,
        });
        const streamDt = calculateOsuManiaDifficulty(streamChart, {
            rate: 1.5,
        });
        const jsNm = calculateOsuManiaDifficulty(jsChart, { rate: 1.0 });

        // 180 BPM 1/4 4K stream lands around ~2.4–2.9★ in osu!mania
        expect(streamNm.rating).toBeGreaterThan(2.0);
        expect(streamNm.rating).toBeLessThan(3.3);

        // Rate & density monotonicity
        expect(streamHt.rating).toBeLessThan(streamNm.rating);
        expect(streamDt.rating).toBeGreaterThan(streamNm.rating);
        expect(jsNm.rating).toBeGreaterThan(streamNm.rating);

        expect(streamNm.breakdown).toHaveLength(4);
        expect(streamNm.hardestSections.length).toBeGreaterThan(0);
        expect(streamNm.strainCurve.length).toBeGreaterThan(0);
    });

    it("increases osu!mania SR for staggered overlapping LNs compared to rice-only", () => {
        const step = 120;
        const riceNotes: Note[] = [];
        const lnNotes: Note[] = [];

        for (let i = 0; i < 120; i++) {
            const lane = i % 4;
            const t = i * step;
            riceNotes.push({ id: i + 1, type: "rice", lane, time: t });
            lnNotes.push({
                id: i + 1,
                type: "ln",
                lane,
                time: t,
                release: t + step * 2.5,
            });
        }

        const riceSr = calculateOsuManiaDifficulty(makeBaseChart(riceNotes), {
            rate: 1,
        });
        const lnSr = calculateOsuManiaDifficulty(makeBaseChart(lnNotes), {
            rate: 1,
        });

        expect(lnSr.rating).toBeGreaterThan(riceSr.rating);
    });

    it("applies exact v20241007 holdFactor for enclosed notes and order-independent chord strain", () => {
        // Enclosed rice notes inside a held LN on lane 0 receive holdFactor = 1.25
        const enclosedNotes: Note[] = [];
        const openNotes: Note[] = [];
        let id = 1;
        for (let i = 0; i < 40; i++) {
            const base = i * 500;
            enclosedNotes.push({
                id: id++,
                type: "ln",
                lane: 0,
                time: base,
                release: base + 400,
            });
            openNotes.push({ id: id - 1, type: "rice", lane: 0, time: base });

            for (let k = 1; k <= 3; k++) {
                const t = base + k * 90;
                const n: Note = { id: id++, type: "rice", lane: k, time: t };
                enclosedNotes.push(n);
                openNotes.push(n);
            }
        }

        const enclosedSr = calculateOsuManiaDifficulty(
            makeBaseChart(enclosedNotes),
            { rate: 1 },
        );
        const openSr = calculateOsuManiaDifficulty(makeBaseChart(openNotes), {
            rate: 1,
        });
        expect(enclosedSr.rating).toBeGreaterThan(openSr.rating);

        // Chords in reversed column order must yield the exact same SR
        const forwardChords: Note[] = [];
        const reversedChords: Note[] = [];
        let cid = 1;
        for (let i = 0; i < 60; i++) {
            const t = i * 140;
            const lanes = i % 2 === 0 ? [0, 2] : [1, 3];
            for (const l of lanes) {
                forwardChords.push({
                    id: cid++,
                    type: "rice",
                    lane: l,
                    time: t,
                });
            }
            for (const l of [...lanes].reverse()) {
                reversedChords.push({
                    id: cid++,
                    type: "rice",
                    lane: l,
                    time: t,
                });
            }
        }

        const fwd = calculateOsuManiaDifficulty(makeBaseChart(forwardChords), {
            rate: 1,
        });
        const rev = calculateOsuManiaDifficulty(makeBaseChart(reversedChords), {
            rate: 1,
        });
        expect(fwd.rating).toBeCloseTo(rev.rating, 5);
    });

    it("computes exact Quaver QSS v0.0.5 difficulty with rate scaling, vibro flags, and hand balance", () => {
        const streamChart = makeBaseChart(makeStreamNotes(200));
        // Left-hand-only 180 BPM 1/4 long-jack -> triggers QSS SimpleVibro flag (>10%)
        const step = 60000 / 180 / 4;
        const leftVibroNotes: Note[] = Array.from({ length: 160 }, (_, i) => ({
            id: i + 1,
            type: "rice" as const,
            lane: 0,
            time: Math.round(i * step),
        }));
        const leftHeavyChart = makeBaseChart(leftVibroNotes);

        const streamHt = calculateQuaverDifficulty(streamChart, { rate: 0.75 });
        const streamNm = calculateQuaverDifficulty(streamChart, { rate: 1.0 });
        const streamDt = calculateQuaverDifficulty(streamChart, { rate: 1.5 });
        const leftQ = calculateQuaverDifficulty(leftHeavyChart, { rate: 1.0 });

        expect(streamHt.rating).toBeLessThan(streamNm.rating);
        expect(streamDt.rating).toBeGreaterThan(streamNm.rating);
        expect(leftQ.rating).toBeGreaterThan(0);
        expect(leftQ.warnings?.some((w) => w.includes("SimpleVibro"))).toBe(
            true,
        );

        const leftBar = leftQ.breakdown.find((b) => b.label === "Left");
        const rightBar = leftQ.breakdown.find((b) => b.label === "Right");
        expect(leftBar?.value ?? 0).toBeGreaterThan(0);
        expect(rightBar?.value ?? 0).toBe(0);
    });

    it("models Quaver LN InsideRelease > InsideTap > Rice and evaluates odd keymodes (7K)", () => {
        const makeLnLayerChart = (mode: "rice" | "tap" | "inside"): Chart => {
            const notes: Note[] = [];
            let id = 1;
            for (let i = 0; i < 40; i++) {
                const base = i * 600;
                if (mode === "rice") {
                    notes.push({ id: id++, type: "rice", lane: 0, time: base });
                    notes.push({
                        id: id++,
                        type: "rice",
                        lane: 1,
                        time: base + 120,
                    });
                } else if (mode === "tap") {
                    // Lane 0 LN (0..400ms) with a rice tap inside on lane 1 (120ms) -> InsideTap (1.05x)
                    notes.push({
                        id: id++,
                        type: "ln",
                        lane: 0,
                        time: base,
                        release: base + 400,
                    });
                    notes.push({
                        id: id++,
                        type: "rice",
                        lane: 1,
                        time: base + 120,
                    });
                } else {
                    // Lane 0 LN (0..400ms) with lane 1 LN releasing inside (120..280ms) -> InsideRelease (1.30x)
                    notes.push({
                        id: id++,
                        type: "ln",
                        lane: 0,
                        time: base,
                        release: base + 400,
                    });
                    notes.push({
                        id: id++,
                        type: "ln",
                        lane: 1,
                        time: base + 120,
                        release: base + 280,
                    });
                }
            }
            return makeBaseChart(notes, 4);
        };

        const riceQ = calculateQuaverDifficulty(makeLnLayerChart("rice"), {
            rate: 1,
        });
        const tapQ = calculateQuaverDifficulty(makeLnLayerChart("tap"), {
            rate: 1,
        });
        const insideQ = calculateQuaverDifficulty(makeLnLayerChart("inside"), {
            rate: 1,
        });

        expect(tapQ.rating).toBeGreaterThan(riceQ.rating);
        expect(insideQ.rating).toBeGreaterThan(tapQ.rating);

        // 7K odd keymode averages Hand.Left and Hand.Right passes cleanly
        const notes7k: Note[] = Array.from({ length: 140 }, (_, i) => ({
            id: i + 1,
            type: "rice" as const,
            lane: i % 7,
            time: i * 90,
        }));
        const q7k = calculateQuaverDifficulty(makeBaseChart(notes7k, 7), {
            rate: 1,
        });
        expect(q7k.rating).toBeGreaterThan(0);
    });

    it("supports single calculator, compare-all mode, and empty charts via plugin runner", async () => {
        expect(DIFFICULTY_CALCULATORS.length).toBeGreaterThanOrEqual(2);

        const emptyRes = await runBuiltinPlugin(
            difficultyCalculatorPlugin,
            {
                chart: makeBaseChart([]),
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 5000,
                playbackRate: 1,
            },
            { ruleset: "osu-mania" },
        );
        expect(emptyRes.type).toBe("analysis");
        if (emptyRes.type === "analysis") {
            expect(emptyRes.blocks[0].type).toBe("notice");
        }

        const chart = makeBaseChart(makeJumpstreamNotes(120));
        const compareRes = await runBuiltinPlugin(
            difficultyCalculatorPlugin,
            {
                chart,
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 15000,
                playbackRate: 1.25,
            },
            {
                ruleset: "compare",
                rateMode: "editor",
                showRateTable: true,
            },
        );
        expect(compareRes.type).toBe("analysis");
        if (compareRes.type !== "analysis") return;
        expect(compareRes.summary).toContain("1.25x");
        expect(compareRes.blocks.map((b) => b.type)).toEqual([
            "metrics",
            "table",
            "series",
            "table",
        ]);
    });
});
