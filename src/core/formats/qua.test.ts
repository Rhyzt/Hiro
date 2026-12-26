import { describe, expect, it } from "vitest";
import { buildSvTrack, svDeltaPos } from "../svEdit";
import { parseOsu, writeOsu } from "./osu";
import {
    parseQua,
    parseQuaWithReport,
    writeQua,
    peekQuaAudioFile,
} from "./qua";

const SAMPLE_QUA = `AudioFile: audio.mp3
SongPreviewTime: 45200
BackgroundFile: 'bg: cover.jpg'
Mode: Keys4
Title: 'Re:Start'
Artist: Hiro Artist
Source: Rhythm Game
Tags: 'stream, jumpstream'
Creator: Mapper
DifficultyName: Insane
BPMDoesNotAffectScrollVelocity: true
InitialScrollVelocity: 1
CustomAudioSamples:
- Path: piano_c4.wav
- Path: snare.ogg
TimingPoints:
- StartTime: 1000
  Bpm: 120
- StartTime: 3000
  Bpm: 240
SliderVelocities:
- StartTime: 4000
  Multiplier: 1.5
HitObjects:
- StartTime: 1000
  Lane: 1
  HitSound: Clap
  KeySounds:
  - Sample: 1
    Volume: 85
- StartTime: 1500
  Lane: 4
  EndTime: 2500
  KeySounds: []
- StartTime: 2000
  Lane: 2
  Type: Mine
  KeySounds: []
`;

