import { describe, expect, it } from "vitest";
import {
    convertSmChartToSsc,
    parseSmCharts,
    replaceSmExtensionWithSsc,
    writeSm,
    writeSsc,
} from "./formats/sm";
import { MemoryFs } from "./memoryFs";
import { addNote, copyNotes, pasteNotes, toggleFakeNotes } from "./edit";
import { addSection } from "./sections";
import { buildSmBeatClock } from "./smTiming";
import { openMap } from "./openMap";
import { ensureOriginal, saveMap } from "./saveMap";
import { parseChartText, serializeChartText } from "./formats/chartFormat";
import { createNewChart } from "./newChart";
import {
    advancePlaytest,
    createPlaytestState,
    pressPlaytestLane,
} from "./playtest";
import {
    addSmBeatValue,
    addSmCombo,
    addSmSpeed,
    addSmTimeSignature,
    cursorBeatForChart,
    cursorBeatForPause,
    removeSmBeatValue,
    setSmSplitTiming,
    updateSmBeatValue,
    updateSmOffset,
    addSmRangeFromSelection,
    addSmBpmAtTime,
    moveSmBpmToTime,
} from "./smTimingEdit";

const BASE_SSC = `#TITLE:Edit Test;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:10;
#WARPS:1.000=1.000;
#FAKES:3.000=1.000;
#NOTES:
1000
0100
0010
0001
,
1F00
0000
0000
0000
;
`;

describe("SM/SSC timing tags on save", () => {
    const precise = `#TITLE:Precise;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:-0.012345;
#BPMS:0.000=174.782609 , 32.000=87.391304;
#FREEZES:4.000=0.010417,8.000=0.020833;
#DELAYS:12.000=0.005208;
#NOTES:
     dance-single:
     :
     Hard:
     10:
     0,0,0,0,0:
1000
0100
0010
0001
;
`;

    it("keeps untouched timing tags byte for byte after a note edit", () => {
        const chart = parseSmCharts(precise)[0].chart;
        const edited = addNote(chart, 3, 0, 0);
        expect(edited.notes.length).toBe(chart.notes.length + 1);
        const saved = writeSm(edited, precise);
        expect(saved).toContain("#OFFSET:-0.012345;");
        expect(saved).toContain("#BPMS:0.000=174.782609 , 32.000=87.391304;");
        expect(saved).toContain("#FREEZES:4.000=0.010417,8.000=0.020833;");
        expect(saved).toContain("#DELAYS:12.000=0.005208;");
        expect(saved).not.toContain("#STOPS:");
    });

    it("writes edited timing with 6 decimals", () => {
        const chart = parseSmCharts(precise)[0].chart;
        const edited = updateSmBeatValue(chart, "stops", 0, { value: 0.5 });
        const saved = writeSm(edited, precise);
        expect(saved).toContain("#STOPS:4.000000=0.500000,8.000000=0.020833;");
        expect(saved).not.toContain("#FREEZES:");
        // Untouched neighbours still keep their text
        expect(saved).toContain("#DELAYS:12.000=0.005208;");
    });

    it("ignores an empty #OFFSET inside an .ssc chart", () => {
        const ssc = `#TITLE:Empty Offset;
#MUSIC:song.ogg;
#OFFSET:-0.250;
#BPMS:0.000=120.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:10;
#OFFSET:;
#NOTES:
1000
0000
0000
0000
;
`;
        const chart = parseSmCharts(ssc)[0].chart;
        expect(chart.smTiming?.offsetSec).toBe(-0.25);
        expect(chart.smTiming?.splitTiming ?? false).toBe(false);
    });
});

