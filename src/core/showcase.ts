// Showcase mode: background, auto-played playfield, map info, snap
// indicator and stickers, laid out for recording. The layout is global (part
// of UiLayout, so presets carry it) and never depends on the open map.

import {
    clampHudScale,
    defaultHudElement,
    resolveHudCenter,
    sanitizeHudLayout,
    setHudElement,
    type HudElementLayout,
    type HudLayout,
    type HudPoint,
    type HudSize,
} from "./hudLayout";
import { noteEnd, type Chart, type Note } from "./model";
import { getCachedSmBeatClock } from "./smTiming";
import { timingPointIndexAt } from "./timing";

export const SHOWCASE_ELEMENTS = ["playfield", "info", "snap"] as const;
export type ShowcaseElementId = (typeof SHOWCASE_ELEMENTS)[number];

export const SHOWCASE_ELEMENT_LABELS: Record<ShowcaseElementId, string> = {
    playfield: "Playfield",
    info: "Map info",
    snap: "Snap",
};

export const SHOWCASE_INFO_FIELDS = [
    "title",
    "artist",
    "mapper",
    "diff",
    "keys",
    "sr",
] as const;
export type ShowcaseInfoField = (typeof SHOWCASE_INFO_FIELDS)[number];

export const SHOWCASE_INFO_LABELS: Record<ShowcaseInfoField, string> = {
    title: "Title",
    artist: "Artist",
    mapper: "Mapper",
    diff: "Difficulty",
    keys: "Keys",
    sr: "Star rating",
};

// An image of the sticker library placed on the showcase: center as pane
// fractions, scale of its base width (STICKER_BASE_WIDTH). `file` is its
// name in the library folder (never a full path: presets are shared).
export interface ShowcaseSticker {
    id: string;
    file: string;
    x: number;
    y: number;
    scale: number;
}

export type ShowcasePluginParams = Record<string, boolean | number | string>;

// A "showcase" plugin placed on the showcase: same placement as stickers,
// with its own settings, so one plugin can be placed more than once
export interface ShowcasePluginBox {
    id: string;
    pluginId: string;
    x: number;
    y: number;
    scale: number;
    // Only the settings the user changed
    params: ShowcasePluginParams;
}

export interface ShowcaseLayout {
    // Playfield: x = center, scale = column width (y is not used);
    // info / snap: position, size and visibility
    elements: HudLayout<ShowcaseElementId>;
    // How visible the map background is (0 = black, 1 = full)
    backgroundOpacity: number;
    info: Record<ShowcaseInfoField, boolean>;
    stickers: ShowcaseSticker[];
    plugins: ShowcasePluginBox[];
    // Fewest consecutive note rows (chords count once) the snap indicator
    // needs to show a snap (one of SNAP_MIN_ROWS_OPTIONS)
    snapMinRows: number;
    // Jump past the note-less intro on its own when playback starts there
    autoSkipIntro: boolean;
    // After the last note: fade picture and sound to black, then leave
    autoEnd: boolean;
}

export const STICKER_BASE_WIDTH = 160;
export const MAX_SHOWCASE_STICKERS = 40;
export const MAX_SHOWCASE_PLUGINS = 8;
// Size of a plugin element's box at scale 1 (its text is centered in it)
export const SHOWCASE_PLUGIN_BOX: HudSize = { w: 170, h: 50 };
const MAX_PLUGIN_BOX_PARAMS = 64;
const MAX_PLUGIN_PARAM_TEXT = 1000;
export const DEFAULT_SHOWCASE_BG_OPACITY = 0.35;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function round3(n: number): number {
    return Math.round(n * 1000) / 1000;
}

export function defaultShowcaseLayout(): ShowcaseLayout {
    const elements = {} as HudLayout<ShowcaseElementId>;
    for (const id of SHOWCASE_ELEMENTS) elements[id] = defaultHudElement();
    const info = {} as Record<ShowcaseInfoField, boolean>;
    for (const f of SHOWCASE_INFO_FIELDS) info[f] = true;
    return {
        elements,
        backgroundOpacity: DEFAULT_SHOWCASE_BG_OPACITY,
        info,
        stickers: [],
        plugins: [],
        snapMinRows: SNAP_RUN_MIN_ROWS,
        autoSkipIntro: false,
        autoEnd: true,
    };
}

function sanitizeSnapMinRows(raw: unknown): number {
    return typeof raw === "number" && SNAP_MIN_ROWS_OPTIONS.includes(raw)
        ? raw
        : SNAP_RUN_MIN_ROWS;
}

