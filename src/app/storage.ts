import {
    parseCheckPrefsStore,
    serializeCheckPrefsStore,
    type MapCheckPrefs,
} from "../core/checks";
import {
    parseRecentCommands,
    serializeRecentCommands,
} from "../core/commandPalette";
import {
    parseLibraries,
    parseRecentMaps,
    type LibraryKind,
    type LibrarySource,
    type RecentMapEntry,
} from "../core/library";
import type { Chart, ChartFormat } from "../core/model";
import type { DiskState } from "../core/saveMap";
import {
    parseSectionStore,
    serializeSectionStore,
    type ChartSection,
} from "../core/sections";
import {
    parseMapAudioOffsetStore,
    parseSettings,
    serializeMapAudioOffsetStore,
    serializeSettings,
    type Settings,
} from "../core/settings";
import {
    parseWorkTimeStore,
    serializeWorkTimeStore,
    type WorkTimeStore,
} from "../core/workTimer";
import type { FieldGhost } from "../render/field";

export type AppView = "home" | "library" | "editor";
export type EditorSideMode = "none" | "playtest" | "reference";

// What we must remember about the open map in order to save it
export interface Session {
    libraryId: string;
    libraryName: string;
    libraryKind: LibraryKind;
    format: ChartFormat;
    readOnly: boolean;
    chartIndex?: number;
    entryKey: string;
    // MP3 compensation of this chart relative to the Chromium timeline (-priming ms)
    autoAudioOffsetMs?: number;
    // True when the Rust decoder already applied autoAudioOffsetMs to the audio itself
    audioAlignedByRust?: boolean;
    mapPath: string;
    backupDir: string;
    known: DiskState;
}

const LEGACY_LIBRARY_KEY = "libraryRoot";
const LIBRARIES_KEY = "hiro.libraries";
const RECENT_MAPS_KEY = "hiro.recentMaps";
const SETTINGS_KEY = "hiro.settings";
const CHECK_PREFS_KEY = "hiro.checkPrefs";
const SECTIONS_KEY = "hiro.sections";
const MAP_AUDIO_OFFSETS_KEY = "hiro.mapAudioOffsets";
const RECENT_COMMANDS_KEY = "hiro.recentCommands";
const DEFAULT_TARGET_LIB_KEY = "hiro.defaultTargetLibrary";
const CHART_WORK_TIME_KEY = "hiro.chartWorkTime";

export const EMPTY_CHECK_PREFS: MapCheckPrefs = {
    ignoredKeys: [],
    allowedSnaps: [],
    disabledAutoSnaps: [],
};

export const EMPTY_SECTIONS: readonly ChartSection[] = [];
export const EMPTY_GHOSTS: FieldGhost[] = [];
export const EMPTY_LANES: number[] = [];

export const EMPTY_CHART: Chart = {
    keyCount: 4,
    metadata: {
        title: "",
        artist: "",
        mapper: "",
        diffName: "",
        source: "",
        tags: [],
    },
    difficulty: { hp: 8, od: 8 },
    timingPoints: [{ time: 0, bpm: 120, meter: 4 }],
    svPoints: [],
    breaks: [],
    bookmarks: [],
    audioFile: "",
    notes: [],
};

function safeWrite(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Ignore storage quota or access errors
    }
}

export function loadSavedSettings(): Settings {
    try {
        return parseSettings(localStorage.getItem(SETTINGS_KEY));
    } catch {
        return parseSettings(null);
    }
}

export function saveSettingsToStorage(settings: Settings): void {
    safeWrite(SETTINGS_KEY, serializeSettings(settings));
}

export function loadSavedLibraries(): LibrarySource[] {
    try {
        return parseLibraries(
            localStorage.getItem(LIBRARIES_KEY),
            localStorage.getItem(LEGACY_LIBRARY_KEY),
        );
    } catch {
        return [];
    }
}

export function saveLibrariesToStorage(
    libraries: readonly LibrarySource[],
): void {
    safeWrite(LIBRARIES_KEY, JSON.stringify(libraries));
}

export function loadSavedRecents(): RecentMapEntry[] {
    try {
        return parseRecentMaps(localStorage.getItem(RECENT_MAPS_KEY));
    } catch {
        return [];
    }
}

