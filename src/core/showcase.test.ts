import { describe, expect, it } from "vitest";
import type { Chart, Note } from "./model";
import {
    addShowcaseSticker,
    computeSnapRuns,
    defaultShowcaseLayout,
    gapSnapDivisor,
    removeShowcaseSticker,
    sanitizeShowcaseLayout,
    setShowcaseElement,
    showcaseBoxes,
    snapRunAt,
    updateShowcaseSticker,
} from "./showcase";
import { defaultUiLayout, sanitizeUiLayout } from "./uiLayout";

// 120 BPM: 500 ms per beat, 125 ms per 1/4
function chartWith(times: number[]): Chart {
    const notes: Note[] = times.map((time, i) => ({
        id: i + 1,
        time,
        lane: i % 4,
        type: "rice",
    }));
    return {
        keyCount: 4,
        metadata: {
            title: "T",
            artist: "A",
            mapper: "M",
            diffName: "D",
            source: "",
            tags: [],
        },
        audioFile: "a.mp3",
        timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
        svPoints: [],
        breaks: [],
        notes,
    };
}

describe("snap indicator", () => {
    it("reads the snap of a gap", () => {
        expect(gapSnapDivisor(0.25, 500)).toBe(4);
        expect(gapSnapDivisor(0.5, 500)).toBe(2);
        expect(gapSnapDivisor(1 / 3, 500)).toBe(3);
        expect(gapSnapDivisor(0.125, 500)).toBe(8);
        expect(gapSnapDivisor(0.2501, 500)).toBe(4);
    });

    it("finds streams of 4+ rows with the same snap", () => {
        const runs = computeSnapRuns(
            chartWith([0, 125, 250, 375, 500, 1000, 1250, 1500]),
        );
        expect(runs).toEqual([{ start: 0, end: 500, divisor: 4 }]);
    });

    it("counts a chord as one row", () => {
        const runs = computeSnapRuns(chartWith([0, 0, 125, 250, 250, 375]));
        expect(runs).toEqual([{ start: 0, end: 375, divisor: 4 }]);
    });

    it("needs at least 4 rows", () => {
        expect(computeSnapRuns(chartWith([0, 125, 250]))).toEqual([]);
    });

    it("shows the run playing now, a moment past its end", () => {
        const runs = [
            { start: 0, end: 500, divisor: 4 },
            { start: 2000, end: 3000, divisor: 8 },
        ];
        expect(snapRunAt(runs, 250)?.divisor).toBe(4);
        expect(snapRunAt(runs, 650)?.divisor).toBe(4);
        expect(snapRunAt(runs, 1000)).toBeNull();
        expect(snapRunAt(runs, 2500)?.divisor).toBe(8);
        expect(snapRunAt(runs, -10)).toBeNull();
    });
});

describe("showcase layout", () => {
    it("puts map info bottom right and snap top right by default", () => {
        const boxes = showcaseBoxes(
            {
                width: 1000,
                height: 600,
                fieldWidth: 200,
                infoSize: { w: 200, h: 80 },
            },
            defaultShowcaseLayout(),
        );
        expect(boxes.info).toMatchObject({ x: 1000 - 24 - 100, y: 600 - 24 - 40 });
        expect(boxes.snap.x).toBeGreaterThan(900);
        expect(boxes.snap.y).toBeLessThan(60);
        expect(boxes.playfield).toMatchObject({ x: 500, y: 300 });
    });

    it("keeps the playfield vertically centered when moved", () => {
        const layout = setShowcaseElement(defaultShowcaseLayout(), "playfield", {
            x: 0.25,
            y: 0.9,
        });
        const boxes = showcaseBoxes(
            { width: 1000, height: 600, fieldWidth: 200, infoSize: { w: 1, h: 1 } },
            layout,
        );
        expect(boxes.playfield).toMatchObject({ x: 250, y: 300 });
    });

    it("adds, moves, resizes and removes stickers", () => {
        let layout = addShowcaseSticker(defaultShowcaseLayout(), "C:/s/a.png", "s1");
        expect(layout.stickers).toHaveLength(1);
        layout = updateShowcaseSticker(layout, "s1", { x: 2, scale: 9 });
        expect(layout.stickers[0]).toMatchObject({ x: 1, scale: 4 });
        expect(updateShowcaseSticker(layout, "s1", { x: 1 })).toBe(layout);
        expect(removeShowcaseSticker(layout, "s1").stickers).toEqual([]);
    });

    it("sanitizes stored data and is part of the UI layout", () => {
        const layout = sanitizeShowcaseLayout({
            backgroundOpacity: 5,
            info: { sr: false, title: "x" },
            stickers: [{ id: "a" }, { id: "b", path: "p", x: 0.5, y: 0.5 }],
        });
        expect(layout.backgroundOpacity).toBe(1);
        expect(layout.info.sr).toBe(false);
        expect(layout.info.title).toBe(true);
        expect(layout.stickers.map((s) => s.id)).toEqual(["b"]);
        const legacy = JSON.parse(JSON.stringify(defaultUiLayout()));
        delete legacy.showcase;
        expect(sanitizeUiLayout(legacy).showcase).toEqual(
            defaultShowcaseLayout(),
        );
    });
});
