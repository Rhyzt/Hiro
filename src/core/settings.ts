import { clampZoom, DEFAULT_ZOOM } from "./view";
import {
    clampWaveformGain,
    clampWaveformOpacity,
    clampWaveformThreshold,
    type WaveformColorMode,
    sanitizeWaveformPresets,
    type WaveformPreset,
} from "./waveform";
import {
    clampSpecFreqHz,
    clampSpecGainDb,
    clampSpecOpacity,
    clampSpecRangeDb,
    DEFAULT_SPEC_GAIN_DB,
    DEFAULT_SPEC_MAX_HZ,
    DEFAULT_SPEC_MIN_HZ,
    DEFAULT_SPEC_OPACITY,
    DEFAULT_SPEC_PALETTE,
    DEFAULT_SPEC_RANGE_DB,
    DEFAULT_SPEC_SCALE,
    normalizeSpecFreqRange,
    sanitizeAudioVisualMode,
    sanitizeSpecPalette,
    sanitizeSpecScale,
    type AudioVisualMode,
    type SpectrogramPalette,
    type SpectrogramScale,
} from "./spectrogram";
import type { LibrarySortBy } from "./library";
import type { HomeMapNameMode } from "./homeMapNames";
import {
    cleanProfileColor,
    cleanProfileName,
    isValidAvatar,
} from "./collab/protocol";
import {
    DENSITY_COLOR_MODES,
    type DensityColorMode,
} from "./timelineOverview";
import {
    cloneDefaultDockLayout,
    sanitizeDockLayout,
    type DockLayoutSettings,
} from "./dockLayout";
import {
    newInstallUiLayout,
    sanitizeActivePresetId,
    sanitizeLayoutPresets,
    sanitizeUiLayout,
    type LayoutPreset,
    type UiLayout,
} from "./uiLayout";
import {
    clampPlaytestSpeed,
    DEFAULT_PLAYTEST_SPEED,
    DEFAULT_PLAYTEST_WINDOWS,
    sanitizeJudgmentWindows,
    type JudgmentWindows,
    type PlaytestJudgmentMode,
} from "./playtest";
import {
    cloneSnapColors,
    DEFAULT_SNAP_COLORS,
    sanitizeSnapColors,
    type SnapColorConfig,
} from "./snapColors";
import {
    sanitizeDisabledShortcuts,
    sanitizeLaneKeybinds,
    sanitizeShortcutOverrides,
    type LaneKeybindMap,
    type ShortcutAction,
    type ShortcutOverrides,
} from "./keybinds";
import {
    DEFAULT_EDITOR_SKIN_ID,
    DEFAULT_REFERENCE_SKIN_ID,
    INHERIT_SKIN_ID,
    osuColumnWidthToPx,
    type HiroSkin,
    type JudgementLineMode,
} from "./skin";
import { sanitizeCustomSnaps } from "./snaps";
import {
    defaultSnapKeybinds,
    sanitizeSnapKeybinds,
    type SnapKeybind,
} from "./snapKeybinds";
import { sanitizeChordVolumes, type ChordVolumeMap } from "./hitsounds";
import { clampRefOpacity, DEFAULT_REF_OPACITY } from "./reference";
import { sanitizeDisabledPluginIds } from "./plugins/registry";

export const MIN_RATE = 0.1;
export const MAX_RATE = 3;
export const MIN_CLICK_OFFSET = -1000;
export const MAX_CLICK_OFFSET = 1000;
export const MIN_AUDIO_OFFSET = -1000;
export const MAX_AUDIO_OFFSET = 1000;
const MIN_AUTOSAVE_SEC = 30;
const MAX_AUTOSAVE_SEC = 1800;
const DEFAULT_AUTOSAVE_SEC = 120;
export const MIN_COLUMN_WIDTH = 16;
export const MAX_COLUMN_WIDTH = 120;
export const MIN_FAST_SCROLL_BEATS = 1;
export const MAX_FAST_SCROLL_BEATS = 16;
const DEFAULT_FAST_SCROLL_BEATS = 1;
const DEFAULT_FIELD_OPACITY = 0.84;
export const MIN_SECTION_LABEL_FONT_SIZE = 8;
export const MAX_SECTION_LABEL_FONT_SIZE = 20;
export const DEFAULT_SECTION_LABEL_FONT_SIZE = 10;
// Hitsounds can go above 100% (boosted before the output soft clipper)
export const MAX_CLICK_VOLUME = 3;
export const MIN_UI_SCALE = 0.75;
export const MAX_UI_SCALE = 1.5;
export const MIN_RATE_STEP = 0.01;
export const MAX_RATE_STEP = 1;
export const DEFAULT_RATE_STEP = 0.25;
export const MAX_PLAYTEST_LEAD_IN_SEC = 10;
export const DEFAULT_PLAYTEST_LEAD_IN_SEC = 2;

const VALID_LIBRARY_SORTS: ReadonlySet<string> = new Set<LibrarySortBy>([
    "title",
    "artist",
    "mapper",
    "recent",
    "bpm",
    "random",
]);

// Who decodes the song: Chromium's decodeAudioData or Hiro's Rust decoder
export type AudioDecoder = "chromium" | "rust";

export type SkinColumnWidthMap = Record<string, Record<number, number>>;

export interface LibraryAudioOffsetOption {
    kind: string;
    label: string;
    defaultMs: number;
}

export const AUDIO_OFFSET_LIBRARY_KINDS: readonly LibraryAudioOffsetOption[] = [
    { kind: "osu-stable", label: "osu!stable", defaultMs: 26 },
    { kind: "quaver", label: "Quaver", defaultMs: 26 },
    { kind: "stepmania", label: "StepMania / Etterna", defaultMs: 0 },
    { kind: "osu-lazer", label: "osu!lazer", defaultMs: 0 },
    { kind: "hiro", label: "Hiro Workspace", defaultMs: 0 },
];

export const DEFAULT_LIBRARY_AUDIO_OFFSETS: Record<string, number> =
    Object.fromEntries(
        AUDIO_OFFSET_LIBRARY_KINDS.map((o) => [o.kind, o.defaultMs]),
    );

