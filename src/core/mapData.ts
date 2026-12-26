import { parseCheckPrefsStore, type MapCheckPrefs } from "./checks";
import { relativePathInside } from "./openMap";
import {
    normalizeMapSectionKey,
    parseSectionStore,
    type ChartSection,
} from "./sections";
import { parseMapAudioOffsetStore } from "./settings";
import {
    emptyUsageTotals,
    parseUsageTotals,
    parseWorkTimeStore,
    type UsageTotals,
    type WorkTimeStore,
} from "./workTimer";

// Per-map data Hiro keeps outside the chart files (map-data.json in the app
// data folder). Every slice is keyed by the map path, normalized with forward
// slashes and a lowercase drive letter, plus "#chartIndex" for multi-chart
// .sm / .ssc entries (audio offsets are per file and never carry the index).

export const MAP_DATA_VERSION = 1;

export interface MapData {
    sections: Record<string, ChartSection[]>;
    checkPrefs: Record<string, MapCheckPrefs>;
    audioOffsets: Record<string, number>;
    workTime: WorkTimeStore;
    // App-wide time totals (not per map: never pruned)
    usage: UsageTotals;
}

export function emptyMapData(): MapData {
    return {
        sections: {},
        checkPrefs: {},
        audioOffsets: {},
        workTime: {},
        usage: emptyUsageTotals(),
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Each slice goes through the parser it already had in localStorage, so a
// damaged entry is dropped exactly as before. null: not a valid map data file.
export function parseMapDataFile(raw: string): MapData | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!isRecord(parsed) || parsed.version !== MAP_DATA_VERSION) return null;
    const slice = (value: unknown): string | null =>
        isRecord(value) ? JSON.stringify(value) : null;
    return {
        sections: parseSectionStore(slice(parsed.sections)),
        checkPrefs: parseCheckPrefsStore(slice(parsed.checkPrefs)),
        audioOffsets: parseMapAudioOffsetStore(slice(parsed.audioOffsets)),
        workTime: parseWorkTimeStore(slice(parsed.workTime)),
        // Files written before the totals existed start them at zero
        usage: parseUsageTotals(parsed.usage),
    };
}

export function serializeMapDataFile(data: MapData): string {
    return JSON.stringify({
        version: MAP_DATA_VERSION,
        sections: data.sections,
        checkPrefs: data.checkPrefs,
        audioOffsets: data.audioOffsets,
        workTime: data.workTime,
        usage: data.usage,
    });
}

