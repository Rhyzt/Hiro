import { noteEnd, type Chart } from "./model";
import { relativePathInside } from "./openMap";

export type LibraryKind =
    | "osu-stable"
    | "osu-lazer"
    | "quaver"
    | "stepmania"
    | "hiro";
export const HIRO_LIBRARY_ID = "hiro-workspace";

export const EXTERNAL_LIBRARY_KINDS: readonly {
    kind: Exclude<LibraryKind, "hiro">;
    label: string;
    hint: string;
}[] = [
    {
        kind: "osu-stable",
        label: "osu! stable",
        hint: "Select your osu! Songs folder (reads osu!.db when available)",
    },
    {
        kind: "osu-lazer",
        label: "osu! lazer",
        hint: "Select your osu!lazer data folder (contains client.realm and files/)",
    },
    {
        kind: "quaver",
        label: "Quaver",
        hint: "Select your Quaver Songs folder (.qua charts)",
    },
    {
        kind: "stepmania",
        label: "StepMania / Etterna",
        hint: "Select your Songs folder (<Pack>/<Song>/*.sm and .ssc)",
    },
];

export interface LibrarySource {
    id: string;
    name: string;
    kind: LibraryKind;
    rootPath: string;
}

export interface LibraryMapEntry {
    libraryId: string;
    libraryName: string;
    libraryKind: LibraryKind;
    mapPath: string;
    folderName: string;
    title: string;
    titleUnicode: string;
    // StepMania / Etterna #SUBTITLE (absent when empty)
    subtitle?: string;
    artist: string;
    artistUnicode: string;
    mapper: string;
    diffName: string;
    keyCount: number;
    beatmapsetId?: number;
    minBpm: number;
    maxBpm: number;
    // Chart length in ms; missing when the scanner could not read it
    lengthMs?: number;
    backgroundFile?: string;
    modifiedMs: number;
    packName?: string;
    chartIndex?: number;
}

export interface BeatmapSetGroup {
    id: string;
    libraryId: string;
    libraryName: string;
    libraryKind: LibraryKind;
    folderName: string;
    beatmapsetId?: number;
    title: string;
    titleUnicode: string;
    subtitle?: string;
    artist: string;
    artistUnicode: string;
    mapper: string;
    minBpm: number;
    maxBpm: number;
    keyCounts: number[];
    latestModifiedMs: number;
    difficulties: LibraryMapEntry[];
    keyMask: number;
    titleLower: string;
    artistLower: string;
    mapperLower: string;
    baseSearchText: string;
    diffSearchTexts: string[];
    packName?: string;
}

export type KeymodeFilter = "all" | "10+" | number;
export type LibrarySortBy =
    | "title"
    | "artist"
    | "mapper"
    | "recent"
    | "bpm"
    | "random";

export interface LibraryFilter {
    query: string;
    libraryId: string | "all";
    keymode: KeymodeFilter;
    sortBy: LibrarySortBy;
}

export interface RecentMapEntry {
    mapPath: string;
    libraryId: string;
    libraryName: string;
    libraryKind: LibraryKind;
    title: string;
    artist: string;
    mapper: string;
    diffName: string;
    keyCount: number;
    openedAt: number;
    chartIndex?: number;
}

export const DEFAULT_LIBRARY_FILTER: LibraryFilter = {
    query: "",
    libraryId: "all",
    keymode: "all",
    sortBy: "title",
};

export function libraryKindLabel(kind: LibraryKind): string {
    switch (kind) {
        case "osu-stable":
            return "osu! stable";
        case "quaver":
            return "Quaver";
        case "stepmania":
            return "StepMania / Etterna";
        case "hiro":
            return "Hiro";
        case "osu-lazer":
            return "osu! lazer";
    }
}

export function mapEntryKey(entry: {
    mapPath: string;
    chartIndex?: number;
}): string {
    const base = normalizeRootForCompare(entry.mapPath);
    return entry.chartIndex !== undefined
        ? `${base}#${entry.chartIndex}`
        : base;
}

function isValidLibraryKind(value: unknown): value is LibraryKind {
    return (
        value === "osu-stable" ||
        value === "osu-lazer" ||
        value === "quaver" ||
        value === "stepmania" ||
        value === "hiro"
    );
}

function normalizeRootForCompare(path: string): string {
    const norm = path.replace(/\\/g, "/").replace(/\/+$/, "");
    return /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
}

export function folderBaseName(path: string): string {
    const clean = path.replace(/[\\/]+$/, "");
    const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
    return idx >= 0 ? clean.slice(idx + 1) : clean;
}

