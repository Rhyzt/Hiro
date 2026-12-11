import { describe, expect, it } from "vitest";
import { layoutFieldLabelRows, type FieldLabel } from "./fieldLabels";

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
