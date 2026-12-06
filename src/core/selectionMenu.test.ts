import { describe, expect, it } from "vitest";
import { selectionContextAction } from "./selectionMenu";

describe("selectionContextAction", () => {
    it("deletes the note under the pointer on a plain right-click", () => {
        expect(
            selectionContextAction({
                ctrlKey: false,
                overNote: true,
                selectedCount: 3,
            }),
        ).toBe("delete-note");
        expect(
            selectionContextAction({
                ctrlKey: false,
                overNote: true,
                selectedCount: 0,
            }),
        ).toBe("delete-note");
    });

    it("opens the toolbar on empty space only with a selection", () => {
        expect(
            selectionContextAction({
                ctrlKey: false,
                overNote: false,
                selectedCount: 2,
            }),
        ).toBe("open-toolbar");
        expect(
            selectionContextAction({
                ctrlKey: false,
                overNote: false,
                selectedCount: 0,
            }),
        ).toBe("none");
    });

    it("Ctrl+right-click opens the toolbar over notes and never deletes", () => {
        expect(
            selectionContextAction({
                ctrlKey: true,
                overNote: true,
                selectedCount: 1,
            }),
        ).toBe("open-toolbar");
        expect(
            selectionContextAction({
                ctrlKey: true,
                overNote: true,
                selectedCount: 0,
            }),
        ).toBe("none");
    });
});
