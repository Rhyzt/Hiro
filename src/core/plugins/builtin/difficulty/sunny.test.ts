import { describe, expect, it } from "vitest";
import type { Chart, Note } from "../../../model";
import { runBuiltinPlugin } from "../../runner";
import { difficultyCalculatorPlugin } from "./index";
import {
    calculateSunnyDifficulty,
    resolveSunnyOd,
    SUNNY_DEFAULT_OD,
} from "./sunny";

// [lane, head, tail (-1 = tap)]
type RawNote = [number, number, number];

// Same deterministic generators as the reference script that produced the
// expected values below (Star-Rating-Rebirth algorithm.py @ b6c1d89).
class Lcg {
    private s: number;
    constructor(seed: number) {
        this.s = seed;
    }
    next(): number {
        this.s = (this.s * 48271) % 2147483647;
        return this.s;
    }
}

function stream(): [number, number, RawNote[]] {
    return [
        4,
        8,
        Array.from({ length: 400 }, (_, i): RawNote => [
            i % 4,
            Math.floor((i * 250) / 3),
            -1,
        ]),
    ];
}

function jumpstream(): [number, number, RawNote[]] {
    const notes: RawNote[] = [];
    for (let i = 0; i < 300; i++) {
        const t = Math.floor((i * 250) / 3);
        if (i % 2 === 0) {
            const a = Math.floor(i / 2) % 2;
            notes.push([a, t, -1], [a + 2, t, -1]);
        } else {
            notes.push([i % 4, t, -1]);
        }
    }
    return [4, 8, notes];
}

function pickDistinct(r: Lcg, size: number, K: number): number[] {
    const used: number[] = [];
    while (used.length < size) {
        const lane = r.next() % K;
        if (!used.includes(lane)) used.push(lane);
    }
    return used;
}

function randomChords(): [number, number, RawNote[]] {
    const K = 7;
    const r = new Lcg(12345);
    const notes: RawNote[] = [];
    let t = 500;
    for (let i = 0; i < 350; i++) {
        t += [60, 90, 120, 180][r.next() % 4];
        const size = 1 + (r.next() % 3);
        for (const lane of pickDistinct(r, size, K)) notes.push([lane, t, -1]);
    }
    return [K, 9.3, notes];
}

function lnMix(): [number, number, RawNote[]] {
    const K = 4;
    const r = new Lcg(777);
    const notes: RawNote[] = [];
    const free = new Array<number>(K).fill(0);
    for (let i = 0; i < 240; i++) {
        const t = 400 + i * 150;
        const start = r.next() % K;
        const isLn = r.next() % 2 === 0;
        const length = 100 + (r.next() % 5) * 80;
        for (let off = 0; off < K; off++) {
            const lane = (start + off) % K;
            if (t >= free[lane]) {
                if (isLn) {
                    notes.push([lane, t, t + length]);
                    free[lane] = t + length + 30;
                } else {
                    notes.push([lane, t, -1]);
                    free[lane] = t + 1;
                }
                break;
            }
        }
    }
    return [K, 8, notes];
}

function chordjack6(): [number, number, RawNote[]] {
    const K = 6;
    const r = new Lcg(4242);
    const notes: RawNote[] = [];
    for (let i = 0; i < 250; i++) {
        const t = 300 + i * 125;
        const size = 3 + (r.next() % 2);
        for (const lane of pickDistinct(r, size, K)) notes.push([lane, t, -1]);
    }
    return [K, 7, notes];
}

function quadsWithLns(): [number, number, RawNote[]] {
    const K = 4;
    const notes: RawNote[] = [];
    for (let i = 0; i < 160; i++) {
        const t = 200 + i * 300;
        for (let lane = 0; lane < K; lane++) {
            notes.push(
                (i + lane) % 3 === 0
                    ? [lane, t, t + 150 + 30 * lane]
                    : [lane, t, -1],
            );
        }
    }
    return [K, 8, notes];
}

