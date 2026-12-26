import { describe, expect, it } from "vitest";
import { parseSmCharts, writeSm, writeSsc } from "./formats/sm";
import { addNote } from "./edit";
import type { Chart } from "./model";
import { chartGridPoints } from "./smGrid";
import {
    cycleCommonSnap,
    isSmExactSnap,
    nearestSmExactSnap,
    smSnapBpmFactor,
} from "./snaps";
import {
    applySmSnapBpmSegment,
    planSmSnapBpmSegment,
    setSmSplitTiming,
    type SmSnapBpmPlan,
} from "./smTimingEdit";
import { snapTime } from "./timing";

function smText(extraTiming = "", rows = "1000\n0000\n0000\n0000"): string {
    return `#TITLE:Snap;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=120;\n${extraTiming}#NOTES:\n     dance-single:\n     :\n     Hard:\n     5:\n     0,0,0,0,0:\n${rows}\n,\n0000\n0000\n0000\n0000\n,\n1000\n0000\n0000\n0000\n;\n`;
}

function sscText(): string {
    return `#VERSION:0.83;\n#TITLE:Snap;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=120;\n\n#NOTEDATA:;\n#STEPSTYPE:dance-single;\n#DIFFICULTY:Hard;\n#METER:5;\n#NOTES:\n1000\n0000\n0000\n0000\n,\n0000\n0000\n0000\n0000\n,\n1000\n0000\n0000\n0000\n;\n`;
}

function mustPlan(chart: Chart, timeMs: number, divisor: number, measures = 1) {
    const res = planSmSnapBpmSegment(chart, timeMs, divisor, measures);
    if (!res.ok) throw new Error(res.reason);
    return res.plan;
}

// Places a note on every line of `plan.placeDivisor` inside the segment
function fillSegment(chart: Chart, plan: SmSnapBpmPlan): Chart {
    let out = chart;
    const steps = plan.measures * 4 * plan.divisor;
    for (let i = 1; i < steps; i++) {
        const raw = plan.startMs + (i * (plan.endMs - plan.startMs)) / steps;
        const t = snapTime(chartGridPoints(out), raw, plan.placeDivisor);
        out = addNote(out, 1 + (i % 3), t, t);
    }
    return out;
}

describe("snaps StepMania can store", () => {
    it("knows which snaps are exact at 48 rows per beat", () => {
        for (const d of [1, 2, 3, 4, 6, 8, 12, 16, 24, 48, 1.5]) {
            expect(isSmExactSnap(d)).toBe(true);
        }
        for (const d of [5, 7, 9, 10, 11, 13, 32, 64, 2.5]) {
            expect(isSmExactSnap(d)).toBe(false);
        }
        expect(nearestSmExactSnap(32)).toBe(24);
        expect(nearestSmExactSnap(11)).toBe(8);
        expect(nearestSmExactSnap(16)).toBe(16);
    });

    it("picks the BPM multiplier closest to 1 that keeps whole beats", () => {
        const table = Object.fromEntries(
            [5, 7, 9, 10, 11, 13, 32].map((d) => [d, smSnapBpmFactor(d)]),
        );
        expect(table[5]).toEqual({ multiplier: 1.25, placeDivisor: 4 });
        expect(table[7]).toEqual({ multiplier: 1.75, placeDivisor: 4 });
        expect(table[9]).toEqual({ multiplier: 0.75, placeDivisor: 12 });
        expect(table[10]).toEqual({ multiplier: 1.25, placeDivisor: 8 });
        expect(table[11]).toEqual({ multiplier: 2.75, placeDivisor: 4 });
        expect(table[13]).toEqual({ multiplier: 3.25, placeDivisor: 4 });
        expect(table[32]).toEqual({ multiplier: 2, placeDivisor: 16 });
        expect(smSnapBpmFactor(16)).toBeNull();
        expect(smSnapBpmFactor(2.5)).toBeNull();
    });

    it("cycles only through storable snaps when asked", () => {
        expect(cycleCommonSnap(24, 1, isSmExactSnap)).toBe(24);
        expect(cycleCommonSnap(16, 1, isSmExactSnap)).toBe(24);
        expect(cycleCommonSnap(24, 1)).toBe(32);
    });
});

