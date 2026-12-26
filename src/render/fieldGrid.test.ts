import { describe, expect, it } from "vitest";
import { osuTimeMs } from "../core/formats/osu";
import { parseSmCharts } from "../core/formats/sm";
import { detailedGridLines } from "../core/grid";
import type { Chart, ChartFormat } from "../core/model";
import { buildSmScrollTrack, buildSmWarpTrack } from "../core/smScroll";
import { DEFAULT_SNAP_COLORS } from "../core/snapColors";
import { drawField, type FieldView } from "./field";

const WIDTH = 1200;
const HEIGHT = 900;
const HIT_Y = 800;
const PX_PER_MS = 2.5;
const KEYS = 4;
const LANE_WIDTH = 60;

// Canvas stand-in that takes any call and records the horizontal lines
// stroked across the whole field, by color
function lineCanvas() {
    const lines: { y: number; color: string }[] = [];
    let path: { x: number; y: number }[][] = [];
    const target: Record<string, unknown> = {
        strokeStyle: "",
        measureText: (text: string) => ({ width: text.length * 6 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        beginPath: () => {
            path = [];
        },
        moveTo: (x: number, y: number) => {
            path.push([{ x, y }]);
        },
        lineTo: (x: number, y: number) => {
            path[path.length - 1]?.push({ x, y });
        },
        stroke: () => {
            for (const points of path) {
                if (points.length !== 2) continue;
                const [a, b] = points;
                if (a.y !== b.y || b.x - a.x !== KEYS * LANE_WIDTH) continue;
                lines.push({ y: a.y, color: String(target.strokeStyle) });
            }
        },
    };
    const ctx = new Proxy(target, {
        get: (t, key: string) => (key in t ? t[key] : () => undefined),
        set: (t, key: string, value) => {
            t[key] = value;
            return true;
        },
    });
    return { ctx: ctx as unknown as CanvasRenderingContext2D, lines };
}

const timingPoints = [
    { time: 0, bpm: 185, meter: 4 },
    { time: 1297.297297, bpm: 170, meter: 4 },
];
const svPoints = [{ time: 1540.540541, multiplier: 1.5 }];

function chartOf(format: ChartFormat): Chart {
    return {
        keyCount: KEYS,
        original: { format } as Chart["original"],
        timingPoints,
        svPoints,
        breaks: [],
        notes: [],
        ...(format === "sm"
            ? {
                  smTiming: {
                      offsetSec: 0,
                      bpms: [{ beat: 0, value: 185 }],
                      stops: [],
                      delays: [],
                      warps: [],
                      scrolls: [],
                      speeds: [],
                      fakes: [],
                      tickcounts: [],
                      combos: [],
                      timeSignatures: [],
                  },
              }
            : {}),
    } as unknown as Chart;
}

// Times of the lines drawn on the field, in ms
function drawnTimes(format: ChartFormat, currentTime: number, color?: string) {
    const { ctx, lines } = lineCanvas();
    drawField(
        ctx,
        chartOf(format),
        {
            laneWidth: LANE_WIDTH,
            noteHeight: 20,
            hitY: HIT_Y,
            pxPerMs: PX_PER_MS,
            snapDivisor: 4,
            currentTime,
        } as unknown as FieldView,
        WIDTH,
        HEIGHT,
    );
    return lines
        .filter((l) => l.y !== HIT_Y && (!color || l.color === color))
        .map((l) => currentTime + (HIT_Y - l.y) / PX_PER_MS);
}

function gridTimes(from: number, to: number): number[] {
    return detailedGridLines(timingPoints.slice(0, 1), from, to, 4).map(
        (l) => l.time,
    );
}

describe("drawField coarser snap lines", () => {
    // Opacity each color of the grid is stroked with
    const alphas = (snapDivisor: number, coarseSnapOpacity?: number) => {
        const { ctx } = lineCanvas();
        const byColor = new Map<string, Set<number>>();
        const stroke = ctx.stroke.bind(ctx);
        ctx.globalAlpha = 1;
        ctx.stroke = () => {
            const color = String(ctx.strokeStyle);
            const seen = byColor.get(color) ?? new Set<number>();
            byColor.set(color, seen.add(ctx.globalAlpha));
            stroke();
        };
        drawField(
            ctx,
            chartOf("osu"),
            {
                laneWidth: LANE_WIDTH,
                noteHeight: 20,
                hitY: HIT_Y,
                pxPerMs: 0.6,
                snapDivisor,
                coarseSnapOpacity,
                currentTime: 0,
                showTimingLines: false,
            } as unknown as FieldView,
            WIDTH,
            HEIGHT,
        );
        expect(ctx.globalAlpha).toBe(1);
        const { measure, byDivisor } = DEFAULT_SNAP_COLORS;
        return (key: string) => [
            ...(byColor.get(key === "measure" ? measure : byDivisor[key]) ?? []),
        ];
    };

    it("dims them, and leaves the active snap and the measures", () => {
        const of = alphas(6, 0.3);
        expect(of("6")).toEqual([1]);
        expect(of("3")).toEqual([0.3]);
        expect(of("2")).toEqual([0.3]);
        expect(of("1")).toEqual([0.3]);
        expect(of("measure")).toEqual([1]);
    });

    it("keeps the beats of 1/1, and everything by default", () => {
        expect(alphas(1, 0.3)("1")).toEqual([1]);
        for (const key of ["6", "3", "2", "1", "measure"]) {
            expect(alphas(6)(key)).toEqual([1]);
        }
    });
});

describe("drawField line times", () => {
    it.each(["osu", "qua"] as const)(
        "draws the snap lines of a .%s on the whole ms its notes use",
        (format) => {
            const now = 400.3;
            const drawn = drawnTimes(format, now);
            const expected = gridTimes(now + 5, now + 310).map(osuTimeMs);
            expect(expected.length).toBeGreaterThan(2);
            for (const time of expected) {
                const nearest = Math.min(
                    ...drawn.map((t) => Math.abs(t - time)),
                );
                expect(nearest).toBeLessThan(1e-6);
            }
        },
    );

    it.each(["osu", "qua"] as const)(
        "draws the BPM and SV lines of a .%s with them",
        (format) => {
            const red = drawnTimes(format, 1200, "#e05252");
            expect(red).toHaveLength(1);
            expect(red[0]).toBeCloseTo(1297, 6);
            const green = drawnTimes(format, 1450, "#4cd964");
            expect(green).toHaveLength(1);
            expect(green[0]).toBeCloseTo(1540, 6);
        },
    );

    // Heights of the snap lines of a StepMania chart over beat 0, in px (1 per
    // ms). preview: as the game scrolls it, by beats.
    const smLines = (tags: string, divisor: number, preview = false) => {
        const chart = parseSmCharts(
            `#TITLE:Lines;\n#MUSIC:a.ogg;\n#NOTEDATA:;\n#STEPSTYPE:dance-single;\n#METER:1;\n#OFFSET:0;\n#BPMS:0=480;\n${tags}\n#NOTES:\n0000\n0000\n0000\n0000\n;\n`,
        )[0].chart;
        const buildTrack = preview ? buildSmScrollTrack : buildSmWarpTrack;
        const track = buildTrack(chart.smTiming!, 10_000);
        const { ctx, lines } = lineCanvas();
        drawField(
            ctx,
            chart,
            {
                laneWidth: LANE_WIDTH,
                noteHeight: 20,
                hitY: HIT_Y,
                pxPerMs: 1,
                snapDivisor: divisor,
                currentTime: 0,
                showTimingLines: false,
                smScroll: track,
            } as unknown as FieldView,
            WIDTH,
            HEIGHT,
        );
        return [...new Set(lines.map((l) => Math.round(HIT_Y - l.y)))]
            .filter((ms) => ms > 0)
            .sort((a, b) => a - b);
    };

    it("follows the beats of a StepMania chart through a stop", () => {
        // 125 ms a beat, with the stop from 187.5 to 387.5 ms
        const stop = "#STOPS:1.5=0.2;";
        expect(smLines(stop, 1)).toEqual([125, 450, 575, 700]);
        expect(smLines(stop, 2)).toEqual([
            63, 125, 188, 450, 513, 575, 638, 700, 763,
        ]);
        expect(smLines("#DELAYS:1.5=0.2;", 2)).toEqual([
            63, 125, 388, 450, 513, 575, 638, 700, 763,
        ]);
        // By beats the pause takes no room, and its row is still a line
        const even = [1, 2, 3, 4, 5, 6].map((n) => n * 125);
        for (const tag of [stop, "#DELAYS:1.5=0.2;", "#WARPS:1.5=2;"]) {
            expect(smLines(tag, 1, true)).toEqual(even);
            expect(smLines(tag, 2, true)).toHaveLength(12);
        }
    });

    it("draws every beat of a warp once, and goes on after it", () => {
        // Opened, the beats of the warp take the room they have at their BPM
        expect(smLines("#WARPS:1.5=2;", 1)).toEqual([
            125, 250, 375, 500, 625, 750,
        ]);
    });

    it("does not freeze on a gigantic warp that takes no room", () => {
        const from = performance.now();
        const drawn = smLines(
            "#WARPS:1.5=9999999;\n#SCROLLS:0=1,1.5=0,10000001=1;",
            4,
            true,
        );
        expect(performance.now() - from).toBeLessThan(1500);
        expect(drawn.length).toBeGreaterThan(0);
        // A long one still gets the lines after the part that takes none
        const long = "#WARPS:1.5=2000;\n#SCROLLS:0=1,1.5=0,2000=1;";
        expect(smLines(long, 1, true)).toEqual([125, 188, 313, 438, 563, 688]);
    });

    it("leaves StepMania lines on their exact time", () => {
        const now = 400.3;
        const drawn = drawnTimes("sm", now);
        for (const time of gridTimes(now + 5, now + 310)) {
            const nearest = Math.min(...drawn.map((t) => Math.abs(t - time)));
            expect(nearest).toBeLessThan(1e-6);
        }
    });
});
