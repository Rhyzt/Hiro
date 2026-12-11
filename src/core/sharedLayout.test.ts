import { describe, expect, it } from "vitest";
import { clampUiScale, parseSettings } from "./settings";
import {
    defaultUiLayout,
    exportLayoutPreset,
    parseSharedLayout,
    savePreset,
    setFieldAnchor,
    sharedLayoutFileName,
} from "./uiLayout";

describe("shared layout presets", () => {
    it("round-trip through the shared text", () => {
        const layout = setFieldAnchor(defaultUiLayout(), "editor", 0.3);
        const saved = savePreset([], "My layout", layout);
        if (!saved) throw new Error("preset expected");
        const text = exportLayoutPreset(saved.presets[0]);
        const shared = parseSharedLayout(text);
        expect(shared?.name).toBe("My layout");
        expect(shared?.layout.fieldAnchor.editor).toBe(0.3);
    });

    it("rejects text that is not a Hiro layout", () => {
        expect(parseSharedLayout("hello")).toBeNull();
        expect(parseSharedLayout('{"format":"other","layout":{}}')).toBeNull();
        expect(
            parseSharedLayout(
                '{"format":"hiro-layout","version":99,"layout":{}}',
            ),
        ).toBeNull();
    });

    it("sanitizes the imported layout and names it", () => {
        const shared = parseSharedLayout(
            JSON.stringify({
                format: "hiro-layout",
                version: 1,
                layout: { fieldAnchor: { editor: 7 } },
            }),
        );
        expect(shared?.name).toBe("Imported layout");
        expect(shared?.layout.fieldAnchor.editor).toBe(1);
        expect(shared?.layout.playtestHud.combo.visible).toBe(true);
    });

    it("builds a safe file name", () => {
        expect(sharedLayoutFileName('a/b:"c"')).toBe("a b c.hirolayout.json");
        expect(sharedLayoutFileName("  ")).toBe("layout.hirolayout.json");
    });
});

describe("interface scale", () => {
    it("clamps to 75-150% in 5% steps", () => {
        expect(clampUiScale(1.12)).toBe(1.1);
        expect(clampUiScale(3)).toBe(1.5);
        expect(clampUiScale(0.1)).toBe(0.75);
        expect(clampUiScale(Number.NaN)).toBe(1);
        expect(parseSettings("{}").uiScale).toBe(1);
        expect(parseSettings('{"uiScale":1.25}').uiScale).toBe(1.25);
    });
});
