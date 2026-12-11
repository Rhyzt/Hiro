import { mapEntryKey, type LibraryMapEntry } from "./library";
import { remapChartIndexKey } from "./mapData";

// Pinned maps (Library sidebar → Pinned): a whole beatmapset, or single
// difficulties of it. A set with only some pinned difficulties is listed
// with just those.

// Filter id of the "Pinned" sidebar entry (never a real library id)
export const PINNED_LIBRARY_ID = "@pinned";

export interface PinnedMaps {
    // Set ids ("libraryId::folderName", see groupBeatmapSets)
    sets: string[];
    // mapEntryKey of single difficulties
    diffs: string[];
}

export const MAX_PINNED = 2000;

export function emptyPinnedMaps(): PinnedMaps {
    return { sets: [], diffs: [] };
}

export function setPinKey(entry: { libraryId: string; folderName: string }) {
    return `${entry.libraryId}::${entry.folderName}`;
}

function cleanList(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (out.length >= MAX_PINNED) break;
        if (typeof item !== "string" || !item.trim() || seen.has(item)) continue;
        seen.add(item);
        out.push(item);
    }
    return out;
}

export function parsePinnedMaps(raw: string | null): PinnedMaps {
    if (!raw) return emptyPinnedMaps();
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null) {
            return emptyPinnedMaps();
        }
        const rec = parsed as Record<string, unknown>;
        return { sets: cleanList(rec.sets), diffs: cleanList(rec.diffs) };
    } catch {
        return emptyPinnedMaps();
    }
}

export function serializePinnedMaps(pins: PinnedMaps): string {
    return JSON.stringify(pins);
}

export function isSetPinned(pins: PinnedMaps, setId: string): boolean {
    return pins.sets.includes(setId);
}

export function isDiffPinned(pins: PinnedMaps, entry: LibraryMapEntry): boolean {
    return (
        pins.diffs.includes(mapEntryKey(entry)) ||
        pins.sets.includes(setPinKey(entry))
    );
}

// Pinning a whole set replaces its single pinned difficulties
export function togglePinnedSet(
    pins: PinnedMaps,
    setId: string,
    setDiffs: readonly LibraryMapEntry[],
): PinnedMaps {
    if (pins.sets.includes(setId)) {
        return { ...pins, sets: pins.sets.filter((s) => s !== setId) };
    }
    const own = new Set(setDiffs.map(mapEntryKey));
    return {
        sets: [...pins.sets, setId].slice(-MAX_PINNED),
        diffs: pins.diffs.filter((d) => !own.has(d)),
    };
}

// A difficulty of a pinned set: unpinning it keeps the set's other
// difficulties pinned one by one
export function togglePinnedDiff(
    pins: PinnedMaps,
    entry: LibraryMapEntry,
    setDiffs: readonly LibraryMapEntry[],
): PinnedMaps {
    const key = mapEntryKey(entry);
    const setId = setPinKey(entry);
    if (pins.sets.includes(setId)) {
        const others = setDiffs
            .map(mapEntryKey)
            .filter((k) => k !== key && !pins.diffs.includes(k));
        return {
            sets: pins.sets.filter((s) => s !== setId),
            diffs: [...pins.diffs, ...others].slice(-MAX_PINNED),
        };
    }
    if (pins.diffs.includes(key)) {
        return { ...pins, diffs: pins.diffs.filter((d) => d !== key) };
    }
    return { ...pins, diffs: [...pins.diffs, key].slice(-MAX_PINNED) };
}

// The library entries shown under Pinned
export function pinnedEntries(
    maps: readonly LibraryMapEntry[],
    pins: PinnedMaps,
): LibraryMapEntry[] {
    if (pins.sets.length === 0 && pins.diffs.length === 0) return [];
    const sets = new Set(pins.sets);
    const diffs = new Set(pins.diffs);
    return maps.filter(
        (m) => sets.has(setPinKey(m)) || diffs.has(mapEntryKey(m)),
    );
}

// A set or difficulties deleted from Hiro: their pins go too
export function removePins(
    pins: PinnedMaps,
    setIds: readonly string[],
    diffKeys: readonly string[],
): PinnedMaps {
    const sets = pins.sets.filter((s) => !setIds.includes(s));
    const gone = new Set(diffKeys);
    const diffs = pins.diffs.filter((d) => !gone.has(d));
    if (sets.length === pins.sets.length && diffs.length === pins.diffs.length) {
        return pins;
    }
    return { sets, diffs };
}

// Chart `removedIndex` was cut out of the multi-chart file `mapPath`: its
// pin goes and the later charts of the file move down by one
export function shiftPinsAfterChartRemoval(
    pins: PinnedMaps,
    mapPath: string,
    removedIndex: number,
): PinnedMaps {
    let changed = false;
    const diffs: string[] = [];
    for (const key of pins.diffs) {
        const next = remapChartIndexKey(key, mapPath, removedIndex);
        if (next !== key) changed = true;
        if (next !== null) diffs.push(next);
    }
    return changed ? { ...pins, diffs } : pins;
}

// Drops pins whose maps are gone (deleted sets / difficulties); the same
// object when nothing changed. Only call with a complete library index.
export function prunePinnedMaps(
    pins: PinnedMaps,
    maps: readonly LibraryMapEntry[],
): PinnedMaps {
    if (pins.sets.length === 0 && pins.diffs.length === 0) return pins;
    const setIds = new Set<string>();
    const diffKeys = new Set<string>();
    for (const m of maps) {
        setIds.add(setPinKey(m));
        diffKeys.add(mapEntryKey(m));
    }
    const sets = pins.sets.filter((s) => setIds.has(s));
    const diffs = pins.diffs.filter((d) => diffKeys.has(d));
    if (sets.length === pins.sets.length && diffs.length === pins.diffs.length) {
        return pins;
    }
    return { sets, diffs };
}