const STICKER_EXTENSIONS: readonly string[] = [
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "bmp",
];

// The file name at the end of a path (stickers used to be stored with the
// full path of the library folder)
export function stickerBaseName(raw: string): string {
    return raw.slice(Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\")) + 1);
}

// Only names the library gives (showcase.rs valid_sticker_name): slug, '_',
// digits, '.', image extension
export function isValidStickerName(name: string): boolean {
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return false;
    return (
        /^[a-z0-9_-]+$/.test(name.slice(0, dot)) &&
        STICKER_EXTENSIONS.includes(name.slice(dot + 1))
    );
}

function sanitizeSticker(raw: unknown): ShowcaseSticker | null {
    if (!isRecord(raw)) return null;
    const { id, x, y, scale } = raw;
    if (typeof id !== "string" || !id || id.length > 64) return null;
    // `path`: layouts saved before stickers kept only their name
    const stored = typeof raw.file === "string" ? raw.file : raw.path;
    if (typeof stored !== "string" || stored.length > 1024) return null;
    const file = stickerBaseName(stored);
    if (!isValidStickerName(file)) return null;
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return {
        id,
        file,
        x: round3(Math.min(1, Math.max(0, x))),
        y: round3(Math.min(1, Math.max(0, y))),
        scale: clampHudScale(typeof scale === "number" ? scale : 1),
    };
}

// Keeps only plain values; the plugin's own definitions check them on a run
function sanitizePluginBoxParams(raw: unknown): ShowcasePluginParams {
    const out: ShowcasePluginParams = {};
    if (!isRecord(raw)) return out;
    for (const [key, value] of Object.entries(raw).slice(
        0,
        MAX_PLUGIN_BOX_PARAMS,
    )) {
        if (
            typeof value === "boolean" ||
            (typeof value === "number" && Number.isFinite(value))
        ) {
            out[key] = value;
        } else if (typeof value === "string") {
            out[key] = value.slice(0, MAX_PLUGIN_PARAM_TEXT);
        }
    }
    return out;
}

function sanitizePluginBox(raw: unknown): ShowcasePluginBox | null {
    if (!isRecord(raw)) return null;
    const { id, pluginId, x, y, scale } = raw;
    if (typeof id !== "string" || !id || id.length > 64) return null;
    if (typeof pluginId !== "string" || !pluginId || pluginId.length > 300) {
        return null;
    }
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return {
        id,
        pluginId,
        x: round3(Math.min(1, Math.max(0, x))),
        y: round3(Math.min(1, Math.max(0, y))),
        scale: clampHudScale(typeof scale === "number" ? scale : 1),
        params: sanitizePluginBoxParams(raw.params),
    };
}

export function sanitizeShowcaseLayout(raw: unknown): ShowcaseLayout {
    const fallback = defaultShowcaseLayout();
    if (!isRecord(raw)) return fallback;
    const infoRaw = isRecord(raw.info) ? raw.info : {};
    const info = {} as Record<ShowcaseInfoField, boolean>;
    for (const f of SHOWCASE_INFO_FIELDS) {
        info[f] = typeof infoRaw[f] === "boolean" ? infoRaw[f] : true;
    }
    const stickers: ShowcaseSticker[] = [];
    const ids = new Set<string>();
    if (Array.isArray(raw.stickers)) {
        for (const item of raw.stickers) {
            if (stickers.length >= MAX_SHOWCASE_STICKERS) break;
            const sticker = sanitizeSticker(item);
            if (!sticker || ids.has(sticker.id)) continue;
            ids.add(sticker.id);
            stickers.push(sticker);
        }
    }
    const plugins: ShowcasePluginBox[] = [];
    if (Array.isArray(raw.plugins)) {
        for (const item of raw.plugins) {
            if (plugins.length >= MAX_SHOWCASE_PLUGINS) break;
            const box = sanitizePluginBox(item);
            if (!box || plugins.some((p) => p.id === box.id)) continue;
            plugins.push(box);
        }
    }
    const opacity = raw.backgroundOpacity;
    return {
        elements: sanitizeHudLayout(
            raw.elements,
            SHOWCASE_ELEMENTS,
            fallback.elements,
        ),
        backgroundOpacity:
            typeof opacity === "number" && Number.isFinite(opacity)
                ? Math.round(Math.min(1, Math.max(0, opacity)) * 100) / 100
                : fallback.backgroundOpacity,
        info,
        stickers,
        plugins,
        snapMinRows: sanitizeSnapMinRows(raw.snapMinRows),
        autoSkipIntro:
            typeof raw.autoSkipIntro === "boolean"
                ? raw.autoSkipIntro
                : fallback.autoSkipIntro,
        // Layouts saved before 1.1.x have no autoEnd: on by default
        autoEnd:
            typeof raw.autoEnd === "boolean" ? raw.autoEnd : fallback.autoEnd,
    };
}

export function setShowcaseElement(
    layout: ShowcaseLayout,
    id: ShowcaseElementId,
    patch: Partial<HudElementLayout> | null,
): ShowcaseLayout {
    const elements = setHudElement(
        layout.elements,
        id,
        patch,
        defaultHudElement(),
    );
    return elements === layout.elements ? layout : { ...layout, elements };
}

export function addShowcaseSticker(
    layout: ShowcaseLayout,
    file: string,
    id: string,
    at?: HudPoint,
): ShowcaseLayout {
    if (layout.stickers.length >= MAX_SHOWCASE_STICKERS) return layout;
    // Without a spot, new stickers start near the middle, slightly cascaded
    const n = layout.stickers.length % 6;
    const sticker = sanitizeSticker({
        id,
        file,
        x: at?.x ?? 0.3 + n * 0.04,
        y: at?.y ?? 0.3 + n * 0.04,
        scale: 1,
    });
    return sticker
        ? { ...layout, stickers: [...layout.stickers, sticker] }
        : layout;
}

export function updateShowcaseSticker(
    layout: ShowcaseLayout,
    id: string,
    patch: Partial<Pick<ShowcaseSticker, "x" | "y" | "scale">>,
): ShowcaseLayout {
    let changed = false;
    const stickers = layout.stickers.map((s) => {
        if (s.id !== id) return s;
        const next = sanitizeSticker({ ...s, ...patch }) ?? s;
        if (next.x !== s.x || next.y !== s.y || next.scale !== s.scale) {
            changed = true;
        }
        return next;
    });
    return changed ? { ...layout, stickers } : layout;
}

export function removeShowcaseSticker(
    layout: ShowcaseLayout,
    id: string,
): ShowcaseLayout {
    const stickers = layout.stickers.filter((s) => s.id !== id);
    return stickers.length === layout.stickers.length
        ? layout
        : { ...layout, stickers };
}

export function addShowcasePlugin(
    layout: ShowcaseLayout,
    pluginId: string,
    id: string,
    at: HudPoint,
): ShowcaseLayout {
    if (layout.plugins.length >= MAX_SHOWCASE_PLUGINS) return layout;
    const box = sanitizePluginBox({ id, pluginId, ...at, scale: 1 });
    return box ? { ...layout, plugins: [...layout.plugins, box] } : layout;
}

export function updateShowcasePlugin(
    layout: ShowcaseLayout,
    id: string,
    patch: Partial<Pick<ShowcasePluginBox, "x" | "y" | "scale" | "params">>,
): ShowcaseLayout {
    let changed = false;
    const plugins = layout.plugins.map((p) => {
        if (p.id !== id) return p;
        const next = sanitizePluginBox({ ...p, ...patch }) ?? p;
        if (JSON.stringify(next) === JSON.stringify(p)) return p;
        changed = true;
        return next;
    });
    return changed ? { ...layout, plugins } : layout;
}

export function removeShowcasePlugin(
    layout: ShowcaseLayout,
    id: string,
): ShowcaseLayout {
    const plugins = layout.plugins.filter((p) => p.id !== id);
    return plugins.length === layout.plugins.length
        ? layout
        : { ...layout, plugins };
}

// --- Geometry ---

export interface ShowcaseGeometry {
    width: number;
    height: number;
    // Playfield width at scale 1 (px)
    fieldWidth: number;
    // Map info box size (it grows with the shown fields)
    infoSize: HudSize;
}

export const SNAP_BOX: HudSize = { w: 64, h: 34 };

// Default spots: playfield centered, map info bottom right, snap top right
export function showcaseDefaultCenters(
    geom: ShowcaseGeometry,
): Record<ShowcaseElementId, HudPoint> {
    return {
        playfield: { x: geom.width / 2, y: geom.height / 2 },
        info: {
            x: geom.width - 24 - geom.infoSize.w / 2,
            y: geom.height - 24 - geom.infoSize.h / 2,
        },
        snap: {
            x: geom.width - 24 - SNAP_BOX.w / 2,
            y: 24 + SNAP_BOX.h / 2,
        },
    };
}

export interface ShowcaseBox extends HudPoint, HudSize {
    scale: number;
    visible: boolean;
}

export function showcaseBoxes(
    geom: ShowcaseGeometry,
    layout: ShowcaseLayout,
): Record<ShowcaseElementId, ShowcaseBox> {
    const defaults = showcaseDefaultCenters(geom);
    const sizes: Record<ShowcaseElementId, HudSize> = {
        playfield: { w: geom.fieldWidth, h: geom.height * 0.9 },
        info: geom.infoSize,
        snap: SNAP_BOX,
    };
    const out = {} as Record<ShowcaseElementId, ShowcaseBox>;
    for (const id of SHOWCASE_ELEMENTS) {
        const el = layout.elements[id];
        const center = resolveHudCenter(
            el,
            defaults[id],
            geom.width,
            geom.height,
            { ...sizes[id], scale: el.scale },
        );
        out[id] = {
            ...center,
            // The playfield always spans the full height
            ...(id === "playfield" ? { y: geom.height / 2 } : {}),
            ...sizes[id],
            scale: el.scale,
            visible: el.visible,
        };
    }
    return out;
}

// --- Snap indicator ---

// A stretch of the chart where at least `minRows` consecutive note rows
// (chords count once) are the same snap apart
export interface SnapRun {
    start: number;
    end: number;
    divisor: number;
}

export const SNAP_RUN_MIN_ROWS = 4;
export const SNAP_MIN_ROWS_OPTIONS: readonly number[] = [2, 3, 4, 5, 6, 8];
// Ascending: the smallest divisor that fits a gap wins. Tuplets (1/5, 1/7...)
// are listed so their gaps are not read as a fine grid (1/48, 1/64)
const SNAP_CANDIDATES = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 20, 24, 32, 48, 64,
];
// Timing error (ms) still read as "on the grid": covers .osu whole-ms note
// times, but never more than this share of the grid step, so fine grids do
// not swallow every gap
const SNAP_TOLERANCE_MS = 2;
const SNAP_TOLERANCE_REL = 0.2;
// Rows closer than this are one chord
const ROW_EPS_MS = 1.5;

