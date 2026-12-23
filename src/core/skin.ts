export const DEFAULT_EDITOR_SKIN_ID = "hiro-default";
export const DEFAULT_REFERENCE_SKIN_ID = "hiro-reference";
export const INHERIT_SKIN_ID = "inherit";

export const MIN_NOTE_HEIGHT_SCALE = 0.5;
export const MAX_NOTE_HEIGHT_SCALE = 2.5;

// Fallback GPU texture limit for skin sprites when the real one can't be
// queried. Sprites larger than the limit can't live in a single GPU texture,
// which makes every Canvas 2D drawImage of them take a very slow path.
export const MAX_SKIN_SPRITE_DIM = 16384;

export interface SpriteDrawSize {
    width: number;
    height: number;
}

// Returns the size a sprite must be baked to so both sides fit within
// `maxDim`, or null when it already fits. Each axis is clamped on its own:
// sprites are always drawn into explicit destination rectangles, so only the
// overflowing axis loses detail (e.g. 128x40000 -> 128x16384).
export function fitSpriteDrawSize(
    natW: number,
    natH: number,
    maxDim: number,
): SpriteDrawSize | null {
    if (
        !Number.isFinite(natW) ||
        !Number.isFinite(natH) ||
        !Number.isFinite(maxDim) ||
        natW <= 0 ||
        natH <= 0 ||
        maxDim <= 0
    ) {
        return null;
    }
    const limit = Math.floor(maxDim);
    if (natW <= limit && natH <= limit) return null;
    return {
        width: Math.max(1, Math.min(limit, Math.round(natW))),
        height: Math.max(1, Math.min(limit, Math.round(natH))),
    };
}

export type SkinKind = "builtin" | "native" | "imported";
export type SkinNoteShape = "bar" | "rounded" | "circle";
export type SkinResolution = "vector" | "sd" | "hd";
export type LaneRole = "lane1" | "lane2" | "laneS";
export type SkinSpriteSlot = keyof SkinLaneSprites;
export type SpriteApplyScope = "single" | "mirror" | "all";
export type LnBodyStyle = 0 | 1 | 2;

export interface SkinLaneColor {
    note: string;
    lnBody: string;
    lnTail: string;
}

export interface SkinLaneSprites {
    note?: string;
    lnHead?: string;
    lnBody?: string;
    lnTail?: string;
    key?: string;
    keyDown?: string;
}

export const MAX_STAGE_LIGHT_FRAMES = 120;
const DEFAULT_STAGE_LIGHT_FPS = 60;

// Light of a pressed key in Playtest and Showcase, behind the receptor
export interface SkinStageLight {
    // Images of the animation (one: static); empty: no light
    frames: string[];
    fps?: number;
    // "#rrggbbaa" tint, one per column
    colors?: string[];
    // How far below the hit position it starts, in osu! units
    offset?: number;
    // Set for osu! images, drawn at osu!'s size (2: @2x). Images picked by
    // hand fill the column and keep their proportions.
    pixelRatio?: 1 | 2;
}

// What the skin.ini of an osu! skin says about the stage of a keymode
export interface SkinIniLayout {
    // One per column, in osu! units (480 px tall screen)
    columnWidths?: number[];
    judgementLine?: boolean;
    // Absent: Hiro's own light (see drawSkinStageLight)
    stageLight?: SkinStageLight;
}

export interface SkinKeymodeConfig extends SkinIniLayout {
    keyCount: number;
    noteShape?: SkinNoteShape;
    noteHeightScale?: number;
    laneColors?: SkinLaneColor[];
    sprites?: SkinLaneSprites[];
    flipUpsideDown?: boolean;
    lnBodyStyle?: LnBodyStyle;
    flipLnTail?: boolean;
}

export interface SkinPalette {
    lane1: SkinLaneColor;
    lane2: SkinLaneColor;
    laneS: SkinLaneColor;
}

export interface HiroSkin {
    version: 1;
    id: string;
    name: string;
    author: string;
    kind: SkinKind;
    resolution: SkinResolution;
    sourceFormat?: "osu";
    noteShape: SkinNoteShape;
    noteHeightScale: number;
    palette: SkinPalette;
    keymodes: Record<number, SkinKeymodeConfig>;
}

