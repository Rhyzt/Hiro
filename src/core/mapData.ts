import { parseCheckPrefsStore, type MapCheckPrefs } from "./checks";
import { relativePathInside } from "./openMap";
import { parseSectionStore, type ChartSection } from "./sections";
import { parseMapAudioOffsetStore } from "./settings";
import { parseWorkTimeStore, type WorkTimeStore } from "./workTimer";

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
}

export function emptyMapData(): MapData {
    return { sections: {}, checkPrefs: {}, audioOffsets: {}, workTime: {} };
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
    };
}

export function serializeMapDataFile(data: MapData): string {
    return JSON.stringify({
        version: MAP_DATA_VERSION,
        sections: data.sections,
        checkPrefs: data.checkPrefs,
        audioOffsets: data.audioOffsets,
        workTime: data.workTime,
    });
}

// Map path of a key ("c:/songs/set/song.ssc#2" -> "c:/songs/set/song.ssc")
export function mapDataKeyPath(key: string): string {
    return key.replace(/#\d+$/, "");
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