// Map path of a key ("c:/songs/set/song.ssc#2" -> "c:/songs/set/song.ssc")
export function mapDataKeyPath(key: string): string {
    return key.replace(/#\d+$/, "");
}

function normalizeKeyPath(path: string): string {
    return path.replace(/\\/g, "/").toLowerCase();
}

// Key of a chart after chart `removedIndex` was cut out of `mapPath`:
// unchanged for other maps and earlier charts, one index lower for later
// charts, null for the removed chart itself
export function remapChartIndexKey(
    key: string,
    mapPath: string,
    removedIndex: number,
): string | null {
    const match = /^(.*)#(\d+)$/.exec(key);
    if (!match || normalizeKeyPath(match[1]) !== normalizeKeyPath(mapPath)) {
        return key;
    }
    const index = Number(match[2]);
    if (index === removedIndex) return null;
    return index > removedIndex ? `${match[1]}#${index - 1}` : key;
}

// Applies remapChartIndexKey to every key of a slice (same object if unchanged)
export function shiftChartIndexKeys<T>(
    slice: Readonly<Record<string, T>>,
    mapPath: string,
    removedIndex: number,
): Record<string, T> {
    let changed = false;
    const out: Record<string, T> = {};
    for (const [key, value] of Object.entries(slice)) {
        const next = remapChartIndexKey(key, mapPath, removedIndex);
        if (next !== key) changed = true;
        if (next !== null) out[next] = value;
    }
    return changed ? out : (slice as Record<string, T>);
}

// A chart file copied to another place. `cutIndex`: only that chart of a .sm /
// .ssc was copied, and it is the first one of the new file.
export interface CopiedChartFile {
    from: string;
    to: string;
    cutIndex?: number;
}

// Gives the copies the entries of their originals. What older files left at
// the new paths goes.
export function copyChartKeys<T>(
    slice: Readonly<Record<string, T>>,
    files: readonly CopiedChartFile[],
): Record<string, T> {
    const entries = Object.entries(slice);
    const replaced = new Set(files.map((f) => normalizeKeyPath(f.to)));
    const out = Object.fromEntries(
        entries.filter(
            ([key]) => !replaced.has(normalizeKeyPath(mapDataKeyPath(key))),
        ),
    );
    for (const { from, to, cutIndex } of files) {
        const source = normalizeKeyPath(from);
        for (const [key, value] of entries) {
            const path = mapDataKeyPath(key);
            if (normalizeKeyPath(path) !== source) continue;
            const index = key.slice(path.length);
            if (cutIndex === undefined) {
                out[normalizeMapSectionKey(`${to}${index}`)] = value;
            } else if (index === `#${cutIndex}`) {
                out[normalizeMapSectionKey(`${to}#0`)] = value;
            }
        }
    }
    return out;
}

// Every distinct map path referenced by the data
export function mapDataPaths(data: MapData): string[] {
    const paths = new Set<string>();
    for (const slice of [
        data.sections,
        data.checkPrefs,
        data.audioOffsets,
        data.workTime,
    ]) {
        for (const key of Object.keys(slice)) paths.add(mapDataKeyPath(key));
    }
    return [...paths];
}

function withoutPaths<T>(
    slice: Record<string, T>,
    gone: ReadonlySet<string>,
): Record<string, T> {
    let changed = false;
    const out: Record<string, T> = {};
    for (const [key, value] of Object.entries(slice)) {
        if (gone.has(mapDataKeyPath(key))) {
            changed = true;
        } else {
            out[key] = value;
        }
    }
    return changed ? out : slice;
}

// Drops every entry whose map path is in `gone`
export function removeMapDataPaths(
    data: MapData,
    gone: ReadonlySet<string>,
): MapData {
    if (gone.size === 0) return data;
    return {
        sections: withoutPaths(data.sections, gone),
        checkPrefs: withoutPaths(data.checkPrefs, gone),
        audioOffsets: withoutPaths(data.audioOffsets, gone),
        workTime: withoutPaths(data.workTime, gone),
        usage: data.usage,
    };
}

// Library root containing `path` (the deepest one when roots are nested)
export function libraryRootFor(
    path: string,
    roots: readonly string[],
): { root: string; relative: string } | null {
    let best: { root: string; relative: string } | null = null;
    for (const root of roots) {
        const relative = relativePathInside(root, path);
        if (relative === null) continue;
        if (best === null || root.length > best.root.length) {
            best = { root, relative };
        }
    }
    return best;
}

// Map paths that are confirmed gone: inside a known library whose root folder
// is reachable, and the file itself is missing. A path outside every library,
// an unreachable root (unplugged drive) or a failed check keeps its data.
// `exists` returns null when the check itself failed.
export async function findGoneMapPaths(
    paths: readonly string[],
    roots: readonly string[],
    exists: (path: string) => Promise<boolean | null>,
): Promise<Set<string>> {
    const rootChecks = new Map<string, Promise<boolean>>();
    const rootReachable = (root: string): Promise<boolean> => {
        let check = rootChecks.get(root);
        if (!check) {
            check = exists(root).then((ok) => ok === true);
            rootChecks.set(root, check);
        }
        return check;
    };

    const gone = new Set<string>();
    await Promise.all(
        paths.map(async (path) => {
            const match = libraryRootFor(path, roots);
            if (match === null) return;
            if (!(await rootReachable(match.root))) return;
            // Library root as the user picked it (original case) + the rest,
            // so the path matches the folder access the user granted
            const checkPath = `${match.root.replace(/[\\/]+$/, "")}/${match.relative}`;
            if ((await exists(checkPath)) === false) gone.add(path);
        }),
    );
    return gone;
}
