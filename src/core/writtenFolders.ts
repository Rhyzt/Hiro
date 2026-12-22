import type { LibraryKind, LibrarySource } from "./library";
import { relativePathInside } from "./openMap";

// Song folders Hiro wrote to in libraries read from the game's own database
// (quaver.db, Etterna's cache.db). The game updates it later, so until then a
// scan reads these folders from disk. Per library id: folder relative to the
// library root -> when Hiro last wrote to it (ms).
export type WrittenFolders = Readonly<
    Record<string, Readonly<Record<string, number>>>
>;

const DB_LIBRARY_KINDS: ReadonlySet<LibraryKind> = new Set<LibraryKind>([
    "quaver",
    "stepmania",
]);

// Per library; the oldest ones go first
export const MAX_WRITTEN_FOLDERS = 2000;

export function parseWrittenFolders(raw: string | null): WrittenFolders {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (
            typeof parsed !== "object" ||
            parsed === null ||
            Array.isArray(parsed)
        ) {
            return {};
        }
        const out: Record<string, Record<string, number>> = {};
        for (const [libraryId, folders] of Object.entries(parsed)) {
            if (typeof folders !== "object" || folders === null) continue;
            const valid = Object.entries(folders).filter(
                (e): e is [string, number] =>
                    e[0] !== "" &&
                    typeof e[1] === "number" &&
                    Number.isFinite(e[1]),
            );
            if (valid.length > 0) out[libraryId] = Object.fromEntries(valid);
        }
        return out;
    } catch {
        return {};
    }
}

// Charts Hiro created, saved, edited or deleted. The same object when the
// library does not need it.
export function recordWrittenMaps(
    folders: WrittenFolders,
    library: Pick<LibrarySource, "id" | "kind" | "rootPath">,
    mapPaths: readonly string[],
    nowMs: number,
): WrittenFolders {
    if (!DB_LIBRARY_KINDS.has(library.kind)) return folders;
    const written = new Set<string>();
    for (const mapPath of mapPaths) {
        const relative = relativePathInside(library.rootPath, mapPath);
        const slash = relative?.lastIndexOf("/") ?? -1;
        if (relative !== null && slash > 0) {
            written.add(relative.slice(0, slash));
        }
    }
    if (written.size === 0) return folders;
    const next = { ...folders[library.id] };
    for (const folder of written) next[folder] = nowMs;
    const entries = Object.entries(next);
    return {
        ...folders,
        [library.id]:
            entries.length > MAX_WRITTEN_FOLDERS
                ? Object.fromEntries(
                      entries
                          .sort((a, b) => b[1] - a[1])
                          .slice(0, MAX_WRITTEN_FOLDERS),
                  )
                : next,
    };
}

// The game's database has what these folders hold again. Folders written
// since the scan started stay.
export function forgetSettledFolders(
    folders: WrittenFolders,
    settled: Readonly<Record<string, readonly string[]>>,
    scanStartedMs: number,
): WrittenFolders {
    let next: Record<string, Readonly<Record<string, number>>> | null = null;
    for (const [libraryId, names] of Object.entries(settled)) {
        const known = folders[libraryId];
        if (known === undefined || names.length === 0) continue;
        const gone = new Set(
            names.filter((name) => known[name] < scanStartedMs),
        );
        if (gone.size === 0) continue;
        next ??= { ...folders };
        next[libraryId] = Object.fromEntries(
            Object.entries(known).filter(([name]) => !gone.has(name)),
        );
    }
    return next ?? folders;
}

export function forgetLibraryFolders(
    folders: WrittenFolders,
    libraryId: string,
): WrittenFolders {
    if (!(libraryId in folders)) return folders;
    const { [libraryId]: _removed, ...rest } = folders;
    return rest;
}