export interface ResolvedLaneVisual {
    shape: SkinNoteShape;
    noteHeightScale: number;
    color: SkinLaneColor;
    sprites?: SkinLaneSprites;
    flipUpsideDown: boolean;
    usedFallback: boolean;
    lnBodyStyle: LnBodyStyle;
    flipLnTail: boolean;
}

const BLUE_LANE: SkinLaneColor = {
    note: "#5a7bd8",
    lnBody: "#3d4f8f",
    lnTail: "#7a9bf0",
};

const TEAL_LANE: SkinLaneColor = {
    note: "#2ec4b6",
    lnBody: "#1d7f76",
    lnTail: "#72efdd",
};

const WHITE_LANE: SkinLaneColor = {
    note: "#e6eaf5",
    lnBody: "#8f9bb8",
    lnTail: "#8f9bb8",
};

const CYAN_LANE: SkinLaneColor = {
    note: "#4ea8de",
    lnBody: "#2d6a94",
    lnTail: "#90e0ef",
};

const GOLD_LANE: SkinLaneColor = {
    note: "#f4b942",
    lnBody: "#9c7222",
    lnTail: "#ffd97d",
};

export const BUILTIN_SKINS: readonly HiroSkin[] = [
    {
        version: 1,
        id: DEFAULT_EDITOR_SKIN_ID,
        name: "Hiro Default",
        author: "Hiro",
        kind: "builtin",
        resolution: "vector",
        noteShape: "bar",
        noteHeightScale: 1,
        palette: {
            lane1: { ...BLUE_LANE },
            lane2: { ...BLUE_LANE },
            laneS: { ...BLUE_LANE },
        },
        keymodes: {},
    },
    {
        version: 1,
        id: DEFAULT_REFERENCE_SKIN_ID,
        name: "Hiro Reference",
        author: "Hiro",
        kind: "builtin",
        resolution: "vector",
        noteShape: "bar",
        noteHeightScale: 1,
        palette: {
            lane1: { ...TEAL_LANE },
            lane2: { ...TEAL_LANE },
            laneS: { ...TEAL_LANE },
        },
        keymodes: {},
    },
    {
        version: 1,
        id: "hiro-mania-bars",
        name: "Mania Bars",
        author: "Hiro",
        kind: "builtin",
        resolution: "vector",
        noteShape: "rounded",
        noteHeightScale: 1,
        palette: {
            lane1: { ...WHITE_LANE },
            lane2: { ...CYAN_LANE },
            laneS: { ...GOLD_LANE },
        },
        keymodes: {},
    },
    {
        version: 1,
        id: "hiro-circles",
        name: "Mania Circles",
        author: "Hiro",
        kind: "builtin",
        resolution: "vector",
        noteShape: "circle",
        noteHeightScale: 1,
        palette: {
            lane1: { ...WHITE_LANE },
            lane2: { ...CYAN_LANE },
            laneS: { ...GOLD_LANE },
        },
        keymodes: {},
    },
];

const BUILTIN_SKIN_MAP: ReadonlyMap<string, HiroSkin> = new Map(
    BUILTIN_SKINS.map((s) => [s.id, s]),
);

export function clampNoteHeightScale(value: number): number {
    if (!Number.isFinite(value)) return 1;
    const clamped = Math.min(
        MAX_NOTE_HEIGHT_SCALE,
        Math.max(MIN_NOTE_HEIGHT_SCALE, value),
    );
    return Math.round(clamped * 100) / 100;
}

// Standard symmetrical osu!mania role for any lane in 1K..18K:
// - Odd keymodes place `laneS` in the exact middle.
// - Outer lanes alternate `lane1`, `lane2`, `lane1`, ... moving inward.
export function laneRoleFor(keyCount: number, lane: number): LaneRole {
    const safeKeys = Math.max(1, Math.round(keyCount));
    const safeLane = Math.max(0, Math.min(safeKeys - 1, Math.floor(lane)));
    if (safeKeys % 2 === 1 && safeLane === Math.floor(safeKeys / 2)) {
        return "laneS";
    }
    const distFromEdge = Math.min(safeLane, safeKeys - 1 - safeLane);
    return distFromEdge % 2 === 0 ? "lane1" : "lane2";
}