export interface Settings {
    musicVolume: number; // 0 to 1
    clickVolume: number; // 0 to MAX_CLICK_VOLUME
    clicksOn: boolean;
    // Default hitsounds follow the volume of the timing line (or the note's
    // own sample volume) they sit on; off: they ignore it (0% still mutes
    // with map hitsounds on)
    defaultHitsoundLineVolume: boolean;
    // Default hitsound volume per chord size (single, jump, hand, quad, 5+)
    // and keymode, as multipliers of the built-in chord curve
    chordVolumes: ChordVolumeMap;
    clickOffsetMs: number; // positive = clicks sound earlier
    pxPerMs: number; // scroll speed (zoom)
    backgroundDim: number; // 0 to 1
    invertScroll: boolean;
    playbackRate: number; // 0.1 to 3
    preservePitch: boolean;
    metronomeOn: boolean;
    metronomeVolume: number; // 0 to 1
    waveformOn: boolean;
    waveformOpacity: number; // 0.1 to 1
    waveformGain: number; // 0.5 to 8
    waveformThreshold: number; // 0 to 0.6
    customSnaps: number[];
    // .sm / .ssc: insert the BPM segment for snaps StepMania cannot store
    // (1/5, 1/11...) without asking first
    smSnapBpmSkipPrompt: boolean;
    upscroll: boolean;
    // Playtest scroll direction, independent of the mapping field's
    playtestUpscroll: boolean;
    // Judgement line of Playtest and Showcase (the mapping field keeps its own)
    playtestJudgementLine: JudgementLineMode;
    // Real seconds a playtest starts before its start position (0 = off)
    playtestLeadInSec: number;
    // Font size (px) of the section labels on the playfield
    sectionLabelFontSize: number;
    // Rate change of the Increase/Decrease rate shortcuts (x)
    rateStep: number;
    // Interface scale (webview zoom): 1 = 100%
    uiScale: number;
    editorSkinId: string;
    playtestSkinId: string;
    referenceSkinId: string;
    playtestPxPerMs: number;
    playtestSvOn: boolean;
    referenceSvOn: boolean;
    autosaveEnabled: boolean;
    autosaveIntervalSec: number;
    mapHitsoundsOn: boolean;
    playtestHitsoundsOn: boolean;
    // Every hit (single note or chord of any size) plays its hitsound at the
    // same volume; a sample repeated inside a chord plays once
    equalChordVolume: boolean;
    stableAudioOffsetMs: number; // legacy mirror of libraryAudioOffsets["osu-stable"]
    libraryAudioOffsets: Record<string, number>;
    referenceOpacity: number;
    smartPasteAdapt: boolean;
    hideLazerStableLinks: boolean;
    // Library audio preview (Off / Diff): plays the clicked difficulty, and
    // the first difficulty of each newly selected set
    libraryAutoPreviewDiff: boolean;
    videoEnabled: boolean;
    masterVolume: number; // 0 to 1
    masterMuted: boolean;
    musicMuted: boolean;
    // On/off switch of the Home music up to 1.1.2. No longer shown or changed;
    // only the starting value of homeMusicPaused comes from it
    homeMusicEnabled: boolean;
    // The random music on Home was paused, and stays so until it is resumed
    homeMusicPaused: boolean;
    // Name Home shows for the open map and the recent maps
    homeMapNameMode: HomeMapNameMode;
    // MediaDevices audio output id; "" follows the system default device
    audioOutputDeviceId: string;
    // Use the user's file in appDataDir/hitsounds as the default hitsound
    customDefaultHitsound: boolean;
    showFpsCounter: boolean;
    showTimingLines: boolean;
    // Rices can go on top of LN bodies (.osu / .qua only)
    riceOnLn: boolean;
    // The placement ghost follows the mouse; notes still land on the snap
    freeGhost: boolean;
    // Scroll speed and playtest judgment windows stay as at 1.00x in real
    // time when the playback rate changes (as when playing a rate in game)
    rateIndependentScroll: boolean;
    // Timeline density bars: NPS intensity tiers or rice / LN split
    densityColorMode: DensityColorMode;
    fieldOpacity: number; // 0 to 1
    audioVisualMode: AudioVisualMode;
    spectrogramOpacity: number;
    spectrogramScale: SpectrogramScale;
    spectrogramMinHz: number;
    spectrogramMaxHz: number;
    spectrogramGainDb: number;
    spectrogramRangeDb: number;
    spectrogramPalette: SpectrogramPalette;
    librarySortBy: LibrarySortBy;
    snapColors: SnapColorConfig;
    // Grid lines of snaps coarser than the active one, except measures (0 to 1)
    coarseSnapOpacity: number;
    skinColumnWidths: SkinColumnWidthMap;
    fastScrollOnPlay: boolean;
    fastScrollBeats: number; // integer multiple of 1/1 beat
    waveformPresets: WaveformPreset[];
    playtestJudgmentMode: PlaytestJudgmentMode;
    playtestCustomWindows: JudgmentWindows;
    laneKeybinds: LaneKeybindMap;
    shortcuts: ShortcutOverrides;
    // Editor shortcuts turned off; each keeps its key for when it is back on
    disabledShortcuts: ShortcutAction[];
    // Keys that set the grid snap directly
    snapKeybinds: SnapKeybind[];
    waveformColorMode: WaveformColorMode;
    disabledPluginIds: string[];
    audioDecoder: AudioDecoder;
    // Editor dock strips, dock windows, plugins catalog and plugin windows
    dockLayout: DockLayoutSettings;
    // Configurable UI: dock strips & zones, block placement, playfield position
    uiLayout: UiLayout;
    layoutPresets: LayoutPreset[];
    activeLayoutPresetId: string | null;
    // Last used parameters per plugin id
    pluginParams: PluginParamStore;
    // Discord Rich Presence; map details hide the title and difficulty
    discordPresenceEnabled: boolean;
    discordShowMapDetails: boolean;
    // Look for a new Hiro release a few seconds after starting
    checkUpdatesOnStartup: boolean;
    // Collab guest: download map files the host shares during a session
    // (off: they wait for "Download map files"; the video is always on demand)
    collabAutoDownloadFiles: boolean;
    // Collab host: take backgrounds and hitsounds from guests without asking
    collabAutoAcceptUploads: boolean;
    // What other mappers see of you in a collab session ("" = not chosen
    // yet; the avatar is a small JPEG data URL or "")
    collabProfileName: string;
    collabProfileAvatar: string;
    // "#rrggbb", or "" for a color picked from your collab ID
    collabProfileColor: string;
    // What the other mappers' cursors show next to them
    collabCursorLabel: CollabCursorLabel;
    // Collab host: who may join, the role newcomers get, and the mappers
    // that join without asking
    collabJoinPolicy: CollabJoinPolicy;
    collabDefaultRole: CollabMemberRole;
    collabWhitelist: CollabWhitelistEntry[];
    // Discord: name the other mappers of a collab session (off: only how
    // many there are)
    discordShowCollabUsers: boolean;
    // New collab chat messages while the chat is not visible
    collabChatPopups: boolean;
    collabChatSound: boolean;
    collabChatSoundVolume: number; // 0 to 1
}

