import { describe, expect, it } from "vitest";
import type { Chart } from "../../model";
import { groupByTime } from "../helpers";
import type { PluginWaveformData } from "../types";
import { generateLazyPattern, parseChordPattern } from "./lazyMapper";

function makeChart(overrides?: Partial<Chart>): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "Lazy Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: "4K",
            source: "",
            tags: [],
        },
        audioFile: "audio.mp3",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: [],
        ...overrides,
    };
}

// 4000 ms waveform (bucketMs = 10):
// 0..1999 ms = pure bass (low), 2000..3999 ms = pure treble (high).
function makeSplitSpectrumWaveform(
    silentWindow?: [number, number],
): PluginWaveformData {
    const count = 400;
    const peaks = new Uint8Array(count).fill(210);
    const rms = new Uint8Array(count).fill(180);
    const low = new Uint8Array(count);
    const mid = new Uint8Array(count);
    const high = new Uint8Array(count);

    for (let i = 0; i < count; i++) {
        const ms = i * 10;
        if (silentWindow && ms >= silentWindow[0] && ms <= silentWindow[1]) {
            peaks[i] = 0;
            rms[i] = 0;
            continue;
        }
        if (i < 200) low[i] = 230;
        else high[i] = 230;
    }

    return {
        durationMs: 4000,
        bucketMs: 10,
        audioOffsetMs: 0,
        peaks,
        rms,
        low,
        mid,
        high,
    };
}

