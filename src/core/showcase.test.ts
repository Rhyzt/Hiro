import { describe, expect, it } from "vitest";
import type { Chart, Note } from "./model";
import {
    addShowcasePlugin,
    addShowcaseSticker,
    canSkipIntro,
    computeSnapRuns,
    defaultShowcaseLayout,
    gapSnapDivisor,
    INTRO_SKIP_LEAD_MS,
    introSkipTarget,
    isValidStickerName,
    MAX_SHOWCASE_PLUGINS,
    OUTRO_DELAY_MS,
    OUTRO_FADE_MS,
    OUTRO_HOLD_MS,
    removeShowcasePlugin,
    removeShowcaseSticker,
    sanitizeShowcaseLayout,
    setShowcaseElement,
    SHOWCASE_LEAD_IN_MS,
    showcaseBoxes,
    showcaseEndMs,
    showcaseLeadInMs,
    showcaseOutroAt,
    snapRunAt,
    updateShowcasePlugin,
    updateShowcaseSticker,
} from "./showcase";
import {
    defaultUiLayout,
    exportLayoutPreset,
    parseSharedLayout,
    sameUiLayout,
    sanitizeUiLayout,
    type LayoutPreset,
} from "./uiLayout";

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

    it("reads tuplets instead of a fine grid (whole-ms .osu gaps)", () => {
        // 150 BPM: 400 ms per beat; 1/7 = 57.14 ms, stored as 57 / 58
        expect(gapSnapDivisor(57 / 400, 400)).toBe(7);
        expect(gapSnapDivisor(58 / 400, 400)).toBe(7);
        // 1/5 = 80 ms, 1/10 = 40 ms
        expect(gapSnapDivisor(80 / 400, 400)).toBe(5);
        expect(gapSnapDivisor(40 / 400, 400)).toBe(10);
        // Standard snaps keep their reading
        expect(gapSnapDivisor(25 / 400, 400)).toBe(16);
        expect(gapSnapDivisor(67 / 400, 400)).toBe(6);
    });

    it("leaves an off-grid gap without a snap", () => {
        // 53 ms at 150 BPM (2/15 beat) is no listed snap
        expect(gapSnapDivisor(53 / 400, 400)).toBe(0);
    });

    it("takes a custom minimum of rows", () => {
        // Gaps: 1/4, 1/4, then 3/2 beat (1/2), then 2/3 beat (1/3)
        const last = 1000 + 1000 / 3;
        const chart = chartWith([0, 125, 250, 1000, last]);
        expect(computeSnapRuns(chart)).toEqual([]);
        expect(computeSnapRuns(chart, 3)).toEqual([
            { start: 0, end: 250, divisor: 4 },
        ]);
        expect(computeSnapRuns(chart, 2)).toEqual([
            { start: 0, end: 250, divisor: 4 },
            { start: 250, end: 1000, divisor: 2 },
            { start: 1000, end: last, divisor: 3 },
        ]);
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

describe("intro skip", () => {
    it("lands a lead before the first playable note", () => {
        const chart = chartWith([10000, 10125]);
        chart.notes.push({ id: 99, time: 3000, lane: 0, type: "mine" });
        const target = introSkipTarget(chart);
        expect(target).toBe(10000 - INTRO_SKIP_LEAD_MS);
        expect(canSkipIntro(target, 0)).toBe(true);
        expect(canSkipIntro(target, 7500)).toBe(false);
        expect(canSkipIntro(target, 9000)).toBe(false);
    });

    it("has no skip for a short intro or an empty chart", () => {
        expect(introSkipTarget(chartWith([2500, 2625]))).toBeNull();
        expect(introSkipTarget(chartWith([]))).toBeNull();
        expect(canSkipIntro(null, 0)).toBe(false);
    });
});

describe("lead-in and outro", () => {
    it("adds a lead-in only when the first note is too close", () => {
        expect(showcaseLeadInMs(chartWith([0, 500]), 0)).toBe(
            SHOWCASE_LEAD_IN_MS,
        );
        expect(showcaseLeadInMs(chartWith([1000]), 0)).toBe(
            SHOWCASE_LEAD_IN_MS - 1000,
        );
        expect(showcaseLeadInMs(chartWith([5000]), 0)).toBe(0);
        expect(showcaseLeadInMs(chartWith([5000]), 4000)).toBe(
            SHOWCASE_LEAD_IN_MS - 1000,
        );
        // Resuming past the first note: no lead-in
        expect(showcaseLeadInMs(chartWith([0, 500]), 300)).toBe(0);
        expect(showcaseLeadInMs(chartWith([]), 0)).toBe(0);
        // A mine is on screen too
        const chart = chartWith([5000]);
        chart.notes.push({ id: 9, time: 200, lane: 1, type: "mine" });
        expect(showcaseLeadInMs(chart, 0)).toBe(SHOWCASE_LEAD_IN_MS - 200);
    });

    it("ends the map at its last release", () => {
        const chart = chartWith([1000, 2000]);
        chart.notes.push({ id: 9, time: 1500, lane: 2, type: "ln", release: 4000 });
        expect(showcaseEndMs(chart)).toBe(4000);
        expect(showcaseEndMs(chartWith([]))).toBeNull();
    });

    it("waits, fades to black and holds before finishing", () => {
        expect(showcaseOutroAt(0)).toEqual({ black: 0, gain: 1, done: false });
        expect(showcaseOutroAt(OUTRO_DELAY_MS).black).toBe(0);
        const mid = showcaseOutroAt(OUTRO_DELAY_MS + OUTRO_FADE_MS / 2);
        expect(mid.black).toBeCloseTo(0.5);
        expect(mid.gain).toBeCloseTo(0.5);
        const black = showcaseOutroAt(OUTRO_DELAY_MS + OUTRO_FADE_MS);
        expect(black).toEqual({ black: 1, gain: 0, done: false });
        expect(
            showcaseOutroAt(OUTRO_DELAY_MS + OUTRO_FADE_MS + OUTRO_HOLD_MS)
                .done,
        ).toBe(true);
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
        expect(layout.stickers[0].file).toBe("a.png");
        layout = updateShowcaseSticker(layout, "s1", { x: 2, scale: 9 });
        expect(layout.stickers[0]).toMatchObject({ x: 1, scale: 4 });
        expect(updateShowcaseSticker(layout, "s1", { x: 1 })).toBe(layout);
        expect(removeShowcaseSticker(layout, "s1").stickers).toEqual([]);
    });

    it("stores stickers by file name only, migrating full paths", () => {
        const legacy = sanitizeShowcaseLayout({
            stickers: [
                {
                    id: "a",
                    path: "C:\\Users\\someone\\AppData\\Roaming\\com.rhyzt.hiro\\showcase\\stickers\\cat_1700.png",
                    x: 0.5,
                    y: 0.5,
                },
                { id: "b", path: "/home/x/stickers/dog-2_99.webp", x: 0.1, y: 0.1 },
                { id: "c", file: "../evil.png", x: 0.5, y: 0.5 },
                { id: "d", file: "Cat.PNG", x: 0.5, y: 0.5 },
                { id: "e", file: "x.exe", x: 0.5, y: 0.5 },
                { id: "f", file: "noext", x: 0.5, y: 0.5 },
            ],
        });
        // "../evil.png" keeps only "evil.png" (inside the library folder)
        expect(legacy.stickers.map((s) => [s.id, s.file])).toEqual([
            ["a", "cat_1700.png"],
            ["b", "dog-2_99.webp"],
            ["c", "evil.png"],
        ]);
        const json = JSON.stringify(legacy);
        expect(json).not.toContain(":\\\\");
        expect(json).not.toContain("/home/");
        expect(json).not.toContain('"path"');
        // Loading it again changes nothing
        expect(sanitizeShowcaseLayout(legacy)).toEqual(legacy);
        expect(isValidStickerName("cat_1700.png")).toBe(true);
        expect(isValidStickerName("a.b.png")).toBe(false);
    });

    it("places a sticker where it was asked for", () => {
        const layout = addShowcaseSticker(defaultShowcaseLayout(), "a.png", "s", {
            x: 0.8,
            y: 1.4,
        });
        expect(layout.stickers[0]).toMatchObject({ x: 0.8, y: 1, scale: 1 });
    });

    it("places, moves, configures and removes plugin elements", () => {
        let layout = addShowcasePlugin(defaultShowcaseLayout(), "p", "a", {
            x: 0.25,
            y: 0.75,
        });
        // The same plugin twice, each with its own settings
        layout = addShowcasePlugin(layout, "p", "b", { x: 0.5, y: 0.5 });
        layout = updateShowcasePlugin(layout, "b", {
            scale: 99,
            params: { calculator: "quaver", blockSec: 2 },
        });
        expect(layout.plugins).toEqual([
            { id: "a", pluginId: "p", x: 0.25, y: 0.75, scale: 1, params: {} },
            {
                id: "b",
                pluginId: "p",
                x: 0.5,
                y: 0.5,
                scale: 4,
                params: { calculator: "quaver", blockSec: 2 },
            },
        ]);
        expect(updateShowcasePlugin(layout, "a", { x: 0.25 })).toBe(layout);
        expect(sanitizeShowcaseLayout(layout).plugins).toEqual(layout.plugins);
        expect(
            removeShowcasePlugin(layout, "a").plugins.map((p) => p.id),
        ).toEqual(["b"]);
    });

    it("sanitizes stored plugin elements", () => {
        const box = { pluginId: "p", x: 0.5, y: 0.5 };
        const { plugins } = sanitizeShowcaseLayout({
            plugins: [
                { ...box, id: "a", params: { n: 1, bad: {}, nan: Number.NaN } },
                { ...box, id: "a" },
                { id: "c", pluginId: "p" },
                null,
                ...Array.from({ length: 20 }, (_, i) => ({ ...box, id: `x${i}` })),
            ],
        });
        expect(plugins).toHaveLength(MAX_SHOWCASE_PLUGINS);
        expect(plugins[0]).toMatchObject({ id: "a", params: { n: 1 } });
        expect(new Set(plugins.map((p) => p.id)).size).toBe(plugins.length);
    });
    it("sanitizes stored data and is part of the UI layout", () => {
        const layout = sanitizeShowcaseLayout({
            backgroundOpacity: 5,
            info: { sr: false, title: "x" },
            stickers: [
                { id: "a" },
                { id: "b", file: "b_1.png", x: 0.5, y: 0.5 },
            ],
        });
        expect(layout.backgroundOpacity).toBe(1);
        expect(layout.info.sr).toBe(false);
        expect(layout.info.title).toBe(true);
        expect(layout.stickers.map((s) => s.id)).toEqual(["b"]);
        expect(layout.snapMinRows).toBe(4);
        expect(layout.autoSkipIntro).toBe(false);
        // Saved before autoEnd existed: on
        expect(layout.autoEnd).toBe(true);
        const custom = sanitizeShowcaseLayout({
            snapMinRows: 2,
            autoSkipIntro: true,
            autoEnd: false,
        });
        expect(custom.snapMinRows).toBe(2);
        expect(custom.autoSkipIntro).toBe(true);
        expect(custom.autoEnd).toBe(false);
        expect(sanitizeShowcaseLayout({ autoEnd: "no" }).autoEnd).toBe(true);
        expect(sanitizeShowcaseLayout({ snapMinRows: 7 }).snapMinRows).toBe(4);
        expect(sanitizeShowcaseLayout({ snapMinRows: "3" }).snapMinRows).toBe(4);
        const legacy = JSON.parse(JSON.stringify(defaultUiLayout()));
        delete legacy.showcase;
        expect(sanitizeUiLayout(legacy).showcase).toEqual(
            defaultShowcaseLayout(),
        );
    });

    it("shares presets without the sticker folder's full path", () => {
        // A layout saved before: the sticker with its full path
        const saved = JSON.parse(JSON.stringify(defaultUiLayout()));
        saved.showcase.stickers = [
            {
                id: "s",
                path: "C:\\Users\\someone\\AppData\\Roaming\\com.rhyzt.hiro\\showcase\\stickers\\cat_1700.png",
                x: 0.5,
                y: 0.5,
                scale: 1,
            },
        ];
        const current = sanitizeUiLayout(saved);
        const preset = sanitizeUiLayout(saved);
        // Both migrate the same way: the preset does not look modified
        expect(sameUiLayout(current, preset)).toBe(true);

        const text = exportLayoutPreset({
            id: "p",
            name: "Mine",
            layout: preset,
        } as LayoutPreset);
        expect(text).not.toContain("Users");
        expect(text).not.toContain("AppData");
        const shared = parseSharedLayout(text);
        expect(shared?.layout.showcase.stickers).toEqual([
            { id: "s", file: "cat_1700.png", x: 0.5, y: 0.5, scale: 1 },
        ]);
    });
});
