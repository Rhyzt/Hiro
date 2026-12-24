import { describe, expect, it } from "vitest";
import { editorEscapeStep, type EditorEscapeState } from "./editorEscape";

const IDLE: EditorEscapeState = {
    customizing: false,
    selectionToolbarOpen: false,
    playfieldHidden: false,
    rangeSelectPending: false,
    selectedCount: 0,
    referenceOpen: false,
    refSelectedCount: 0,
};

describe("editorEscapeStep", () => {
    it("goes to the Library with nothing open or selected", () => {
        expect(editorEscapeStep(IDLE)).toBe("library");
        expect(editorEscapeStep({ ...IDLE, referenceOpen: true })).toBe(
            "library",
        );
    });

    it("clears a selection in the map or in the reference first", () => {
        expect(editorEscapeStep({ ...IDLE, selectedCount: 3 })).toBe(
            "clearSelection",
        );
        expect(
            editorEscapeStep({
                ...IDLE,
                referenceOpen: true,
                refSelectedCount: 2,
            }),
        ).toBe("clearSelection");
    });

    it("ignores a reference selection left behind by a closed pane", () => {
        expect(editorEscapeStep({ ...IDLE, refSelectedCount: 2 })).toBe(
            "library",
        );
    });

    it("takes one step at a time, in order", () => {
        const state: EditorEscapeState = {
            customizing: true,
            selectionToolbarOpen: true,
            playfieldHidden: true,
            rangeSelectPending: true,
            selectedCount: 1,
            referenceOpen: true,
            refSelectedCount: 1,
        };
        expect(editorEscapeStep(state)).toBe("exitCustomize");
        state.customizing = false;
        expect(editorEscapeStep(state)).toBe("closeSelectionToolbar");
        state.selectionToolbarOpen = false;
        expect(editorEscapeStep(state)).toBe("showPlayfield");
        state.playfieldHidden = false;
        expect(editorEscapeStep(state)).toBe("cancelRangeSelect");
        state.rangeSelectPending = false;
        expect(editorEscapeStep(state)).toBe("clearSelection");
        state.selectedCount = 0;
        state.refSelectedCount = 0;
        expect(editorEscapeStep(state)).toBe("library");
    });
});