export function isValidHexColor(value: unknown): value is string {
    return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

function sanitizeLaneColor(
    raw: unknown,
    fallback: SkinLaneColor,
): SkinLaneColor {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { ...fallback };
    }
    const rec = raw as Record<string, unknown>;
    return {
        note: isValidHexColor(rec.note) ? rec.note.trim() : fallback.note,
        lnBody: isValidHexColor(rec.lnBody)
            ? rec.lnBody.trim()
            : fallback.lnBody,
        lnTail: isValidHexColor(rec.lnTail)
            ? rec.lnTail.trim()
            : fallback.lnTail,
    };
}

function isValidNoteShape(value: unknown): value is SkinNoteShape {
    return value === "bar" || value === "rounded" || value === "circle";
}

function sanitizeAssetRel(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const clean = value.trim().replace(/\\/g, "/");
    if (
        clean === "" ||
        clean.startsWith("/") ||
        clean.includes("..") ||
        clean.includes(":")
    ) {
        return undefined;
    }
    return clean;
}

function sanitizeSprites(raw: unknown): SkinLaneSprites {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const rec = raw as Record<string, unknown>;
    const out: SkinLaneSprites = {};
    const note = sanitizeAssetRel(rec.note);
    const lnHead = sanitizeAssetRel(rec.lnHead);
    const lnBody = sanitizeAssetRel(rec.lnBody);
    const lnTail = sanitizeAssetRel(rec.lnTail);
    const key = sanitizeAssetRel(rec.key);
    const keyDown = sanitizeAssetRel(rec.keyDown);
    if (note) out.note = note;
    if (lnHead) out.lnHead = lnHead;
    if (lnBody) out.lnBody = lnBody;
    if (lnTail) out.lnTail = lnTail;
    if (key) out.key = key;
    if (keyDown) out.keyDown = keyDown;
    return out;
}

function sanitizeStageLight(
    raw: unknown,
    keyCount: number,
): SkinStageLight | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const rec = raw as Record<string, unknown>;
    if (!Array.isArray(rec.frames)) return undefined;
    const frames = rec.frames
        .slice(0, MAX_STAGE_LIGHT_FRAMES)
        .map(sanitizeAssetRel)
        .filter((f): f is string => f !== undefined);
    // Only an empty list means "no light", not one with unusable paths
    if (frames.length === 0 && rec.frames.length > 0) return undefined;
    const out: SkinStageLight = { frames };
    if (typeof rec.fps === "number" && rec.fps > 0 && rec.fps <= 1000) {
        out.fps = rec.fps;
    }
    if (
        Array.isArray(rec.colors) &&
        rec.colors.length === keyCount &&
        rec.colors.every(
            (c) => typeof c === "string" && /^#[0-9a-fA-F]{8}$/.test(c),
        )
    ) {
        out.colors = [...(rec.colors as string[])];
    }
    if (typeof rec.offset === "number" && Number.isFinite(rec.offset)) {
        out.offset = rec.offset;
    }
    if (rec.pixelRatio === 1 || rec.pixelRatio === 2) {
        out.pixelRatio = rec.pixelRatio;
    }
    return out;
}

function sanitizeIniLayout(raw: unknown, keyCount: number): SkinIniLayout {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const rec = raw as Record<string, unknown>;
    const out: SkinIniLayout = {};
    if (
        Array.isArray(rec.columnWidths) &&
        rec.columnWidths.length === keyCount &&
        rec.columnWidths.every(
            (w) => typeof w === "number" && Number.isFinite(w) && w >= 0,
        )
    ) {
        out.columnWidths = [...(rec.columnWidths as number[])];
    }
    if (typeof rec.judgementLine === "boolean") {
        out.judgementLine = rec.judgementLine;
    }
    const stageLight = sanitizeStageLight(rec.stageLight, keyCount);
    if (stageLight) out.stageLight = stageLight;
    return out;
}