describe("snap BPM segments", () => {
    it("stores 1/11 notes exactly and keeps them after reopening", () => {
        const chart = parseSmCharts(smText())[0].chart;
        const plan = mustPlan(chart, 0, 11);
        expect(plan.newBpm).toBe(330);
        expect(plan.placeDivisor).toBe(4);

        let edited = applySmSnapBpmSegment(chart, plan, { setDisplayBpm: true });
        edited = fillSegment(edited, plan);

        const report = { movedNotes: 0 };
        const saved = writeSm(edited, undefined, report);
        expect(report.movedNotes).toBe(0);
        expect(saved).toContain("#DISPLAYBPM:120;");

        const reopened = parseSmCharts(saved)[0].chart;
        const before = edited.notes.map((n) => Math.round(n.time)).sort((a, b) => a - b);
        const after = reopened.notes.map((n) => n.time).sort((a, b) => a - b);
        expect(after).toEqual(before);
        // The 1/11 lines of the original 120 BPM grid (500 / 11 ms apart)
        for (let i = 1; i < 44; i++) {
            expect(after).toContain(Math.round((i * 500) / 11));
        }
    });

    it("keeps every later note and timing event at its real time", () => {
        const chart = parseSmCharts(smText("#STOPS:6=0.5;\n"))[0].chart;
        const lastBefore = chart.notes[chart.notes.length - 1].time;
        const plan = mustPlan(chart, 0, 7);
        const edited = applySmSnapBpmSegment(chart, plan);
        expect(edited.notes[edited.notes.length - 1].time).toBe(lastBefore);
        // The stop moved in beats (4 * 0.75 = 3 beats later) but not in time
        expect(edited.smTiming?.stops[0].beat).toBeCloseTo(9, 6);
        const reopened = parseSmCharts(writeSm(edited))[0].chart;
        expect(reopened.notes.map((n) => n.time)).toEqual(
            chart.notes.map((n) => n.time),
        );
    });

    it("refuses ranges with BPM changes, stops or warps inside", () => {
        const withBpm = parseSmCharts(smText().replace("#BPMS:0=120;", "#BPMS:0=120,2=150;"))[0].chart;
        expect(planSmSnapBpmSegment(withBpm, 0, 11, 1).ok).toBe(false);
        const withStop = parseSmCharts(smText("#STOPS:2=0.5;\n"))[0].chart;
        expect(planSmSnapBpmSegment(withStop, 0, 11, 1).ok).toBe(false);
        const withWarp = parseSmCharts(
            sscText().replace("#METER:5;", "#METER:5;\n#WARPS:3=2;"),
        )[0].chart;
        expect(planSmSnapBpmSegment(withWarp, 0, 11, 1).ok).toBe(false);
        // A whole divisor is required
        expect(planSmSnapBpmSegment(withStop, 0, 2.5, 1).ok).toBe(false);
    });

    it("counts existing notes that would leave the row grid", () => {
        // 64 rows per measure: row 1 is a 1/16 note (3 ticks), which a 1/11
        // segment (x2.75) moves between rows; row 4 is a 1/4 note (12
        // ticks), which stays on a row
        const rows = Array.from({ length: 64 }, (_, i) =>
            i === 1 ? "0100" : i === 4 ? "0010" : "0000",
        ).join("\n");
        const chart = parseSmCharts(smText("", rows))[0].chart;
        const plan = mustPlan(chart, 0, 11);
        expect(plan.offGridNotes).toBe(1);
    });

    it("merges two contiguous segments of the same snap", () => {
        const chart = parseSmCharts(smText())[0].chart;
        const first = applySmSnapBpmSegment(chart, mustPlan(chart, 0, 11));
        const endMs = mustPlan(chart, 0, 11).endMs;
        const second = applySmSnapBpmSegment(first, mustPlan(first, endMs, 11));
        expect(second.smTiming?.bpms.map((b) => b.value)).toEqual([330, 120]);
    });

    it("compensates the scroll speed with #SCROLLS in .ssc", () => {
        const chart = parseSmCharts(sscText())[0].chart;
        const plan = mustPlan(chart, 0, 11);
        const edited = applySmSnapBpmSegment(chart, plan, {
            compensateScroll: true,
            setDisplayBpm: true,
        });
        const scrolls = edited.smTiming?.scrolls ?? [];
        expect(scrolls[0].beat).toBe(0);
        expect(scrolls[0].value).toBeCloseTo(1 / 2.75, 5);
        expect(scrolls[1]).toEqual({ beat: 11, value: 1 });
        const saved = writeSsc(edited);
        expect(saved).toContain("#SCROLLS:");
        expect(saved).toContain("#DISPLAYBPM:120;");
    });

    it("keeps sibling .ssc charts in sync when this chart gets split timing", () => {
        const block = (slot: string) =>
            `#NOTEDATA:;\n#STEPSTYPE:dance-single;\n#DIFFICULTY:${slot};\n#METER:5;\n#NOTES:\n1000\n0000\n0000\n0000\n,\n0000\n0000\n0000\n0000\n,\n1000\n0000\n0000\n0000\n;\n`;
        const text = `#VERSION:0.83;\n#TITLE:Snap;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=120;\n\n${block("Easy")}\n${block("Hard")}`;
        const charts = parseSmCharts(text);
        const hard = charts[1].chart;
        const withSplit = setSmSplitTiming(hard, true);
        const edited = applySmSnapBpmSegment(withSplit, mustPlan(withSplit, 0, 11), {
            compensateScroll: true,
        });
        const out = parseSmCharts(writeSsc(edited, text));
        // The song header still says 120 BPM and the sibling did not move
        expect(out[0].chart.smTiming?.bpms).toEqual([{ beat: 0, value: 120 }]);
        expect(out[0].chart.notes.map((n) => n.time)).toEqual(
            charts[0].chart.notes.map((n) => n.time),
        );
        expect(out[1].chart.smTiming?.bpms.map((b) => b.value)).toEqual([330, 120]);
        expect(out[1].chart.notes.map((n) => n.time)).toEqual(
            hard.notes.map((n) => n.time),
        );
    });

    it("leaves an existing #DISPLAYBPM alone", () => {
        const text = smText().replace("#BPMS:0=120;", "#BPMS:0=120;\n#DISPLAYBPM:*;");
        const chart = parseSmCharts(text)[0].chart;
        // The caller only asks for a display BPM when the file has none
        const edited = applySmSnapBpmSegment(chart, mustPlan(chart, 0, 11));
        const saved = writeSm(edited, text);
        expect(saved).toContain("#DISPLAYBPM:*;");
    });
});
