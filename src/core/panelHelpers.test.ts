import { describe, expect, it } from "vitest";
import {
    canAllowSnap,
    countIssueSeverities,
    filterIssues,
    manualOnlySnaps,
    type ChartIssue,
} from "./checks";
import { initialSnapDraft, resolveSnapDraft } from "./snaps";
import { nextTimingPointTime, prevTimingPointTime } from "./timelineOverview";

function issue(id: string, severity: ChartIssue["severity"]): ChartIssue {
    return {
        id,
        ignoreKey: id,
        severity,
        category: "notes",
        time: 0,
        message: id,
    };
}

describe("Chart Checker panel helpers", () => {
    const issues = [
        issue("a", "error"),
        issue("b", "warning"),
        issue("c", "warning"),
    ];
    const ignored = [issue("d", "warning")];

    it("counts errors and warnings", () => {
        expect(countIssueSeverities(issues)).toEqual({
            errorCount: 1,
            warningCount: 2,
        });
        expect(countIssueSeverities([])).toEqual({
            errorCount: 0,
            warningCount: 0,
        });
    });

    it("filters by severity or shows the ignored list", () => {
        expect(filterIssues(issues, ignored, "all")).toBe(issues);
        expect(filterIssues(issues, ignored, "ignored")).toBe(ignored);
        expect(filterIssues(issues, ignored, "error").map((i) => i.id)).toEqual(
            ["a"],
        );
        expect(
            filterIssues(issues, ignored, "warning").map((i) => i.id),
        ).toEqual(["b", "c"]);
    });

    it("separates hand-allowed snaps from auto-detected ones", () => {
        expect(manualOnlySnaps([5, 7, 9], [7])).toEqual([5, 9]);
        expect(manualOnlySnaps([], [7])).toEqual([]);
    });

    it("offers allowing the current snap only when it is new and non-standard", () => {
        expect(canAllowSnap(5, [], [])).toBe(true);
        expect(canAllowSnap(5, [5], [])).toBe(false);
        expect(canAllowSnap(5, [], [5])).toBe(false);
        // 1/4 and 1/12 are standard snaps
        expect(canAllowSnap(4, [], [])).toBe(false);
        expect(canAllowSnap(12, [], [])).toBe(false);
    });
});

describe("snap picker draft", () => {
    it("starts empty for common snaps and with the custom value otherwise", () => {
        expect(initialSnapDraft(4)).toBe("");
        expect(initialSnapDraft(5)).toBe("5");
        expect(initialSnapDraft(1.5)).toBe("1.5");
    });

    it("parses the typed divisor and only saves custom snaps", () => {
        expect(resolveSnapDraft("7")).toEqual({ value: 7, canSave: true });
        expect(resolveSnapDraft("1/1,5")).toEqual({
            value: 1.5,
            canSave: true,
        });
        expect(resolveSnapDraft("4")).toEqual({ value: 4, canSave: false });
        expect(resolveSnapDraft("abc")).toEqual({
            value: null,
            canSave: false,
        });
        expect(resolveSnapDraft("")).toEqual({ value: null, canSave: false });
    });
});

describe("timing point navigation", () => {
    const points = [{ time: 5000 }, { time: 0 }, { time: 12000 }];

    it("jumps to the next red line after the cursor", () => {
        expect(nextTimingPointTime(points, 0)).toBe(5000);
        expect(nextTimingPointTime(points, 5000)).toBe(12000);
        expect(nextTimingPointTime(points, 12000)).toBeNull();
        expect(nextTimingPointTime([], 0)).toBeNull();
    });

    it("jumps to the previous red line before the cursor", () => {
        expect(prevTimingPointTime(points, 13000)).toBe(12000);
        expect(prevTimingPointTime(points, 6000)).toBe(5000);
        expect(prevTimingPointTime(points, 0)).toBeNull();
    });
});
