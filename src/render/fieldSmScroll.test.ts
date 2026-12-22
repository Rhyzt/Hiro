import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseSmCharts } from "../core/formats/sm";
import type { Chart, Note } from "../core/model";
import { buildSmScrollTrack, buildSmWarpTrack } from "../core/smScroll";
import {
    drawField,
    fieldVisibleTimeRanges,
    forEachNoteInRanges,
    type FieldView,
} from "./field";
import { drawSkinNote } from "./skinDraw";

vi.mock("./skinDraw", async (original) => ({
    ...(await original<typeof import("./skinDraw")>()),
    drawSkinNote: vi.fn(),
}));

const HIT_Y = 800;
const HEIGHT = 900;
// 120 BPM: one beat is 500 ms, so 50 px
const PX_PER_MS = 0.1;

interface Line {
    beat: number;
    color: string;
    width: number;
}

// Records horizontal lines, filled bands and texts, as beats from the receptors
function recorder() {
    const lines: Line[] = [];
    const bands: { from: number; to: number; color: string }[] = [];
    const texts: { text: string; beat: number }[] = [];
    const beatOf = (y: number) =>
        Math.round(((HIT_Y - y) / 50) * 1000) / 1000 + 0;
    let path: number[] = [];
    const state: Record<string, unknown> = {
        beginPath: () => (path = []),
        moveTo: (_x: number, y: number) => path.push(y),
        lineTo: () => undefined,
        stroke: () => {
            for (const y of path) {
                lines.push({
                    beat: beatOf(y),
                    color: String(state.strokeStyle),
                    width: Number(state.lineWidth),
                });
            }
        },
        fillRect: (_x: number, y: number, _w: number, h: number) =>
            bands.push({
                from: beatOf(y + h),
                to: beatOf(y),
                color: String(state.fillStyle),
            }),
        fillText: (text: string, _x: number, y: number) =>
            texts.push({ text, beat: beatOf(y + 2) }),
        measureText: (text: string) => ({ width: text.length * 6 }),
    };
    const ctx = new Proxy(state, {
        get: (target, key: string) =>
            key in target ? target[key] : () => undefined,
    }) as unknown as CanvasRenderingContext2D;
    return { ctx, lines, bands, texts };
}

function chartWith(tags: string, measures: string[]): Chart {
    return parseSmCharts(`#TITLE:Field Scroll;
#MUSIC:song.ogg;
#NOTEDATA:;
#STEPSTYPE:dance-single;
#DIFFICULTY:Challenge;
#METER:1;
#OFFSET:0;
${tags}
#NOTES:
${measures.join("\n,\n")}
;
`)[0].chart;
}

const EVERY_BEAT = "1000\n1000\n1000\n1000";

function draw(chart: Chart, currentTime: number, view: Partial<FieldView> = {}) {
    vi.mocked(drawSkinNote).mockClear();
    const rec = recorder();
    drawField(
        rec.ctx,
        chart,
        {
            laneWidth: 20,
            noteHeight: 10,
            hitY: HIT_Y,
            pxPerMs: PX_PER_MS,
            snapDivisor: 1,
            currentTime,
            smScroll: buildSmScrollTrack(chart.smTiming!, 60_000),
            ...view,
        },
        600,
        HEIGHT,
    );
    const notes = vi
        .mocked(drawSkinNote)
        .mock.calls.map(([, n]) => Math.round((HIT_Y - n.yHead) / 0.05) / 1000)
        .sort((a, b) => a - b);
    return { ...rec, notes };
}