describe("Waveform Lazymapper plugin", () => {
    it("parses custom chord sequences and clamps digits to keyCount", () => {
        expect(parseChordPattern("4332", 4)).toEqual([4, 3, 3, 2]);
        expect(parseChordPattern("5-0-3 2", 4)).toEqual([4, 0, 3, 2]);
    });

    it("steers bass toward left lanes and treble toward right lanes", () => {
        const chart = makeChart();
        const wf = makeSplitSpectrumWaveform();

        const res = generateLazyPattern(chart, {
            mode: "generate-cursor",
            durationBeats: 8, // 0..4000 ms @ 120 BPM
            snapDivisor: 2,
            replaceExisting: true,
            keepChordSizes: true,
            style: "stream",
            customPattern: "1111",
            waveformFollow: 100,
            invertDirection: false,
            silenceThreshold: 0,
            maxConsecutiveJacks: 1,
            randomness: 0,
            seed: 42,
            selectedIds: [],
            currentTime: 0,
            waveform: wf,
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        const firstHalf = res.chart.notes.filter((n) => n.time < 1900);
        const secondHalf = res.chart.notes.filter((n) => n.time > 2100);
        const avgLeft =
            firstHalf.reduce((s, n) => s + n.lane, 0) / firstHalf.length;
        const avgRight =
            secondHalf.reduce((s, n) => s + n.lane, 0) / secondHalf.length;

        expect(avgLeft).toBeLessThan(1.1);
        expect(avgRight).toBeGreaterThan(1.9);

        // Inverted mode flips bass -> right and treble -> left
        const inv = generateLazyPattern(chart, {
            mode: "generate-cursor",
            durationBeats: 8,
            snapDivisor: 2,
            replaceExisting: true,
            keepChordSizes: true,
            style: "stream",
            customPattern: "1111",
            waveformFollow: 100,
            invertDirection: true,
            silenceThreshold: 0,
            maxConsecutiveJacks: 1,
            randomness: 0,
            seed: 42,
            selectedIds: [],
            currentTime: 0,
            waveform: wf,
        });

        expect("error" in inv).toBe(false);
        if ("error" in inv) return;

        const invFirst = inv.chart.notes.filter((n) => n.time < 1900);
        const invSecond = inv.chart.notes.filter((n) => n.time > 2100);
        const invAvgFirst =
            invFirst.reduce((s, n) => s + n.lane, 0) / invFirst.length;
        const invAvgSecond =
            invSecond.reduce((s, n) => s + n.lane, 0) / invSecond.length;

        expect(invAvgFirst).toBeGreaterThan(invAvgSecond + 1);
    });

    it("builds standard VSRG jumpstream (2121) and chordjack (4332) structures cleanly", () => {
        const chart = makeChart();
        const wf = makeSplitSpectrumWaveform();

        const js = generateLazyPattern(chart, {
            mode: "generate-cursor",
            durationBeats: 4, // 17 ticks at 1/4 snap
            snapDivisor: 4,
            replaceExisting: true,
            keepChordSizes: true,
            style: "js-2121",
            customPattern: "2121",
            waveformFollow: 70,
            invertDirection: false,
            silenceThreshold: 0,
            maxConsecutiveJacks: 1,
            randomness: 30,
            seed: 123,
            selectedIds: [],
            currentTime: 0,
            waveform: wf,
        });

        expect("error" in js).toBe(false);
        if ("error" in js) return;

        const jsGroups = groupByTime(js.chart.notes, 2);
        expect(jsGroups.slice(0, 8).map((g) => g.notes.length)).toEqual([
            2, 1, 2, 1, 2, 1, 2, 1,
        ]);

        // Zero consecutive jacks when maxConsecutiveJacks = 1 on 4K jumpstream (2+1 <= 4)
        for (let i = 1; i < jsGroups.length; i++) {
            const prevLanes = new Set(jsGroups[i - 1].notes.map((n) => n.lane));
            for (const n of jsGroups[i].notes) {
                expect(prevLanes.has(n.lane)).toBe(false);
            }
        }

        const cj = generateLazyPattern(chart, {
            mode: "generate-cursor",
            durationBeats: 2,
            snapDivisor: 4,
            replaceExisting: true,
            keepChordSizes: true,
            style: "cj-4332",
            customPattern: "4332",
            waveformFollow: 50,
            invertDirection: false,
            silenceThreshold: 0,
            maxConsecutiveJacks: 2,
            randomness: 25,
            seed: 99,
            selectedIds: [],
            currentTime: 0,
            waveform: wf,
        });

        expect("error" in cj).toBe(false);
        if ("error" in cj) return;

        const cjGroups = groupByTime(cj.chart.notes, 2);
        expect(cjGroups.slice(0, 8).map((g) => g.notes.length)).toEqual([
            4, 3, 3, 2, 4, 3, 3, 2,
        ]);
    });

    it("skips silent ticks when silenceThreshold is active", () => {
        const chart = makeChart();
        const wf = makeSplitSpectrumWaveform([1000, 1990]);

        const res = generateLazyPattern(chart, {
            mode: "generate-cursor",
            durationBeats: 6, // 0..3000 ms
            snapDivisor: 2,
            replaceExisting: true,
            keepChordSizes: true,
            style: "stream",
            customPattern: "1111",
            waveformFollow: 80,
            invertDirection: false,
            silenceThreshold: 15,
            maxConsecutiveJacks: 1,
            randomness: 10,
            seed: 7,
            selectedIds: [],
            currentTime: 0,
            waveform: wf,
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        expect(res.skippedSilent).toBeGreaterThan(0);
        const insideSilence = res.chart.notes.filter(
            (n) => n.time >= 1050 && n.time <= 1950,
        );
        expect(insideSilence).toHaveLength(0);
    });

    it("repatterns selected notes while preserving timestamps, LNs, and locked sections", () => {
        const chart = makeChart({
            sections: [
                {
                    id: "sec-1",
                    name: "Locked",
                    start: 0,
                    end: 400,
                    locked: true,
                    color: "#5a7bd8",
                },
            ],
            notes: [
                { id: 1, type: "rice", lane: 3, time: 200 }, // locked
                { id: 2, type: "ln", lane: 3, time: 500, release: 1200 },
                { id: 3, type: "rice", lane: 2, time: 750 },
                { id: 4, type: "rice", lane: 0, time: 2500 },
            ],
        });
        const wf = makeSplitSpectrumWaveform();

        const res = generateLazyPattern(chart, {
            mode: "repattern-selection",
            durationBeats: 8,
            snapDivisor: 4,
            replaceExisting: true,
            keepChordSizes: true,
            style: "js-2121",
            customPattern: "2121",
            waveformFollow: 100,
            invertDirection: false,
            silenceThreshold: 0,
            maxConsecutiveJacks: 1,
            randomness: 0,
            seed: 55,
            selectedIds: [1, 2, 3, 4],
            currentTime: 0,
            waveform: wf,
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        // Locked note 1 stays untouched on lane 3
        const locked = res.chart.notes.find((n) => n.id === 1);
        expect(locked?.lane).toBe(3);

        // LN 2 keeps its exact type and release, and note 3 at 750 ms cannot collide with LN 2's lane
        const ln = res.chart.notes.find((n) => n.id === 2);
        const midNote = res.chart.notes.find((n) => n.id === 3);
        const trebleNote = res.chart.notes.find((n) => n.id === 4);

        expect(ln?.type).toBe("ln");
        if (ln?.type === "ln") expect(ln.release).toBe(1200);
        expect(midNote?.time).toBe(750);
        expect(midNote?.lane).not.toBe(ln?.lane);
        // Treble note at 2500 ms moves to the rightmost lane
        expect(trebleNote?.lane).toBe(3);
    });

    it("enforces max anchor length at the chosen snap interval in streams", () => {
        const chart = makeChart();
        const wf = makeSplitSpectrumWaveform(); // 0..1999 ms is pure bass

        const res = generateLazyPattern(chart, {
            mode: "generate-cursor",
            durationBeats: 4, // 0..2000 ms (17 ticks at 1/4 snap = 125 ms)
            snapDivisor: 4,
            replaceExisting: true,
            keepChordSizes: true,
            style: "stream",
            customPattern: "1111",
            waveformFollow: 100,
            invertDirection: false,
            silenceThreshold: 0,
            maxConsecutiveJacks: 1,
            limitAnchors: true,
            anchorSnapDivisor: 2, // 1/2 = 250 ms at 120 BPM
            maxAnchorLength: 2,
            randomness: 0,
            seed: 42,
            selectedIds: [],
            currentTime: 0,
            waveform: wf,
        });

        expect("error" in res).toBe(false);
        if ("error" in res) return;

        const notes = res.chart.notes;
        expect(notes.length).toBeGreaterThanOrEqual(16);

        // No 1/4 minijacks
        for (let i = 1; i < notes.length; i++) {
            expect(notes[i].lane).not.toBe(notes[i - 1].lane);
        }

        // No column repeats more than 2 times in a row at 1/2 (250 ms) spacing
        const perLaneTimes: number[][] = [[], [], [], []];
        for (const n of notes) perLaneTimes[n.lane].push(n.time);

        for (const times of perLaneTimes) {
            let streak = 1;
            for (let i = 1; i < times.length; i++) {
                if (Math.abs(times[i] - times[i - 1] - 250) <= 5) {
                    streak++;
                } else {
                    streak = 1;
                }
                expect(streak).toBeLessThanOrEqual(2);
            }
        }
    });

    it("produces separated lane transitions in streams instead of monotonous adjacent stairs", () => {
        const chart = makeChart();
        const wf = makeSplitSpectrumWaveform();

        const runStream = (movementStyle: "mixed" | "wide") =>
            generateLazyPattern(chart, {
                mode: "generate-cursor",
                durationBeats: 8, // 33 ticks at 1/4 snap
                snapDivisor: 4,
                replaceExisting: true,
                keepChordSizes: true,
                style: "stream",
                customPattern: "1111",
                waveformFollow: 75,
                invertDirection: false,
                silenceThreshold: 0,
                maxConsecutiveJacks: 1,
                limitAnchors: true,
                anchorSnapDivisor: 2,
                maxAnchorLength: 3,
                movementStyle,
                randomness: 35,
                seed: 77,
                selectedIds: [],
                currentTime: 0,
                waveform: wf,
            });

        const mixed = runStream("mixed");
        const wide = runStream("wide");
        expect("error" in mixed).toBe(false);
        expect("error" in wide).toBe(false);
        if ("error" in mixed || "error" in wide) return;

        const countSeparated = (notes: readonly { lane: number }[]) => {
            let sep = 0;
            for (let i = 1; i < notes.length; i++) {
                expect(notes[i].lane).not.toBe(notes[i - 1].lane);
                if (Math.abs(notes[i].lane - notes[i - 1].lane) >= 2) sep++;
            }
            return sep;
        };

        const mixedSep = countSeparated(mixed.chart.notes);
        const wideSep = countSeparated(wide.chart.notes);

        // Mixed mode should include plenty of non-adjacent skips, and wide even more
        expect(mixedSep).toBeGreaterThanOrEqual(8);
        expect(wideSep).toBeGreaterThan(mixedSep);
    });
});