// Beat position (from the song start) of every time, for gap measuring
function beatReader(chart: Chart): (ms: number) => number {
    if (chart.smTiming) {
        const clock = getCachedSmBeatClock(chart.smTiming);
        return (ms) => clock.msToBeat(ms);
    }
    const tps = chart.timingPoints;
    const starts: number[] = [];
    let acc = 0;
    for (let i = 0; i < tps.length; i++) {
        starts.push(acc);
        if (i + 1 < tps.length) {
            const len = 60000 / Math.abs(tps[i].bpm);
            if (Number.isFinite(len) && len > 0) {
                acc += (tps[i + 1].time - tps[i].time) / len;
            }
        }
    }
    return (ms) => {
        const i = timingPointIndexAt(tps, ms);
        if (i < 0) return ms / 500;
        const len = 60000 / Math.abs(tps[i].bpm);
        if (!Number.isFinite(len) || len <= 0) return starts[i];
        return starts[i] + (ms - tps[i].time) / len;
    };
}

// Snap of a gap: the smallest divisor d with the gap on the 1/d grid
export function gapSnapDivisor(gapBeats: number, beatLenMs: number): number {
    if (!(gapBeats > 0) || !(beatLenMs > 0)) return 0;
    for (const d of SNAP_CANDIDATES) {
        const steps = gapBeats * d;
        const stepMs = beatLenMs / d;
        const errMs = Math.abs(steps - Math.round(steps)) * stepMs;
        const tolMs = Math.min(SNAP_TOLERANCE_MS, stepMs * SNAP_TOLERANCE_REL);
        if (Math.round(steps) >= 1 && errMs <= tolMs) return d;
    }
    return 0;
}

