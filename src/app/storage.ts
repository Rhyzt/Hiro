import { parseCheckPrefsStore, type MapCheckPrefs } from "../core/checks";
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
import type { MapData } from "../core/mapData";
import type { Chart, ChartFormat, Note } from "../core/model";
import {
    parsePluginTrustStore,
    serializePluginTrustStore,
    type PluginTrustStore,
} from "../core/plugins/trust";
import type { DiskState } from "../core/saveMap";
import {
    normalizeMapSectionKey,
    parseSectionStore,
    sameAssignees,
    type ChartSection,
} from "../core/sections";
import {
    parseMapAudioOffsetStore,
    parseSettings,
    serializeSettings,
    type Settings,
} from "../core/settings";
import {
    emptyPinnedMaps,
    parsePinnedMaps,
    serializePinnedMaps,
    type PinnedMaps,
} from "../core/pinnedMaps";
import { parseWrittenFolders, type WrittenFolders } from "../core/writtenFolders";
import {
    emptyUsageTotals,
    parseWorkTimeStore,
    type UsageTotals,
    type WorkTimeStore,
} from "../core/workTimer";
import {
    getMapData,
    loadMapData,
    setMapDataSlice,
} from "../platform/mapDataStore";
import type { FieldGhost } from "../render/field";

export type AppView = "home" | "library" | "editor";
export type EditorSideMode = "none" | "playtest" | "reference";

// Optional button shown inside a stage toast (clicking it also hides the toast)
export interface StageToastAction {
    label: string;
    run: () => void;
}

// What we must remember about the open map in order to save it
export interface Session {
    libraryId: string;
    libraryName: string;
    libraryKind: LibraryKind;
    format: ChartFormat;
    readOnly: boolean;
    // The file is not valid UTF-8 (opened read-only until converted)
    nonUtf8?: boolean;
    chartIndex?: number;
    entryKey: string;
    // MP3 compensation of this chart relative to the Chromium timeline (-priming ms)
    autoAudioOffsetMs?: number;
    // True when the Rust decoder already applied autoAudioOffsetMs to the audio itself
    audioAlignedByRust?: boolean;
    mapPath: string;
    backupDir: string;
    known: DiskState;
    // Set while this is a collab guest's copy of the host's map: its files
    // live in a session folder, nothing is ever saved or backed up
    collabGuest?: {
        sessionDir: string;
    };
}

export function isCollabGuestSession(session: Session | null): boolean {
    return session?.collabGuest !== undefined;
}

// The map on screen when a save started. `token` changes every time a map is
// shown or closed.
export interface ShownMap {
    token: number;
    entryKey: string;
}

// False once another map was opened (or this one closed or opened again):
// what the save finished must not touch the editor then
export function isMapStillShown(
    started: ShownMap,
    token: number,
    session: Pick<Session, "entryKey"> | null,
): boolean {
    return token === started.token && session?.entryKey === started.entryKey;
}

const LEGACY_LIBRARY_KEY = "libraryRoot";
const LIBRARIES_KEY = "hiro.libraries";
const RECENT_MAPS_KEY = "hiro.recentMaps";
const PINNED_MAPS_KEY = "hiro.pinnedMaps";
const WRITTEN_FOLDERS_KEY = "hiro.writtenFolders";
const SETTINGS_KEY = "hiro.settings";
const CHECK_PREFS_KEY = "hiro.checkPrefs";
const SECTIONS_KEY = "hiro.sections";
const MAP_AUDIO_OFFSETS_KEY = "hiro.mapAudioOffsets";
const RECENT_COMMANDS_KEY = "hiro.recentCommands";
const DEFAULT_TARGET_LIB_KEY = "hiro.defaultTargetLibrary";
const CHART_WORK_TIME_KEY = "hiro.chartWorkTime";
const PLUGIN_TRUST_KEY = "hiro.pluginTrust";
// The Hiro version of the last start (What's new, see core/releaseNotes.ts)
const LAST_SEEN_VERSION_KEY = "hiro.lastSeenVersion";

// Whether an earlier run saved settings, read once when this module loads,
// before this run saves its own: an update rather than a new install
const HAD_SETTINGS_AT_START = (() => {
    try {
        return localStorage.getItem(SETTINGS_KEY) !== null;
    } catch {
        return false;
    }
})();

export function hadSettingsAtStart(): boolean {
    return HAD_SETTINGS_AT_START;
}

export function loadLastSeenVersion(): string | null {
    try {
        return localStorage.getItem(LAST_SEEN_VERSION_KEY);
    } catch {
        return null;
    }
}

export function saveLastSeenVersion(version: string): void {
    safeWrite(LAST_SEEN_VERSION_KEY, version);
}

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

export function loadPluginTrustStore(): PluginTrustStore {
    try {
        return parsePluginTrustStore(localStorage.getItem(PLUGIN_TRUST_KEY));
    } catch {
        return {};
    }
}