describe("editor field of StepMania charts", () => {
    beforeEach(() => vi.mocked(drawSkinNote).mockClear());

    it("shows a warp as a stretch with its notes, grid and band", () => {
        const chart = chartWith("#BPMS:0=120;\n#WARPS:4=2;", [
            EVERY_BEAT,
            EVERY_BEAT,
        ]);
        const { notes, lines, bands, texts } = draw(chart, 0);
        expect(notes).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

        // One snap line per beat, with no hole over the warp
        const grid = lines
            .filter((l) => l.width === 2 || l.width === 4)
            .filter((l) => l.color !== "#e05252")
            .map((l) => l.beat);
        for (let beat = 0; beat <= 10; beat++) expect(grid).toContain(beat);

        expect(bands).toContainEqual({
            from: 4,
            to: 6,
            color: "rgba(177, 151, 252, 0.14)",
        });
        expect(texts).toContainEqual({ text: "WARP 2b", beat: 4 });

        // On reaching it, the field is already past it (beats 3 to 5 are under
        // the receptors, inside the drawing margin)
        expect(draw(chart, 2000).notes).toEqual([-3, -2, -1, 0, 1]);
    });

    it("puts BPM changes and gimmicks on their own beats", () => {
        const chart = chartWith(
            "#BPMS:0=120,4=180,9=120;\n#WARPS:4=4;\n#STOPS:4=0.25;\n#FAKES:5=1;",
            [EVERY_BEAT, EVERY_BEAT],
        );
        const { lines, bands, texts } = draw(chart, 0);
        expect(
            lines.filter((l) => l.color === "#e05252").map((l) => l.beat),
        ).toEqual([0, 4, 9]);
        const labels = texts.filter((t) => t.beat === 4).map((t) => t.text);
        expect(labels).toContain("180 BPM");
        // The fake region is inside the warp, where no time passes
        expect(bands.some((b) => b.from === 5 && b.to === 6)).toBe(true);
    });

    it("scales everything with the #SPEEDS ratio of the moment", () => {
        const chart = chartWith(
            "#BPMS:0=120;\n#SPEEDS:0=1=0=0,2=2=0=0;",
            [EVERY_BEAT],
        );
        expect(draw(chart, 0).notes).toEqual([0, 1, 2, 3]);
        const after = draw(chart, 1000);
        // Beat 0 is out of view (100 px under the receptors)
        expect(after.notes).toContain(2);
        const gridBeats = after.lines
            .filter((l) => l.width === 2 || l.width === 4)
            .map((l) => l.beat);
        expect(gridBeats).toContain(2);
        expect(gridBeats).not.toContain(1);
    });

    it("looks up the notes of a warp once, whatever the scroll", () => {
        const visited = (tags: string, currentTime: number) => {
            const chart = chartWith(tags, [EVERY_BEAT, EVERY_BEAT]);
            const seen: number[] = [];
            forEachNoteInRanges(
                chart.notes,
                fieldVisibleTimeRanges({
                    currentTime,
                    pxPerMs: PX_PER_MS,
                    hitY: HIT_Y,
                    height: HEIGHT,
                    noteHeight: 10,
                    laneWidth: 20,
                    upscroll: false,
                    smScroll: buildSmScrollTrack(chart.smTiming!, 60_000),
                }),
                (n: Note) => seen.push(n.smBeat!),
            );
            return seen.sort((a, b) => a - b);
        };
        const all = [0, 1, 2, 3, 4, 5, 6, 7];
        expect(visited("#BPMS:0=120;\n#WARPS:4=2;", 0)).toEqual(all);
        // The scroll folds inside the warp
        expect(
            visited(
                "#BPMS:0=120;\n#WARPS:2=4;\n#SCROLLS:0=1,3=-20,4=20,5=1;",
                0,
            ),
        ).toEqual(all);
        // Speed 0: everything is on the receptors
        expect(
            visited("#BPMS:0=120;\n#SPEEDS:0=0=0=0;", 0),
        ).toEqual(all);
    });

    it("only opens the warps with the preview off", () => {
        const chart = chartWith(
            "#BPMS:0=120;\n#STOPS:2=0.5;\n#WARPS:4=2;\n#SPEEDS:0=2=0=0;",
            [EVERY_BEAT, EVERY_BEAT],
        );
        const view = {
            smScroll: buildSmWarpTrack(chart.smTiming!, 60_000),
            // A ghost over beat 5, whose time is the one of beat 6
            ghosts: [{ lane: 1, time: 2500, beat: 5, noteType: "rice" as const }],
        };
        const { notes, bands, lines } = draw(chart, 0, view);
        // The stop takes its time (one beat here) and the warp its beats
        expect(notes).toEqual([0, 1, 2, 4, 5, 6, 7, 8]);
        expect(bands).toContainEqual({
            from: 2,
            to: 3,
            color: "rgba(245, 159, 0, 0.14)",
        });
        expect(bands).toContainEqual({
            from: 5,
            to: 7,
            color: "rgba(177, 151, 252, 0.14)",
        });
        const grid = lines
            .filter((l) => l.width === 2 || l.width === 4)
            .map((l) => l.beat);
        for (const beat of [0, 1, 2, 4, 5, 6, 7, 8]) expect(grid).toContain(beat);
        // Past the warp as soon as the song reaches it
        expect(draw(chart, 2500, view).notes).toEqual([-3, -2, -1, 0, 1]);
    });

    it("draws nothing by beats without a StepMania scroll", () => {
        const chart = chartWith("#BPMS:0=120;\n#WARPS:4=2;", [
            EVERY_BEAT,
            EVERY_BEAT,
        ]);
        const { notes, bands } = draw(chart, 0, { smScroll: undefined });
        expect(notes).toEqual([0, 1, 2, 3, 4, 4, 4, 5]);
        expect(bands.some((b) => b.color.startsWith("rgba(177"))).toBe(false);
    });
});
