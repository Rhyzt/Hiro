import { createElement, type ComponentProps } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StageNotices } from "./StageNotices";

function render(props: Partial<ComponentProps<typeof StageNotices>>): string {
    return renderToString(
        createElement(StageNotices, {
            audioLoading: false,
            rangePoint: null,
            externalChange: null,
            onReloadMap: () => {},
            onDismissExternal: () => {},
            ...props,
        }),
    );
}

describe("StageNotices", () => {
    it("draws nothing without notices", () => {
        expect(render({})).toBe("");
    });

    it("shows the audio loading notice", () => {
        expect(render({ audioLoading: true })).toContain("Loading audio…");
    });

    it("says which range select point comes next", () => {
        expect(render({ rangePoint: "first" })).toContain("the first point");
        expect(render({ rangePoint: "second" })).toContain("the second point");
    });

    it("only offers Reload while the file is still there", () => {
        const modified = render({ externalChange: "modified" });
        expect(modified).toContain("Map file changed outside Hiro");
        expect(modified).toContain("Reload");
        const missing = render({ externalChange: "missing" });
        expect(missing).toContain("Map file was removed on disk");
        expect(missing).not.toContain("Reload");
        expect(missing).toContain("Dismiss notice");
    });

    it("stacks every notice at once", () => {
        const all = render({
            audioLoading: true,
            rangePoint: "first",
            externalChange: "modified",
        });
        expect(all).toContain("Loading audio…");
        expect(all).toContain("Map file changed outside Hiro");
        expect(all).toContain("the first point");
    });
});