// Validates the layouts read from a skin.ini, by keymode
export function parseSkinIniLayouts(
    raw: unknown,
): Record<number, SkinIniLayout> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<number, SkinIniLayout> = {};
    for (const [kStr, layoutRaw] of Object.entries(raw)) {
        const k = Number(kStr);
        if (!Number.isInteger(k) || k < 1 || k > 18) continue;
        const layout = sanitizeIniLayout(layoutRaw, k);
        if (Object.keys(layout).length > 0) out[k] = layout;
    }
    return out;
}

function sanitizeSkinId(raw: string): string {
    const cleaned = raw
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);
    return cleaned || "custom-skin";
}

// Validates and normalizes a raw JSON payload into a safe HiroSkin, or returns null.
export function parseHiroSkin(raw: unknown): HiroSkin | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.id !== "string" || rec.id.trim() === "") return null;

    const kind: SkinKind =
        rec.kind === "builtin" ||
        rec.kind === "native" ||
        rec.kind === "imported"
            ? rec.kind
            : "native";
    const resolution: SkinResolution =
        rec.resolution === "vector" ||
        rec.resolution === "sd" ||
        rec.resolution === "hd"
            ? rec.resolution
            : "vector";
    const noteShape: SkinNoteShape = isValidNoteShape(rec.noteShape)
        ? rec.noteShape
        : "bar";
    const noteHeightScale = clampNoteHeightScale(
        typeof rec.noteHeightScale === "number" ? rec.noteHeightScale : 1,
    );

    const rawPalette =
        rec.palette && typeof rec.palette === "object"
            ? (rec.palette as Record<string, unknown>)
            : {};
    const palette: SkinPalette = {
        lane1: sanitizeLaneColor(rawPalette.lane1, WHITE_LANE),
        lane2: sanitizeLaneColor(rawPalette.lane2, CYAN_LANE),
        laneS: sanitizeLaneColor(rawPalette.laneS, GOLD_LANE),
    };

    const keymodes: Record<number, SkinKeymodeConfig> = {};
    if (
        rec.keymodes &&
        typeof rec.keymodes === "object" &&
        !Array.isArray(rec.keymodes)
    ) {
        for (const [kStr, kmRaw] of Object.entries(
            rec.keymodes as Record<string, unknown>,
        )) {
            const k = Number(kStr);
            if (!Number.isInteger(k) || k < 1 || k > 18) continue;
            if (!kmRaw || typeof kmRaw !== "object" || Array.isArray(kmRaw)) {
                continue;
            }
            const km = kmRaw as Record<string, unknown>;
            const cfg: SkinKeymodeConfig = {
                keyCount: k,
                ...sanitizeIniLayout(km, k),
            };
            if (isValidNoteShape(km.noteShape)) cfg.noteShape = km.noteShape;
            if (typeof km.noteHeightScale === "number") {
                cfg.noteHeightScale = clampNoteHeightScale(km.noteHeightScale);
            }
            if (typeof km.flipUpsideDown === "boolean") {
                cfg.flipUpsideDown = km.flipUpsideDown;
            }
            if (
                km.lnBodyStyle === 0 ||
                km.lnBodyStyle === 1 ||
                km.lnBodyStyle === 2
            ) {
                cfg.lnBodyStyle = km.lnBodyStyle;
            }
            if (typeof km.flipLnTail === "boolean") {
                cfg.flipLnTail = km.flipLnTail;
            }
            if (Array.isArray(km.laneColors) && km.laneColors.length === k) {
                cfg.laneColors = km.laneColors.map((c, idx) =>
                    sanitizeLaneColor(c, palette[laneRoleFor(k, idx)]),
                );
            }
            if (Array.isArray(km.sprites) && km.sprites.length === k) {
                cfg.sprites = km.sprites.map(sanitizeSprites);
            }
            keymodes[k] = cfg;
        }
    }

    const name =
        typeof rec.name === "string" && rec.name.trim() !== ""
            ? rec.name.trim()
            : rec.id.trim();
    const author = typeof rec.author === "string" ? rec.author.trim() : "";

    return {
        version: 1,
        id: rec.id.trim(),
        name,
        author,
        kind,
        resolution,
        ...(rec.sourceFormat === "osu" ? { sourceFormat: "osu" } : {}),
        noteShape,
        noteHeightScale,
        palette,
        keymodes,
    };
}