describe("SM/SSC timing editing & fake/warp playtest rules", () => {
    it("remaps note timestamps when adding/editing stops and offset while preserving beats", () => {
        const simple = `#TITLE:Stop Remap;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#NOTES:
     dance-single:
     :
     Hard:
     10:
     0,0,0,0,0:
1000
0100
0010
0001
;
`;
        let chart = parseSmCharts(simple)[0].chart;
        expect(chart.notes.map((n) => n.time)).toEqual([0, 500, 1000, 1500]);

        // Add a 0.5s stop at beat 1 -> beat 0 and beat 1 stay at 0/500ms; beats 2 and 3 shift +500ms
        chart = addSmBeatValue(chart, "stops", 1, 0.5);
        expect(chart.notes.map((n) => n.time)).toEqual([0, 500, 1500, 2000]);

        // Shift #OFFSET by -0.1s (+100ms in audio time)
        chart = updateSmOffset(chart, -0.1);
        expect(chart.notes.map((n) => n.time)).toEqual([100, 600, 1600, 2100]);

        // Non-clock gimmicks (scrolls, speeds, splitTiming, timeSignatures) keep note times intact
        const beforeTimes = chart.notes.map((n) => n.time);
        chart = addSmBeatValue(chart, "scrolls", 2, -1);
        chart = addSmSpeed(chart, 2, 2, 1, "beats");
        chart = addSmTimeSignature(chart, 0, 3, 4);
        chart = setSmSplitTiming(chart, true);
        expect(chart.notes.map((n) => n.time)).toEqual(beforeTimes);
        expect(chart.smTiming?.splitTiming).toBe(true);
        expect(chart.timingPoints[0].meter).toBe(3);

        // Removing the stop returns beats 2 and 3 to 1100 and 1600ms
        chart = removeSmBeatValue(chart, "stops", 0);
        expect(chart.notes.map((n) => n.time)).toEqual([100, 600, 1100, 1600]);

        // Updating BPM scales downstream note times
        chart = updateSmBeatValue(chart, "bpms", 0, { value: 240 });
        expect(chart.notes.map((n) => n.time)).toEqual([100, 350, 600, 850]);
    });

    it("starts scrolls, speeds and combos at 1x before their first entry", () => {
        const chart = parseSmCharts(BASE_SSC)[0].chart;
        const speeds = addSmSpeed(chart, 6, 2, 0, "beats").smTiming!.speeds;
        expect(speeds.map((s) => [s.beat, s.ratio])).toEqual([
            [0, 1],
            [6, 2],
        ]);
        expect(addSmBeatValue(chart, "scrolls", 6, 2).smTiming!.scrolls).toEqual(
            [
                { beat: 0, value: 1 },
                { beat: 6, value: 2 },
            ],
        );
        expect(addSmCombo(chart, 6, 4, 1).smTiming!.combos).toEqual([
            { beat: 0, hit: 1, miss: 1 },
            { beat: 6, hit: 4, miss: 1 },
        ]);

        // Only for the first one, and not when it is the one on beat 0
        const more = addSmSpeed(addSmSpeed(chart, 6, 2), 8, 1);
        expect(more.smTiming!.speeds.map((s) => s.beat)).toEqual([0, 6, 8]);
        expect(addSmSpeed(chart, 0, 2).smTiming!.speeds).toHaveLength(1);
        // Stops, warps and fakes have no value before them
        expect(addSmBeatValue(chart, "stops", 6, 1).smTiming!.stops).toHaveLength(
            1,
        );
    });

    it("marks warped, #FAKES, and explicit F notes as unjudgeable fake decoys in Playtest", () => {
        const chart = parseSmCharts(BASE_SSC)[0].chart;
        const ps = createPlaytestState(chart, 0);

        // beat 0 (0ms): real
        // beat 1 (500ms): inside #WARPS 1..2 -> fake
        // beat 2 (500ms): after warp -> real
        // beat 3 (1000ms): inside #FAKES 3..4 -> fake
        // beat 4 lane 0 (1500ms): real; beat 4 lane 1 (1500ms): explicit F -> fake
        expect(ps.notes.map((n) => n.status)).toEqual([
            "pending",
            "fake",
            "pending",
            "fake",
            "pending",
            "fake",
        ]);

        // Hit only the 3 real notes; passing all 3 fakes causes 0 misses
        expect(pressPlaytestLane(ps, 0, 0)).toBe("MAX");
        expect(pressPlaytestLane(ps, 2, 500)).toBe("MAX");
        expect(pressPlaytestLane(ps, 0, 1500)).toBe("MAX");
        advancePlaytest(ps, 3000);

        expect(ps.counts.MAX).toBe(3);
        expect(ps.counts.MISS).toBe(0);
        expect(ps.combo).toBe(3);
        expect(ps.finished).toBe(true);
    });

    it("patches .sm with stops and .ssc with split-timing in-place while preserving sibling charts & unknown tags", () => {
        const smWithStop = `// Keep this comment
#TITLE:Stop Song;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#STOPS:1.000=0.250;
#BGCHANGES:0.000=bg.mp4=1.000=0=0=1;

#NOTES:
     dance-single:
     Main:
     Hard:
     10:
     0,0,0,0,0:
1000
0100
0010
0001
;

#NOTES:
     dance-single:
     Sibling:
     Easy:
     5:
     0,0,0,0,0:
1000
0000
0001
0000
;
`;
        let smChart = parseSmCharts(smWithStop)[0].chart;
        smChart = updateSmBeatValue(smChart, "stops", 0, { value: 0.75 });
        const savedSm = writeSm(smChart);
        expect(savedSm).toContain("// Keep this comment");
        expect(savedSm).toContain("#BGCHANGES:0.000=bg.mp4=1.000=0=0=1;");
        // Edited tags are written with 6 decimals; untouched ones keep their text
        expect(savedSm).toContain("#STOPS:1.000000=0.750000;");
        expect(savedSm).toContain("#BPMS:0.000=120.000;");
        expect(savedSm).toContain("#OFFSET:0.000;");
        const reparsedSm = parseSmCharts(savedSm);
        expect(reparsedSm).toHaveLength(2);
        expect(reparsedSm[0].chart.smTiming?.stops).toEqual([
            { beat: 1, value: 0.75 },
        ]);
        expect(reparsedSm[1].chart.notes).toHaveLength(2);

        const multiSsc = `// SSC comment preserved
#VERSION:0.83;
#TITLE:Split Lab;
#ARTIST:Etterna;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#BGCHANGES:0.000=movie.avi=1.000=0=0=1;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DESCRIPTION:Untouched;
#DIFFICULTY:Hard;
#METER:11;
#NOTES:
1000
0000
0000
0000
;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DESCRIPTION:Gimmick Diff;
#DIFFICULTY:Challenge;
#METER:15;
#ATTACKS:TIME=1.000:LEN=0.500:MODS=drunk;
#BPMS:0.000=150.000;
#SCROLLS:0.000=1.000;
#NOTES:
1000
0100
0010
0001
;
`;
        const parsedSsc = parseSmCharts(multiSsc);
        expect(parsedSsc[1].difficultySlot).toBe("Challenge");
        expect(parsedSsc[1].meter).toBe(15);

        let diff2 = parsedSsc[1].chart;
        diff2 = addSmBeatValue(diff2, "stops", 2, 0.5);
        diff2 = addSmBeatValue(diff2, "scrolls", 2, -1);
        diff2 = addSmSpeed(diff2, 2, 2, 1, "seconds");

        const savedSsc = writeSsc(diff2);
        expect(savedSsc).toContain("// SSC comment preserved");
        expect(savedSsc).toContain("#BGCHANGES:0.000=movie.avi=1.000=0=0=1;");
        expect(savedSsc).toContain("#ATTACKS:TIME=1.000:LEN=0.500:MODS=drunk;");

        const reparsedSsc = parseSmCharts(savedSsc);
        expect(reparsedSsc).toHaveLength(2);
        // Sibling difficulty #0 kept song-level 120 BPM & untouched notes
        expect(reparsedSsc[0].chart.timingPoints[0].bpm).toBe(120);
        expect(reparsedSsc[0].chart.notes).toHaveLength(1);
        // Edited difficulty #1 preserved split-timing + new gimmicks
        expect(reparsedSsc[1].chart.smTiming?.splitTiming).toBe(true);
        expect(reparsedSsc[1].chart.smTiming?.stops).toEqual([
            { beat: 2, value: 0.5 },
        ]);
        expect(reparsedSsc[1].chart.smTiming?.scrolls).toEqual([
            { beat: 0, value: 1 },
            { beat: 2, value: -1 },
        ]);
        expect(reparsedSsc[1].chart.smTiming?.speeds).toEqual([
            { beat: 0, ratio: 1, duration: 0, unit: "beats" },
            { beat: 2, ratio: 2, duration: 1, unit: "seconds" },
        ]);

        // Disabling split-timing promotes timing to song header and clears block overrides
        const promoted = writeSsc(setSmSplitTiming(diff2, false));
        const afterPromote = parseSmCharts(promoted);
        expect(afterPromote[1].chart.smTiming?.splitTiming).toBe(false);
        expect(afterPromote[0].chart.timingPoints[0].bpm).toBe(150);
    });

    it("opens and saves .ssc files atomically via openMap + saveMap with backups", async () => {
        const fs = new MemoryFs();
        const dir = "songs/Gimmick";
        const mapPath = `${dir}/chart.ssc`;
        const backupDir = "backups/Gimmick";
        fs.files.set(mapPath, BASE_SSC);
        fs.files.set(`${dir}/song.ogg`, "audio-bytes");

        const opened = await openMap(fs, mapPath, { chartIndex: 0 });
        expect(opened.format).toBe("ssc");
        expect(opened.readOnly).toBe(false);

        await ensureOriginal(fs, mapPath, backupDir, opened.chart);
        const edited = addNote(opened.chart, 3, 2000, 2000, undefined, "mine");
        const res = await saveMap(
            fs,
            mapPath,
            backupDir,
            edited,
            new Date("2026-12-01T12:00:00Z"),
            opened.known,
        );
        expect(res.status).toBe("saved");

        const reopened = await openMap(fs, mapPath, { chartIndex: 0 });
        expect(reopened.chart.notes.some((n) => n.type === "mine")).toBe(true);
    });

    it("toggles fake rice notes (respecting locks & cross-format paste) and creates #FAKES/#WARPS from selection", () => {
        const sm = `#TITLE:Fake Toggle;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#NOTES:
     dance-single:
     :
     Hard:
     10:
     0,0,0,0,0:
1000
0100
0010
0001
;
`;
        let chart = parseSmCharts(sm)[0].chart;
        const ids = new Set([chart.notes[0].id, chart.notes[1].id]);

        // Locked section protects note 0 while note 1 toggles cleanly
        const locked = addSection([], { start: 0, end: 100, locked: true });
        chart = toggleFakeNotes(chart, ids, locked);
        expect(chart.notes[0].fake).toBeUndefined();
        expect(chart.notes[1].fake).toBe(true);

        // Toggling note 1 again clears fake
        const cleared = toggleFakeNotes(chart, new Set([chart.notes[1].id]));
        expect(cleared.notes[1].fake).toBeUndefined();

        // Copy/paste preserves fake in SM, strips fake when pasting into .osu
        const clip = copyNotes(chart.notes, new Set([chart.notes[1].id]));
        const pastedSm = pasteNotes(chart, clip, 2000).chart;
        expect(pastedSm.notes.find((n) => n.time === 2000)?.fake).toBe(true);

        const osuTarget = {
            ...chart,
            original: { format: "osu" as const, sections: {} },
            notes: [],
        };
        const pastedOsu = pasteNotes(osuTarget, clip, 2000).chart;
        expect(pastedOsu.notes[0].fake).toBeUndefined();

        // + From sel creates a #FAKES range spanning beat 1..beat 3 (+ 1/48 beat)
        const selRange = new Set([chart.notes[1].id, chart.notes[3].id]);
        const withFakeRange = addSmRangeFromSelection(chart, "fakes", selRange);
        expect(withFakeRange.smTiming?.fakes).toHaveLength(1);
        expect(withFakeRange.smTiming?.fakes[0].beat).toBeCloseTo(1, 3);
        expect(withFakeRange.smTiming?.fakes[0].value).toBeGreaterThan(2);
    });

    it("upgrades .sm to .ssc in memory safely and writes .ssc only on save while keeping .sm intact", async () => {
        const rawSm = `// Original comment
#TITLE:Upgrade Test;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#BGCHANGES:0.000=bg.mp4=1.000=0=0=1;

#NOTES:
     dance-single:
     Sibling:
     Hard:
     10:
     0,0,0,0,0:
1000
0000
0000
0000
;

#NOTES:
     dance-single:
     Target:
     Challenge:
     15:
     0,0,0,0,0:
1000
0100
0010
0001
;
`;
        const fs = new MemoryFs();
        const smPath = "songs/Upgrade/song.sm";
        const sscPath = replaceSmExtensionWithSsc(smPath);
        fs.files.set(smPath, rawSm);
        fs.files.set("songs/Upgrade/song.ogg", "audio");

        const opened = await openMap(fs, smPath, {
            chartIndex: 1,
            diffName: "Challenge 15",
        });

        // In-memory conversion enables all SSC gimmicks without touching disk
        let upgraded = convertSmChartToSsc(opened.chart);
        upgraded = addSmBeatValue(upgraded, "warps", 1, 1);
        upgraded = addSmBeatValue(upgraded, "scrolls", 2, -1);
        expect(upgraded.original?.format).toBe("ssc");
        expect(await fs.exists(sscPath)).toBe(false);
        expect(fs.files.get(smPath)).toBe(rawSm);

        // Explicit save creates song.ssc atomically and preserves original song.sm
        const res = await saveMap(
            fs,
            sscPath,
            "backups/Upgrade",
            upgraded,
            new Date("2026-12-01T18:00:00Z"),
            { text: undefined },
            true,
            true,
        );
        expect(res.status).toBe("saved");
        expect(fs.files.get(smPath)).toBe(rawSm);

        const sscText = fs.files.get(sscPath)!;
        expect(sscText).toContain("#VERSION:0.83;");
        expect(sscText).toContain("// Original comment");
        expect(sscText).toContain("#BGCHANGES:0.000=bg.mp4=1.000=0=0=1;");

        const reparsed = parseSmCharts(sscText);
        expect(reparsed).toHaveLength(2);
        expect(reparsed[0].chart.notes).toHaveLength(1);
        expect(reparsed[1].chart.smTiming?.warps).toEqual([
            { beat: 1, value: 1 },
        ]);
        expect(reparsed[1].chart.smTiming?.scrolls).toEqual([
            { beat: 0, value: 1 },
            { beat: 2, value: -1 },
        ]);
    });

    it("creates and round-trips brand-new charts in all 4 formats (.osu, .qua, .sm, .ssc)", () => {
        for (const format of ["osu", "qua", "sm", "ssc"] as const) {
            const created = createNewChart({
                format,
                title: "Fresh Track",
                artist: "Hiro",
                mapper: "Tester",
                diffName: "Expert",
                keyCount: 4,
                bpm: 160,
                meter: 4,
                hp: 8,
                od: 8,
                smDifficultySlot: "Challenge",
                smMeter: 12,
                audioFile: "audio.ogg",
                backgroundFile: "bg.png",
            });
            const text = serializeChartText(format, created);
            const parsed = parseChartText(format, text, { chartIndex: 0 });
            expect(parsed.keyCount).toBe(4);
            expect(parsed.metadata.title).toBe("Fresh Track");
            expect(parsed.audioFile).toBe("audio.ogg");
            expect(parsed.timingPoints[0].bpm).toBe(160);
            expect(parsed.notes).toHaveLength(0);
            if (format === "sm" || format === "ssc") {
                expect(parsed.smTiming?.bpms[0].value).toBe(160);
            }
        }
    });

    it("locks note timestamps and later BPM changes in ms when lockTimeMs is enabled", () => {
        const multiBpmSsc = `#VERSION:0.83;
#TITLE:Lock BPM Test;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000,4.000=180.000,10.000=150.000;
#STOPS:2.000=0.500;
#SCROLLS:4.000=2.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:12;
#NOTES:
1000
0100
0010
0001
,
1000
0100
0010
0001
;
`;
        let chart = parseSmCharts(multiBpmSsc)[0].chart;
        const initClock = buildSmBeatClock(chart.smTiming!, 0);
        const origNoteTimes = chart.notes.map((n) => n.time);
        const origBpm1Ms = initClock.beatToMs(4); // 2500ms (2000ms + 500ms stop)
        const origBpm2Ms = initClock.beatToMs(10); // 4500ms
        const origStopMs = initClock.beatToMs(2); // 1000ms
        const origScrollMs = initClock.beatToMs(4); // 2500ms

        // 1. Change first BPM from 120 -> 240 with lockTimeMs: notes, stop, scroll & later BPMs stay at exact ms
        chart = updateSmBeatValue(
            chart,
            "bpms",
            0,
            { value: 240 },
            { lockTimeMs: true },
        );
        expect(chart.notes.map((n) => n.time)).toEqual(origNoteTimes);

        const c1 = buildSmBeatClock(chart.smTiming!, 0);
        expect(chart.smTiming!.bpms[0]).toEqual({ beat: 0, value: 240 });
        expect(c1.beatToMs(chart.smTiming!.bpms[1].beat)).toBeCloseTo(
            origBpm1Ms,
            1,
        );
        expect(c1.beatToMs(chart.smTiming!.bpms[2].beat)).toBeCloseTo(
            origBpm2Ms,
            1,
        );
        expect(c1.beatToMs(chart.smTiming!.stops[0].beat)).toBeCloseTo(
            origStopMs,
            1,
        );
        expect(c1.beatToMs(chart.smTiming!.scrolls[0].beat)).toBeCloseTo(
            origScrollMs,
            1,
        );

        // 2. Move BPM #1 to cursor timestamp 3000 ms ("Here") without shifting notes or BPM #2
        chart = moveSmBpmToTime(chart, 1, 3000, { lockTimeMs: true });
        expect(chart.notes.map((n) => n.time)).toEqual(origNoteTimes);
        const c2 = buildSmBeatClock(chart.smTiming!, 0);
        expect(c2.beatToMs(chart.smTiming!.bpms[1].beat)).toBeCloseTo(3000, 1);
        expect(c2.beatToMs(chart.smTiming!.bpms[2].beat)).toBeCloseTo(
            origBpm2Ms,
            1,
        );

        // 3. Insert a new 200 BPM at 3500 ms without shifting notes or BPM at 4500 ms
        chart = addSmBpmAtTime(chart, 3500, 200, { lockTimeMs: true });
        expect(chart.notes.map((n) => n.time)).toEqual(origNoteTimes);
        const c3 = buildSmBeatClock(chart.smTiming!, 0);
        expect(chart.smTiming!.bpms).toHaveLength(4);
        expect(c3.beatToMs(chart.smTiming!.bpms[2].beat)).toBeCloseTo(3500, 1);
        expect(c3.beatToMs(chart.smTiming!.bpms[3].beat)).toBeCloseTo(
            origBpm2Ms,
            1,
        );

        // 4. Delete the inserted BPM without shifting notes or the 4500 ms BPM
        chart = removeSmBeatValue(chart, "bpms", 2, { lockTimeMs: true });
        expect(chart.notes.map((n) => n.time)).toEqual(origNoteTimes);
        const c4 = buildSmBeatClock(chart.smTiming!, 0);
        expect(chart.smTiming!.bpms).toHaveLength(3);
        expect(c4.beatToMs(chart.smTiming!.bpms[2].beat)).toBeCloseTo(
            origBpm2Ms,
            1,
        );
    });
});