function playableHeads(notes: readonly Note[]): number[] {
    const times: number[] = [];
    for (const n of notes) {
        if (n.type === "mine" || n.fake) continue;
        times.push(n.time);
    }
    times.sort((a, b) => a - b);
    const rows: number[] = [];
    for (const t of times) {
        if (rows.length === 0 || t - rows[rows.length - 1] > ROW_EPS_MS) {
            rows.push(t);
        }
    }
    return rows;
}

export function computeSnapRuns(
    chart: Chart,
    minRows: number = SNAP_RUN_MIN_ROWS,
): SnapRun[] {
    const rows = playableHeads(chart.notes);
    if (rows.length < minRows) return [];
    const beatAt = beatReader(chart);
    const beats = rows.map(beatAt);
    const divisors: number[] = [];
    for (let i = 0; i + 1 < rows.length; i++) {
        const gap = beats[i + 1] - beats[i];
        const ms = rows[i + 1] - rows[i];
        divisors.push(gap > 0 ? gapSnapDivisor(gap, ms / gap) : 0);
    }
    const runs: SnapRun[] = [];
    let i = 0;
    while (i < divisors.length) {
        const d = divisors[i];
        let j = i;
        while (j + 1 < divisors.length && divisors[j + 1] === d) j++;
        // Gaps i..j join rows i..j+1
        if (d > 0 && j - i + 2 >= minRows) {
            runs.push({ start: rows[i], end: rows[j + 1], divisor: d });
        }
        i = j + 1;
    }
    return runs;
}