export function createCustomNativeSkin(
    name: string,
    existingIds: ReadonlySet<string>,
    base: HiroSkin = BUILTIN_SKINS[2],
): HiroSkin {
    const cleanName = name.trim() || "Custom Skin";
    const baseId = sanitizeSkinId(cleanName);
    let id = baseId;
    let suffix = 2;
    while (existingIds.has(id) || BUILTIN_SKIN_MAP.has(id)) {
        id = `${baseId}-${suffix}`;
        suffix++;
    }
    return {
        version: 1,
        id,
        name: cleanName,
        author: "User",
        kind: "native",
        resolution: "vector",
        noteShape: base.noteShape,
        noteHeightScale: base.noteHeightScale,
        palette: {
            lane1: { ...base.palette.lane1 },
            lane2: { ...base.palette.lane2 },
            laneS: { ...base.palette.laneS },
        },
        keymodes: {},
    };
}

// Finds a skin by ID across built-ins and user skins, falling back safely.
export function findSkinById(
    allSkins: readonly HiroSkin[],
    skinId: string,
    fallbackId: string = DEFAULT_EDITOR_SKIN_ID,
): HiroSkin {
    const direct = allSkins.find((s) => s.id === skinId);
    if (direct) return direct;
    const fb = allSkins.find((s) => s.id === fallbackId);
    if (fb) return fb;
    return BUILTIN_SKINS[0];
}

// Resolves a context slot (playtest or reference) that may be set to "inherit".
export function resolveContextSkin(
    allSkins: readonly HiroSkin[],
    slotSkinId: string,
    editorSkinId: string,
    fallbackId: string = DEFAULT_EDITOR_SKIN_ID,
): HiroSkin {
    const targetId = slotSkinId === INHERIT_SKIN_ID ? editorSkinId : slotSkinId;
    return findSkinById(allSkins, targetId, fallbackId);
}

// True if `skin` defines at least one sprite or color override for `keyCount`.
export function skinSupportsKeymode(skin: HiroSkin, keyCount: number): boolean {
    if (skin.kind !== "imported") return true;
    const km = skin.keymodes[keyCount];
    if (!km) return false;
    if (km.sprites && km.sprites.some((s) => Boolean(s.note || s.lnHead))) {
        return true;
    }
    return Boolean(km.laneColors && km.laneColors.length === keyCount);
}

export function supportedKeymodesLabel(skin: HiroSkin): string {
    if (skin.kind !== "imported") return "All (1K–18K)";
    const keys = Object.keys(skin.keymodes)
        .map(Number)
        .filter((k) => Number.isInteger(k) && skinSupportsKeymode(skin, k))
        .sort((a, b) => a - b);
    if (keys.length === 0) return "None";
    return keys.map((k) => `${k}K`).join(", ");
}

// Resolves the exact visual instructions for a single lane. If an imported skin
// doesn't cover `keyCount`, falls back internally to Hiro Default.
export function resolveSkinLane(
    skin: HiroSkin,
    keyCount: number,
    lane: number,
): ResolvedLaneVisual {
    const km = skin.keymodes[keyCount];
    const hasCoverage = skinSupportsKeymode(skin, keyCount);
    const activeSkin = hasCoverage ? skin : BUILTIN_SKINS[0];
    const activeKm = hasCoverage ? km : BUILTIN_SKINS[0].keymodes[keyCount];

    const role = laneRoleFor(keyCount, lane);
    const color = activeKm?.laneColors?.[lane] ?? activeSkin.palette[role];
    const sprites = hasCoverage ? km?.sprites?.[lane] : undefined;

    return {
        shape: activeKm?.noteShape ?? activeSkin.noteShape,
        noteHeightScale:
            activeKm?.noteHeightScale ?? activeSkin.noteHeightScale,
        color,
        sprites,
        flipUpsideDown: activeKm?.flipUpsideDown ?? true,
        lnBodyStyle: activeKm?.lnBodyStyle ?? 0,
        usedFallback: !hasCoverage,
        flipLnTail: activeKm?.flipLnTail ?? activeSkin.sourceFormat === "osu",
    };
}

