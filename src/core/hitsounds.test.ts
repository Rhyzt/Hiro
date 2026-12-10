import { describe, expect, it } from "vitest";
import {
    activeLineSoundAt,
    chordClickGain,
    chordSampleGain,
    collapseChordSamples,
    collectChartSampleKeys,
    EQUAL_CHORD_GAIN,
    equalChordGain,
    fallbackClickGain,
    isRepeatedLiveChordHit,
    LIVE_CHORD_WINDOW_S,
    parseHitSample,
    resolveNoteHitsound,
} from "./hitsounds";
import type { Chart, Note } from "./model";
import { CHORD_TOLERANCE_MS, noteChordsInWindow } from "./schedule";

function makeChart(notes: Note[]): Chart {
    return {
        keyCount: 4,
        metadata: {
            title: "HS Test",
            artist: "Hiro",
            mapper: "Tester",
            diffName: "4K",
            source: "",
            tags: [],
        },
        original: {
            format: "osu",
            sections: {
                General: ["AudioFilename: audio.mp3", "SampleSet: Soft"],
            },
        },
        audioFile: "audio.mp3",
        timingPoints: [
            {
                time: 0,
                bpm: 120,
                meter: 4,
                sound: { sampleSet: 1, sampleIndex: 1, volume: 80, effects: 0 },
            },
            {
                time: 2000,
                bpm: 120,
                meter: 4,
                sound: { sampleSet: 2, sampleIndex: 2, volume: 60, effects: 0 },
            },
        ],
        svPoints: [
            {
                time: 1000,
                multiplier: 1,
                sound: { sampleSet: 3, sampleIndex: 0, volume: 50, effects: 0 },
            },
            // Ties with red line at 2000 -> green wins
            {
                time: 2000,
                multiplier: 1,
                sound: { sampleSet: 2, sampleIndex: 3, volume: 90, effects: 0 },
            },
        ],
        breaks: [],
        notes,
    };
}