function toChart(keyCount: number, od: number, raw: RawNote[]): Chart {
    const notes: Note[] = raw.map(([lane, time, tail], i) =>
        tail >= 0
            ? { id: i + 1, type: "ln", lane, time, release: tail }
            : { id: i + 1, type: "rice", lane, time },
    );
    return {
        keyCount,
        metadata: {
            title: "Sunny Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: `${keyCount}K`,
            source: "",
            tags: [],
        },
        difficulty: { hp: 8, od },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 180, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
    };
}

// Output of the reference algorithm.py (NM / DT / HT) on the charts above
const REFERENCE: Record<
    string,
    { gen: () => [number, number, RawNote[]]; NM: number; DT: number; HT: number }
> = {
    stream4k: {
        gen: stream,
        NM: 2.94542608317791,
        DT: 4.213258805597742,
        HT: 2.0988018677258515,
    },
    jumpstream4k: {
        gen: jumpstream,
        NM: 5.870671883602902,
        DT: 9.538004680824239,
        HT: 4.112797192861973,
    },
    randomChords7k: {
        gen: randomChords,
        NM: 6.14937164752507,
        DT: 9.26575643622577,
        HT: 4.374996764614202,
    },
    lnMix4k: {
        gen: lnMix,
        NM: 3.387946736046967,
        DT: 4.257302776251341,
        HT: 3.059631184436848,
    },
    chordjack6k: {
        gen: chordjack6,
        NM: 7.1017720195399825,
        DT: 10.601792768934866,
        HT: 4.648055002311276,
    },
    quadsWithLns4k: {
        gen: quadsWithLns,
        NM: 3.5798620452511996,
        DT: 4.356014529870321,
        HT: 3.118718117327507,
    },
};

// Rating as shown in the report (rounded to 2 decimals)
function roundedSunnySr(chart: Chart, rate: number): number {
    const report = calculateSunnyDifficulty(chart, { rate });
    expect(report.unsupported).toBeUndefined();
    return report.rating;
}

