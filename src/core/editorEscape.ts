// What Esc does in the editor: one step back per press, the first that applies

export type EditorEscapeStep =
    | "exitCustomize"
    | "closeSelectionToolbar"
    | "showPlayfield"
    | "cancelRangeSelect"
    | "clearSelection"
    | "library";

export interface EditorEscapeState {
    customizing: boolean;
    selectionToolbarOpen: boolean;
    playfieldHidden: boolean;
    // Range select armed, or its first point already clicked
    rangeSelectPending: boolean;
    selectedCount: number;
    // The reference selection only counts while its pane is open: it can
    // outlive the pane, where nobody sees it
    referenceOpen: boolean;
    refSelectedCount: number;
}

export function editorEscapeStep(state: EditorEscapeState): EditorEscapeStep {
    if (state.customizing) return "exitCustomize";
    if (state.selectionToolbarOpen) return "closeSelectionToolbar";
    if (state.playfieldHidden) return "showPlayfield";
    if (state.rangeSelectPending) return "cancelRangeSelect";
    if (
        state.selectedCount > 0 ||
        (state.referenceOpen && state.refSelectedCount > 0)
    ) {
        return "clearSelection";
    }
    return "library";
}
