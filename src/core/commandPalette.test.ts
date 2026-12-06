import { describe, expect, it } from "vitest";
import {
    filterPaletteCommands,
    parseQuickPaletteInput,
    parseRecentCommands,
    recordRecentCommand,
    serializeRecentCommands,
    type PaletteCommand,
} from "./commandPalette";

const noop = () => {};

const SAMPLE_COMMANDS: PaletteCommand[] = [
    {
        id: "file.save",
        title: "Save Map",
        category: "File",
        keywords: ["write", "disk"],
        run: noop,
    },
    {
        id: "patterns.fln",
        title: "Convert to Full LN",
        category: "Patterns",
        keywords: ["fln", "long note", "hold"],
        run: noop,
    },
    {
        id: "plugin.sv-curve",
        title: "SV Curve / Ramp Generator",
        category: "Plugins",
        keywords: ["sv", "ramp", "ease"],
        isPlugin: true,
        run: noop,
        quickRun: noop,
    },
    {
        id: "edit.mirror",
        title: "Mirror Selection",
        category: "Edit",
        keywords: ["flip"],
        disabled: true,
        run: noop,
    },
];

describe("commandPalette", () => {
    it("matches multi-token queries, keywords, and fuzzy subsequences with ranking", () => {
        const fln = filterPaletteCommands(SAMPLE_COMMANDS, "fln");
        expect(fln[0]?.id).toBe("patterns.fln");

        const svCur = filterPaletteCommands(SAMPLE_COMMANDS, "sv cur");
        expect(svCur[0]?.id).toBe("plugin.sv-curve");

        const fuzzy = filterPaletteCommands(SAMPLE_COMMANDS, "svm");
        expect(fuzzy.map((c) => c.id)).toContain("file.save");
    });

    it("prioritizes recent commands when query is empty and places disabled items last", () => {
        const recent = recordRecentCommand(["file.save"], "plugin.sv-curve");
        const ordered = filterPaletteCommands(SAMPLE_COMMANDS, "", recent);
        expect(ordered[0].id).toBe("plugin.sv-curve");
        expect(ordered[1].id).toBe("file.save");
        expect(ordered[ordered.length - 1].id).toBe("edit.mirror");

        const roundTripped = parseRecentCommands(
            serializeRecentCommands(recent),
        );
        expect(roundTripped).toEqual(["plugin.sv-curve", "file.save"]);
    });

    it("parses inline jump timestamps, snap divisors, and playback rates", () => {
        expect(parseQuickPaletteInput(":1:24.5", 180000)).toMatchObject({
            kind: "seek",
            value: 84500,
        });
        expect(parseQuickPaletteInput(":999999", 120000)).toMatchObject({
            kind: "seek",
            value: 120000,
        });
        expect(parseQuickPaletteInput("1/12", 120000)).toMatchObject({
            kind: "snap",
            value: 12,
        });
        expect(parseQuickPaletteInput("snap 1/1.5", 120000)).toMatchObject({
            kind: "snap",
            value: 1.5,
        });
        expect(parseQuickPaletteInput("rate 0.75", 120000)).toMatchObject({
            kind: "rate",
            value: 0.75,
        });
        expect(parseQuickPaletteInput("1.25x", 120000)).toMatchObject({
            kind: "rate",
            value: 1.25,
        });
        expect(parseQuickPaletteInput("mirror", 120000)).toBeNull();
    });
});
