import type { LibrarySource } from "./library";

// What Home and the Library Explorer offer when there are no charts:
// - "workspace-only": no folder added yet (Hiro Workspace is always listed)
// - "external-empty": folders were added, but no chart was found in them
export type LibraryEmptyState = "workspace-only" | "external-empty";

// Null when there are charts, or when it is too soon to tell (the saved index
// is still loading, or a scan is running)
export function libraryEmptyState({
    libraries,
    chartCount,
    loaded,
    scanning,
}: {
    libraries: readonly Pick<LibrarySource, "kind">[];
    chartCount: number;
    loaded: boolean;
    scanning: boolean;
}): LibraryEmptyState | null {
    if (chartCount > 0 || !loaded || scanning) return null;
    return libraries.some((lib) => lib.kind !== "hiro")
        ? "external-empty"
        : "workspace-only";
}