export function saveRecentsToStorage(recents: readonly RecentMapEntry[]): void {
    safeWrite(RECENT_MAPS_KEY, JSON.stringify(recents));
}

export function loadDefaultTargetLibrary(): string | null {
    try {
        const val = localStorage.getItem(DEFAULT_TARGET_LIB_KEY);
        return val && val.trim() !== "" ? val : null;
    } catch {
        return null;
    }
}

export function saveDefaultTargetLibrary(libraryId: string | null): void {
    try {
        if (libraryId) {
            localStorage.setItem(DEFAULT_TARGET_LIB_KEY, libraryId);
        } else {
            localStorage.removeItem(DEFAULT_TARGET_LIB_KEY);
        }
    } catch {
        // Ignore storage errors
    }
}

export function loadSavedSectionStore(): Record<string, ChartSection[]> {
    try {
        return parseSectionStore(localStorage.getItem(SECTIONS_KEY));
    } catch {
        return {};
    }
}

export function saveSectionStoreToStorage(
    store: Record<string, ChartSection[]>,
): void {
    safeWrite(SECTIONS_KEY, serializeSectionStore(store));
}

export function loadSavedCheckPrefsStore(): Record<string, MapCheckPrefs> {
    try {
        return parseCheckPrefsStore(localStorage.getItem(CHECK_PREFS_KEY));
    } catch {
        return {};
    }
}

export function saveCheckPrefsStoreToStorage(
    store: Record<string, MapCheckPrefs>,
): void {
    safeWrite(CHECK_PREFS_KEY, serializeCheckPrefsStore(store));
}

export function loadSavedMapAudioOffsets(): Record<string, number> {
    try {
        return parseMapAudioOffsetStore(
            localStorage.getItem(MAP_AUDIO_OFFSETS_KEY),
        );
    } catch {
        return {};
    }
}

export function saveMapAudioOffsetsToStorage(
    store: Record<string, number>,
): void {
    safeWrite(MAP_AUDIO_OFFSETS_KEY, serializeMapAudioOffsetStore(store));
}

export function loadSavedWorkTimeStore(): WorkTimeStore {
    try {
        return parseWorkTimeStore(localStorage.getItem(CHART_WORK_TIME_KEY));
    } catch {
        return {};
    }
}

export function saveWorkTimeStoreToStorage(store: WorkTimeStore): void {
    safeWrite(CHART_WORK_TIME_KEY, serializeWorkTimeStore(store));
}

export function loadSavedRecentCommands(): string[] {
    try {
        return parseRecentCommands(localStorage.getItem(RECENT_COMMANDS_KEY));
    } catch {
        return [];
    }
}

export function saveRecentCommandsToStorage(recent: readonly string[]): void {
    safeWrite(RECENT_COMMANDS_KEY, serializeRecentCommands(recent));
}

export function mapSectionStoreKey(
    mapPath: string,
    chartIndex?: number,
): string {
    return chartIndex !== undefined ? `${mapPath}#${chartIndex}` : mapPath;
}

export function sameSections(
    a: readonly ChartSection[],
    b: readonly ChartSection[],
): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (
            a[i].id !== b[i].id ||
            a[i].name !== b[i].name ||
            a[i].start !== b[i].start ||
            a[i].end !== b[i].end ||
            a[i].locked !== b[i].locked ||
            a[i].color !== b[i].color
        ) {
            return false;
        }
    }
    return true;
}

export function pruneSelectedIds(
    chart: Chart,
    ids: ReadonlySet<number>,
): ReadonlySet<number> {
    if (ids.size === 0) return ids;
    const existing = new Set(chart.notes.map((n) => n.id));
    let allPresent = true;
    for (const id of ids) {
        if (!existing.has(id)) {
            allPresent = false;
            break;
        }
    }
    if (allPresent) return ids;
    const filtered = new Set<number>();
    for (const id of ids) {
        if (existing.has(id)) filtered.add(id);
    }
    return filtered;
}

export function patchSmRawText(c: Chart, rawText: string): Chart {
    if (c.original?.format === "sm") {
        return { ...c, original: { ...c.original, rawText } };
    }
    if (c.original?.format === "ssc") {
        return { ...c, original: { ...c.original, rawText } };
    }
    return c;
}

export function formatClockHHMM(date: Date): string {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
}
