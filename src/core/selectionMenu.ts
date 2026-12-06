// Right-click behaviour on the editor field.

export type SelectionContextAction = "open-toolbar" | "delete-note" | "none";

export interface SelectionContextInput {
    // Ctrl (or Cmd) held during the right-click
    ctrlKey: boolean;
    // A note is under the pointer
    overNote: boolean;
    selectedCount: number;
}

// Ctrl+right-click opens the selection toolbar anywhere (never deletes);
// plain right-click deletes the note under the pointer, or opens the toolbar
// on empty space. The toolbar only opens with an active selection.
export function selectionContextAction({
    ctrlKey,
    overNote,
    selectedCount,
}: SelectionContextInput): SelectionContextAction {
    const hasSelection = selectedCount > 0;
    if (ctrlKey) return hasSelection ? "open-toolbar" : "none";
    if (overNote) return "delete-note";
    return hasSelection ? "open-toolbar" : "none";
}