export type CollabCursorLabel = "name" | "picture";
export type CollabJoinPolicy = "open" | "ask" | "whitelistOnly";
export type CollabMemberRole = "editor" | "viewer";

// A mapper the host lets in without asking (the name only helps recognize
// them; the uid decides)
export interface CollabWhitelistEntry {
    uid: string;
    name: string;
}

export const MAX_COLLAB_WHITELIST = 200;

function readWhitelist(raw: unknown): CollabWhitelistEntry[] {
    if (!Array.isArray(raw)) return [];
    const out: CollabWhitelistEntry[] = [];
    for (const item of raw) {
        if (out.length >= MAX_COLLAB_WHITELIST) break;
        if (typeof item !== "object" || item === null) continue;
        const rec = item as Record<string, unknown>;
        if (
            typeof rec.uid !== "string" ||
            rec.uid === "" ||
            rec.uid.length > 128 ||
            out.some((e) => e.uid === rec.uid)
        ) {
            continue;
        }
        out.push({
            uid: rec.uid,
            name: typeof rec.name === "string" ? cleanProfileName(rec.name) : "",
        });
    }
    return out;
}

export type PluginParamValue = string | number | boolean;
export type PluginParamStore = Record<string, Record<string, PluginParamValue>>;

export const DEFAULT_SETTINGS: Settings = {
    musicVolume: 1,
    clickVolume: 0.6,
    clicksOn: true,
    defaultHitsoundLineVolume: false,
    chordVolumes: {},
    clickOffsetMs: 0,
    pxPerMs: DEFAULT_ZOOM,
    backgroundDim: 0.7,
    invertScroll: false,
    playbackRate: 1,
    preservePitch: false,
    metronomeOn: false,
    metronomeVolume: 0.5,
    waveformOn: true,
    waveformOpacity: 0.45,
    waveformGain: 1,
    waveformThreshold: 0,
    upscroll: false,
    playtestUpscroll: false,
    playtestJudgementLine: "skin",
    playtestLeadInSec: DEFAULT_PLAYTEST_LEAD_IN_SEC,
    sectionLabelFontSize: DEFAULT_SECTION_LABEL_FONT_SIZE,
    rateStep: DEFAULT_RATE_STEP,
    uiScale: 1,
    playtestPxPerMs: DEFAULT_PLAYTEST_SPEED,
    playtestSvOn: true,
    referenceSvOn: false,
    autosaveEnabled: true,
    mapHitsoundsOn: true,
    playtestHitsoundsOn: true,
    equalChordVolume: false,
    stableAudioOffsetMs: 26,
    hideLazerStableLinks: true,
    libraryAutoPreviewDiff: true,
    videoEnabled: true,
    masterVolume: 1,
    masterMuted: false,
    musicMuted: false,
    homeMusicEnabled: true,
    homeMusicPaused: false,
    homeMapNameMode: "set",
    audioOutputDeviceId: "",
    customDefaultHitsound: false,
    skinColumnWidths: {},
    fastScrollOnPlay: true,
    showFpsCounter: false,
    showTimingLines: true,
    riceOnLn: false,
    freeGhost: false,
    rateIndependentScroll: false,
    densityColorMode: "nps",
    audioVisualMode: "waveform",
    spectrogramOpacity: DEFAULT_SPEC_OPACITY,
    spectrogramScale: DEFAULT_SPEC_SCALE,
    spectrogramMinHz: DEFAULT_SPEC_MIN_HZ,
    spectrogramMaxHz: DEFAULT_SPEC_MAX_HZ,
    spectrogramGainDb: DEFAULT_SPEC_GAIN_DB,
    spectrogramRangeDb: DEFAULT_SPEC_RANGE_DB,
    spectrogramPalette: DEFAULT_SPEC_PALETTE,
    fieldOpacity: DEFAULT_FIELD_OPACITY,
    librarySortBy: "title",
    audioDecoder: "rust",
    snapColors: cloneSnapColors(DEFAULT_SNAP_COLORS),
    coarseSnapOpacity: 1,
    fastScrollBeats: DEFAULT_FAST_SCROLL_BEATS,
    libraryAudioOffsets: { ...DEFAULT_LIBRARY_AUDIO_OFFSETS },
    autosaveIntervalSec: DEFAULT_AUTOSAVE_SEC,
    referenceOpacity: DEFAULT_REF_OPACITY,
    smartPasteAdapt: true,
    editorSkinId: DEFAULT_EDITOR_SKIN_ID,
    playtestSkinId: INHERIT_SKIN_ID,
    referenceSkinId: DEFAULT_REFERENCE_SKIN_ID,
    playtestJudgmentMode: "default",
    playtestCustomWindows: { ...DEFAULT_PLAYTEST_WINDOWS },
    customSnaps: [],
    smSnapBpmSkipPrompt: false,
    waveformPresets: [],
    laneKeybinds: {},
    shortcuts: {},
    disabledShortcuts: [],
    snapKeybinds: defaultSnapKeybinds(),
    disabledPluginIds: [],
    waveformColorMode: "rgb",
    dockLayout: cloneDefaultDockLayout(),
    uiLayout: newInstallUiLayout(),
    layoutPresets: [],
    activeLayoutPresetId: null,
    pluginParams: {},
    discordPresenceEnabled: true,
    discordShowMapDetails: true,
    checkUpdatesOnStartup: true,
    collabAutoDownloadFiles: true,
    collabAutoAcceptUploads: false,
    collabProfileName: "",
    collabProfileAvatar: "",
    collabProfileColor: "",
    collabCursorLabel: "name",
    collabJoinPolicy: "ask",
    collabDefaultRole: "editor",
    collabWhitelist: [],
    discordShowCollabUsers: false,
    collabChatPopups: true,
    collabChatSound: true,
    collabChatSoundVolume: 0.5,
};

