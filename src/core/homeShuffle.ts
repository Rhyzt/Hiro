// Random map picking for the Home ambient background and background music.

export interface ShuffleCandidate {
    mapPath: string;
    libraryId: string;
    folderName: string;
}

export const SHUFFLE_HISTORY_SIZE = 12;
const PICK_ATTEMPTS = 8;

// Difficulties of the same beatmapset share a key so a set is not repeated
// just because another of its difficulties was rolled
export function shuffleSetKey(map: ShuffleCandidate): string {
    return `${map.libraryId}|${map.folderName || map.mapPath}`;
}

// Picks a random map, avoiding sets in `recentSetKeys` when possible.
// Uses a bounded number of rolls so huge libraries stay O(1).
export function pickRandomMap<T extends ShuffleCandidate>(
    maps: readonly T[],
    recentSetKeys: readonly string[],
    rng: () => number = Math.random,
): T | null {
    if (maps.length === 0) return null;
    const recent = new Set(recentSetKeys);
    let fallback: T | null = null;
    for (let i = 0; i < PICK_ATTEMPTS; i++) {
        const idx = Math.min(maps.length - 1, Math.floor(rng() * maps.length));
        const candidate = maps[idx];
        if (!recent.has(shuffleSetKey(candidate))) return candidate;
        fallback ??= candidate;
    }
    return fallback;
}

// Returns a new history with `key` appended, capped to `max` entries
export function pushShuffleHistory(
    history: readonly string[],
    key: string,
    max: number = SHUFFLE_HISTORY_SIZE,
): string[] {
    const next = history.filter((k) => k !== key);
    next.push(key);
    return next.length > max ? next.slice(next.length - max) : next;
}
