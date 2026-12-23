import { describe, expect, it } from "vitest";
import { writeOsu } from "./osu";
import { parseQua, writeQua } from "./qua";

const QUA = `AudioFile: audio.mp3
BackgroundFile: ''
Mode: Keys4
Title: ''
Artist: Someone
Source: ''
Tags: ''
Creator: Mapper
DifficultyName: Hard
BPMDoesNotAffectScrollVelocity: false
InitialScrollVelocity: 1
CustomAudioSamples:
- Path: kick.wav
  UnaffectedByRate: true
- Path: snare.wav
- Path: unused.wav
  UnaffectedByRate: false
TimingPoints:
- StartTime: 19
  Bpm: 300
  Signature: Triple
- StartTime: 1000
  Bpm: 300
  Signature: 5
SliderVelocities: []
HitObjects:
- StartTime: 100
  Lane: 1
  KeySounds:
  - Sample: 1
    Volume: 80
  - Sample: 2
    Volume: 60
- StartTime: 200
  Lane: 2
  KeySounds:
  - Sample: 2
    Volume: 100
`;

describe(".qua round-trip fidelity", () => {
    it("reads and writes 3/4 as Quaver's 'Triple'", () => {
        const chart = parseQua(QUA);
        expect(chart.timingPoints.map((t) => t.meter)).toEqual([3, 5]);
        const out = writeQua(chart);
        expect(out).toContain("  Signature: Triple");
        expect(out).toContain("  Signature: 5");
    });

    it("keeps every KeySound, unused samples and their extra fields", () => {
        const out = writeQua(parseQua(QUA));
        expect(out).toContain(
            "CustomAudioSamples:\n- Path: kick.wav\n  UnaffectedByRate: true\n- Path: snare.wav\n- Path: unused.wav\n  UnaffectedByRate: false\n",
        );
        expect(out).toContain(
            "  KeySounds:\n  - Sample: 1\n    Volume: 80\n  - Sample: 2\n    Volume: 60",
        );
        // Reading it again gives the same notes and samples
        const again = parseQua(out);
        expect(again.notes.map((n) => n.quaKeySounds)).toEqual(
            parseQua(QUA).notes.map((n) => n.quaKeySounds),
        );
    });

    it("writes a single KeySound once the note's sample was edited", () => {
        const chart = parseQua(QUA);
        const edited = {
            ...chart,
            notes: chart.notes.map((n, i) =>
                i === 0 ? { ...n, sound: "0:0:0:50:snare.wav" } : n,
            ),
        };
        const out = writeQua(edited);
        expect(out).toContain(
            "- StartTime: 100\n  Lane: 1\n  KeySounds:\n  - Sample: 2\n    Volume: 50\n",
        );
    });

    it("truncates note times to whole ms like Quaver's editor", () => {
        const chart = parseQua(QUA);
        const [first, second] = chart.notes;
        const out = writeQua({
            ...chart,
            notes: [
                { ...first, time: 567.9 },
                { ...second, type: "ln", time: 600.7, release: 729.73 },
                // A tail never lands on its head
                { ...second, id: 90, type: "ln", time: 800.2, release: 800.9 },
            ],
        });
        expect(out).toContain("- StartTime: 567\n  Lane: 1\n");
        expect(out).toContain("- StartTime: 600\n  Lane: 2\n  EndTime: 729\n");
        expect(out).toContain("- StartTime: 800\n  Lane: 2\n  EndTime: 801\n");
    });

    it("keeps empty metadata empty instead of writing the placeholder", () => {
        const chart = parseQua(QUA);
        expect(chart.metadata.title).toBe("Untitled");
        expect(writeQua(chart)).toContain("Title: ''");
        const renamed = {
            ...chart,
            metadata: { ...chart.metadata, title: "Real Title" },
        };
        expect(writeQua(renamed)).toContain("Title: Real Title");
    });

    it("never lets a title with line breaks inject keys on export", () => {
        const evil = QUA.replace(
            "Title: ''",
            'Title: "Song\\n[Events]\\nVideo,0,\\"x.mp4\\""',
        );
        const chart = parseQua(evil);
        const osu = writeOsu(chart);
        const titleLines = osu.split("\r\n").filter((l) => l.startsWith("Title:"));
        expect(titleLines).toHaveLength(1);
        expect(osu.split("\r\n").filter((l) => l === "[Events]")).toHaveLength(1);
        expect(writeQua(chart).split("\n").filter((l) => l.startsWith("Title:"))).toHaveLength(1);
    });
});
