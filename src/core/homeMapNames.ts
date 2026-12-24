// Which name Home shows for a map: the set title or the difficulty name.

import type { LibraryMapEntry } from "./library";

export type HomeMapNameMode = "set" | "difficulty" | "smart";

export const HOME_MAP_NAME_MODES: readonly {
    id: HomeMapNameMode;
    label: string;
}[] = [
    { id: "set", label: "Set title" },
    { id: "difficulty", label: "Difficulty name" },
    { id: "smart", label: "Smart (difficulty name in packs)" },
];

export type PackCandidate = Pick<
    LibraryMapEntry,
    "title" | "artist" | "diffName" | "lengthMs" | "maxBpm"
>;

const PACK_TITLE =
    /\b(packs?|collections?|compilation|dans?|course|training|practice)\b/i;
const VARIOUS_ARTISTS = /^(various( artists?)?|v\.?\s?a\.?)$/i;
const NUMBER_ONLY_NAME = /^\W*\d+\W*$/;
// Values closer than this are the same song
const SONG_TOLERANCE = 0.02;
const MIN_SONGS_NAMED_PACK = 2;
const MIN_SONGS_UNNAMED_PACK = 4;

function countDistinct(values: number[]): number {
    const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
    let count = sorted.length > 0 ? 1 : 0;
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] > sorted[i - 1] * (1 + SONG_TOLERANCE)) count++;
    }
    return count;
}

// The library index does not store the audio file. Length x BPM barely changes
// between rates of one song but does between songs, so it tells them apart.
function estimateSongCount(entries: readonly PackCandidate[]): number {
    return Math.min(
        countDistinct(entries.map((e) => e.lengthMs ?? 0)),
        countDistinct(entries.map((e) => (e.lengthMs ?? 0) * e.maxBpm)),
    );
}

// `entries` are all the indexed difficulties of one set
export function isMapPack(entries: readonly PackCandidate[]): boolean {
    if (entries.length < 2) return false;
    // Parts of one song named "1", "2", "3": the number alone says nothing
    const numbered = entries.filter((e) =>
        NUMBER_ONLY_NAME.test(e.diffName),
    ).length;
    if (numbered * 2 > entries.length) return false;

    const songs = estimateSongCount(entries);
    const named =
        PACK_TITLE.test(entries[0].title) ||
        entries.some((e) => VARIOUS_ARTISTS.test(e.artist.trim()));
    if (named && songs >= MIN_SONGS_NAMED_PACK) return true;
    return songs >= MIN_SONGS_UNNAMED_PACK && songs * 2 >= entries.length;
}

// `setEntries` is empty for maps the library index does not know
export function showsDifficultyName(
    mode: HomeMapNameMode,
    setEntries: readonly PackCandidate[],
): boolean {
    if (mode === "smart") return isMapPack(setEntries);
    return mode === "difficulty";
}
