import { describe, expect, it } from "vitest";
import BUNDLED_RELEASE_NOTES from "../releaseNotes.md?raw";
import {
    parseNotesInline,
    parseReleaseNotes,
    releaseNotesSummary,
    shouldShowWhatsNew,
} from "./releaseNotes";
import {
    MAX_UPDATE_NOTES_CHARS,
    summarizeReleaseNotes,
    updateNotes,
} from "./updates";

describe("parseReleaseNotes", () => {
    it("reads headings, paragraphs and lists", () => {
        const blocks = parseReleaseNotes(
            [
                "Summary line one",
                "continues here.",
                "",
                "## Section",
                "- First **bold** item",
                "  wrapped on two lines",
                "* Second with `code`",
                "",
                "Last paragraph.",
            ].join("\r\n"),
        );
        expect(blocks).toEqual([
            {
                kind: "paragraph",
                inlines: [
                    { kind: "text", text: "Summary line one continues here." },
                ],
            },
            {
                kind: "heading",
                level: 2,
                inlines: [{ kind: "text", text: "Section" }],
            },
            {
                kind: "list",
                items: [
                    [
                        { kind: "text", text: "First " },
                        { kind: "bold", text: "bold" },
                        { kind: "text", text: " item wrapped on two lines" },
                    ],
                    [
                        { kind: "text", text: "Second with " },
                        { kind: "code", text: "code" },
                    ],
                ],
            },
            {
                kind: "paragraph",
                inlines: [{ kind: "text", text: "Last paragraph." }],
            },
        ]);
    });

    it("keeps unmatched markers and HTML as plain text", () => {
        expect(parseNotesInline("a **b and `c <b>x</b>")).toEqual([
            { kind: "text", text: "a **b and `c <b>x</b>" },
        ]);
    });

    it("gives the first paragraph as the summary", () => {
        expect(releaseNotesSummary("Short **one**.\n\n## More")).toBe(
            "Short one.",
        );
        expect(releaseNotesSummary("## Only a heading")).toBeNull();
    });
});

describe("bundled release notes", () => {
    it("start with a summary that Hiro 1.0.x shows whole", () => {
        const summary = releaseNotesSummary(BUNDLED_RELEASE_NOTES);
        expect(summary).not.toBeNull();
        expect(summary!.length).toBeLessThanOrEqual(MAX_UPDATE_NOTES_CHARS);
        // The 1.0.x update notice shows the start of the notes
        expect(summarizeReleaseNotes(BUNDLED_RELEASE_NOTES)!.startsWith(summary!)).toBe(
            true,
        );
    });

    it("have sections after the summary", () => {
        const blocks = parseReleaseNotes(BUNDLED_RELEASE_NOTES);
        expect(blocks.some((b) => b.kind === "heading")).toBe(true);
        expect(blocks.some((b) => b.kind === "list")).toBe(true);
    });
});

describe("updateNotes", () => {
    it("keeps the whole notes, null when empty", () => {
        expect(updateNotes(undefined)).toBeNull();
        expect(updateNotes("  \n ")).toBeNull();
        expect(updateNotes("\n# A\n- b\n")).toBe("# A\n- b");
    });
});

describe("shouldShowWhatsNew", () => {
    it("opens on the first start of a new version", () => {
        const show = (lastSeenVersion: string | null, hadSettings: boolean) =>
            shouldShowWhatsNew({
                lastSeenVersion,
                currentVersion: "1.1",
                hadSettings,
            });
        // Updated from 1.0.x, which did not remember the version
        expect(show(null, true)).toBe(true);
        // A new install
        expect(show(null, false)).toBe(false);
        // Updated from a version that remembered it
        expect(show("1.1", true)).toBe(false);
        expect(show("1.05", true)).toBe(true);
    });
});