describe("Quaver (.qua) parser & writer", () => {
    it("preserves negative and 0x SVs including BPMDoesNotAffectScrollVelocity", () => {
        const negQua = `AudioFile: song.ogg
Mode: Keys4
Title: Negative SV
Artist: Test
Creator: Mapper
DifficultyName: 4K SV
BPMDoesNotAffectScrollVelocity: true
InitialScrollVelocity: -1
TimingPoints:
- StartTime: 0
  Bpm: 120
- StartTime: 2000
  Bpm: 240
SliderVelocities:
- StartTime: 1000
  Multiplier: 0
- StartTime: 2000
  Multiplier: -1.5
HitObjects:
- StartTime: 1000
  Lane: 1
- StartTime: 3000
  Lane: 2
`;
        const chart = parseQua(negQua);
        const track = buildSvTrack(chart.timingPoints, chart.svPoints, 3500);
        const speeds = track.segments.map(
            (s) => Math.round(s.speed * 100) / 100,
        );
        expect(speeds).toEqual([-1, 0, -1.5]);
    });

    it("peeks AudioFile and shifts timing points, SVs, and notes by offsetMs", () => {
        expect(peekQuaAudioFile(SAMPLE_QUA)).toBe("audio.mp3");

        const shifted = parseQua(SAMPLE_QUA, { offsetMs: -40 });
        expect(shifted.timingPoints.map((tp) => tp.time)).toEqual([960, 2960]);
        expect(shifted.svPoints.map((sv) => sv.time)).toEqual([2960, 3960]);
        expect(shifted.notes[0].time).toBe(960);
        expect(shifted.notes[1]).toMatchObject({
            type: "ln",
            time: 1460,
            release: 2460,
        });
    });

    it("parses metadata, 1-based lanes, LNs, keysounds, mines, and BPM-independent SVs", () => {
        const { chart, skippedMines } = parseQuaWithReport(SAMPLE_QUA);

        expect(skippedMines).toBe(0);
        expect(chart.keyCount).toBe(4);
        expect(chart.audioFile).toBe("audio.mp3");
        expect(chart.backgroundFile).toBe("bg: cover.jpg");
        expect(chart.metadata).toEqual({
            title: "Re:Start",
            artist: "Hiro Artist",
            mapper: "Mapper",
            diffName: "Insane",
            source: "Rhythm Game",
            tags: ["stream", "jumpstream"],
        });

        expect(chart.notes).toEqual([
            {
                id: 1,
                type: "rice",
                lane: 0,
                time: 1000,
                hitSound: 8,
                sound: "0:0:0:85:piano_c4.wav",
            },
            {
                id: 2,
                type: "ln",
                lane: 3,
                time: 1500,
                release: 2500,
            },
            {
                id: 3,
                type: "mine",
                lane: 1,
                time: 2000,
            },
        ]);

        // Because BPMDoesNotAffectScrollVelocity is true:
        // 1000ms (120 BPM) -> 1.0x, 3000ms (240 BPM) -> compensated 1.0x, 4000ms -> 1.5x
        const track = buildSvTrack(chart.timingPoints, chart.svPoints, 4500);
        const speeds = track.segments.map(
            (s) => Math.round(s.speed * 100) / 100,
        );
        expect(speeds).toEqual([1, 1, 1.5]);
    });

    it("round-trips a chart through writeQua and parseQua", () => {
        const original = parseQua(SAMPLE_QUA);
        const exported = writeQua(original);
        const reparsed = parseQua(exported);

        expect(reparsed.keyCount).toBe(original.keyCount);
        expect(reparsed.metadata.title).toBe(original.metadata.title);
        expect(reparsed.timingPoints).toEqual(original.timingPoints);
        expect(reparsed.notes.map((n) => [n.type, n.lane, n.time])).toEqual(
            original.notes.map((n) => [n.type, n.lane, n.time]),
        );
    });

    it("quotes the names YAML would read as something else", () => {
        const base = parseQua(SAMPLE_QUA);
        const lineFor = (title: string) => {
            const text = writeQua({
                ...base,
                metadata: { ...base.metadata, title },
            });
            expect(parseQua(text).metadata.title).toBe(title);
            return text.split("\n").find((l) => l.startsWith("Title:"));
        };
        for (const title of ["-", "- Foo", "- ", "null", "Null", "NULL"]) {
            const clean = title.trim() === title ? title : title.trim();
            expect(lineFor(clean)).toBe(`Title: '${clean}'`);
        }
        // The rest is written as before
        for (const title of ["-Foo", "Foo - Bar", "nullify", "true", "123"]) {
            expect(lineFor(title)).toBe(`Title: ${title}`);
        }
    });

    it("keeps unknown top-level fields, editor layers and hidden timing lines", () => {
        const richQua = `AudioFile: audio.mp3
BackgroundFile: bg.jpg
BannerFile: banner.png
MapId: 12345
MapSetId: 678
Mode: Keys4
Title: Rich
Artist: Test
Source: ''
Tags: ''
Creator: Mapper
DifficultyName: Hard
Description: |
  First line

  Third line # not a comment
Genre: Electronic
LegacyLNRendering: false
BPMDoesNotAffectScrollVelocity: false
InitialScrollVelocity: 1
EditorLayers:
- Name: Jacks
  Hidden: false
  ColorRgb: 255,0,0
Bookmarks:
- StartTime: 1500
  Note: drop
TimingPoints:
- StartTime: 1000
  Bpm: 120
- StartTime: 2000
  Bpm: 120
  Hidden: true
SliderVelocities: []
HitObjects:
- StartTime: 1000
  Lane: 1
  EditorLayer: 1
  KeySounds: []
- StartTime: 1500
  Lane: 2
  KeySounds: []
`;
        const parsed = parseQua(richQua);
        expect(parsed.notes[0].quaEditorLayer).toBe(1);
        expect(parsed.notes[1].quaEditorLayer).toBeUndefined();
        expect(parsed.timingPoints[1].hidden).toBe(true);
        expect(parsed.timingPoints[0].hidden).toBeUndefined();

        const written = writeQua(parsed);
        for (const block of [
            "BannerFile: banner.png",
            "MapId: 12345",
            "MapSetId: 678",
            "Description: |\n  First line\n\n  Third line # not a comment",
            "Genre: Electronic",
            "LegacyLNRendering: false",
            "EditorLayers:\n- Name: Jacks\n  Hidden: false\n  ColorRgb: 255,0,0",
            "Bookmarks:\n- StartTime: 1500\n  Note: drop",
        ]) {
            expect(written).toContain(block);
        }
        // Written once, not duplicated by a second save
        expect(writeQua(parseQua(written))).toBe(written);

        const reparsed = parseQua(written);
        expect(reparsed.notes[0].quaEditorLayer).toBe(1);
        expect(reparsed.timingPoints[1].hidden).toBe(true);
        expect(reparsed.metadata.title).toBe("Rich");
    });

    it("keeps BPMDoesNotAffectScrollVelocity and its SVs through a save", () => {
        const original = parseQua(SAMPLE_QUA);
        const written = writeQua(original);
        expect(written).toContain("BPMDoesNotAffectScrollVelocity: true");
        // The 240 BPM compensation is not written as an SV: only the 1.5x remains
        expect(written).toContain(
            "SliderVelocities:\n- StartTime: 4000\n  Multiplier: 1.5\nHitObjects:",
        );

        const reparsed = parseQua(written);
        const speeds = (c: typeof original) =>
            buildSvTrack(c.timingPoints, c.svPoints, 4500).segments.map(
                (s) => [s.startTime, Math.round(s.speed * 1e6) / 1e6],
            );
        expect(speeds(reparsed)).toEqual(speeds(original));
    });

    it("round-trips negative, 0x and non-1 initial BPM-independent SVs", () => {
        const negQua = `AudioFile: song.ogg
Mode: Keys4
Title: Negative SV
Artist: Test
Creator: Mapper
DifficultyName: 4K SV
BPMDoesNotAffectScrollVelocity: true
InitialScrollVelocity: -1
TimingPoints:
- StartTime: 0
  Bpm: 120
- StartTime: 2000
  Bpm: 240
SliderVelocities:
- StartTime: 1000
  Multiplier: 0
- StartTime: 2000
  Multiplier: -1.5
HitObjects:
- StartTime: 1000
  Lane: 1
- StartTime: 3000
  Lane: 2
`;
        const original = parseQua(negQua);
        const reparsed = parseQua(writeQua(original));
        const speeds = (c: typeof original) =>
            buildSvTrack(c.timingPoints, c.svPoints, 3500).segments.map(
                (s) => Math.round(s.speed * 100) / 100,
            );
        expect(speeds(reparsed)).toEqual([-1, 0, -1.5]);
        expect(speeds(reparsed)).toEqual(speeds(original));
    });

    it("treats omitted Multiplier as 0x and preserves sub-millisecond SV pairs through .osu round-trip", () => {
        const subMsQua = `AudioFile: song.ogg
Mode: Keys4
Title: SubMs Freeze
Artist: Test
Creator: Mapper
DifficultyName: 4K SV
BPMDoesNotAffectScrollVelocity: true
InitialScrollVelocity: 1
TimingPoints:
- StartTime: 0
  Bpm: 120
SliderVelocities:
- StartTime: 1000.25
- StartTime: 1500.1
  Multiplier: 5000
- StartTime: 1500.2
  Multiplier: -5000
- StartTime: 1500.3
  Multiplier: 1
HitObjects:
- StartTime: 1000
  Lane: 1
- StartTime: 2000
  Lane: 2
`;
        const parsed = parseQua(subMsQua);
        expect(parsed.svPoints.map((s) => [s.time, s.multiplier])).toEqual([
            [1000.25, 0],
            [1500.1, 5000],
            [1500.2, -5000],
            [1500.3, 1],
        ]);

        const roundTripped = parseOsu(writeOsu(parsed));
        expect(roundTripped.svPoints.map((s) => s.time)).toEqual([
            1000.25, 1500.1, 1500.2, 1500.3,
        ]);
        expect(roundTripped.svPoints[0].multiplier).toBe(0);

        const track = buildSvTrack(
            roundTripped.timingPoints,
            roundTripped.svPoints,
            2500,
        );
        // Frozen from 1000.25..1500.1, equal opposite 0.1ms teleports cancel, 1x from 1500.3..2000
        expect(svDeltaPos(track, 1000.25, 1500.1)).toBeCloseTo(0, 5);
        expect(svDeltaPos(track, 1500.1, 1500.3)).toBeCloseTo(0, 3);
        expect(svDeltaPos(track, 1500.3, 2000)).toBeCloseTo(499.7, 3);
    });
});
