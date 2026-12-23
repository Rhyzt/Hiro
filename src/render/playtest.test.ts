import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseSmCharts } from "../core/formats/sm";
import type { Chart } from "../core/model";
import { createPlaytestState, stepPlaytestAuto } from "../core/playtest";
import { buildSmScrollTrack } from "../core/smScroll";
import { computeFieldLayout } from "../core/view";
import { drawPlaytestField } from "./playtest";
import { drawSkinNote, drawSkinReceptor } from "./skinDraw";

vi.mock("./skinDraw", async (original) => ({
    ...(await original<typeof import("./skinDraw")>()),
    drawSkinNote: vi.fn(),
    drawSkinReceptor: vi.fn(),
}));

const WIDTH = 400;
const HEIGHT = 1000;
// 120 BPM: one beat is 500 ms, so 50 px
const PX_PER_MS = 0.1;

// Accepts any drawing call: only the notes are looked at
function fakeCtx(): CanvasRenderingContext2D {
    return new Proxy({} as Record<string, unknown>, {
        get: (target, key: string) =>
            key in target ? target[key] : () => ({ width: 10 }),
        set: (target, key: string, value) => {
            target[key] = value;
            return true;
        },
    }) as unknown as CanvasRenderingContext2D;
}

function chartWith(tags: string, measures: string[]): Chart {
    return parseSmCharts(`#TITLE:Playtest Scroll;
#MUSIC:song.ogg;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:1;
#OFFSET:0;
#BPMS:0=120;
${tags}
#NOTES:
${measures.join("\n,\n")}
;
`)[0].chart;
}

const EVERY_BEAT = "1000\n1000\n1000\n1000";

describe("playtest judgement line", () => {
    function draw(judgementLine?: boolean): { line: boolean; receptors: number } {
        vi.mocked(drawSkinReceptor).mockClear();
        const chart = chartWith("", [EVERY_BEAT]);
        const lineTo = vi.fn();
        const ctx = fakeCtx();
        ctx.lineTo = lineTo;
        drawPlaytestField(
            ctx,
            chart,
            createPlaytestState(chart, 0),
            {
                currentTime: 0,
                pxPerMs: PX_PER_MS,
                upscroll: false,
                heldLanes: new Set(),
                keyLabels: [],
                judgementLine,
            },
            WIDTH,
            HEIGHT,
        );
        const { hitY } = computeFieldLayout(WIDTH, HEIGHT, 4);
        return {
            line: lineTo.mock.calls.some(([, y]) => y === hitY),
            receptors: vi.mocked(drawSkinReceptor).mock.calls.length,
        };
    }

    it("is drawn by default and leaves the receptors when hidden", () => {
        expect(draw()).toEqual({ line: true, receptors: 4 });
        expect(draw(true)).toEqual({ line: true, receptors: 4 });
        expect(draw(false)).toEqual({ line: false, receptors: 4 });
    });
});

describe("playtest field of StepMania charts", () => {
    beforeEach(() => vi.mocked(drawSkinNote).mockClear());

    // Notes drawn, as beats ahead of the receptors: [head, tail]
    function drawn(
        chart: Chart,
        nowMs: number,
        options: { auto?: boolean; svOn?: boolean; upscroll?: boolean } = {},
    ): (number | undefined)[][] {
        const { auto = false, svOn = true, upscroll = false } = options;
        const state = createPlaytestState(chart, 0);
        if (auto) stepPlaytestAuto(state, nowMs, new Map());
        drawPlaytestField(
            fakeCtx(),
            chart,
            state,
            {
                currentTime: nowMs,
                pxPerMs: PX_PER_MS,
                upscroll,
                smScroll: svOn
                    ? buildSmScrollTrack(chart.smTiming!, 60_000)
                    : undefined,
                heldLanes: new Set(),
                keyLabels: [],
            },
            WIDTH,
            HEIGHT,
        );
        const { hitY } = computeFieldLayout(WIDTH, HEIGHT, 4, upscroll);
        const beats = (y: number) =>
            Math.round(((upscroll ? y - hitY : hitY - y) / 50) * 1000) / 1000 +
            0;
        return vi
            .mocked(drawSkinNote)
            .mock.calls.map(([, n]) =>
                n.yTail === undefined
                    ? [beats(n.yHead)]
                    : [beats(n.yHead), beats(n.yTail)],
            );
    }

    it("keeps the notes of a warp apart and jumps over them", () => {
        const chart = chartWith("#WARPS:4=2;", [EVERY_BEAT, EVERY_BEAT]);
        const expected = [0, 1, 2, 3, 4, 5, 6, 7].map((b) => [b]);
        const byBeat = (list: (number | undefined)[][]) =>
            [...list].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
        expect(byBeat(drawn(chart, 0))).toEqual(expected);

        vi.mocked(drawSkinNote).mockClear();
        expect(byBeat(drawn(chart, 0, { upscroll: true }))).toEqual(expected);

        // On the warp: beat 6 is on the receptors and beats 4 and 5, which
        // nobody can hit, are past them
        vi.mocked(drawSkinNote).mockClear();
        expect(byBeat(drawn(chart, 2000, { auto: true }))).toEqual([
            [-2],
            [-1],
            [1],
        ]);
    });

    it("stretches the whole field with #SPEEDS", () => {
        const chart = chartWith("#SPEEDS:0=1=0=0,2=2=0=0;", [EVERY_BEAT]);
        expect(drawn(chart, 0)).toEqual([[0], [1], [2], [3]]);
        vi.mocked(drawSkinNote).mockClear();
        expect(drawn(chart, 1000, { auto: true })).toEqual([[2]]);
    });

    it("keeps a held note on the receptors while its end jumps closer", () => {
        const chart = chartWith("#WARPS:2=1;", [
            "0000\n2000\n0000\n0000",
            "0000\n3000\n0000\n0000",
        ]);
        expect(drawn(chart, 999, { auto: true })).toEqual([[0, 3.002]]);
        vi.mocked(drawSkinNote).mockClear();
        expect(drawn(chart, 1000, { auto: true })).toEqual([[0, 2]]);
    });

    it("does not draw notes StepMania has not reached yet", () => {
        const chart = chartWith(
            "#SCROLLS:0=0;",
            Array.from({ length: 12 }, () => EVERY_BEAT),
        );
        // Everything sits on the receptors, up to 30 beats ahead
        expect(drawn(chart, 0)).toHaveLength(30);
    });

    it("spaces notes by time with SV off", () => {
        const chart = chartWith("#WARPS:4=2;\n#SPEEDS:0=2=0=0;", [
            EVERY_BEAT,
            EVERY_BEAT,
        ]);
        expect(drawn(chart, 0, { svOn: false })).toEqual(
            [0, 1, 2, 3, 4, 4, 4, 5].map((b) => [b]),
        );
    });
});