// Keeps only JSON-safe primitive values (booleans, finite numbers, strings)
export function sanitizePluginParams(raw: unknown): PluginParamStore {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return {};
    }
    const out: PluginParamStore = {};
    for (const [pluginId, params] of Object.entries(
        raw as Record<string, unknown>,
    )) {
        if (
            !pluginId.trim() ||
            typeof params !== "object" ||
            params === null ||
            Array.isArray(params)
        ) {
            continue;
        }
        const clean: Record<string, PluginParamValue> = {};
        for (const [key, value] of Object.entries(
            params as Record<string, unknown>,
        )) {
            if (
                typeof value === "boolean" ||
                typeof value === "string" ||
                (typeof value === "number" && Number.isFinite(value))
            ) {
                clean[key] = value;
            }
        }
        if (Object.keys(clean).length > 0) out[pluginId] = clean;
    }
    return out;
}

function clamp(n: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, n));
}

export function clampVolume(volume: number, max: number = 1): number {
    if (!Number.isFinite(volume)) return 0;
    return Math.round(clamp(volume, 0, max) * 100) / 100;
}

// `channelMax`: the hitsounds channel goes up to MAX_CLICK_VOLUME, the
// others up to 1
export function effectiveChannelVolume(
    masterVolume: number,
    masterMuted: boolean,
    channelVolume: number,
    channelEnabled: boolean,
    channelMax: number = 1,
): number {
    if (masterMuted || !channelEnabled) return 0;
    return clamp(masterVolume, 0, 1) * clamp(channelVolume, 0, channelMax);
}

export function clampRate(rate: number): number {
    const clamped = clamp(rate, MIN_RATE, MAX_RATE);
    return Math.round(clamped * 100) / 100;
}

export const RATE_SHORTCUT_STEP = DEFAULT_RATE_STEP;

export function clampRateStep(step: number): number {
    if (!Number.isFinite(step)) return DEFAULT_RATE_STEP;
    return Math.round(clamp(step, MIN_RATE_STEP, MAX_RATE_STEP) * 100) / 100;
}

export function clampPlaytestLeadIn(sec: number): number {
    if (!Number.isFinite(sec)) return DEFAULT_PLAYTEST_LEAD_IN_SEC;
    return Math.round(clamp(sec, 0, MAX_PLAYTEST_LEAD_IN_SEC) * 10) / 10;
}

// Interface scale in 5% steps
export function clampUiScale(scale: number): number {
    if (!Number.isFinite(scale)) return 1;
    return Math.round(clamp(scale, MIN_UI_SCALE, MAX_UI_SCALE) * 20) / 20;
}

export function clampSectionLabelFontSize(size: number): number {
    if (!Number.isFinite(size)) return DEFAULT_SECTION_LABEL_FONT_SIZE;
    return Math.round(
        clamp(size, MIN_SECTION_LABEL_FONT_SIZE, MAX_SECTION_LABEL_FONT_SIZE),
    );
}

// Moves `rate` to the next multiple of `step` in `direction`
export function stepRateOnGrid(
    rate: number,
    direction: 1 | -1,
    step: number = RATE_SHORTCUT_STEP,
): number {
    const eps = 1e-6;
    const safeStep = clampRateStep(step);
    const scaled = rate / safeStep;
    const index =
        direction === 1
            ? Math.floor(scaled + eps) + 1
            : Math.ceil(scaled - eps) - 1;
    return clampRate(index * safeStep);
}

export function clampClickOffset(offsetMs: number): number {
    return Math.round(clamp(offsetMs, MIN_CLICK_OFFSET, MAX_CLICK_OFFSET));
}

export function clampAudioOffset(offsetMs: number): number {
    return Math.round(clamp(offsetMs, MIN_AUDIO_OFFSET, MAX_AUDIO_OFFSET));
}

export function clampAutosaveInterval(sec: number): number {
    return Math.round(clamp(sec, MIN_AUTOSAVE_SEC, MAX_AUTOSAVE_SEC));
}

function clampColumnWidth(widthPx: number): number {
    if (!Number.isFinite(widthPx)) return MIN_COLUMN_WIDTH;
    return Math.round(clamp(widthPx, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH));
}

export function clampFastScrollBeats(beats: number): number {
    if (!Number.isFinite(beats)) return DEFAULT_FAST_SCROLL_BEATS;
    return Math.round(
        clamp(beats, MIN_FAST_SCROLL_BEATS, MAX_FAST_SCROLL_BEATS),
    );
}

function clampFieldOpacity(opacity: number): number {
    if (!Number.isFinite(opacity)) return DEFAULT_FIELD_OPACITY;
    return Math.round(clamp(opacity, 0, 1) * 100) / 100;
}

function sanitizeLibrarySortBy(raw: unknown): LibrarySortBy {
    return typeof raw === "string" && VALID_LIBRARY_SORTS.has(raw)
        ? (raw as LibrarySortBy)
        : DEFAULT_SETTINGS.librarySortBy;
}

function sanitizeSkinColumnWidths(raw: unknown): SkinColumnWidthMap {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return {};
    }
    const out: SkinColumnWidthMap = {};
    for (const [skinId, kmRaw] of Object.entries(
        raw as Record<string, unknown>,
    )) {
        const cleanSkin = skinId.trim();
        if (
            !cleanSkin ||
            typeof kmRaw !== "object" ||
            kmRaw === null ||
            Array.isArray(kmRaw)
        ) {
            continue;
        }
        const inner: Record<number, number> = {};
        for (const [kStr, v] of Object.entries(
            kmRaw as Record<string, unknown>,
        )) {
            const k = Number(kStr);
            if (!Number.isInteger(k) || k < 1 || k > 18) continue;
            if (typeof v !== "number" || !Number.isFinite(v)) continue;
            inner[k] = clampColumnWidth(v);
        }
        if (Object.keys(inner).length > 0) {
            out[cleanSkin] = inner;
        }
    }
    return out;
}