describe("hitsounds core", () => {
    it("scales default click gain clearly from single notes up to quads and 5K+ chords", () => {
        expect(chordClickGain(0)).toBe(0);
        expect(chordClickGain(1)).toBe(0.2);
        expect(chordClickGain(2)).toBeGreaterThan(chordClickGain(1));
        expect(chordClickGain(3)).toBeGreaterThan(chordClickGain(2));
        expect(chordClickGain(4)).toBe(1.0);
        expect(chordClickGain(7)).toBeGreaterThan(1.0);
        expect(chordClickGain(18)).toBeLessThanOrEqual(1.3);
    });

    it("scales the custom default hitsound by chord size with a softer curve", () => {
        expect(chordSampleGain(1)).toBe(0.35);
        expect(chordSampleGain(2)).toBe(0.55);
        expect(chordSampleGain(3)).toBe(0.8);
        expect(chordSampleGain(4)).toBe(1.0);
        expect(chordSampleGain(5)).toBe(1.08);
        expect(chordSampleGain(18)).toBe(1.3);

        // Monotonic, and single notes louder than the synthesized click
        for (let n = 1; n <= 18; n++) {
            expect(chordSampleGain(n + 1)).toBeGreaterThanOrEqual(
                chordSampleGain(n),
            );
        }
        expect(chordSampleGain(1)).toBeGreaterThan(chordClickGain(1));

        for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(chordSampleGain(bad)).toBe(0);
        }
    });

    it("gives every chord size the same gain with Same volume for chords", () => {
        expect(EQUAL_CHORD_GAIN).toBe(1.0);
        // The level of a 4-note chord in both regular curves
        expect(EQUAL_CHORD_GAIN).toBe(chordClickGain(4));
        expect(EQUAL_CHORD_GAIN).toBe(chordSampleGain(4));
        for (let n = 1; n <= 18; n++) {
            expect(equalChordGain(n)).toBe(EQUAL_CHORD_GAIN);
        }
        for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(equalChordGain(bad)).toBe(0);
        }
    });

    it("plays a sample repeated inside a chord once, at its loudest volume", () => {
        const out = collapseChordSamples([
            { key: "soft-hitnormal", volume: 0.5, id: 1 },
            { key: "keysound-a.wav", volume: 0.8, id: 2 },
            { key: "soft-hitnormal", volume: 0.9, id: 3 },
            { key: "soft-hitnormal", volume: 0.7, id: 4 },
            { key: "keysound-b.wav", volume: 0.8, id: 5 },
        ]);
        // Distinct samples stay, in first-seen order
        expect(out.map((s) => s.key)).toEqual([
            "soft-hitnormal",
            "keysound-a.wav",
            "keysound-b.wav",
        ]);
        expect(out[0]).toEqual({ key: "soft-hitnormal", volume: 0.9, id: 3 });
        expect(collapseChordSamples([])).toEqual([]);
    });

    it("silences later live hits of the chord that already sounded", () => {
        const last = { noteTime: 1000, at: 5 };
        // Same chord, right after the first key
        expect(
            isRepeatedLiveChordHit(last, 1000, 5.02, CHORD_TOLERANCE_MS),
        ).toBe(true);
        expect(
            isRepeatedLiveChordHit(last, 1000.4, 5.02, CHORD_TOLERANCE_MS),
        ).toBe(true);
        // A different chord (fast streams) still sounds
        expect(
            isRepeatedLiveChordHit(last, 1050, 5.02, CHORD_TOLERANCE_MS),
        ).toBe(false);
        // Too late to be the same press
        expect(
            isRepeatedLiveChordHit(
                last,
                1000,
                5 + LIVE_CHORD_WINDOW_S,
                CHORD_TOLERANCE_MS,
            ),
        ).toBe(false);
        // Nothing sounded yet, or the clock went back (restart)
        expect(isRepeatedLiveChordHit(null, 1000, 5, CHORD_TOLERANCE_MS)).toBe(
            false,
        );
        expect(
            isRepeatedLiveChordHit(last, 1000, 4.9, CHORD_TOLERANCE_MS),
        ).toBe(false);
    });

    it("keeps the map-hitsounds fallback click as loud as the plain click", () => {
        // A 50% timing line must not halve the default click
        expect(fallbackClickGain(1, 0.5)).toBe(chordClickGain(1));
        expect(fallbackClickGain(3, 0.3)).toBe(chordClickGain(3));
        expect(fallbackClickGain(2, 1)).toBe(chordClickGain(2));
        // Muted lines stay silent
        expect(fallbackClickGain(1, 0)).toBe(0);
    });

    it("parses .osu hitSample fields including custom filenames", () => {
        expect(parseHitSample("2:3:4:75:hs\\piano_c4.wav")).toEqual({
            normalSet: 2,
            additionSet: 3,
            index: 4,
            volume: 75,
            filename: "hs\\piano_c4.wav",
        });
        expect(parseHitSample("")).toEqual({
            normalSet: 0,
            additionSet: 0,
            index: 0,
            volume: 0,
            filename: "",
        });
    });

    it("inherits timing/SV line sound with green-line tie priority", () => {
        const chart = makeChart([]);
        expect(
            activeLineSoundAt(chart.timingPoints, chart.svPoints, 500),
        ).toEqual({
            sampleSet: 1,
            sampleIndex: 1,
            volume: 80,
            effects: 0,
        });
        expect(
            activeLineSoundAt(chart.timingPoints, chart.svPoints, 1200),
        ).toEqual({
            sampleSet: 3,
            sampleIndex: 0,
            volume: 50,
            effects: 0,
        });
        expect(
            activeLineSoundAt(chart.timingPoints, chart.svPoints, 2000),
        ).toEqual({
            sampleSet: 2,
            sampleIndex: 3,
            volume: 90,
            effects: 0,
        });
    });

    it("resolves custom filenames, sampleIndex >= 1 additions, and default fallback on index 0", () => {
        const notes: Note[] = [
            // At 500ms: normal set, index 1, vol 80, clap bit (8)
            {
                id: 1,
                type: "rice",
                lane: 0,
                time: 500,
                hitSound: 8,
                sound: "0:0:0:0:",
            },
            // At 1200ms: SV line has sampleIndex 0 -> no map base sample (default click)
            {
                id: 2,
                type: "rice",
                lane: 1,
                time: 1200,
                hitSound: 2,
                sound: "0:0:0:0:",
            },
            // At 1200ms with custom filename & explicit note volume 45%
            {
                id: 3,
                type: "ln",
                lane: 2,
                time: 1200,
                release: 1800,
                hitSound: 0,
                sound: "0:0:0:45:keys/synth_01.wav",
            },
            // At 2000ms: green line wins -> soft set, index 3, vol 90, whistle + finish (6)
            {
                id: 4,
                type: "rice",
                lane: 3,
                time: 2000,
                hitSound: 6,
                sound: "0:3:0:0:",
            },
        ];
        const chart = makeChart(notes);

        const r1 = resolveNoteHitsound(chart, notes[0]);
        expect(r1.baseSample).toEqual({ key: "normal-hitnormal", volume: 0.8 });
        expect(r1.additionSamples).toEqual([
            { key: "normal-hitclap", volume: 0.8 },
        ]);

        const r2 = resolveNoteHitsound(chart, notes[1]);
        expect(r2.baseSample).toBeNull();
        expect(r2.additionSamples).toEqual([]);

        const r3 = resolveNoteHitsound(chart, notes[2]);
        expect(r3.baseSample).toEqual({
            key: "keys/synth_01.wav",
            volume: 0.45,
        });

        const r4 = resolveNoteHitsound(chart, notes[3]);
        expect(r4.baseSample).toEqual({ key: "soft-hitnormal3", volume: 0.9 });
        expect(r4.additionSamples).toEqual([
            { key: "drum-hitwhistle3", volume: 0.9 },
            { key: "drum-hitfinish3", volume: 0.9 },
        ]);

        expect(collectChartSampleKeys(chart)).toEqual([
            "normal-hitnormal",
            "normal-hitclap",
            "keys/synth_01.wav",
            "soft-hitnormal3",
            "drum-hitwhistle3",
            "drum-hitfinish3",
        ]);
    });

    it("groups simultaneous notes into chords without splitting across lookahead boundary", () => {
        const notes: Note[] = [
            { id: 1, type: "rice", lane: 0, time: 100 },
            { id: 2, type: "rice", lane: 0, time: 200 },
            { id: 3, type: "rice", lane: 1, time: 200.8 },
            { id: 4, type: "rice", lane: 2, time: 201.0 },
            { id: 5, type: "rice", lane: 3, time: 300 },
        ];

        // Boundary at 200.5 slices right through the 3-note chord at ~200ms
        const first = noteChordsInWindow(notes, 0, 200.5);
        expect(first.chords).toHaveLength(2);
        expect(first.chords[0].notes).toHaveLength(1);
        expect(first.chords[1].notes).toHaveLength(3);
        expect(first.nextFrom).toBeGreaterThan(201.0);

        // Next tick starts from `first.nextFrom` and does not replay notes 3 or 4
        const second = noteChordsInWindow(notes, first.nextFrom, 400);
        expect(second.chords).toHaveLength(1);
        expect(second.chords[0].notes.map((n) => n.id)).toEqual([5]);
    });

    it("never moves nextFrom back when a window ends before the last one did", () => {
        const notes: Note[] = [
            { id: 1, type: "rice", lane: 0, time: 1000 },
            { id: 2, type: "rice", lane: 1, time: 1001 },
        ];

        // The chord is extended past the window end (1000.5 -> 1001.01)
        const first = noteChordsInWindow(notes, 0, 1000.5);
        expect(first.chords).toHaveLength(1);
        expect(first.nextFrom).toBeGreaterThan(1001);

        // A tick right after, with a window ending before nextFrom, keeps it
        const burst = noteChordsInWindow(notes, first.nextFrom, 1000.6);
        expect(burst.chords).toHaveLength(0);
        expect(burst.nextFrom).toBe(first.nextFrom);

        // So the following window does not play note 2 a second time
        const next = noteChordsInWindow(notes, burst.nextFrom, 1200);
        expect(next.chords).toHaveLength(0);
    });

    it("without notes returns `to`, or `from` if the window ends before it", () => {
        expect(noteChordsInWindow([], 10, 20).nextFrom).toBe(20);
        expect(noteChordsInWindow([], 30, 20).nextFrom).toBe(30);
    });
});