describe("Sunny's Star Rating (Star-Rating-Rebirth port)", () => {
    for (const [name, ref] of Object.entries(REFERENCE)) {
        it(`matches the reference algorithm on ${name} (NM / DT / HT)`, () => {
            const [k, od, raw] = ref.gen();
            const chart = toChart(k, od, raw);
            expect(
                Math.abs(roundedSunnySr(chart, 1) - ref.NM),
            ).toBeLessThanOrEqual(0.005 + 1e-9);
            expect(
                Math.abs(roundedSunnySr(chart, 1.5) - ref.DT),
            ).toBeLessThanOrEqual(0.005 + 1e-9);
            expect(
                Math.abs(roundedSunnySr(chart, 0.75) - ref.HT),
            ).toBeLessThanOrEqual(0.005 + 1e-9);
        });
    }

    it("reproduces the unrounded reference values within 1e-4", async () => {
        const { computeSunnyCore, buildSunnyInput } = await import("./sunny");
        for (const ref of Object.values(REFERENCE)) {
            const [k, od, raw] = ref.gen();
            const chart = toChart(k, od, raw);
            for (const [rate, expected] of [
                [1, ref.NM],
                [1.5, ref.DT],
                [0.75, ref.HT],
            ] as const) {
                const core = computeSunnyCore(
                    buildSunnyInput(chart.notes, k, rate),
                    k,
                    od,
                );
                expect(Math.abs(core.sr - expected)).toBeLessThan(1e-4);
            }
        }
    });

    it("reports charts above 10K as unsupported", () => {
        const raw: RawNote[] = Array.from({ length: 120 }, (_, i) => [
            i % 12,
            i * 90,
            -1,
        ]);
        const report = calculateSunnyDifficulty(toChart(12, 8, raw), {
            rate: 1,
        });
        expect(report.unsupported).toContain("1K–10K");
        expect(report.rating).toBe(0);
    });

    it("uses the chart OD for .osu, OD 8 for other formats, and honors overrides", () => {
        const chart = toChart(4, 9, stream()[2]);
        expect(resolveSunnyOd(chart, { rate: 1 })).toEqual({
            od: 9,
            source: "chart",
        });
        expect(resolveSunnyOd(chart, { rate: 1, format: "qua" })).toEqual({
            od: SUNNY_DEFAULT_OD,
            source: "default",
        });
        expect(resolveSunnyOd(chart, { rate: 1, odOverride: 6.5 })).toEqual({
            od: 6.5,
            source: "custom",
        });

        const defaultReport = calculateSunnyDifficulty(chart, {
            rate: 1,
            format: "sm",
        });
        expect(
            defaultReport.warnings?.some((w) => w.includes("OD 8")),
        ).toBe(true);
        // A harder OD (smaller hit window) never lowers the rating
        const easyOd = calculateSunnyDifficulty(chart, {
            rate: 1,
            odOverride: 2,
        });
        const hardOd = calculateSunnyDifficulty(chart, {
            rate: 1,
            odOverride: 10,
        });
        expect(hardOd.rating).toBeGreaterThanOrEqual(easyOd.rating);
    });

    it("rates charts with empty columns and stacked notes with warnings", () => {
        const raw: RawNote[] = [];
        for (let i = 0; i < 200; i++) raw.push([i % 3, i * 100, -1]);
        raw.push([0, 0, -1]); // stacked on the first note
        const report = calculateSunnyDifficulty(toChart(4, 8, raw), {
            rate: 1,
        });
        expect(report.unsupported).toBeUndefined();
        expect(report.rating).toBeGreaterThan(0);
        expect(report.warnings?.some((w) => w.includes("K4"))).toBe(true);
        expect(report.warnings?.some((w) => w.includes("stacked"))).toBe(true);
    });

    it("builds a full report (curve, components, hardest sections)", () => {
        const [k, od, raw] = lnMix();
        const report = calculateSunnyDifficulty(toChart(k, od, raw), {
            rate: 1,
        });
        expect(report.strainCurve.length).toBeGreaterThan(0);
        expect(report.strainCurve.length).toBeLessThanOrEqual(240);
        expect(report.breakdown.map((b) => b.label)).toEqual([
            "Jack",
            "Cross-column",
            "Pressing",
            "Release",
            "Unevenness",
        ]);
        expect(report.hardestSections.length).toBeGreaterThan(0);
        expect(report.hardestSections[0].noteIds.length).toBeGreaterThan(0);
    });

    it("rates a 20k-note chart in reasonable time", () => {
        const r = new Lcg(99);
        const raw: RawNote[] = [];
        const free = new Array<number>(7).fill(0);
        let t = 0;
        while (raw.length < 20000) {
            t += 40 + (r.next() % 4) * 20;
            const lane = r.next() % 7;
            if (t < free[lane]) continue;
            if (r.next() % 4 === 0) {
                const end = t + 200 + (r.next() % 6) * 100;
                raw.push([lane, t, end]);
                free[lane] = end + 30;
            } else {
                raw.push([lane, t, -1]);
                free[lane] = t + 1;
            }
        }
        const started = performance.now();
        const report = calculateSunnyDifficulty(toChart(7, 8, raw), {
            rate: 1,
        });
        const elapsed = performance.now() - started;
        expect(report.rating).toBeGreaterThan(0);
        expect(elapsed).toBeLessThan(5000);
    });

    it("is listed by the plugin and shows unsupported keymodes as a notice", async () => {
        const raw: RawNote[] = Array.from({ length: 60 }, (_, i) => [
            i % 12,
            i * 120,
            -1,
        ]);
        const res = await runBuiltinPlugin(
            difficultyCalculatorPlugin,
            {
                chart: toChart(12, 8, raw),
                selectedIds: [],
                currentTime: 0,
                snapDivisor: 4,
                maxTime: 10000,
                playbackRate: 1,
            },
            { ruleset: "sunny", showRateTable: true },
        );
        expect(res.type).toBe("analysis");
        if (res.type !== "analysis") return;
        expect(res.blocks[0].type).toBe("notice");
        expect(res.summary).toContain("not supported");
    });
});
