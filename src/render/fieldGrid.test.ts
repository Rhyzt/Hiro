import { describe, expect, it } from "vitest";
import { osuTimeMs } from "../core/formats/osu";
import { detailedGridLines } from "../core/grid";
import type { Chart, ChartFormat } from "../core/model";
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

    it("leaves StepMania lines on their exact time", () => {
        const now = 400.3;
        const drawn = drawnTimes("sm", now);
        for (const time of gridTimes(now + 5, now + 310)) {
            const nearest = Math.min(...drawn.map((t) => Math.abs(t - time)));
            expect(nearest).toBeLessThan(1e-6);
        }
    });
});
