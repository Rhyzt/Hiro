import { describe, expect, it } from "vitest";
import type { Chart } from "../core/model";
import { buildSvTrack, svTimeToPos } from "../core/svEdit";
import { drawField, type FieldView } from "./field";
import {
    buildTimingLabelRows,
    drawFieldLabels,
    fieldLabelLineHeight,
    groupTimingLabelRows,
    layoutFieldLabelRows,
    prepareTimingLabelEvents,
    type FieldLabel,
    type FieldLabelRow,
} from "./fieldLabels";

const label = (text: string, y: number, sizePx = 10): FieldLabel => ({
    text,
    y,
    color: "#fff",
    sizePx,
});

describe("layoutFieldLabelRows", () => {
    it("puts labels at the same height on one row, in input order", () => {
        const rows = layoutFieldLabelRows([
            label("Intro", 100),
            label("120 BPM", 100),
            label("Verse", 101),
        ]);
        expect(rows).toHaveLength(1);
        expect(rows[0].labels.map((l) => l.text)).toEqual([
            "Intro",
            "120 BPM",
            "Verse",
        ]);
    });

    it("keeps labels far apart on separate rows", () => {
        const rows = layoutFieldLabelRows([
            label("A", 300),
            label("B", 100),
            label("C", 200),
        ]);
        expect(rows.map((r) => r.labels[0].text)).toEqual(["B", "C", "A"]);
    });

    it("uses the taller label's height to decide collisions", () => {
        const small = layoutFieldLabelRows([label("A", 100), label("B", 114)]);
        expect(small).toHaveLength(2);
        const big = layoutFieldLabelRows([
            label("A", 100, 18),
            label("B", 114),
        ]);
        expect(big).toHaveLength(1);
    });

    it("never leaves two rows closer than a row height", () => {
        const rows = layoutFieldLabelRows([
            label("A", 100),
            label("B", 105, 20),
            label("C", 125),
        ]);
        for (let i = 1; i < rows.length; i++) {
            expect(rows[i].y - rows[i - 1].y).toBeGreaterThanOrEqual(
                rows[i].height,
            );
        }
    });

    it("skips labels without a finite position", () => {
        expect(layoutFieldLabelRows([label("A", Number.NaN)])).toEqual([]);
    });
});

interface DrawnText {
    text: string;
    left: number;
    right: number;
    top: number;
    bottom: number;
}

