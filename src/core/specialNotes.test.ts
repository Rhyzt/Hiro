import { describe, expect, it } from "vitest";
import { runChartChecks } from "./checks";
import {
    advancePlaytest,
    createPlaytestState,
    pressPlaytestLane,
    releasePlaytestLane,
} from "./playtest";
import { analyzeColumnDensity } from "./plugins/builtin/columnDensity";
import { calculateOsuManiaDifficulty } from "./plugins/builtin/difficulty/osuMania";
import { calculateQuaverDifficulty } from "./plugins/builtin/difficulty/quaver";
import {
    addNote,
    addRices,
    copyNotes,
    moveNotes,
    pasteNotes,
    resizeNote,
    toggleHoldType,
} from "./edit";
import { parseOsu, writeOsu } from "./formats/osu";
import { parseQua, writeQua } from "./formats/qua";
import { parseSmCharts, writeSm } from "./formats/sm";
import {
    chartFormat,
    isNoteTypeSupported,
    noteEnd,
    supportedNoteTypes,
    type Chart,
    type Note,
} from "./model";
import { convertToFullLn, convertToRice, shortenLns } from "./patterns";
import { addSection } from "./sections";

// Also drops the StepMania beats every parsed .sm note now carries
function stripIds(notes: readonly Note[]) {
    return notes.map(
        ({ id: _id, smBeat: _beat, smEndBeat: _endBeat, ...rest }) => rest,
    );
}

function makeChart(
    format: "osu" | "qua" | "sm",
    notes: Chart["notes"] = [],
): Chart {
    const original: Chart["original"] =
        format === "osu"
            ? { format: "osu", sections: {} }
            : format === "qua"
              ? { format: "qua" }
              : {
                    format: "sm",
                    rawText: "",
                    chartIndex: 0,
                    stepType: "dance-single",
                    description: "",
                    difficultySlot: "Challenge",
                    meter: 12,
                    radar: "0,0,0,0,0",
                    initialTitle: "Special Test",
                    hasSubtitle: false,
                    hasStopsOrDelays: false,
                    initialTimingPoints: [{ time: 0, bpm: 120, meter: 4 }],
                };

    return {
        keyCount: 4,
        metadata: {
            title: "Special Test",
            artist: "Tester",
            mapper: "Hiro",
            diffName: "Challenge 12",
            source: "",
            tags: [],
        },
        audioFile: "song.ogg",
        original,
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
    };
}