export function resolveSkinColumnWidth(
    widths: Readonly<SkinColumnWidthMap>,
    skinId: string,
    keyCount: number,
): number | undefined {
    const val = widths[skinId]?.[keyCount];
    return typeof val === "number" && Number.isFinite(val)
        ? clampColumnWidth(val)
        : undefined;
}

export function setSkinColumnWidth(
    widths: Readonly<SkinColumnWidthMap>,
    skinId: string,
    keyCount: number,
    widthPx: number | null,
): SkinColumnWidthMap {
    const cleanSkin = skinId.trim();
    if (
        !cleanSkin ||
        !Number.isInteger(keyCount) ||
        keyCount < 1 ||
        keyCount > 18
    ) {
        return { ...widths };
    }
    const next: SkinColumnWidthMap = { ...widths };
    const prevSkin = next[cleanSkin] ? { ...next[cleanSkin] } : {};
    if (widthPx === null) {
        delete prevSkin[keyCount];
    } else {
        prevSkin[keyCount] = clampColumnWidth(widthPx);
    }
    if (Object.keys(prevSkin).length === 0) {
        delete next[cleanSkin];
    } else {
        next[cleanSkin] = prevSkin;
    }
    return next;
}

// Column width (px) the skin.ini of a skin gives a keymode, if it has one
export function skinIniColumnWidth(
    skin: HiroSkin,
    keyCount: number,
): number | undefined {
    const widths = skin.keymodes[keyCount]?.columnWidths;
    return widths ? clampColumnWidth(osuColumnWidthToPx(widths)) : undefined;
}

// Uses the skin.ini widths of `skins` in the keymodes that have no width yet
export function fillSkinIniColumnWidths(
    widths: Readonly<SkinColumnWidthMap>,
    skins: readonly HiroSkin[],
): SkinColumnWidthMap {
    let next: SkinColumnWidthMap = { ...widths };
    for (const skin of skins) {
        for (const { keyCount } of Object.values(skin.keymodes)) {
            const px = skinIniColumnWidth(skin, keyCount);
            if (
                px !== undefined &&
                resolveSkinColumnWidth(next, skin.id, keyCount) === undefined
            ) {
                next = setSkinColumnWidth(next, skin.id, keyCount, px);
            }
        }
    }
    return next;
}

// Audio buffer offset (ms) to apply for a given map library.
// osu!stable maps often sit ~26 ms behind raw decoded Web Audio (from BASS
// playback timing or MP3 encoder delay baked into converted OGGs).
export function audioOffsetForMap(
    library: string | null,
    stableAudioOffsetMs: number,
): number {
    return library === "osu-stable" ? stableAudioOffsetMs : 0;
}

function sanitizeLibraryAudioOffsets(
    raw: unknown,
    legacyStableOffsetMs?: number,
): Record<string, number> {
    const out: Record<string, number> = { ...DEFAULT_LIBRARY_AUDIO_OFFSETS };
    if (
        legacyStableOffsetMs !== undefined &&
        Number.isFinite(legacyStableOffsetMs)
    ) {
        out["osu-stable"] = clampAudioOffset(legacyStableOffsetMs);
    }
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            const key = k.trim();
            if (!key || typeof v !== "number" || !Number.isFinite(v)) continue;
            out[key] = clampAudioOffset(v);
        }
    }
    return out;
}

export function defaultAudioOffsetForLibrary(
    libraryKind: string | null,
    libraryAudioOffsets: Readonly<Record<string, number>>,
): number {
    if (!libraryKind) return 0;
    const configured = libraryAudioOffsets[libraryKind];
    if (typeof configured === "number" && Number.isFinite(configured)) {
        return clampAudioOffset(configured);
    }
    return DEFAULT_LIBRARY_AUDIO_OFFSETS[libraryKind] ?? 0;
}

export function resolveMapAudioOffset(
    libraryKind: string | null,
    libraryAudioOffsets: Readonly<Record<string, number>>,
    mapOverrideMs?: number | null,
): number {
    if (typeof mapOverrideMs === "number" && Number.isFinite(mapOverrideMs)) {
        return clampAudioOffset(mapOverrideMs);
    }
    return defaultAudioOffsetForLibrary(libraryKind, libraryAudioOffsets);
}

export function normalizeMapAudioOffsetKey(mapPath: string): string {
    const norm = mapPath.trim().replace(/\\/g, "/");
    return /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
}

export function parseMapAudioOffsetStore(
    raw: string | null,
): Record<string, number> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (
            typeof parsed !== "object" ||
            parsed === null ||
            Array.isArray(parsed)
        ) {
            return {};
        }
        const out: Record<string, number> = {};
        for (const [k, v] of Object.entries(
            parsed as Record<string, unknown>,
        )) {
            const key = normalizeMapAudioOffsetKey(k);
            if (!key || typeof v !== "number" || !Number.isFinite(v)) continue;
            out[key] = clampAudioOffset(v);
        }
        return out;
    } catch {
        return {};
    }
}

export function serializeMapAudioOffsetStore(
    store: Readonly<Record<string, number>>,
): string {
    return JSON.stringify(store);
}