// Canvas stand-in whose text width follows the font set at that moment
function fakeCanvas() {
    const drawn: DrawnText[] = [];
    const sizeOf = (font: string) => Number(/(\d+)px/.exec(font)?.[1] ?? 10);
    const ctx = {
        font: "10px sans-serif",
        fillStyle: "",
        globalAlpha: 1,
        textBaseline: "",
        textAlign: "",
        save() {},
        restore() {},
        measureText(text: string) {
            return { width: text.length * sizeOf(this.font) * 0.6 };
        },
        fillText(text: string, x: number, y: number) {
            const size = sizeOf(this.font);
            drawn.push({
                text,
                left: x,
                right: x + text.length * size * 0.6,
                top: y - fieldLabelLineHeight(size),
                bottom: y,
            });
        },
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
}

function overlaps(drawn: readonly DrawnText[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < drawn.length; i++) {
        for (let j = i + 1; j < drawn.length; j++) {
            const a = drawn[i];
            const b = drawn[j];
            if (
                a.left < b.right - 1e-6 &&
                b.left < a.right - 1e-6 &&
                a.top < b.bottom - 1e-6 &&
                b.top < a.bottom - 1e-6
            ) {
                out.push(`${a.text} / ${b.text}`);
            }
        }
    }
    return out;
}

describe("drawFieldLabels", () => {
    it("measures each label with its own font", () => {
        for (const sizePx of [8, 14, 20]) {
            const { ctx, drawn } = fakeCanvas();
            drawFieldLabels(
                ctx,
                [
                    label(`First section ${sizePx}`, 100, sizePx),
                    label(`Second section ${sizePx}`, 102, sizePx),
                    label(`Third ${sizePx}`, 102, sizePx),
                ],
                200,
                2000,
            );
            expect(drawn).toHaveLength(3);
            expect(overlaps(drawn)).toEqual([]);
        }
    });

    it("moves timing rows beside a big section label, at their own height", () => {
        // Wide pane (labels outside) and narrow pane (labels inside)
        for (const canvasWidth of [2000, 630]) {
            const timing: FieldLabelRow[] = [];
            for (let y = 60; y <= 140; y += 11) {
                timing.push({
                    y,
                    height: 11,
                    labels: [label("120 BPM", 0), label("1.25x", 0)],
                });
            }
            const { ctx, drawn } = fakeCanvas();
            drawFieldLabels(
                ctx,
                [label("Chorus", 100, 20)],
                600,
                canvasWidth,
                timing,
            );
            expect(drawn).toHaveLength(1 + timing.length * 2);
            expect(overlaps(drawn)).toEqual([]);
            // Only the row's side changes, never its height
            expect(drawn.slice(1).map((d) => d.bottom)).toEqual(
                timing.flatMap((r) => [r.y, r.y]),
            );
        }
    });
});

// Canvas stand-in that takes any call and records the text drawn
function recordingCanvas() {
    const { ctx, drawn } = fakeCanvas();
    const proxy = new Proxy(ctx as unknown as Record<string, unknown>, {
        get: (target, key: string) =>
            key in target ? target[key] : () => undefined,
        set: (target, key: string, value) => {
            target[key] = value;
            return true;
        },
    });
    return { ctx: proxy as unknown as CanvasRenderingContext2D, drawn };
}

describe("drawField timing labels", () => {
    it("only slide while scrolling over dense SVs", () => {
        const timingPoints = Array.from({ length: 200 }, (_, i) => ({
            time: i * 100,
            bpm: 100 + i,
            meter: 4,
        }));
        // A different value each, so a label names its SV point
        const svPoints = Array.from({ length: 4000 }, (_, i) => ({
            time: i * 5 + 1,
            multiplier: 1 + i / 1000,
        }));
        const chart = {
            keyCount: 4,
            timingPoints,
            svPoints,
            breaks: [],
            notes: [],
        } as unknown as Chart;
        const pxPerMs = 0.7;
        const height = 900;

        for (const svTrack of [
            undefined,
            buildSvTrack(timingPoints, svPoints, 20000),
        ]) {
            const labelsAt = (currentTime: number) => {
                const { ctx, drawn } = recordingCanvas();
                drawField(
                    ctx,
                    chart,
                    {
                        laneWidth: 60,
                        noteHeight: 20,
                        hitY: 800,
                        pxPerMs,
                        snapDivisor: 4,
                        currentTime,
                        svTrack,
                    } as unknown as FieldView,
                    1200,
                    height,
                );
                return drawn.filter((d) => /BPM$|x$/.test(d.text));
            };
            let prev = labelsAt(8000);
            expect(prev.length).toBeGreaterThan(20);
            for (let f = 1; f <= 30; f++) {
                const now = labelsAt(8000 + f * 16);
                expect(overlaps(now)).toEqual([]);
                // Every label well inside the pane is still there, at the
                // same side spot, moved by the same distance as the rest
                const shifts = new Set<number>();
                for (const p of prev) {
                    if (p.bottom < 60 || p.bottom > height - 60) continue;
                    const same = now.find((d) => d.text === p.text);
                    expect(same?.left).toBe(p.left);
                    shifts.add(Math.round((same!.bottom - p.bottom) * 100));
                }
                expect(shifts.size).toBe(1);
                prev = now;
            }
        }
    });
});

describe("buildTimingLabelRows", () => {
    const every = (step: number, count: number, from = 0) =>
        Array.from({ length: count }, (_, i) => ({ time: from + i * step }));

    it("keeps points far apart on their exact time", () => {
        const rows = buildTimingLabelRows([[{ time: 0 }], every(500, 4)], 0.7);
        expect(rows).toEqual([
            {
                time: 0,
                items: [
                    { kind: 0, index: 0 },
                    { kind: 1, index: 0 },
                ],
            },
            { time: 500, items: [{ kind: 1, index: 1 }] },
            { time: 1000, items: [{ kind: 1, index: 2 }] },
            { time: 1500, items: [{ kind: 1, index: 3 }] },
        ]);
    });

    it("thins dense points into rows that never touch", () => {
        const pxPerMs = 0.7;
        const rows = buildTimingLabelRows(
            [every(10, 500), every(5, 1000, 1)],
            pxPerMs,
        );
        expect(rows.length).toBeGreaterThan(50);
        for (let i = 1; i < rows.length; i++) {
            expect(
                (rows[i].time - rows[i - 1].time) * pxPerMs,
            ).toBeGreaterThanOrEqual(fieldLabelLineHeight(10) - 1e-9);
        }
        // At most one label of each kind per row
        for (const r of rows) {
            expect(new Set(r.items.map((it) => it.kind)).size).toBe(
                r.items.length,
            );
        }
    });

    it("spaces rows by scroll position with Preview SV on", () => {
        const pxPerMs = 0.7;
        const gapPx = fieldLabelLineHeight(10);
        const timing = [{ time: 0, bpm: 120, meter: 4 }];
        const cases = [
            // Speeds up and slows down
            every(10, 400).map((p, i) => ({
                ...p,
                multiplier: i % 40 < 20 ? 3 : 0.1,
            })),
            // Folds over itself
            every(10, 400).map((p, i) => ({
                ...p,
                multiplier: i % 40 < 20 ? 2 : -1,
            })),
        ];
        for (const svs of cases) {
            const track = buildSvTrack(timing, svs, 4000);
            const rows = buildTimingLabelRows([timing, svs], pxPerMs, track);
            expect(rows.length).toBeGreaterThan(5);
            const spots = rows
                .map((r) => svTimeToPos(track, r.time) * pxPerMs)
                .sort((a, b) => a - b);
            for (let i = 1; i < spots.length; i++) {
                expect(spots[i] - spots[i - 1]).toBeGreaterThanOrEqual(
                    gapPx - 1e-6,
                );
            }
            // Sorted by time, so the visible ones are found by binary search
            for (let i = 1; i < rows.length; i++) {
                expect(rows[i].time).toBeGreaterThanOrEqual(rows[i - 1].time);
            }
        }
    });

    it("groups points prepared once the same as building them at every zoom", () => {
        const timing = [
            { time: 0, bpm: 120, meter: 4 },
            { time: 1234, bpm: 180, meter: 4 },
        ];
        const dense = every(7, 600, 3);
        const monotonic = dense.map((p, i) => ({
            ...p,
            multiplier: i % 40 < 20 ? 3 : 0.1,
        }));
        const folding = dense.map((p, i) => ({
            ...p,
            multiplier: i % 40 < 20 ? 2 : -1,
        }));
        const zooms = [0.05, 0.3, 0.7, 1.5, 4];
        // Without a track, and with one that only moves forward: placed in
        // plain time order (prepared without the track), as field.ts keeps
        for (const svs of [monotonic]) {
            const prepared = prepareTimingLabelEvents([timing, svs]);
            for (const track of [undefined, buildSvTrack(timing, svs, 5000)]) {
                for (const z of zooms) {
                    expect(groupTimingLabelRows(prepared, z, track)).toEqual(
                        buildTimingLabelRows([timing, svs], z, track),
                    );
                }
            }
        }
        // A folding track: placed with that track
        const track = buildSvTrack(timing, folding, 5000);
        expect(track.monotonic).toBe(false);
        const prepared = prepareTimingLabelEvents([timing, folding], track);
        expect(prepared.folded).toBe(true);
        for (const z of zooms) {
            expect(groupTimingLabelRows(prepared, z, track)).toEqual(
                buildTimingLabelRows([timing, folding], z, track),
            );
        }
    });
});