describe("notes inside a warp", () => {
    // Beats 4 and 5 share 2000 ms with beat 6, the end of the warp
    const warpSsc = `#VERSION:0.83;
#TITLE:Warp Edit;
#ARTIST:Tester;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#WARPS:4.000=2.000;

#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Hard;
#METER:10;
#NOTES:
0000
0000
0000
0000
,
1000
1000
1000
1000
;
`;

    it("makes a range over the rows of the selected notes", () => {
        const chart = parseSmCharts(`#TITLE:From Sel;
#MUSIC:song.ogg;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:1;
#OFFSET:0;
#BPMS:0=120;
#WARPS:8=4;
#NOTES:
0000
,
0000
,
0000
1000
0100
0000
;
`)[0].chart;
        const ids = new Set(chart.notes.map((n) => n.id));
        const { fakes } = addSmRangeFromSelection(chart, "fakes", ids).smTiming!;
        expect(fakes).toHaveLength(1);
        expect(fakes[0].beat).toBeCloseTo(9, 6);
        expect(fakes[0].beat + fakes[0].value).toBeGreaterThan(10);
        expect(fakes[0].beat + fakes[0].value).toBeLessThan(10.1);
    });

    it("spreads the notes back to their own rows when the warp is removed", () => {
        const chart = parseSmCharts(warpSsc)[0].chart;
        expect(chart.notes.map((n) => n.time)).toEqual([2000, 2000, 2000, 2500]);

        const edited = removeSmBeatValue(chart, "warps", 0);
        expect(edited.notes.map((n) => n.time)).toEqual([
            2000, 2500, 3000, 3500,
        ]);
        expect(edited.notes.some((n) => n.warped)).toBe(false);

        const reparsed = parseSmCharts(writeSsc(edited))[0].chart;
        expect(reparsed.notes.map((n) => n.smBeat)).toEqual([4, 5, 6, 7]);
    });

    it("keeps hold heads and tails apart when a warp is removed", () => {
        const holds = warpSsc.replace(
            "1000\n1000\n1000\n1000\n;",
            "2000\n0000\n0000\n3000\n;",
        );
        const chart = parseSmCharts(holds)[0].chart;
        const edited = removeSmBeatValue(chart, "warps", 0);
        expect(edited.notes).toHaveLength(1);
        expect(edited.notes[0]).toMatchObject({ time: 2000, release: 3500 });
    });

    it("remembers the rows of notes placed in Hiro before the warp", () => {
        const empty = warpSsc
            .replace("#WARPS:4.000=2.000;\n", "")
            .replace("1000\n1000\n1000\n1000\n;", "0000\n0000\n0000\n0000\n;");
        // Beats 4.25 to 4.75, and a note on beat 5
        let chart = parseSmCharts(empty)[0].chart;
        chart = addNote(chart, 1, 2125, 2375, undefined, "ln");
        chart = addNote(chart, 2, 2500, 2500);
        expect(chart.notes.every((n) => n.smBeat === undefined)).toBe(true);

        const warped = addSmBeatValue(chart, "warps", 4, 2);
        expect(warped.notes.map((n) => n.time)).toEqual([2000, 2000]);
        const report = { movedNotes: 0 };
        const saved = writeSsc(warped, undefined, report);
        expect(report.movedNotes).toBe(0);
        const [hold, tap] = parseSmCharts(saved)[0].chart.notes;
        expect(hold).toMatchObject({
            type: "ln",
            smBeat: 4.25,
            smEndBeat: 4.75,
        });
        expect(tap.smBeat).toBe(5);

        // Without the warp they are back where they were placed
        const back = removeSmBeatValue(warped, "warps", 0);
        expect(back.notes[0]).toMatchObject({ time: 2125, release: 2375 });
        expect(back.notes[1].time).toBe(2500);
    });

    it("puts a stop or delay at the cursor before the warp, not after it", () => {
        const chart = parseSmCharts(warpSsc)[0].chart;
        // Beats 4 to 6 are all at 2000 ms
        expect(cursorBeatForChart(chart, 2000)).toBe(6);
        expect(cursorBeatForPause(chart, 2000)).toBe(4);
        expect(cursorBeatForPause(chart, 1500)).toBe(3);
        expect(cursorBeatForPause(chart, 2500)).toBe(7);

        // The stop on beat 4 is judged again, and tells both ends apart
        const stopped = addSmBeatValue(chart, "stops", 4, 0.5);
        expect(stopped.notes.map((n) => [n.smBeat, n.time])).toEqual([
            [4, 2000],
            [5, 2500],
            [6, 2500],
            [7, 3000],
        ]);
        expect(stopped.notes.map((n) => n.warped ?? false)).toEqual([
            false,
            true,
            false,
            false,
        ]);
        expect(cursorBeatForPause(stopped, 2000)).toBe(4);
        expect(cursorBeatForPause(stopped, 2500)).toBe(6);

        // Warps one after another count as one
        const chained = addSmBeatValue(chart, "warps", 6, 1);
        expect(cursorBeatForPause(chained, 2000)).toBe(4);
    });

    it("keeps notes placed in Hiro on the stop added at their beat", () => {
        const empty = warpSsc
            .replace("#WARPS:4.000=2.000;\n", "")
            .replace("#BPMS:0.000=120.000;", "#BPMS:0.000=130.000;")
            .replace("1000\n1000\n1000\n1000\n;", "0000\n0000\n0000\n0000\n;");
        // Their times are whole ms: a little after beats 1 and 4/3
        for (const ms of [462, 616]) {
            const placed = addNote(parseSmCharts(empty)[0].chart, 0, ms, ms);
            const beat = cursorBeatForPause(placed, ms);
            const stopped = addSmBeatValue(placed, "stops", beat, 1);
            expect(Math.abs(stopped.notes[0].time - ms)).toBeLessThanOrEqual(1);
            const [saved] = parseSmCharts(writeSsc(stopped))[0].chart.notes;
            expect(Math.abs(saved.time - ms)).toBeLessThanOrEqual(1);
        }
    });

    it("moves the warped rows with the warp when a BPM edit locks the time", () => {
        const chart = parseSmCharts(warpSsc)[0].chart;
        const edited = addSmBeatValue(chart, "bpms", 2, 240, {
            lockTimeMs: true,
        });
        expect(edited.notes.map((n) => n.time)).toEqual(
            chart.notes.map((n) => n.time),
        );
        // 1000 ms at 240 BPM: the warp that started at beat 4 starts at beat 6
        expect(edited.smTiming?.warps).toEqual([{ beat: 6, value: 2 }]);

        const reparsed = parseSmCharts(writeSsc(edited))[0].chart;
        expect(reparsed.notes.map((n) => n.smBeat)).toEqual([6, 7, 8, 10]);
        expect(reparsed.notes.map((n) => n.time)).toEqual(
            chart.notes.map((n) => n.time),
        );
    });

    it("moves what is inside a warp with it when a BPM edit locks the time", () => {
        // 240 BPM on beat 2: the warp goes from beat 4 to beat 6
        const lock = (tags: string) => {
            const chart = parseSmCharts(
                warpSsc.replace("#WARPS:4.000=2.000;", tags),
            )[0].chart;
            const edited = addSmBeatValue(chart, "bpms", 2, 240, {
                lockTimeMs: true,
            });
            const reread = parseSmCharts(writeSsc(edited))[0].chart;
            expect(reread.notes.map((n) => n.time)).toEqual(
                chart.notes.map((n) => n.time),
            );
            return edited.smTiming!;
        };
        const paused = lock(
            "#WARPS:4=2;\n#STOPS:5=0.5;\n#SCROLLS:0=1,4=2,5=0.5,6=1;\n#FAKES:4=1;",
        );
        expect(paused.warps).toEqual([{ beat: 6, value: 2 }]);
        expect(paused.stops).toEqual([{ beat: 7, value: 0.5 }]);
        expect(paused.scrolls.map((s) => s.beat)).toEqual([0, 6, 7, 8]);
        expect(paused.fakes).toEqual([{ beat: 6, value: 1 }]);

        const overlapping = lock("#WARPS:4=2,5=1;");
        expect(overlapping.warps).toEqual([
            { beat: 6, value: 2 },
            { beat: 7, value: 1 },
        ]);
    });
});

