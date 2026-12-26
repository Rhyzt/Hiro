import { describe, expect, it } from "vitest";
import { detailedGridLines, resolveGridLineDivisor } from "./grid";
import {
    DEFAULT_SNAP_COLORS,
    parseSnapDivisorInput,
    removeSnapDivisorColor,
    resolveSnapLineColor,
    sanitizeSnapColors,
    setSnapDivisorColor,
} from "./snapColors";

describe("detailedGridLines & irreducible snap divisors", () => {
    it("reduces integer beat subdivisions to their irreducible divisor", () => {
        // 1/16 grid across one beat (n = 0..16)
        const divisors16 = Array.from({ length: 16 }, (_, n) =>
            resolveGridLineDivisor(n, 16),
        );
        expect(divisors16).toEqual([
            1, 16, 8, 16, 4, 16, 8, 16, 2, 16, 8, 16, 4, 16, 8, 16,
        ]);

        // 1/12 grid across one beat (n = 0..12)
        const divisors12 = Array.from({ length: 12 }, (_, n) =>
            resolveGridLineDivisor(n, 12),
        );
        expect(divisors12).toEqual([1, 12, 6, 4, 3, 12, 2, 12, 3, 4, 6, 12]);

        // Negative indices before the first timing point reduce symmetrically
        expect(resolveGridLineDivisor(-2, 4)).toBe(2);
        expect(resolveGridLineDivisor(-1, 4)).toBe(4);
    });

    it("preserves custom decimal divisors and emits beat/measure on whole beats", () => {
        const lines = detailedGridLines(
            [{ time: 0, bpm: 120, meter: 4 }],
            0,
            1000,
            1.5,
        );
        // 120 BPM = 500 ms/beat -> 1/1.5 step = 333.333 ms
        // n=0 -> 0 ms (measure, 1), n=1 -> 333.33 ms (sub, 1.5),
        // n=2 -> 666.67 ms (sub, 1.5), n=3 -> 1000 ms (beat, 1)
        expect(lines.map((l) => [l.kind, l.snapDivisor])).toEqual([
            ["measure", 1],
            ["sub", 1.5],
            ["sub", 1.5],
            ["beat", 1],
        ]);
    });
});

describe("odd snaps and the snap with half their divisor", () => {
    const point = [{ time: 0, bpm: 60, meter: 4 }];
    const colorsOf = (divisor: number, config = DEFAULT_SNAP_COLORS) =>
        detailedGridLines(point, 0, 2000, divisor)
            .filter((l) => l.kind === "sub")
            .map((l) =>
                resolveSnapLineColor(
                    config,
                    l.kind,
                    l.snapDivisor,
                    l.onHalfGrid,
                ),
            );

    it("alternates 1/11 and 1/5.5 over two beats", () => {
        const config = setSnapDivisorColor(
            setSnapDivisorColor(DEFAULT_SNAP_COLORS, "11", "#111111"),
            "5.5",
            "#555555",
        );
        // Lines 1..21 but the beat (11): 1/5.5 has the even ones
        const expected = Array.from({ length: 21 }, (_, i) => i + 1)
            .filter((n) => n !== 11)
            .map((n) => (n % 2 === 0 ? "#555555" : "#111111"));
        expect(colorsOf(11, config)).toEqual(expected);

        const half = detailedGridLines(point, 0, 2000, 5.5).map((l) => l.time);
        const marked = detailedGridLines(point, 0, 2000, 11)
            .filter((l) => l.onHalfGrid)
            .map((l) => l.time);
        expect(marked).toHaveLength(10);
        for (const time of marked) {
            expect(Math.min(...half.map((t) => Math.abs(t - time)))).toBeLessThan(
                1e-6,
            );
        }
    });

    it("changes nothing while the half snap has no color", () => {
        expect(new Set(colorsOf(3))).toEqual(
            new Set([DEFAULT_SNAP_COLORS.byDivisor["3"]]),
        );
        const eleven = setSnapDivisorColor(DEFAULT_SNAP_COLORS, "11", "#111111");
        expect(new Set(colorsOf(11, eleven))).toEqual(new Set(["#111111"]));
    });

    it("leaves even snaps as they are", () => {
        for (const divisor of [4, 8, 16, 5.5]) {
            const lines = detailedGridLines(point, 0, 2000, divisor);
            expect(lines.some((l) => l.onHalfGrid)).toBe(false);
        }
    });
});

describe("snapColors helpers", () => {
    it("resolves measure, known divisors, custom divisors, and fallback default", () => {
        expect(resolveSnapLineColor(DEFAULT_SNAP_COLORS, "measure", 1)).toBe(
            DEFAULT_SNAP_COLORS.measure,
        );
        expect(resolveSnapLineColor(DEFAULT_SNAP_COLORS, "beat", 1)).toBe(
            DEFAULT_SNAP_COLORS.byDivisor["1"],
        );
        expect(resolveSnapLineColor(DEFAULT_SNAP_COLORS, "sub", 4)).toBe(
            DEFAULT_SNAP_COLORS.byDivisor["4"],
        );
        // Unlisted divisor 1/5 uses default
        expect(resolveSnapLineColor(DEFAULT_SNAP_COLORS, "sub", 5)).toBe(
            DEFAULT_SNAP_COLORS.default,
        );

        const withFive = setSnapDivisorColor(
            DEFAULT_SNAP_COLORS,
            "1/5",
            "#22cc88",
        );
        expect(resolveSnapLineColor(withFive, "sub", 5)).toBe("#22cc88");

        const removed = removeSnapDivisorColor(withFive, "5");
        expect(resolveSnapLineColor(removed, "sub", 5)).toBe(
            DEFAULT_SNAP_COLORS.default,
        );
    });

    it("parses and sanitizes user divisor inputs and hex colors safely", () => {
        expect(parseSnapDivisorInput("1/7")).toBe("7");
        expect(parseSnapDivisorInput(" 1.500 ")).toBe("1.5");
        expect(parseSnapDivisorInput("0")).toBeNull();
        expect(parseSnapDivisorInput("abc")).toBeNull();

        const sanitized = sanitizeSnapColors({
            measure: "#AABBCC",
            default: "not-a-color",
            byDivisor: {
                "1/4": "#112233",
                bad: "#445566",
                "1/5": "red",
            },
        });
        expect(sanitized.measure).toBe("#aabbcc");
        expect(sanitized.default).toBe(DEFAULT_SNAP_COLORS.default);
        expect(sanitized.byDivisor).toEqual({ "4": "#112233" });
    });
});
