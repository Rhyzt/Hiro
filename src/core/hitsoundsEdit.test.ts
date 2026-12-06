import { describe, expect, it } from "vitest";
import {
    clearNotesHitsound,
    EFFECT_KIAI,
    formatHitSample,
    HITSOUND_CLAP,
    HITSOUND_FINISH,
    HITSOUND_WHISTLE,
    isKiaiEffect,
    mergeLineSound,
    summarizeNotesHitsound,
    updateNotesHitsound,
} from "./hitsounds";
import type { Chart } from "./model";

function makeChart(): Chart {
    return {
        keyCount: 4,
        audioFile: "audio.mp3",
        metadata: {
            title: "HS Test",
            artist: "Test",
            mapper: "Tester",
            diffName: "4K",
            source: "",
            tags: [],
        },
        difficulty: { hp: 8, od: 8 },
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes: [
            { id: 1, type: "rice", lane: 0, time: 1000 },
            {
                id: 2,
                type: "rice",
                lane: 1,
                time: 1500,
                hitSound: HITSOUND_CLAP,
            },
            { id: 3, type: "ln", lane: 2, time: 2000, release: 2500 },
        ],
    };
}

describe("hitsound editing helpers", () => {
    it("toggles additions, custom keysounds, and summarizes mixed selection", () => {
        const chart = makeChart();
        const ids = new Set([1, 2]);

        const before = summarizeNotesHitsound(chart.notes, ids);
        expect(before.count).toBe(2);
        expect(before.clap).toBe("mixed");
        expect(before.whistle).toBe("off");

        const updated = updateNotesHitsound(chart, ids, {
            whistle: true,
            finish: true,
            normalSet: 2,
            index: 3,
            volume: 75,
            filename: "piano_c4.wav",
        });

        expect(updated.notes[0].hitSound).toBe(
            HITSOUND_WHISTLE | HITSOUND_FINISH,
        );
        expect(updated.notes[1].hitSound).toBe(
            HITSOUND_CLAP | HITSOUND_WHISTLE | HITSOUND_FINISH,
        );
        expect(updated.notes[0].sound).toBe("2:0:3:75:piano_c4.wav");

        const after = summarizeNotesHitsound(updated.notes, ids);
        expect(after.whistle).toBe("on");
        expect(after.finish).toBe("on");
        expect(after.clap).toBe("mixed");
        expect(after.normalSet).toBe(2);
        expect(after.filename).toBe("piano_c4.wav");

        const cleared = clearNotesHitsound(updated, ids);
        expect(cleared.notes[0].hitSound).toBeUndefined();
        expect(cleared.notes[0].sound).toBeUndefined();
        expect(cleared.notes[1].hitSound).toBeUndefined();
    });

    it("respects locked sections when editing hitsounds", () => {
        const chart = makeChart();
        const sections = [
            {
                id: "s1",
                name: "Locked",
                start: 900,
                end: 1200,
                color: "#ff0000",
                locked: true,
            },
        ];

        const updated = updateNotesHitsound(
            chart,
            new Set([1, 3]),
            { clap: true },
            sections,
        );
        expect(updated.notes[0].hitSound).toBeUndefined();
        expect(updated.notes[2].hitSound).toBe(HITSOUND_CLAP);
    });

    it("formats empty hitSamples to empty string and preserves extra LineSound effect bits", () => {
        expect(
            formatHitSample({
                normalSet: 0,
                additionSet: 0,
                index: 0,
                volume: 0,
                filename: "",
            }),
        ).toBe("");

        const withBarlineOmit = {
            sampleSet: 1,
            sampleIndex: 0,
            volume: 100,
            effects: 8,
        };
        const kiaiOn = mergeLineSound(withBarlineOmit, {
            sampleSet: 3,
            sampleIndex: 2,
            volume: 80,
            kiai: true,
        });
        expect(kiaiOn).toEqual({
            sampleSet: 3,
            sampleIndex: 2,
            volume: 80,
            effects: 8 | EFFECT_KIAI,
        });
        expect(isKiaiEffect(kiaiOn.effects)).toBe(true);

        const kiaiOff = mergeLineSound(kiaiOn, { kiai: false });
        expect(kiaiOff.effects).toBe(8);
        expect(isKiaiEffect(kiaiOff.effects)).toBe(false);
    });
});