describe("values of old .sm files", () => {
    const sm = `#TITLE:Old;
#MUSIC:song.ogg;
#OFFSET:0;
#BPMS:0=173.4564891,4=-120,5=120;
#STOPS:8=-0.5;
#NOTES:
     dance-single:
     :
     Hard:
     1:
     0:
1000
0100
0010
0001
;
`;

    it("keeps negative BPMs and stops that are moved or edited", () => {
        const chart = parseSmCharts(sm)[0].chart;
        const stop = updateSmBeatValue(chart, "stops", 0, { beat: 9 });
        expect(stop.smTiming?.stops).toEqual([{ beat: 9, value: -0.5 }]);
        const bpm = updateSmBeatValue(chart, "bpms", 1, { value: -240 });
        expect(bpm.smTiming?.bpms[1]).toEqual({ beat: 4, value: -240 });
        // StepMania ignores them in a .ssc
        const ssc = updateSmBeatValue(convertSmChartToSsc(chart), "bpms", 0, {
            value: -240,
        });
        expect(ssc.smTiming?.bpms[0].value).toBeGreaterThan(0);
    });

    it("does not round a value that is committed again untouched", () => {
        const chart = parseSmCharts(sm)[0].chart;
        const { value } = chart.smTiming!.bpms[0];
        expect(value).toBe(173.4564891);
        expect(updateSmBeatValue(chart, "bpms", 0, { value })).toBe(chart);
    });

    it("keeps the beats of notes that an #OFFSET puts before 0 ms", () => {
        const chart = parseSmCharts(
            sm.replace(/#BPMS.*\n#STOPS.*\n/, "#BPMS:0=120;\n"),
        )[0].chart;
        const early = updateSmOffset(chart, 1.25);
        const rows = (c: typeof chart) =>
            parseSmCharts(writeSm(c))[0].chart.notes.map((n) => n.smBeat);
        expect(rows(early)).toEqual([0, 1, 2, 3]);
        expect(rows(addSmBeatValue(early, "stops", 40, 0.25))).toEqual([
            0, 1, 2, 3,
        ]);
        const back = updateSmOffset(early, 0);
        expect(back.notes.map((n) => n.time)).toEqual([0, 500, 1000, 1500]);
    });
});
