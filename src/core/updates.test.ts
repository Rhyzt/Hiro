import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSettings } from "./settings";
import { downloadPercent, summarizeReleaseNotes } from "./updates";

describe("downloadPercent", () => {
    it("returns whole percents capped at 100", () => {
        expect(downloadPercent(0, 1000)).toBe(0);
        expect(downloadPercent(499, 1000)).toBe(49);
        expect(downloadPercent(1000, 1000)).toBe(100);
        expect(downloadPercent(1500, 1000)).toBe(100);
    });

    it("returns null when the size is unknown", () => {
        expect(downloadPercent(500, null)).toBeNull();
        expect(downloadPercent(500, 0)).toBeNull();
    });
});

describe("summarizeReleaseNotes", () => {
    it("returns null without notes", () => {
        expect(summarizeReleaseNotes(undefined)).toBeNull();
        expect(summarizeReleaseNotes("")).toBeNull();
        expect(summarizeReleaseNotes("  \n\n ")).toBeNull();
    });

    it("strips headings and bullets and collapses blank lines", () => {
        const body = "## What's new\r\n\r\n\r\n- Faster saving\n* Fixed a crash";
        expect(summarizeReleaseNotes(body)).toBe(
            "What's new\n\n• Faster saving\n• Fixed a crash",
        );
    });

    it("cuts long notes with an ellipsis", () => {
        const out = summarizeReleaseNotes("a".repeat(50), 10);
        expect(out).toBe(`${"a".repeat(9)}…`);
        expect(out?.length).toBe(10);
    });
});

describe("checkUpdatesOnStartup setting", () => {
    it("is on by default and survives a round trip", () => {
        expect(DEFAULT_SETTINGS.checkUpdatesOnStartup).toBe(true);
        expect(parseSettings(JSON.stringify({})).checkUpdatesOnStartup).toBe(true);
        expect(
            parseSettings(JSON.stringify({ checkUpdatesOnStartup: false }))
                .checkUpdatesOnStartup,
        ).toBe(false);
        // A wrong type falls back to the default
        expect(
            parseSettings(JSON.stringify({ checkUpdatesOnStartup: "no" }))
                .checkUpdatesOnStartup,
        ).toBe(true);
    });
});