function readNumber(
    obj: Record<string, unknown>,
    key: string,
    fallback: number,
): number {
    const val = obj[key];
    return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function readBoolean(
    obj: Record<string, unknown>,
    key: string,
    fallback: boolean,
): boolean {
    const val = obj[key];
    return typeof val === "boolean" ? val : fallback;
}

function readString(
    obj: Record<string, unknown>,
    key: string,
    fallback: string,
): string {
    const val = obj[key];
    return typeof val === "string" && val.trim() !== "" ? val.trim() : fallback;
}

// Parses saved JSON into a valid Settings object, clamping numbers and filling
// any missing or invalid fields with defaults.
export function parseSettings(raw: string | null): Settings {
    if (!raw)
        return {
            ...DEFAULT_SETTINGS,
            snapColors: cloneSnapColors(DEFAULT_SNAP_COLORS),
        };
    try {
        const parsed = JSON.parse(raw);
        if (
            typeof parsed !== "object" ||
            parsed === null ||
            Array.isArray(parsed)
        ) {
            return {
                ...DEFAULT_SETTINGS,
                libraryAudioOffsets: { ...DEFAULT_LIBRARY_AUDIO_OFFSETS },
                snapColors: cloneSnapColors(DEFAULT_SNAP_COLORS),
            };
        }
        const obj = parsed as Record<string, unknown>;
        const legacyStable = readNumber(
            obj,
            "stableAudioOffsetMs",
            DEFAULT_SETTINGS.stableAudioOffsetMs,
        );
        const libraryAudioOffsets = sanitizeLibraryAudioOffsets(
            obj.libraryAudioOffsets,
            legacyStable,
        );
        const legacyWaveformOn = readBoolean(
            obj,
            "waveformOn",
            DEFAULT_SETTINGS.waveformOn,
        );
        const audioVisualMode = sanitizeAudioVisualMode(
            obj.audioVisualMode,
            legacyWaveformOn,
        );
        const specRange = normalizeSpecFreqRange(
            clampSpecFreqHz(
                readNumber(
                    obj,
                    "spectrogramMinHz",
                    DEFAULT_SETTINGS.spectrogramMinHz,
                ),
            ),
            clampSpecFreqHz(
                readNumber(
                    obj,
                    "spectrogramMaxHz",
                    DEFAULT_SETTINGS.spectrogramMaxHz,
                ),
            ),
        );
        const dockLayout = sanitizeDockLayout(obj.dockLayout);
        const layoutPresets = sanitizeLayoutPresets(obj.layoutPresets);

        return {
            waveformOn: audioVisualMode === "waveform",
            laneKeybinds: sanitizeLaneKeybinds(obj.laneKeybinds),
            // The lead-in setting came in the same version as the new default
            // key of the playtest pause: without it, the save is older
            shortcuts: sanitizeShortcutOverrides(
                obj.shortcuts,
                !("playtestLeadInSec" in obj),
            ),
            disabledShortcuts: sanitizeDisabledShortcuts(obj.disabledShortcuts),
            snapKeybinds: sanitizeSnapKeybinds(obj.snapKeybinds),
            waveformOpacity: clampWaveformOpacity(
                readNumber(
                    obj,
                    "waveformOpacity",
                    DEFAULT_SETTINGS.waveformOpacity,
                ),
            ),
            waveformPresets: sanitizeWaveformPresets(obj.waveformPresets),
            autosaveEnabled: readBoolean(
                obj,
                "autosaveEnabled",
                DEFAULT_SETTINGS.autosaveEnabled,
            ),
            autosaveIntervalSec: clampAutosaveInterval(
                readNumber(
                    obj,
                    "autosaveIntervalSec",
                    DEFAULT_SETTINGS.autosaveIntervalSec,
                ),
            ),
            playtestPxPerMs: clampPlaytestSpeed(
                readNumber(
                    obj,
                    "playtestPxPerMs",
                    DEFAULT_SETTINGS.playtestPxPerMs,
                ),
            ),
            videoEnabled: readBoolean(
                obj,
                "videoEnabled",
                DEFAULT_SETTINGS.videoEnabled,
            ),
            referenceOpacity: clampRefOpacity(
                readNumber(
                    obj,
                    "referenceOpacity",
                    DEFAULT_SETTINGS.referenceOpacity,
                ),
            ),
            smartPasteAdapt: readBoolean(
                obj,
                "smartPasteAdapt",
                DEFAULT_SETTINGS.smartPasteAdapt,
            ),
            playtestSvOn: readBoolean(
                obj,
                "playtestSvOn",
                DEFAULT_SETTINGS.playtestSvOn,
            ),
            hideLazerStableLinks: readBoolean(
                obj,
                "hideLazerStableLinks",
                DEFAULT_SETTINGS.hideLazerStableLinks,
            ),
            skinColumnWidths: sanitizeSkinColumnWidths(obj.skinColumnWidths),
            fastScrollOnPlay: readBoolean(
                obj,
                "fastScrollOnPlay",
                DEFAULT_SETTINGS.fastScrollOnPlay,
            ),

            fastScrollBeats: clampFastScrollBeats(
                readNumber(
                    obj,
                    "fastScrollBeats",
                    DEFAULT_SETTINGS.fastScrollBeats,
                ),
            ),
            libraryAutoPreviewDiff: readBoolean(
                obj,
                "libraryAutoPreviewDiff",
                DEFAULT_SETTINGS.libraryAutoPreviewDiff,
            ),
            playtestJudgmentMode:
                obj.playtestJudgmentMode === "default" ||
                obj.playtestJudgmentMode === "mapOd" ||
                obj.playtestJudgmentMode === "custom"
                    ? obj.playtestJudgmentMode
                    : DEFAULT_SETTINGS.playtestJudgmentMode,
            playtestCustomWindows: sanitizeJudgmentWindows(
                obj.playtestCustomWindows,
            ),
            audioVisualMode,
            spectrogramOpacity: clampSpecOpacity(
                readNumber(
                    obj,
                    "spectrogramOpacity",
                    DEFAULT_SETTINGS.spectrogramOpacity,
                ),
            ),
            spectrogramScale: sanitizeSpecScale(obj.spectrogramScale),
            spectrogramMinHz: specRange.minHz,
            spectrogramMaxHz: specRange.maxHz,
            spectrogramGainDb: clampSpecGainDb(
                readNumber(
                    obj,
                    "spectrogramGainDb",
                    DEFAULT_SETTINGS.spectrogramGainDb,
                ),
            ),
            spectrogramRangeDb: clampSpecRangeDb(
                readNumber(
                    obj,
                    "spectrogramRangeDb",
                    DEFAULT_SETTINGS.spectrogramRangeDb,
                ),
            ),
            spectrogramPalette: sanitizeSpecPalette(obj.spectrogramPalette),
            disabledPluginIds: sanitizeDisabledPluginIds(obj.disabledPluginIds),
            dockLayout,
            uiLayout: sanitizeUiLayout(obj.uiLayout, dockLayout),
            layoutPresets,
            activeLayoutPresetId: sanitizeActivePresetId(
                obj.activeLayoutPresetId,
                layoutPresets,
            ),
            pluginParams: sanitizePluginParams(obj.pluginParams),
            discordPresenceEnabled: readBoolean(
                obj,
                "discordPresenceEnabled",
                DEFAULT_SETTINGS.discordPresenceEnabled,
            ),
            discordShowMapDetails: readBoolean(
                obj,
                "discordShowMapDetails",
                DEFAULT_SETTINGS.discordShowMapDetails,
            ),
            checkUpdatesOnStartup: readBoolean(
                obj,
                "checkUpdatesOnStartup",
                DEFAULT_SETTINGS.checkUpdatesOnStartup,
            ),
            collabAutoDownloadFiles: readBoolean(
                obj,
                "collabAutoDownloadFiles",
                DEFAULT_SETTINGS.collabAutoDownloadFiles,
            ),
            collabAutoAcceptUploads: readBoolean(
                obj,
                "collabAutoAcceptUploads",
                DEFAULT_SETTINGS.collabAutoAcceptUploads,
            ),
            collabProfileName:
                typeof obj.collabProfileName === "string"
                    ? cleanProfileName(obj.collabProfileName)
                    : DEFAULT_SETTINGS.collabProfileName,
            collabProfileAvatar: isValidAvatar(obj.collabProfileAvatar)
                ? obj.collabProfileAvatar
                : DEFAULT_SETTINGS.collabProfileAvatar,
            collabProfileColor:
                cleanProfileColor(obj.collabProfileColor) ??
                DEFAULT_SETTINGS.collabProfileColor,
            collabCursorLabel:
                obj.collabCursorLabel === "name" ||
                obj.collabCursorLabel === "picture"
                    ? obj.collabCursorLabel
                    : DEFAULT_SETTINGS.collabCursorLabel,
            collabJoinPolicy:
                obj.collabJoinPolicy === "open" ||
                obj.collabJoinPolicy === "ask" ||
                obj.collabJoinPolicy === "whitelistOnly"
                    ? obj.collabJoinPolicy
                    : DEFAULT_SETTINGS.collabJoinPolicy,
            collabDefaultRole:
                obj.collabDefaultRole === "editor" ||
                obj.collabDefaultRole === "viewer"
                    ? obj.collabDefaultRole
                    : DEFAULT_SETTINGS.collabDefaultRole,
            collabWhitelist: readWhitelist(obj.collabWhitelist),
            discordShowCollabUsers: readBoolean(
                obj,
                "discordShowCollabUsers",
                DEFAULT_SETTINGS.discordShowCollabUsers,
            ),
            collabChatPopups: readBoolean(
                obj,
                "collabChatPopups",
                DEFAULT_SETTINGS.collabChatPopups,
            ),
            collabChatSound: readBoolean(
                obj,
                "collabChatSound",
                DEFAULT_SETTINGS.collabChatSound,
            ),
            collabChatSoundVolume: clampVolume(
                readNumber(
                    obj,
                    "collabChatSoundVolume",
                    DEFAULT_SETTINGS.collabChatSoundVolume,
                ),
            ),
            editorSkinId: readString(
                obj,
                "editorSkinId",
                DEFAULT_SETTINGS.editorSkinId,
            ),
            showTimingLines: readBoolean(
                obj,
                "showTimingLines",
                DEFAULT_SETTINGS.showTimingLines,
            ),
            riceOnLn: readBoolean(obj, "riceOnLn", DEFAULT_SETTINGS.riceOnLn),
            freeGhost: readBoolean(
                obj,
                "freeGhost",
                DEFAULT_SETTINGS.freeGhost,
            ),
            rateIndependentScroll: readBoolean(
                obj,
                "rateIndependentScroll",
                DEFAULT_SETTINGS.rateIndependentScroll,
            ),
            densityColorMode: DENSITY_COLOR_MODES.includes(
                obj.densityColorMode as DensityColorMode,
            )
                ? (obj.densityColorMode as DensityColorMode)
                : DEFAULT_SETTINGS.densityColorMode,
            snapColors: sanitizeSnapColors(obj.snapColors),
            coarseSnapOpacity: clampFieldOpacity(
                readNumber(
                    obj,
                    "coarseSnapOpacity",
                    DEFAULT_SETTINGS.coarseSnapOpacity,
                ),
            ),
            playtestSkinId: readString(
                obj,
                "playtestSkinId",
                DEFAULT_SETTINGS.playtestSkinId,
            ),
            masterVolume: clampVolume(
                readNumber(obj, "masterVolume", DEFAULT_SETTINGS.masterVolume),
            ),
            masterMuted: readBoolean(
                obj,
                "masterMuted",
                DEFAULT_SETTINGS.masterMuted,
            ),
            musicMuted: readBoolean(
                obj,
                "musicMuted",
                DEFAULT_SETTINGS.musicMuted,
            ),
            homeMusicEnabled: readBoolean(
                obj,
                "homeMusicEnabled",
                DEFAULT_SETTINGS.homeMusicEnabled,
            ),
            // Older settings that had the music off start paused
            homeMusicPaused: readBoolean(
                obj,
                "homeMusicPaused",
                !readBoolean(
                    obj,
                    "homeMusicEnabled",
                    DEFAULT_SETTINGS.homeMusicEnabled,
                ),
            ),
            homeMapNameMode:
                obj.homeMapNameMode === "set" ||
                obj.homeMapNameMode === "difficulty" ||
                obj.homeMapNameMode === "smart"
                    ? obj.homeMapNameMode
                    : DEFAULT_SETTINGS.homeMapNameMode,
            audioOutputDeviceId: readString(
                obj,
                "audioOutputDeviceId",
                DEFAULT_SETTINGS.audioOutputDeviceId,
            ),
            customDefaultHitsound: readBoolean(
                obj,
                "customDefaultHitsound",
                DEFAULT_SETTINGS.customDefaultHitsound,
            ),
            referenceSkinId: readString(
                obj,
                "referenceSkinId",
                DEFAULT_SETTINGS.referenceSkinId,
            ),
            referenceSvOn: readBoolean(
                obj,
                "referenceSvOn",
                DEFAULT_SETTINGS.referenceSvOn,
            ),
            upscroll: readBoolean(obj, "upscroll", DEFAULT_SETTINGS.upscroll),
            // Older settings had one direction for both: playtest keeps it
            playtestUpscroll: readBoolean(
                obj,
                "playtestUpscroll",
                readBoolean(obj, "upscroll", DEFAULT_SETTINGS.playtestUpscroll),
            ),
            playtestJudgementLine:
                obj.playtestJudgementLine === "skin" ||
                obj.playtestJudgementLine === "show" ||
                obj.playtestJudgementLine === "hide"
                    ? obj.playtestJudgementLine
                    : DEFAULT_SETTINGS.playtestJudgementLine,
            playtestLeadInSec: clampPlaytestLeadIn(
                readNumber(
                    obj,
                    "playtestLeadInSec",
                    DEFAULT_SETTINGS.playtestLeadInSec,
                ),
            ),
            sectionLabelFontSize: clampSectionLabelFontSize(
                readNumber(
                    obj,
                    "sectionLabelFontSize",
                    DEFAULT_SETTINGS.sectionLabelFontSize,
                ),
            ),
            rateStep: clampRateStep(
                readNumber(obj, "rateStep", DEFAULT_SETTINGS.rateStep),
            ),
            uiScale: clampUiScale(
                readNumber(obj, "uiScale", DEFAULT_SETTINGS.uiScale),
            ),
            customSnaps: sanitizeCustomSnaps(obj.customSnaps),
            smSnapBpmSkipPrompt: readBoolean(
                obj,
                "smSnapBpmSkipPrompt",
                DEFAULT_SETTINGS.smSnapBpmSkipPrompt,
            ),
            waveformGain: clampWaveformGain(
                readNumber(obj, "waveformGain", DEFAULT_SETTINGS.waveformGain),
            ),
            waveformThreshold: clampWaveformThreshold(
                readNumber(
                    obj,
                    "waveformThreshold",
                    DEFAULT_SETTINGS.waveformThreshold,
                ),
            ),
            waveformColorMode:
                obj.waveformColorMode === "solid" ||
                obj.waveformColorMode === "rgb"
                    ? obj.waveformColorMode
                    : DEFAULT_SETTINGS.waveformColorMode,
            musicVolume: clamp(
                readNumber(obj, "musicVolume", DEFAULT_SETTINGS.musicVolume),
                0,
                1,
            ),
            clickVolume: clamp(
                readNumber(obj, "clickVolume", DEFAULT_SETTINGS.clickVolume),
                0,
                MAX_CLICK_VOLUME,
            ),
            defaultHitsoundLineVolume: readBoolean(
                obj,
                "defaultHitsoundLineVolume",
                DEFAULT_SETTINGS.defaultHitsoundLineVolume,
            ),
            chordVolumes: sanitizeChordVolumes(obj.chordVolumes),
            fieldOpacity: clampFieldOpacity(
                readNumber(obj, "fieldOpacity", DEFAULT_SETTINGS.fieldOpacity),
            ),
            librarySortBy: sanitizeLibrarySortBy(obj.librarySortBy),
            audioDecoder:
                obj.audioDecoder === "rust" || obj.audioDecoder === "chromium"
                    ? obj.audioDecoder
                    : DEFAULT_SETTINGS.audioDecoder,
            clickOffsetMs: clampClickOffset(
                readNumber(
                    obj,
                    "clickOffsetMs",
                    DEFAULT_SETTINGS.clickOffsetMs,
                ),
            ),
            stableAudioOffsetMs: libraryAudioOffsets["osu-stable"],
            libraryAudioOffsets,
            mapHitsoundsOn: readBoolean(
                obj,
                "mapHitsoundsOn",
                DEFAULT_SETTINGS.mapHitsoundsOn,
            ),
            equalChordVolume: readBoolean(
                obj,
                "equalChordVolume",
                DEFAULT_SETTINGS.equalChordVolume,
            ),
            clicksOn: readBoolean(obj, "clicksOn", DEFAULT_SETTINGS.clicksOn),
            metronomeOn: readBoolean(
                obj,
                "metronomeOn",
                DEFAULT_SETTINGS.metronomeOn,
            ),
            metronomeVolume: clamp(
                readNumber(
                    obj,
                    "metronomeVolume",
                    DEFAULT_SETTINGS.metronomeVolume,
                ),
                0,
                1,
            ),
            playtestHitsoundsOn: readBoolean(
                obj,
                "playtestHitsoundsOn",
                DEFAULT_SETTINGS.playtestHitsoundsOn,
            ),
            pxPerMs: clampZoom(
                readNumber(obj, "pxPerMs", DEFAULT_SETTINGS.pxPerMs),
            ),
            backgroundDim: clamp(
                readNumber(
                    obj,
                    "backgroundDim",
                    DEFAULT_SETTINGS.backgroundDim,
                ),
                0,
                1,
            ),
            showFpsCounter: readBoolean(
                obj,
                "showFpsCounter",
                DEFAULT_SETTINGS.showFpsCounter,
            ),
            invertScroll: readBoolean(
                obj,
                "invertScroll",
                DEFAULT_SETTINGS.invertScroll,
            ),
            playbackRate: clampRate(
                readNumber(obj, "playbackRate", DEFAULT_SETTINGS.playbackRate),
            ),
            preservePitch: readBoolean(
                obj,
                "preservePitch",
                DEFAULT_SETTINGS.preservePitch,
            ),
        };
    } catch {
        return {
            ...DEFAULT_SETTINGS,
            libraryAudioOffsets: { ...DEFAULT_LIBRARY_AUDIO_OFFSETS },
            snapColors: cloneSnapColors(DEFAULT_SNAP_COLORS),
        };
    }
}

export function serializeSettings(settings: Settings): string {
    return JSON.stringify(settings);
}