// Parses saved libraries from JSON, automatically migrating the legacy single
// `libraryRoot` key into an "osu-stable" entry when no list exists yet.
export function parseLibraries(
    raw: string | null,
    legacyRoot: string | null,
): LibrarySource[] {
    if (raw) {
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                const valid: LibrarySource[] = [];
                const seen = new Set<string>();
                for (const item of parsed) {
                    if (
                        item &&
                        typeof item === "object" &&
                        typeof item.id === "string" &&
                        typeof item.name === "string" &&
                        isValidLibraryKind(item.kind) &&
                        typeof item.rootPath === "string" &&
                        item.rootPath.trim() !== ""
                    ) {
                        const key = normalizeRootForCompare(item.rootPath);
                        if (seen.has(key)) continue;
                        seen.add(key);
                        valid.push({
                            id: item.id,
                            name: item.name,
                            kind: item.kind,
                            rootPath: item.rootPath,
                        });
                    }
                }
                return valid;
            }
        } catch {
            // Fall through to legacy migration
        }
    }

    if (legacyRoot && legacyRoot.trim() !== "") {
        return [
            {
                id: "osu-stable",
                name: "osu! stable",
                kind: "osu-stable",
                rootPath: legacyRoot,
            },
        ];
    }

    return [];
}

// Creates a new LibrarySource with a unique id, or returns null if that exact
// folder path is already registered.
export function createLibrarySource(
    existing: readonly LibrarySource[],
    rootPath: string,
    kind: LibraryKind = "osu-stable",
    customName?: string,
): LibrarySource | null {
    const trimmed = rootPath.trim();
    if (!trimmed) return null;

    const cmp = normalizeRootForCompare(trimmed);
    if (existing.some((lib) => normalizeRootForCompare(lib.rootPath) === cmp)) {
        return null;
    }

    const usedIds = new Set(existing.map((lib) => lib.id));
    let id: string = kind;
    let suffix = 2;
    while (usedIds.has(id)) {
        id = `${kind}-${suffix}`;
        suffix++;
    }

    const defaultName =
        existing.filter((lib) => lib.kind === kind).length === 0
            ? libraryKindLabel(kind)
            : `${libraryKindLabel(kind)} (${folderBaseName(trimmed) || suffix - 1})`;

    return {
        id,
        name: customName?.trim() || defaultName,
        kind,
        rootPath: trimmed,
    };
}

// Finds which configured library contains `filePath` and returns both the
// library and its relative path (used for backup directory resolution).
export function findLibraryForPath(
    libraries: readonly LibrarySource[],
    filePath: string,
): { library: LibrarySource; relativePath: string } | null {
    // Prefer the most specific (longest) root path if libraries are nested
    let best: { library: LibrarySource; relativePath: string } | null = null;
    for (const library of libraries) {
        const relativePath = relativePathInside(library.rootPath, filePath);
        if (relativePath === null) continue;
        if (!best || library.rootPath.length > best.library.rootPath.length) {
            best = { library, relativePath };
        }
    }
    return best;
}

// Groups individual .osu entries by (libraryId, folderName) into beatmapsets.
export function groupBeatmapSets(
    entries: readonly LibraryMapEntry[],
): BeatmapSetGroup[] {
    const groups = new Map<string, LibraryMapEntry[]>();
    for (const entry of entries) {
        const key = `${entry.libraryId}::${entry.folderName}`;
        const list = groups.get(key);
        if (list) list.push(entry);
        else groups.set(key, [entry]);
    }

    const sets: BeatmapSetGroup[] = [];
    for (const [id, rawDiffs] of groups) {
        const difficulties = [...rawDiffs].sort(
            (a, b) =>
                a.keyCount - b.keyCount ||
                a.diffName.localeCompare(b.diffName, undefined, {
                    numeric: true,
                    sensitivity: "base",
                }),
        );
        const beatmapsetId = difficulties.find(
            (d) => d.beatmapsetId !== undefined && d.beatmapsetId > 0,
        )?.beatmapsetId;

        const first = difficulties[0];
        const keySet = new Set<number>();
        let keyMask = 0;
        let minBpm = Infinity;
        let maxBpm = 0;
        let latestModifiedMs = 0;

        for (const d of difficulties) {
            keySet.add(d.keyCount);
            if (d.minBpm > 0) minBpm = Math.min(minBpm, d.minBpm);
            if (d.maxBpm > 0) maxBpm = Math.max(maxBpm, d.maxBpm);
            if (d.keyCount >= 1 && d.keyCount <= 18) {
                keyMask |= 1 << d.keyCount;
            }
            if (d.modifiedMs > latestModifiedMs) {
                latestModifiedMs = d.modifiedMs;
            }
        }

        sets.push({
            id,
            libraryId: first.libraryId,
            libraryName: first.libraryName,
            libraryKind: first.libraryKind,
            folderName: first.folderName,
            packName: first.packName,
            beatmapsetId,
            title: first.title,
            titleUnicode: first.titleUnicode,
            ...(first.subtitle ? { subtitle: first.subtitle } : {}),
            artist: first.artist,
            artistUnicode: first.artistUnicode,
            mapper: first.mapper,
            minBpm: Number.isFinite(minBpm) ? minBpm : 0,
            maxBpm,
            keyCounts: [...keySet].sort((a, b) => a - b),
            latestModifiedMs,
            difficulties,
            keyMask,
            titleLower: first.title.toLowerCase(),
            artistLower: first.artist.toLowerCase(),
            mapperLower: first.mapper.toLowerCase(),
            baseSearchText: [
                first.title,
                first.titleUnicode,
                first.subtitle ?? "",
                first.artist,
                first.artistUnicode,
                first.mapper,
                first.folderName,
                first.libraryName,
                first.packName ?? "",
            ]
                .join(" ")
                .toLowerCase(),
            diffSearchTexts: difficulties.map((d) =>
                `${d.diffName} ${d.keyCount}k`.toLowerCase(),
            ),
        });
    }

    return sets;
}