// Run playing at `ms` (it stays shown a moment after its last row)
export function snapRunAt(
    runs: readonly SnapRun[],
    ms: number,
    holdMs = 200,
): SnapRun | null {
    let lo = 0;
    let hi = runs.length - 1;
    let found = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (runs[mid].start <= ms) {
            found = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    if (found < 0) return null;
    const run = runs[found];
    return ms <= run.end + holdMs ? run : null;
}

// --- Intro skip ---

// The skip lands this long before the first note, so it scrolls in
export const INTRO_SKIP_LEAD_MS = 2000;
// No skip when it would save less than this
export const INTRO_SKIP_MIN_GAIN_MS = 1000;

// Where skipping the note-less intro lands, or null when the intro is too
// short to be worth it
export function introSkipTarget(chart: Chart): number | null {
    let first = Infinity;
    for (const n of chart.notes) {
        if (n.type === "mine" || n.fake) continue;
        if (n.time < first) first = n.time;
    }
    if (!Number.isFinite(first)) return null;
    const target = first - INTRO_SKIP_LEAD_MS;
    return target >= INTRO_SKIP_MIN_GAIN_MS ? target : null;
}

// Whether `ms` is still far enough before the skip target to skip
export function canSkipIntro(target: number | null, ms: number): boolean {
    return target !== null && ms < target - INTRO_SKIP_MIN_GAIN_MS;
}

// --- Lead-in and outro ---

// Playback that starts before the first note shows at least this much
// (song ms) of the chart scrolling in first, so maps whose notes start
// right away do not begin mid-screen
export const SHOWCASE_LEAD_IN_MS = 3000;

// Extra song time (ms) shown before playing from `fromMs`: 0 when starting
// past the first note or with enough time before it. Mines and fakes count:
// they are on screen too.
export function showcaseLeadInMs(chart: Chart, fromMs: number): number {
    let first = Infinity;
    for (const n of chart.notes) {
        if (n.time < first) first = n.time;
    }
    if (!Number.isFinite(first) || fromMs > first) return 0;
    return Math.max(0, SHOWCASE_LEAD_IN_MS - (first - fromMs));
}

// End of the map: the end of its last note (release for holds), mines and
// fakes included; null without notes
export function showcaseEndMs(chart: Chart): number | null {
    if (chart.notes.length === 0) return null;
    let end = -Infinity;
    for (const n of chart.notes) end = Math.max(end, noteEnd(n));
    return end;
}

// Outro after the end of the map (wall-clock ms): wait, fade picture and
// sound to black, stay black, then leave the showcase
export const OUTRO_DELAY_MS = 1000;
export const OUTRO_FADE_MS = 2000;
export const OUTRO_HOLD_MS = 2000;

export interface ShowcaseOutroFrame {
    // Opacity of the black cover (0..1)
    black: number;
    // Output level (0..1)
    gain: number;
    done: boolean;
}

export function showcaseOutroAt(elapsedMs: number): ShowcaseOutroFrame {
    const fade = Math.min(
        1,
        Math.max(0, (elapsedMs - OUTRO_DELAY_MS) / OUTRO_FADE_MS),
    );
    return {
        black: fade,
        gain: 1 - fade,
        done: elapsedMs >= OUTRO_DELAY_MS + OUTRO_FADE_MS + OUTRO_HOLD_MS,
    };
}