// Collects every unique relative asset path referenced by an imported skin.
export function collectSkinAssetPaths(skin: HiroSkin): string[] {
    const unique = new Set<string>();
    for (const km of Object.values(skin.keymodes)) {
        for (const frame of km.stageLight?.frames ?? []) unique.add(frame);
        if (!km.sprites) continue;
        for (const sp of km.sprites) {
            if (sp.note) unique.add(sp.note);
            if (sp.lnHead) unique.add(sp.lnHead);
            if (sp.lnBody) unique.add(sp.lnBody);
            if (sp.lnTail) unique.add(sp.lnTail);
            if (sp.key) unique.add(sp.key);
            if (sp.keyDown) unique.add(sp.keyDown);
        }
    }
    return [...unique];
}

// Assigns (or clears when `assetRel` is undefined) a custom sprite asset on a
// skin for `keyCount`. `scope` can target just `lane`, its horizontal mirror
// pair, or every lane in that keymode.
export function setSkinLaneSprite(
    skin: HiroSkin,
    keyCount: number,
    lane: number,
    slot: SkinSpriteSlot,
    assetRel: string | undefined,
    scope: SpriteApplyScope = "single",
): HiroSkin {
    if (keyCount < 1 || keyCount > 18 || lane < 0 || lane >= keyCount) {
        return skin;
    }

    const existingKm = skin.keymodes[keyCount];
    const sprites: SkinLaneSprites[] = existingKm?.sprites
        ? existingKm.sprites.map((s) => ({ ...s }))
        : Array.from({ length: keyCount }, () => ({}));

    const targets = new Set<number>();
    if (scope === "all") {
        for (let i = 0; i < keyCount; i++) targets.add(i);
    } else {
        targets.add(lane);
        if (scope === "mirror") {
            targets.add(keyCount - 1 - lane);
        }
    }

    for (const idx of targets) {
        if (assetRel) {
            sprites[idx][slot] = assetRel;
        } else {
            delete sprites[idx][slot];
        }
    }

    const hasAnySprite = sprites.some((s) => Object.keys(s).length > 0);
    const nextKeymodes: Record<number, SkinKeymodeConfig> = {
        ...skin.keymodes,
    };

    if (hasAnySprite) {
        nextKeymodes[keyCount] = {
            ...(existingKm ?? { keyCount }),
            keyCount,
            sprites,
        };
    } else if (existingKm) {
        const { sprites: _removed, ...rest } = existingKm;
        if (
            rest.noteShape !== undefined ||
            rest.noteHeightScale !== undefined ||
            rest.laneColors !== undefined ||
            rest.columnWidths !== undefined ||
            rest.judgementLine !== undefined ||
            rest.stageLight !== undefined
        ) {
            nextKeymodes[keyCount] = rest;
        } else {
            delete nextKeymodes[keyCount];
        }
    }

    return {
        ...skin,
        keymodes: nextKeymodes,
    };
}

// Sets the key light of a keymode (undefined: back to Hiro's own light)
export function setSkinStageLight(
    skin: HiroSkin,
    keyCount: number,
    stageLight: SkinStageLight | undefined,
): HiroSkin {
    if (keyCount < 1 || keyCount > 18) return skin;
    const { stageLight: _previous, ...rest } = skin.keymodes[keyCount] ?? {
        keyCount,
    };
    return {
        ...skin,
        keymodes: {
            ...skin.keymodes,
            [keyCount]: stageLight ? { ...rest, stageLight } : rest,
        },
    };
}

