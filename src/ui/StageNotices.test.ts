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
            toast: null,
            onReloadMap: () => {},
            onDismissExternal: () => {},
            onHideToast: () => {},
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

    it("shows the toast with its kind and its button", () => {
        const plain = render({ toast: { text: "Autosaved", kind: "ok" } });
        expect(plain).toContain("Autosaved");
        expect(plain).not.toContain("<button");
        const withAction = render({
            toast: {
                text: "Exported",
                kind: "warn",
                action: { label: "Open folder", run: () => {} },
            },
        });
        expect(withAction).toContain("stage-toast warn has-action");
        expect(withAction).toContain("Open folder");
    });

    it("stacks every notice at once", () => {
        const all = render({
            audioLoading: true,
            externalChange: "modified",
            toast: { text: "Autosaved", kind: "ok" },
        });
        expect(all).toContain("Loading audio…");
        expect(all).toContain("Map file changed outside Hiro");
        expect(all).toContain("Autosaved");
    });
});