const HIGH_KEYS_MASK = ((1 << 19) - 1) ^ ((1 << 10) - 1); // bits 10..18

function compareStrings(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function seededHash(value: string, seed: number): number {
    let h = (2166136261 ^ seed) >>> 0;
    for (let i = 0; i < value.length; i++) {
        h ^= value.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995) >>> 0;
    h ^= h >>> 15;
    return h >>> 0;
}

export function nextRandomSeed(prev: number = 0): number {
    const candidate = (Math.floor(Math.random() * 0x7fffffff) + 1) >>> 0;
    return candidate === prev ? (candidate + 1) >>> 0 : candidate;
}

export function sortBeatmapSets(
    sets: readonly BeatmapSetGroup[],
    sortBy: LibrarySortBy,
    randomSeed: number = 0,
): BeatmapSetGroup[] {
    if (sortBy === "random") {
        const keyed = sets.map((set) => ({
            set,
            hash: seededHash(set.id, randomSeed),
        }));
        keyed.sort(
            (a, b) => a.hash - b.hash || compareStrings(a.set.id, b.set.id),
        );
        return keyed.map((k) => k.set);
    }

    const sorted = [...sets];
    sorted.sort((a, b) => {
        switch (sortBy) {
            case "artist":
                return (
                    compareStrings(a.artistLower, b.artistLower) ||
                    compareStrings(a.titleLower, b.titleLower)
                );
            case "mapper":
                return (
                    compareStrings(a.mapperLower, b.mapperLower) ||
                    compareStrings(a.titleLower, b.titleLower)
                );
            case "recent":
                return (
                    b.latestModifiedMs - a.latestModifiedMs ||
                    compareStrings(a.titleLower, b.titleLower)
                );
            case "bpm":
                return (
                    b.maxBpm - a.maxBpm ||
                    compareStrings(a.titleLower, b.titleLower)
                );
            case "title":
            default:
                return (
                    compareStrings(a.titleLower, b.titleLower) ||
                    compareStrings(a.artistLower, b.artistLower)
                );
        }
    });
    return sorted;
}

function matchesKeymode(keyCount: number, filter: KeymodeFilter): boolean {
    if (filter === "all") return true;
    if (filter === "10+") return keyCount >= 10;
    return keyCount === filter;
}

function searchTokens(query: string): string[] {
    return query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 0);
}