export function savePluginTrustStore(store: PluginTrustStore): void {
    safeWrite(PLUGIN_TRUST_KEY, serializePluginTrustStore(store));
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

const SETTINGS_SAVE_DELAY_MS = 300;
let pendingSettings: Settings | null = null;
let settingsSaveTimer: number | null = null;

// Coalesces rapid changes (sliders, drags) into one write 300 ms after the
// last one. Call flushSettingsSave() when the window closes.
export function scheduleSaveSettings(settings: Settings): void {
    pendingSettings = settings;
    if (settingsSaveTimer !== null) window.clearTimeout(settingsSaveTimer);
    settingsSaveTimer = window.setTimeout(
        flushSettingsSave,
        SETTINGS_SAVE_DELAY_MS,
    );
}

// Writes a pending settings change right away (localStorage is synchronous)
export function flushSettingsSave(): void {
    if (settingsSaveTimer !== null) {
        window.clearTimeout(settingsSaveTimer);
        settingsSaveTimer = null;
    }
    if (pendingSettings === null) return;
    const settings = pendingSettings;
    pendingSettings = null;
    saveSettingsToStorage(settings);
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

export function loadSavedPinnedMaps(): PinnedMaps {
    try {
        return parsePinnedMaps(localStorage.getItem(PINNED_MAPS_KEY));
    } catch {
        return emptyPinnedMaps();
    }
}

export function savePinnedMapsToStorage(pins: PinnedMaps): void {
    safeWrite(PINNED_MAPS_KEY, serializePinnedMaps(pins));
}

export function loadSavedWrittenFolders(): WrittenFolders {
    try {
        return parseWrittenFolders(localStorage.getItem(WRITTEN_FOLDERS_KEY));
    } catch {
        return {};
    }
}

export function saveWrittenFoldersToStorage(folders: WrittenFolders): void {
    safeWrite(WRITTEN_FOLDERS_KEY, JSON.stringify(folders));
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

// --- Per-map data (map-data.json, see platform/mapDataStore.ts) ---

const LEGACY_MAP_DATA_KEYS = [
    SECTIONS_KEY,
    CHECK_PREFS_KEY,
    MAP_AUDIO_OFFSETS_KEY,
    CHART_WORK_TIME_KEY,
];

function readLegacyItem(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

// The per-map stores as older versions kept them in localStorage
function readLegacyMapData(): MapData {
    return {
        sections: parseSectionStore(readLegacyItem(SECTIONS_KEY)),
        checkPrefs: parseCheckPrefsStore(readLegacyItem(CHECK_PREFS_KEY)),
        audioOffsets: parseMapAudioOffsetStore(
            readLegacyItem(MAP_AUDIO_OFFSETS_KEY),
        ),
        workTime: parseWorkTimeStore(readLegacyItem(CHART_WORK_TIME_KEY)),
        usage: emptyUsageTotals(),
    };
}

function clearLegacyMapData(): void {
    for (const key of LEGACY_MAP_DATA_KEYS) {
        try {
            localStorage.removeItem(key);
        } catch {
            // Ignore storage errors: the file is already the source of truth
        }
    }
}

// Must finish before the UI renders: the loaders below read the loaded data
export async function initMapDataStorage(): Promise<void> {
    await loadMapData({
        readLegacy: readLegacyMapData,
        clearLegacy: clearLegacyMapData,
        libraryRoots: loadSavedLibraries().map((lib) => lib.rootPath),
    });
}

export function loadSavedSectionStore(): Record<string, ChartSection[]> {
    return getMapData().sections;
}

export function saveSectionStoreToStorage(
    store: Record<string, ChartSection[]>,
): void {
    setMapDataSlice("sections", store);
}

export function loadSavedCheckPrefsStore(): Record<string, MapCheckPrefs> {
    return getMapData().checkPrefs;
}

export function saveCheckPrefsStoreToStorage(
    store: Record<string, MapCheckPrefs>,
): void {
    setMapDataSlice("checkPrefs", store);
}

export function loadSavedMapAudioOffsets(): Record<string, number> {
    return getMapData().audioOffsets;
}

export function saveMapAudioOffsetsToStorage(
    store: Record<string, number>,
): void {
    setMapDataSlice("audioOffsets", store);
}

export function loadSavedWorkTimeStore(): WorkTimeStore {
    return getMapData().workTime;
}

export function saveWorkTimeStoreToStorage(store: WorkTimeStore): void {
    setMapDataSlice("workTime", store);
}

export function loadSavedUsageTotals(): UsageTotals {
    return getMapData().usage;
}

export function saveUsageTotalsToStorage(totals: UsageTotals): void {
    setMapDataSlice("usage", totals);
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

// Sections are persisted under a normalized key, so reads must use it too
export function lookupSavedSections(
    store: Readonly<Record<string, ChartSection[]>>,
    mapPath: string,
    chartIndex?: number,
): ChartSection[] | undefined {
    return store[
        normalizeMapSectionKey(mapSectionStoreKey(mapPath, chartIndex))
    ];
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
            a[i].color !== b[i].color ||
            !sameAssignees(a[i].assignees, b[i].assignees)
        ) {
            return false;
        }
    }
    return true;
}

// Ids of every note of the latest notes array seen (charts are immutable),
// so pruning on each edit and selection change does not rebuild it. Only one
// array is cached: a per-array cache kept a ~300 KB Set alive for every
// notes array still referenced by the undo history.
let noteIdSetCache: {
    notes: readonly Note[];
    ids: ReadonlySet<number>;
} | null = null;

function noteIdSet(notes: readonly Note[]): ReadonlySet<number> {
    if (noteIdSetCache?.notes !== notes) {
        noteIdSetCache = { notes, ids: new Set(notes.map((n) => n.id)) };
    }
    return noteIdSetCache.ids;
}

export function pruneSelectedIds(
    chart: Chart,
    ids: ReadonlySet<number>,
): ReadonlySet<number> {
    if (ids.size === 0) return ids;
    const existing = noteIdSet(chart.notes);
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