// Image of the light at `clockMs`, looping
export function stageLightFrame(
    light: SkinStageLight,
    clockMs: number,
): string | undefined {
    const count = light.frames.length;
    if (count <= 1) return light.frames[0];
    const fps = light.fps ?? DEFAULT_STAGE_LIGHT_FPS;
    return light.frames[Math.floor((Math.max(0, clockMs) / 1000) * fps) % count];
}

export function setSkinKeymodeLnBodyStyle(
    skin: HiroSkin,
    keyCount: number,
    lnBodyStyle: LnBodyStyle,
): HiroSkin {
    if (keyCount < 1 || keyCount > 18) return skin;
    const existing = skin.keymodes[keyCount];
    return {
        ...skin,
        keymodes: {
            ...skin.keymodes,
            [keyCount]: {
                ...(existing ?? { keyCount }),
                keyCount,
                lnBodyStyle,
            },
        },
    };
}

// osu! measures the stage on a 480 px tall screen; lazer turns that into its
// 768 px one with the same factor (LegacySkin.STABLE_MAGIC_SCALE_FACTOR)
const OSU_COLUMN_WIDTH_SCALE = 1.6;

// Single column width (px, not clamped) for the widths of a skin.ini: their
// average, so the whole field is as wide as with one width per column.
export function osuColumnWidthToPx(columnWidths: readonly number[]): number {
    if (columnWidths.length === 0) return 0;
    const total = columnWidths.reduce((sum, w) => sum + w, 0);
    return (total / columnWidths.length) * OSU_COLUMN_WIDTH_SCALE;
}

// Adds the layouts read from a skin.ini to the keymodes the skin has
export function applySkinIniLayouts(
    skin: HiroSkin,
    layouts: Readonly<Record<number, SkinIniLayout>>,
): HiroSkin {
    const keymodes: Record<number, SkinKeymodeConfig> = { ...skin.keymodes };
    for (const km of Object.values(skin.keymodes)) {
        const layout = layouts[km.keyCount];
        if (layout) keymodes[km.keyCount] = { ...km, ...layout };
    }
    return { ...skin, keymodes };
}

// osu!'s width of a column when skin.ini has no ColumnWidth
const OSU_DEFAULT_COLUMN_WIDTH = 30;

export interface StageLightBox {
    height: number;
    // px from the hit position to its base, against the scroll direction
    offset: number;
}

// Size of a light image (`natW` x `natH`) that fills a `laneWidth` px column.
// osu! images keep osu!'s size next to the column, so they do not stretch.
export function stageLightBox(
    km: SkinKeymodeConfig,
    lane: number,
    natW: number,
    natH: number,
    laneWidth: number,
): StageLightBox {
    const light = km.stageLight;
    const osuWidth = km.columnWidths?.[lane] ?? OSU_DEFAULT_COLUMN_WIDTH;
    if (!light?.pixelRatio || osuWidth <= 0) {
        return { height: natW > 0 ? (laneWidth * natH) / natW : 0, offset: 0 };
    }
    const pxPerUnit = laneWidth / osuWidth;
    return {
        height:
            (natH / light.pixelRatio / OSU_COLUMN_WIDTH_SCALE) * pxPerUnit,
        offset: (light.offset ?? 0) * pxPerUnit,
    };
}

export type JudgementLineMode = "skin" | "show" | "hide";

// "skin" follows the skin.ini of the skin; without a value the line is shown
export function judgementLineVisible(
    mode: JudgementLineMode,
    skin: HiroSkin,
    keyCount: number,
): boolean {
    if (mode !== "skin") return mode === "show";
    return skin.keymodes[keyCount]?.judgementLine ?? true;
}

export function setSkinKeymodeFlipLnTail(
    skin: HiroSkin,
    keyCount: number,
    flipLnTail: boolean,
): HiroSkin {
    if (keyCount < 1 || keyCount > 18) return skin;
    const existing = skin.keymodes[keyCount];
    return {
        ...skin,
        keymodes: {
            ...skin.keymodes,
            [keyCount]: {
                ...(existing ?? { keyCount }),
                keyCount,
                flipLnTail,
            },
        },
    };
}
