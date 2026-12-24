import type { ExplorerListRow, LibraryFilter } from "./library";

// Where the Library Explorer was when it closed, kept in memory so coming
// back from the editor (or Home) finds it the same. Everything in it may be
// gone by then: a missing set or row falls back to what the list shows.
export interface LibraryViewState {
    filter: LibraryFilter;
    expandedPackIds: ReadonlySet<string>;
    collapsedWhileSearching: ReadonlySet<string>;
    selectedSetId: string | null;
    selectedDiffKey: string | null;
    diffFilter: SetDiffFilter | null;
    scroll: LibraryScroll;
}

// Difficulty filter of the detail panel; it only applies to its own set
export interface SetDiffFilter {
    setId: string;
    query: string;
}

export interface LibraryScroll {
    scrollTop: number;
    // First row on screen: saving a map can reorder the list, so the
    // position follows this row and scrollTop is only the fallback
    anchor: { rowId: string; offset: number } | null;
}

export interface ExplorerRowPosition {
    row: ExplorerListRow;
    top: number;
    height: number;
}

export const LIBRARY_SCROLL_TOP: LibraryScroll = { scrollTop: 0, anchor: null };

function explorerRowId(row: ExplorerListRow): string {
    return row.kind === "pack" ? row.pack.id : row.set.id;
}

export function captureLibraryScroll(
    rows: readonly ExplorerRowPosition[],
    scrollTop: number,
): LibraryScroll {
    if (scrollTop <= 0) return LIBRARY_SCROLL_TOP;
    const first = rows.find((r) => r.top + r.height > scrollTop);
    return {
        scrollTop,
        anchor: first
            ? {
                  rowId: explorerRowId(first.row),
                  offset: scrollTop - first.top,
              }
            : null,
    };
}

export function restoreLibraryScroll(
    rows: readonly ExplorerRowPosition[],
    saved: LibraryScroll,
): number {
    const { anchor } = saved;
    const row = anchor
        ? rows.find((r) => explorerRowId(r.row) === anchor.rowId)
        : undefined;
    return Math.max(0, row && anchor ? row.top + anchor.offset : saved.scrollTop);
}