export function filterBeatmapSets(
    sets: readonly BeatmapSetGroup[],
    filter: Pick<LibraryFilter, "query" | "libraryId" | "keymode">,
): BeatmapSetGroup[] {
    const tokens = searchTokens(filter.query);
    const hasTokens = tokens.length > 0;
    const km = filter.keymode;
    const singleKeyBit = typeof km === "number" ? 1 << km : 0;

    const matched: BeatmapSetGroup[] = [];
    for (const set of sets) {
        if (filter.libraryId !== "all" && set.libraryId !== filter.libraryId) {
            continue;
        }

        // Fast bitmask reject before touching set.difficulties
        let allDiffsMatch = true;
        if (km === "10+") {
            if ((set.keyMask & HIGH_KEYS_MASK) === 0) continue;
            allDiffsMatch = (set.keyMask & ~HIGH_KEYS_MASK) === 0;
        } else if (km !== "all") {
            if ((set.keyMask & singleKeyBit) === 0) continue;
            allDiffsMatch = set.keyMask === singleKeyBit;
        }

        let diffs = set.difficulties;
        let diffTexts = set.diffSearchTexts;
        if (!allDiffsMatch) {
            const nextDiffs: LibraryMapEntry[] = [];
            const nextTexts: string[] = [];
            for (let i = 0; i < set.difficulties.length; i++) {
                if (matchesKeymode(set.difficulties[i].keyCount, km)) {
                    nextDiffs.push(set.difficulties[i]);
                    nextTexts.push(set.diffSearchTexts[i]);
                }
            }
            if (nextDiffs.length === 0) continue;
            diffs = nextDiffs;
            diffTexts = nextTexts;
        }

        if (hasTokens) {
            let ok = true;
            for (const tok of tokens) {
                if (set.baseSearchText.includes(tok)) continue;
                let inDiff = false;
                for (const dt of diffTexts) {
                    if (dt.includes(tok)) {
                        inDiff = true;
                        break;
                    }
                }
                if (!inDiff) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;
        }

        matched.push(
            allDiffsMatch
                ? set
                : { ...set, difficulties: diffs, diffSearchTexts: diffTexts },
        );
    }

    return matched;
}

// Difficulties of a set the library search is about: the ones with the words
// that are not in the song itself (every word, or any of them when no
// difficulty has them all: filterBeatmapSets accepts those sets too). Null
// when the search does not single out any.
export function matchingDifficultyKeys(
    set: BeatmapSetGroup,
    query: string,
): ReadonlySet<string> | null {
    const tokens = searchTokens(query).filter(
        (tok) => !set.baseSearchText.includes(tok),
    );
    if (tokens.length === 0) return null;
    const keysWhere = (matches: (text: string) => boolean) =>
        new Set(
            set.difficulties
                .filter((_, i) => matches(set.diffSearchTexts[i]))
                .map(mapEntryKey),
        );
    const all = keysWhere((text) => tokens.every((tok) => text.includes(tok)));
    if (all.size > 0) return all;
    const any = keysWhere((text) => tokens.some((tok) => text.includes(tok)));
    return any.size > 0 ? any : null;
}

// Difficulty selected when a set is: the first one the search matches
export function defaultDifficulty(
    set: BeatmapSetGroup,
    query: string,
): LibraryMapEntry | null {
    const keys = matchingDifficultyKeys(set, query);
    return (
        set.difficulties.find((d) => keys?.has(mapEntryKey(d))) ??
        set.difficulties[0] ??
        null
    );
}

// Sets with more difficulties than this get their own difficulty filter
export const DIFF_FILTER_MIN_DIFFS = 8;

// Difficulties with every word of that filter (null: nothing typed)
export function filteredDifficultyKeys(
    set: BeatmapSetGroup,
    query: string,
): ReadonlySet<string> | null {
    const tokens = searchTokens(query);
    if (tokens.length === 0) return null;
    return new Set(
        set.difficulties
            .filter((_, i) =>
                tokens.every((tok) => set.diffSearchTexts[i].includes(tok)),
            )
            .map(mapEntryKey),
    );
}

// Matching difficulties on top, the rest below; each part keeps its order
export function matchesFirst(
    difficulties: LibraryMapEntry[],
    keys: ReadonlySet<string> | null,
): LibraryMapEntry[] {
    if (!keys || keys.size === 0) return difficulties;
    const isMatch = (d: LibraryMapEntry) => keys.has(mapEntryKey(d));
    return [
        ...difficulties.filter(isMatch),
        ...difficulties.filter((d) => !isMatch(d)),
    ];
}

export function filterAndSortSets(
    sets: readonly BeatmapSetGroup[],
    filter: LibraryFilter,
    randomSeed: number = 0,
): BeatmapSetGroup[] {
    return sortBeatmapSets(
        filterBeatmapSets(sets, filter),
        filter.sortBy,
        randomSeed,
    );
}

// Placeholder shown while a chart's length is unknown
export const UNKNOWN_LENGTH_LABEL = "??:??";

// "m:ss" (or "h:mm:ss" past one hour); unknown lengths show "??:??"
export function formatChartLength(lengthMs: number | undefined): string {
    if (lengthMs === undefined || !Number.isFinite(lengthMs) || lengthMs <= 0) {
        return UNKNOWN_LENGTH_LABEL;
    }
    const totalSec = Math.round(lengthMs / 1000);
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    const ss = String(seconds).padStart(2, "0");
    return hours > 0
        ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}`
        : `${minutes}:${ss}`;
}

export function formatBpmRange(minBpm: number, maxBpm: number): string {
    if (maxBpm <= 0) return "— BPM";
    const lo = Math.round(minBpm);
    const hi = Math.round(maxBpm);
    return lo === hi || lo <= 0 ? `${hi} BPM` : `${lo}–${hi} BPM`;
}

export function parseRecentMaps(raw: string | null): RecentMapEntry[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (item): item is RecentMapEntry =>
                item &&
                typeof item === "object" &&
                typeof item.mapPath === "string" &&
                typeof item.libraryId === "string" &&
                typeof item.libraryName === "string" &&
                isValidLibraryKind(item.libraryKind) &&
                typeof item.title === "string" &&
                typeof item.artist === "string" &&
                typeof item.mapper === "string" &&
                typeof item.diffName === "string" &&
                typeof item.keyCount === "number" &&
                typeof item.openedAt === "number",
        );
    } catch {
        return [];
    }
}

export const MAX_RECENT_MAPS = 20;

export function recordRecentMap(
    recents: readonly RecentMapEntry[],
    entry: RecentMapEntry,
    maxItems: number = MAX_RECENT_MAPS,
): RecentMapEntry[] {
    const key = mapEntryKey(entry);
    const rest = recents.filter((r) => mapEntryKey(r) !== key);
    return [entry, ...rest].slice(0, maxItems);
}

// Removes every recent entry whose mapEntryKey is in `keys`.
export function removeRecentMaps(
    recents: readonly RecentMapEntry[],
    keys: Iterable<string>,
): RecentMapEntry[] {
    const drop = new Set(keys);
    if (drop.size === 0) return [...recents];
    return recents.filter((r) => !drop.has(mapEntryKey(r)));
}

export interface RecentMapGroup {
    id: string;
    libraryId: string;
    libraryName: string;
    libraryKind: LibraryKind;
    title: string;
    artist: string;
    mapper: string;
    // Most recently opened first
    entries: RecentMapEntry[];
}

function parentDirForCompare(path: string): string {
    const norm = normalizeRootForCompare(path);
    const idx = norm.lastIndexOf("/");
    return idx >= 0 ? norm.slice(0, idx) : norm;
}

// Groups recent difficulties by beatmapset, keeping MRU order for both groups
// and their entries. `folderNameFor` resolves the indexed set folder when the
// entry is known to the library index. osu!lazer files live in hashed folders,
// so unindexed lazer entries fall back to title + artist.
export function groupRecentMaps(
    recents: readonly RecentMapEntry[],
    folderNameFor?: (entry: RecentMapEntry) => string | undefined,
): RecentMapGroup[] {
    const groups = new Map<string, RecentMapGroup>();
    for (const entry of recents) {
        const folder = folderNameFor?.(entry);
        const setKey = folder
            ? `folder:${folder.toLowerCase()}`
            : entry.libraryKind === "osu-lazer"
              ? `meta:${entry.title.toLowerCase()}|${entry.artist.toLowerCase()}`
              : `dir:${parentDirForCompare(entry.mapPath)}`;
        const id = `${entry.libraryId}::${setKey}`;
        const group = groups.get(id);
        if (group) {
            group.entries.push(entry);
        } else {
            groups.set(id, {
                id,
                libraryId: entry.libraryId,
                libraryName: entry.libraryName,
                libraryKind: entry.libraryKind,
                title: entry.title,
                artist: entry.artist,
                mapper: entry.mapper,
                entries: [entry],
            });
        }
    }
    return [...groups.values()];
}

// Ensures the built-in Hiro Workspace library is always present and points
// to Hiro's current app-data maps directory.
export function ensureHiroLibrary(
    existing: readonly LibrarySource[],
    hiroMapsRoot: string,
): LibrarySource[] {
    const trimmed = hiroMapsRoot.trim();
    if (!trimmed) return [...existing];

    const hiroEntry: LibrarySource = {
        id: HIRO_LIBRARY_ID,
        name: "Hiro Workspace",
        kind: "hiro",
        rootPath: trimmed,
    };

    const rest = existing.filter(
        (lib) =>
            lib.id !== HIRO_LIBRARY_ID &&
            lib.kind !== "hiro" &&
            normalizeRootForCompare(lib.rootPath) !==
                normalizeRootForCompare(trimmed),
    );
    return [hiroEntry, ...rest];
}

// Builds a LibraryMapEntry from an open Chart so newly imported or created
// maps appear in the Library Explorer immediately without a full rescan.
export function chartToLibraryEntry(
    library: LibrarySource,
    mapPath: string,
    folderName: string,
    chart: Chart,
    modifiedMs: number = Date.now(),
): LibraryMapEntry {
    let minBpm = Infinity;
    let maxBpm = 0;
    for (const tp of chart.timingPoints) {
        if (Number.isFinite(tp.bpm) && tp.bpm > 0) {
            if (tp.bpm < minBpm) minBpm = tp.bpm;
            if (tp.bpm > maxBpm) maxBpm = tp.bpm;
        }
    }
    // Same meaning as the scanner's length: end of the latest note
    let lengthMs = 0;
    for (const note of chart.notes) {
        const end = noteEnd(note);
        if (end > lengthMs) lengthMs = end;
    }
    return {
        libraryId: library.id,
        libraryName: library.name,
        libraryKind: library.kind,
        mapPath,
        folderName,
        ...(lengthMs > 0 ? { lengthMs } : {}),
        ...libraryNames(chart.metadata, folderName),
        mapper: chart.metadata.mapper,
        diffName: chart.metadata.diffName,
        keyCount: chart.keyCount,
        minBpm: Number.isFinite(minBpm) ? minBpm : 0,
        maxBpm,
        backgroundFile: chart.backgroundFile,
        modifiedMs,
    };
}

// Title / artist fields of a library entry, chosen like the Rust scanners:
// .osu keeps its romanised + Unicode pair; .sm / .ssc show the
// transliterated tag when there is one and keep #TITLE / #ARTIST as Unicode
function libraryNames(
    m: Chart["metadata"],
    folderName: string,
): Pick<
    LibraryMapEntry,
    "title" | "titleUnicode" | "subtitle" | "artist" | "artistUnicode"
> {
    const pick = (translit: string | undefined, raw: string) => {
        const shown = translit || raw;
        return { shown, unicode: shown !== raw ? raw : "" };
    };
    const title = pick(m.titleTranslit, m.title);
    const artist = pick(m.artistTranslit, m.artist);
    const subtitle = m.subtitleTranslit || m.subtitle || "";
    return {
        title: title.shown || folderName,
        titleUnicode: m.titleUnicode ?? title.unicode,
        ...(subtitle ? { subtitle } : {}),
        artist: artist.shown,
        artistUnicode: m.artistUnicode ?? artist.unicode,
    };
}

export function upsertLibraryMap(
    maps: readonly LibraryMapEntry[],
    entry: LibraryMapEntry,
): LibraryMapEntry[] {
    const key = mapEntryKey(entry);
    const idx = maps.findIndex((m) => mapEntryKey(m) === key);
    if (idx === -1) return [entry, ...maps];
    const next = [...maps];
    next[idx] = entry;
    return next;
}

// Every listed difficulty of a set's folder: a set on screen only has the ones
// the keymode filter lets through
export function librarySetMaps(
    maps: readonly LibraryMapEntry[],
    libraryId: string,
    folderName: string,
): LibraryMapEntry[] {
    const targetFolder = folderName.toLowerCase();
    return maps.filter(
        (m) =>
            m.libraryId === libraryId &&
            m.folderName.toLowerCase() === targetFolder,
    );
}

export function removeLibrarySetMaps(
    maps: readonly LibraryMapEntry[],
    libraryId: string,
    folderName: string,
): LibraryMapEntry[] {
    const inSet = new Set(librarySetMaps(maps, libraryId, folderName));
    return maps.filter((m) => !inSet.has(m));
}

export function removeLibraryMapByPath(
    maps: readonly LibraryMapEntry[],
    mapPath: string,
): LibraryMapEntry[] {
    const key = normalizeRootForCompare(mapPath);
    return maps.filter((m) => normalizeRootForCompare(m.mapPath) !== key);
}

const SINGLE_DELETE_EXTENSIONS = [".osu", ".qua", ".sm", ".ssc"];

// A difficulty can be deleted on its own while its set keeps another one:
// .osu / .qua lose their file, .sm / .ssc charts are cut out of theirs
export function canDeleteDifficultyAlone(
    set: Pick<BeatmapSetGroup, "libraryKind" | "difficulties">,
    diff: Pick<LibraryMapEntry, "mapPath">,
): boolean {
    if (set.libraryKind === "osu-lazer" || set.difficulties.length < 2) {
        return false;
    }
    const lower = diff.mapPath.toLowerCase();
    return SINGLE_DELETE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

// After chart `chartIndex` was cut out of a multi-chart file: drops its entry
// and moves the later charts of that file down by one
export function removeChartFromEntries<
    T extends { mapPath: string; chartIndex?: number },
>(entries: readonly T[], mapPath: string, chartIndex: number): T[] {
    const key = normalizeRootForCompare(mapPath);
    const out: T[] = [];
    for (const entry of entries) {
        if (
            entry.chartIndex === undefined ||
            normalizeRootForCompare(entry.mapPath) !== key
        ) {
            out.push(entry);
        } else if (entry.chartIndex > chartIndex) {
            out.push({ ...entry, chartIndex: entry.chartIndex - 1 });
        } else if (entry.chartIndex < chartIndex) {
            out.push(entry);
        }
    }
    return out;
}

export function removeRecentMapsByPaths(
    recent: readonly RecentMapEntry[],
    removedPaths: readonly string[],
): RecentMapEntry[] {
    const removedKeys = new Set(
        removedPaths.map((p) => normalizeRootForCompare(p)),
    );
    return recent.filter(
        (r) => !removedKeys.has(normalizeRootForCompare(r.mapPath)),
    );
}

export interface PackGroup {
    id: string;
    libraryId: string;
    libraryName: string;
    libraryKind: LibraryKind;
    packName: string;
    packNameLower: string;
    sets: BeatmapSetGroup[];
    chartCount: number;
    keyCounts: number[];
    latestModifiedMs: number;
    maxBpm: number;
    coverMapPath: string | null;
}

export type ExplorerListRow =
    | { kind: "pack"; pack: PackGroup; expanded: boolean }
    | {
          kind: "set";
          set: BeatmapSetGroup;
          packId?: string;
          packName?: string;
          indented: boolean;
      };

export function packGroupId(libraryId: string, packName: string): string {
    return `${libraryId}::pack::${packName.trim().toLowerCase()}`;
}

// Builds the flat virtualizable row list, grouping sets that belong to a pack
// (e.g. StepMania / Etterna) under collapsible pack headers when enabled.
export function buildExplorerRows(
    sets: readonly BeatmapSetGroup[],
    options: {
        groupByPack: boolean;
        expandedPackIds: ReadonlySet<string>;
        autoExpandAll: boolean;
        collapsedWhileSearching?: ReadonlySet<string>;
        sortBy: LibrarySortBy;
        randomSeed: number;
    },
): ExplorerListRow[] {
    if (!options.groupByPack) {
        return sets.map((set) => ({
            kind: "set",
            set,
            indented: false,
        }));
    }

    const packMap = new Map<string, PackGroup>();
    const standalone: BeatmapSetGroup[] = [];

    for (const set of sets) {
        const rawPack = set.packName?.trim();
        if (!rawPack) {
            standalone.push(set);
            continue;
        }
        const id = packGroupId(set.libraryId, rawPack);
        let pack = packMap.get(id);
        if (!pack) {
            pack = {
                id,
                libraryId: set.libraryId,
                libraryName: set.libraryName,
                libraryKind: set.libraryKind,
                packName: rawPack,
                packNameLower: rawPack.toLowerCase(),
                sets: [],
                chartCount: 0,
                keyCounts: [],
                latestModifiedMs: 0,
                maxBpm: 0,
                coverMapPath: set.difficulties[0]?.mapPath ?? null,
            };
            packMap.set(id, pack);
        }
        pack.sets.push(set);
        pack.chartCount += set.difficulties.length;
        if (set.latestModifiedMs > pack.latestModifiedMs) {
            pack.latestModifiedMs = set.latestModifiedMs;
        }
        if (set.maxBpm > pack.maxBpm) {
            pack.maxBpm = set.maxBpm;
        }
        if (!pack.coverMapPath && set.difficulties[0]?.mapPath) {
            pack.coverMapPath = set.difficulties[0].mapPath;
        }
    }

    if (packMap.size === 0) {
        return sets.map((set) => ({
            kind: "set",
            set,
            indented: false,
        }));
    }

    const packs = [...packMap.values()];
    for (const pack of packs) {
        const keySet = new Set<number>();
        for (const s of pack.sets) {
            for (const k of s.keyCounts) keySet.add(k);
        }
        pack.keyCounts = [...keySet].sort((a, b) => a - b);
    }

    if (options.sortBy === "random") {
        type TopItem =
            | { kind: "pack"; id: string; pack: PackGroup }
            | { kind: "set"; id: string; set: BeatmapSetGroup };

        const topItems: TopItem[] = [
            ...packs.map((pack) => ({
                kind: "pack" as const,
                id: pack.id,
                pack,
            })),
            ...standalone.map((set) => ({
                kind: "set" as const,
                id: set.id,
                set,
            })),
        ];

        const keyed = topItems.map((item) => ({
            item,
            hash: seededHash(item.id, options.randomSeed),
        }));
        keyed.sort(
            (a, b) => a.hash - b.hash || compareStrings(a.item.id, b.item.id),
        );

        const rows: ExplorerListRow[] = [];
        for (const { item } of keyed) {
            if (item.kind === "pack") {
                const { pack } = item;
                const expanded = options.autoExpandAll
                    ? !(options.collapsedWhileSearching?.has(pack.id) ?? false)
                    : options.expandedPackIds.has(pack.id);
                rows.push({ kind: "pack", pack, expanded });
                if (expanded) {
                    for (const set of pack.sets) {
                        rows.push({
                            kind: "set",
                            set,
                            packId: pack.id,
                            packName: pack.packName,
                            indented: true,
                        });
                    }
                }
            } else {
                rows.push({ kind: "set", set: item.set, indented: false });
            }
        }
        return rows;
    }

    if (options.sortBy === "recent") {
        packs.sort(
            (a, b) =>
                b.latestModifiedMs - a.latestModifiedMs ||
                compareStrings(a.packNameLower, b.packNameLower),
        );
    } else if (options.sortBy === "bpm") {
        packs.sort(
            (a, b) =>
                b.maxBpm - a.maxBpm ||
                compareStrings(a.packNameLower, b.packNameLower),
        );
    } else {
        packs.sort((a, b) =>
            a.packName.localeCompare(b.packName, undefined, {
                numeric: true,
                sensitivity: "base",
            }),
        );
    }

    const rows: ExplorerListRow[] = [];
    for (const pack of packs) {
        const expanded = options.autoExpandAll
            ? !(options.collapsedWhileSearching?.has(pack.id) ?? false)
            : options.expandedPackIds.has(pack.id);
        rows.push({ kind: "pack", pack, expanded });
        if (expanded) {
            for (const set of pack.sets) {
                rows.push({
                    kind: "set",
                    set,
                    packId: pack.id,
                    packName: pack.packName,
                    indented: true,
                });
            }
        }
    }

    for (const set of standalone) {
        rows.push({ kind: "set", set, indented: false });
    }

    return rows;
}

// Applies a rescan of `scannedIds` to the library list as it is *now*.
// `snapshot` is the list when the scan started: sets imported while it ran
// (in `current`, not in `snapshot`) are kept, and sets deleted while it ran
// (in `snapshot`, gone from `current`) stay deleted even if the scanner still
// saw them. Libraries that were not scanned come from `current` untouched.
export function mergeRescannedLibraries(
    snapshot: readonly LibraryMapEntry[],
    current: readonly LibraryMapEntry[],
    rescanned: readonly LibraryMapEntry[],
    scannedIds: ReadonlySet<string>,
): LibraryMapEntry[] {
    const keyOf = (m: LibraryMapEntry) => `${m.libraryId}::${mapEntryKey(m)}`;
    const snapshotKeys = new Set<string>();
    for (const m of snapshot) {
        if (scannedIds.has(m.libraryId)) snapshotKeys.add(keyOf(m));
    }
    const currentKeys = new Set<string>();
    const addedDuringScan: LibraryMapEntry[] = [];
    for (const m of current) {
        if (!scannedIds.has(m.libraryId)) continue;
        const key = keyOf(m);
        currentKeys.add(key);
        if (!snapshotKeys.has(key)) addedDuringScan.push(m);
    }

    const out: LibraryMapEntry[] = current.filter(
        (m) => !scannedIds.has(m.libraryId),
    );
    const outKeys = new Set<string>();
    for (const m of rescanned) {
        const key = keyOf(m);
        const deletedDuringScan = snapshotKeys.has(key) && !currentKeys.has(key);
        if (deletedDuringScan || outKeys.has(key)) continue;
        outKeys.add(key);
        out.push(m);
    }
    for (const m of addedDuringScan) {
        const key = keyOf(m);
        if (outKeys.has(key)) continue;
        outKeys.add(key);
        out.push(m);
    }
    return out;
}

export function computeLibraryDelta(
    previous: readonly LibraryMapEntry[],
    next: readonly LibraryMapEntry[],
    scopedLibraryIds?: ReadonlySet<string>,
): { added: number; removed: number } {
    const prevKeys = new Set<string>();
    for (const m of previous) {
        if (scopedLibraryIds && !scopedLibraryIds.has(m.libraryId)) continue;
        prevKeys.add(`${m.libraryId}::${mapEntryKey(m)}`);
    }

    const nextKeys = new Set<string>();
    for (const m of next) {
        if (scopedLibraryIds && !scopedLibraryIds.has(m.libraryId)) continue;
        nextKeys.add(`${m.libraryId}::${mapEntryKey(m)}`);
    }

    let added = 0;
    for (const key of nextKeys) {
        if (!prevKeys.has(key)) added++;
    }

    let removed = 0;
    for (const key of prevKeys) {
        if (!nextKeys.has(key)) removed++;
    }

    return { added, removed };
}

// Map files that are new in `next` or whose modification time changed since
// `previous` (one entry per file, even for multi-chart .sm/.ssc files).
// Used to refresh Library thumbnails after a rescan.
export function changedLibraryMapPaths(
    previous: readonly LibraryMapEntry[],
    next: readonly LibraryMapEntry[],
): string[] {
    const prevModified = new Map<string, number>();
    for (const m of previous) {
        prevModified.set(m.mapPath.toLowerCase(), m.modifiedMs);
    }
    const seen = new Set<string>();
    const changed: string[] = [];
    for (const m of next) {
        const key = m.mapPath.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        if (prevModified.get(key) !== m.modifiedMs) changed.push(m.mapPath);
    }
    return changed;
}