describe("special note types (mine, roll, lift)", () => {
    it("declares per-format note capabilities", () => {
        expect(supportedNoteTypes("osu")).toEqual(["rice", "ln"]);
        expect(supportedNoteTypes("qua")).toEqual(["rice", "ln", "mine"]);
        expect(supportedNoteTypes("sm")).toEqual([
            "rice",
            "ln",
            "roll",
            "mine",
            "lift",
        ]);
        expect(isNoteTypeSupported("osu", "mine")).toBe(false);
        expect(isNoteTypeSupported("qua", "mine")).toBe(true);
        expect(isNoteTypeSupported("qua", "lift")).toBe(false);
        expect(isNoteTypeSupported("ssc", "roll")).toBe(true);
        expect(chartFormat(makeChart("sm"))).toBe("sm");
    });

    it("round-trips mines, lifts, rolls, LNs, and rices through .sm", () => {
        const rawSm = `#TITLE:SM Special;
#ARTIST:Tester;
#CREDIT:Hiro;
#MUSIC:song.ogg;
#OFFSET:0.000;
#BPMS:0.000=120.000;
#NOTES:
     dance-single:
     :
     Challenge:
     12:
     0,0,0,0,0:
1M24
0000
0L33
0000
;
`;
        const parsed = parseSmCharts(rawSm)[0];
        expect(parsed.skippedMines).toBe(0);
        expect(parsed.skippedLifts).toBe(0);
        expect(stripIds(parsed.chart.notes)).toEqual([
            { type: "rice", lane: 0, time: 0 },
            { type: "mine", lane: 1, time: 0 },
            { type: "ln", lane: 2, time: 0, release: 1000 },
            { type: "roll", lane: 3, time: 0, release: 1000 },
            { type: "lift", lane: 1, time: 1000 },
        ]);

        const saved = writeSm(parsed.chart);
        const reparsed = parseSmCharts(saved)[0];
        expect(stripIds(reparsed.chart.notes)).toEqual(
            stripIds(parsed.chart.notes),
        );
    });

    it("round-trips mines through .qua, degrades rolls to LNs, and omits lifts", () => {
        const rawQua = `AudioFile: song.ogg
Mode: Keys4
Title: Mine Test
Artist: Tester
Creator: Hiro
DifficultyName: 4K
TimingPoints:
- StartTime: 0
  Bpm: 120
SliderVelocities: []
HitObjects:
- StartTime: 500
  Lane: 1
  KeySounds: []
- StartTime: 1000
  Lane: 2
  Type: Mine
  KeySounds: []
- StartTime: 1500
  Lane: 3
  EndTime: 2000
  KeySounds: []
`;
        const parsed = parseQua(rawQua);
        expect(stripIds(parsed.notes)).toEqual([
            { type: "rice", lane: 0, time: 500 },
            { type: "mine", lane: 1, time: 1000 },
            { type: "ln", lane: 2, time: 1500, release: 2000 },
        ]);

        const withExtra: Chart = {
            ...parsed,
            notes: [
                ...parsed.notes,
                { id: 10, type: "roll", lane: 3, time: 2000, release: 2500 },
                { id: 11, type: "lift", lane: 0, time: 2500 },
            ],
        };
        const reparsed = parseQua(writeQua(withExtra));
        expect(stripIds(reparsed.notes)).toEqual([
            { type: "rice", lane: 0, time: 500 },
            { type: "mine", lane: 1, time: 1000 },
            { type: "ln", lane: 2, time: 1500, release: 2000 },
            { type: "ln", lane: 3, time: 2000, release: 2500 },
        ]);
    });

    it("degrades rolls to LNs and omits mines/lifts when writing .osu", () => {
        const sm = makeChart("sm", [
            { id: 1, type: "rice", lane: 0, time: 500 },
            { id: 2, type: "mine", lane: 1, time: 500 },
            { id: 3, type: "lift", lane: 2, time: 500 },
            { id: 4, type: "roll", lane: 3, time: 500, release: 1000 },
        ]);
        const reparsed = parseOsu(writeOsu(sm));
        expect(
            reparsed.notes.map((n) => ({
                type: n.type,
                lane: n.lane,
                time: n.time,
                end: noteEnd(n),
            })),
        ).toEqual([
            { type: "rice", lane: 0, time: 500, end: 500 },
            { type: "ln", lane: 3, time: 500, end: 1000 },
        ]);
    });

    it("edits mines, lifts, and rolls while respecting locked sections and format paste rules", () => {
        let sm = makeChart("sm");
        sm = addNote(sm, 0, 500, 1000, undefined, "roll");
        sm = addNote(sm, 1, 500, 1000, undefined, "mine");
        sm = addNote(sm, 2, 500, 1000, undefined, "lift");
        sm = addRices(sm, 3, [500, 1000], undefined, "mine");

        expect(stripIds(sm.notes)).toEqual([
            { type: "roll", lane: 0, time: 500, release: 1000 },
            { type: "mine", lane: 1, time: 500 },
            { type: "lift", lane: 2, time: 500 },
            { type: "mine", lane: 3, time: 500 },
            { type: "mine", lane: 3, time: 1000 },
        ]);

        // Mines and lifts cannot be stretched; rolls preserve roll type when resized
        const rollId = sm.notes[0].id;
        const mineId = sm.notes[1].id;
        expect(resizeNote(sm, mineId, 1500)).toBe(sm);
        sm = resizeNote(sm, rollId, 1250);
        expect(sm.notes[0]).toMatchObject({ type: "roll", release: 1250 });

        // Moving shifts roll release too
        sm = moveNotes(sm, new Set([rollId]), 0, 250);
        expect(sm.notes.find((n) => n.id === rollId)).toMatchObject({
            type: "roll",
            time: 750,
            release: 1500,
        });

        // toggleHoldType flips roll <-> ln and respects locked sections
        const locked = addSection([], {
            start: 700,
            end: 1600,
            locked: true,
        });
        expect(toggleHoldType(sm, new Set([rollId]), locked)).toBe(sm);
        const flipped = toggleHoldType(sm, new Set([rollId]));
        expect(flipped.notes.find((n) => n.id === rollId)?.type).toBe("ln");

        // Cross-format paste adapts types safely
        const clip = copyNotes(sm.notes, new Set(sm.notes.map((n) => n.id)));
        const intoQua = pasteNotes(makeChart("qua"), clip, 0).chart;
        expect(intoQua.notes.map((n) => n.type)).toEqual([
            "mine",
            "mine",
            "ln",
            "mine",
        ]);

        const intoOsu = pasteNotes(makeChart("osu"), clip, 0).chart;
        expect(intoOsu.notes.map((n) => n.type)).toEqual(["ln"]);
    });

    it("keeps mines and lifts untouched in LN pattern transforms while handling rolls", () => {
        const sm = makeChart("sm", [
            { id: 1, type: "rice", lane: 0, time: 0 },
            { id: 2, type: "mine", lane: 0, time: 1000 },
            { id: 3, type: "lift", lane: 1, time: 0 },
            { id: 4, type: "rice", lane: 1, time: 1000 },
            { id: 5, type: "roll", lane: 2, time: 0, release: 500 },
            { id: 6, type: "rice", lane: 2, time: 1000 },
        ]);
        const allIds = new Set(sm.notes.map((n) => n.id));

        const fln = convertToFullLn(sm, allIds, 4);
        expect(fln.notes.find((n) => n.id === 1)).toMatchObject({
            type: "ln",
            release: 875,
        });
        expect(fln.notes.find((n) => n.id === 2)?.type).toBe("mine");
        expect(fln.notes.find((n) => n.id === 3)?.type).toBe("lift");
        expect(fln.notes.find((n) => n.id === 5)).toMatchObject({
            type: "roll",
            release: 875,
        });

        const shortened = shortenLns(fln, allIds, 4);
        expect(shortened.notes.find((n) => n.id === 5)).toMatchObject({
            type: "roll",
            release: 750,
        });

        const nln = convertToRice(fln, allIds);
        expect(nln.notes.find((n) => n.id === 5)?.type).toBe("rice");
        expect(nln.notes.find((n) => n.id === 2)?.type).toBe("mine");
        expect(nln.notes.find((n) => n.id === 3)?.type).toBe("lift");
    });

    it("checks rolls, mine-after-LN spacing, and unsupported notes per format", () => {
        const sm = makeChart("sm", [
            { id: 1, type: "ln", lane: 0, time: 0, release: 500 },
            { id: 2, type: "mine", lane: 0, time: 510 },
            { id: 3, type: "roll", lane: 1, time: 0, release: 20 },
        ]);
        const smIssues = runChartChecks(sm);
        expect(smIssues.some((i) => i.id.startsWith("ln-gap-"))).toBe(false);
        expect(smIssues.some((i) => i.id === "ln-short-3")).toBe(true);

        const osuWithMine = makeChart("osu", [
            { id: 1, type: "mine", lane: 0, time: 500 },
        ]);
        const osuIssues = runChartChecks(osuWithMine);
        expect(osuIssues.some((i) => i.id === "unsupported-mine")).toBe(true);
    });

    it("judges mines, rolls, and lifts properly in Playtest", () => {
        // 1. Mines: avoiding leaves combo intact; pressing or holding detonates
        const mineChart = makeChart("sm", [
            { id: 1, type: "rice", lane: 0, time: 500 },
            { id: 2, type: "mine", lane: 0, time: 1000 },
            { id: 3, type: "mine", lane: 1, time: 1500 },
            { id: 4, type: "mine", lane: 2, time: 2000 },
        ]);
        const ms = createPlaytestState(mineChart, 0);
        expect(pressPlaytestLane(ms, 0, 500)).toBe("MAX");
        expect(ms.combo).toBe(1);

        // Pass mine #2 untouched
        advancePlaytest(ms, 1200, new Set());
        expect(ms.notes[1].status).toBe("avoided");
        expect(ms.combo).toBe(1);
        expect(ms.mineHits).toBe(0);

        // Press directly on mine #3
        expect(pressPlaytestLane(ms, 1, 1500)).toBe("MISS");
        expect(ms.combo).toBe(0);
        expect(ms.mineHits).toBe(1);
        expect(ms.lastJudgmentIsMine).toBe(true);

        // Hold lane 2 across mine #4
        advancePlaytest(ms, 2000, new Set([2]));
        expect(ms.mineHits).toBe(2);
        expect(ms.notes[3].status).toBe("missed");

        // 2. Rolls: keyup does not drop; re-tapping refreshes until release; stalling drops
        const rollChart = makeChart("sm", [
            { id: 1, type: "roll", lane: 0, time: 500, release: 1300 },
            { id: 2, type: "roll", lane: 1, time: 2000, release: 3000 },
        ]);
        const rs = createPlaytestState(rollChart, 0);
        expect(pressPlaytestLane(rs, 0, 500)).toBe("MAX");
        expect(releasePlaytestLane(rs, 0, 600)).toBeNull(); // keyup ignored for rolls
        expect(pressPlaytestLane(rs, 0, 900)).toBeNull(); // refresh roll life
        advancePlaytest(rs, 1300);
        expect(rs.notes[0].status).toBe("hit");
        expect(rs.combo).toBe(2);

        // Roll #2 stalls past 500ms timeout
        expect(pressPlaytestLane(rs, 1, 2000)).toBe("MAX");
        advancePlaytest(rs, 2600);
        expect(rs.notes[1].status).toBe("dropped");
        expect(rs.combo).toBe(0);

        // 3. Lifts: ignored on keydown, judged on keyup
        const liftChart = makeChart("sm", [
            { id: 1, type: "lift", lane: 0, time: 1000 },
        ]);
        const ls = createPlaytestState(liftChart, 0);
        expect(pressPlaytestLane(ls, 0, 995)).toBeNull();
        expect(ls.notes[0].status).toBe("pending");
        expect(releasePlaytestLane(ls, 0, 1005)).toBe("MAX");
        expect(ls.notes[0].status).toBe("hit");
        expect(ls.combo).toBe(1);
    });

    it("excludes mines from density and difficulty calculators", () => {
        const base = makeChart("sm", [
            { id: 1, type: "rice", lane: 0, time: 500 },
            { id: 2, type: "rice", lane: 1, time: 750 },
            { id: 3, type: "rice", lane: 2, time: 1000 },
            { id: 4, type: "rice", lane: 3, time: 1250 },
        ]);
        const withMines = makeChart("sm", [
            ...base.notes,
            { id: 5, type: "mine", lane: 0, time: 625 },
            { id: 6, type: "mine", lane: 1, time: 875 },
            { id: 7, type: "mine", lane: 2, time: 1125 },
        ]);

        const d1 = analyzeColumnDensity(base, {
            windowBeats: 4,
            scope: "all",
            noteMode: "all",
            metric: "perWindow",
        });
        const d2 = analyzeColumnDensity(withMines, {
            windowBeats: 4,
            scope: "all",
            noteMode: "all",
            metric: "perWindow",
        });
        expect(d2.totalEvents).toBe(d1.totalEvents);

        expect(calculateOsuManiaDifficulty(withMines, { rate: 1 }).rating).toBe(
            calculateOsuManiaDifficulty(base, { rate: 1 }).rating,
        );
        expect(calculateQuaverDifficulty(withMines, { rate: 1 }).rating).toBe(
            calculateQuaverDifficulty(base, { rate: 1 }).rating,
        );
    });

    it("protects dense minefields from rice micro-holds and retroactive hits", () => {
        const dense = makeChart("sm", [
            { id: 1, type: "rice", lane: 0, time: 1000 },
            { id: 2, type: "mine", lane: 0, time: 1070 },
            { id: 3, type: "mine", lane: 1, time: 2000 },
            { id: 4, type: "rice", lane: 1, time: 2035 },
            { id: 5, type: "rice", lane: 2, time: 3000 },
            { id: 6, type: "mine", lane: 2, time: 3070 },
        ]);
        const ps = createPlaytestState(dense, 0);

        // 1. Hit rice at 1000ms, keep finger down 75ms (across mine at 1070ms), then release
        expect(pressPlaytestLane(ps, 0, 1000)).toBe("MAX");
        advancePlaytest(ps, 1075, new Set([0]));
        releasePlaytestLane(ps, 0, 1075);
        advancePlaytest(ps, 1130, new Set());
        expect(ps.mineHits).toBe(0);
        expect(ps.notes[1].status).toBe("avoided");

        // 2. Avoid mine at 2000ms, hit rice at 2035ms and hold briefly: mine must not explode
        advancePlaytest(ps, 2030, new Set());
        expect(pressPlaytestLane(ps, 1, 2035)).toBe("MAX");
        advancePlaytest(ps, 2042, new Set([1]));
        expect(ps.mineHits).toBe(0);
        expect(ps.notes[2].status).toBe("avoided");

        // 3. Deliberately holding past the 90ms cooldown still detonates the mine
        expect(pressPlaytestLane(ps, 2, 3000)).toBe("MAX");
        advancePlaytest(ps, 3095, new Set([2]));
        expect(ps.mineHits).toBe(1);
        expect(ps.notes[5].status).toBe("missed");
    });
});
