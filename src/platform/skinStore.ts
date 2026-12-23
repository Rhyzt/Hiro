import { invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import {
    collectSkinAssetPaths,
    fitSpriteDrawSize,
    MAX_SKIN_SPRITE_DIM,
    parseHiroSkin,
    parseSkinIniLayouts,
    type HiroSkin,
    type SkinIniLayout,
} from "../core/skin";

export interface ImportedSkinSummary {
    id: string;
    name: string;
    resolution: "sd" | "hd";
    keymodes: number[];
    assetCount: number;
    skin: HiroSkin;
}

interface RawImportedSkinResult {
    id: string;
    name: string;
    resolution: string;
    keymodes: number[];
    assetCount: number;
    skinJson: string;
}

export interface SpriteBounds {
    sx: number;
    sy: number;
    sw: number;
    sh: number;
}

export interface LoadedSkinSprite {
    image: HTMLImageElement;
    // Tight bounding box of visible pixels, or null if fully transparent.
    trim: SpriteBounds | null;
    solidTrim?: SpriteBounds | null;
    // Average RGB hex of visible pixels (used for minimap coloring).
    avgColor?: string;
    // Height in natural pixels of any tapered/pointed cap at the top edge.
    topCapH?: number;
    // Downscaled copy used for drawing when the image exceeds the GPU texture
    // limit. All metrics above stay in natural pixels; source rectangles are
    // multiplied by scaleX/scaleY when drawing from `source`.
    drawSource?: {
        source: CanvasImageSource;
        scaleX: number;
        scaleY: number;
    };
}

export interface OversizedSkinSprite {
    assetRel: string;
    width: number;
    height: number;
}

export interface LoadedSkinAtlas {
    skinId: string;
    images: ReadonlyMap<string, LoadedSkinSprite>;
    // Sprites larger than the GPU texture limit (drawn from a downscaled copy)
    oversized: readonly OversizedSkinSprite[];
    // Texture limit the atlas was prepared for
    maxTextureSize: number;
    dispose: () => void;
}

let cachedMaxTextureSize: number | null = null;

// Largest texture side the GPU accepts, queried once through WebGL (Canvas 2D
// rasterizes with the same GPU limits). Falls back to MAX_SKIN_SPRITE_DIM.
export function detectMaxTextureSize(): number {
    if (cachedMaxTextureSize !== null) return cachedMaxTextureSize;
    let size = MAX_SKIN_SPRITE_DIM;
    try {
        const canvas = document.createElement("canvas");
        const gl =
            canvas.getContext("webgl2") ?? canvas.getContext("webgl") ?? null;
        if (gl) {
            const raw = gl.getParameter(gl.MAX_TEXTURE_SIZE) as unknown;
            if (typeof raw === "number" && Number.isFinite(raw) && raw >= 2048) {
                size = Math.floor(raw);
            }
            gl.getExtension("WEBGL_lose_context")?.loseContext();
        }
    } catch {
        // Keep the fallback limit
    }
    cachedMaxTextureSize = size;
    return size;
}

// Bakes a downscaled copy of an image that exceeds the texture limit
function bakeDrawSource(
    img: HTMLImageElement,
    maxDim: number,
): LoadedSkinSprite["drawSource"] {
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    const fit = fitSpriteDrawSize(natW, natH, maxDim);
    if (!fit) return undefined;
    const canvas = document.createElement("canvas");
    canvas.width = fit.width;
    canvas.height = fit.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, natW, natH, 0, 0, fit.width, fit.height);
    return {
        source: canvas,
        scaleX: fit.width / natW,
        scaleY: fit.height / natH,
    };
}

// Hiro's skins folder (same path as hiro_skins_dir in skins.rs)
export async function skinsRootDir(): Promise<string> {
    return join(await appDataDir(), "skins");
}

// Folder of one custom or imported skin (skins/<skinId>)
export async function skinFolderDir(skinId: string): Promise<string> {
    return join(await skinsRootDir(), skinId);
}

export async function listUserSkins(): Promise<HiroSkin[]> {
    const rawList = await invoke<string[]>("list_native_skins");
    const skins: HiroSkin[] = [];
    for (const text of rawList) {
        try {
            const parsed = parseHiroSkin(JSON.parse(text));
            if (parsed && parsed.kind !== "builtin") {
                skins.push(parsed);
            }
        } catch {
            // Skip malformed skin.json entries
        }
    }
    skins.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, {
            numeric: true,
            sensitivity: "base",
        }),
    );
    return skins;
}

export async function saveUserSkin(skin: HiroSkin): Promise<void> {
    await invoke("save_native_skin", {
        skinId: skin.id,
        skinJson: JSON.stringify(skin, null, 4),
    });
}

export async function deleteUserSkin(skinId: string): Promise<void> {
    await invoke("delete_native_skin", { skinId });
}

export async function importOsuSkin(
    sourcePath: string,
): Promise<ImportedSkinSummary[]> {
    const raw = await invoke<RawImportedSkinResult[]>("import_osu_skin", {
        sourcePath,
    });
    const out: ImportedSkinSummary[] = [];
    for (const item of raw) {
        const parsed = parseHiroSkin(JSON.parse(item.skinJson));
        if (!parsed) continue;
        out.push({
            id: item.id,
            name: item.name,
            resolution: item.resolution === "hd" ? "hd" : "sd",
            keymodes: item.keymodes,
            assetCount: item.assetCount,
            skin: parsed,
        });
    }
    return out;
}

// Column widths, judgement line and key light of an osu! skin (folder or .osk)
// for the keymodes of `skin`. Copies the light images into the skin's folder;
// the caller saves the skin.
export async function readSkinIniLayouts(
    sourcePath: string,
    skin: HiroSkin,
): Promise<Record<number, SkinIniLayout>> {
    return parseSkinIniLayouts(
        await invoke<unknown>("read_skin_ini_layout", {
            sourcePath,
            skinId: skin.id,
            keymodes: Object.values(skin.keymodes).map((km) => km.keyCount),
            preferHd: skin.resolution === "hd",
        }),
    );
}

export async function importSkinAsset(
    skinId: string,
    sourceFile: string,
    slotHint: string,
): Promise<string> {
    return invoke<string>("import_skin_asset", {
        skinId,
        sourceFile,
        slotHint,
    });
}

function assetMime(path: string): string {
    const ext = path.split(".").pop()?.toLowerCase();
    switch (ext) {
        case "jpg":
        case "jpeg":
            return "image/jpeg";
        case "webp":
            return "image/webp";
        default:
            return "image/png";
    }
}

async function decodeBytes(
    bytes: ArrayBuffer,
    mime: string,
): Promise<{ image: HTMLImageElement; url: string } | null> {
    if (bytes.byteLength === 0) return null;
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () =>
                reject(new Error("Could not decode skin sprite"));
            img.src = url;
        });
        return { image, url };
    } catch {
        URL.revokeObjectURL(url);
        return null;
    }
}

const TRIM_ALPHA_THRESHOLD = 16;
const MAX_SCAN_DIM = 2048;

function measureSpriteMetrics(img: HTMLImageElement): {
    trim: SpriteBounds | null;
    solidTrim: SpriteBounds | null;
    topCapH: number;
    avgColor?: string;
} {
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (natW <= 0 || natH <= 0)
        return { trim: null, topCapH: 0, solidTrim: null };

    const scale = Math.min(1, MAX_SCAN_DIM / Math.max(natW, natH));
    const scanW = Math.max(1, Math.round(natW * scale));
    const scanH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = scanW;
    canvas.height = scanH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
        return {
            trim: { sx: 0, sy: 0, sw: natW, sh: natH },
            topCapH: 0,
            solidTrim: null,
        };
    }

    ctx.clearRect(0, 0, scanW, scanH);
    ctx.drawImage(img, 0, 0, scanW, scanH);

    let data: Uint8ClampedArray;
    try {
        data = ctx.getImageData(0, 0, scanW, scanH).data;
    } catch {
        return {
            trim: { sx: 0, sy: 0, sw: natW, sh: natH },
            topCapH: 0,
            solidTrim: null,
        };
    }

    const rowMinX = new Int32Array(scanH);
    const rowMaxX = new Int32Array(scanH);
    const rowMaxAlpha = new Uint8Array(scanH);
    let maxAlphaOverall = 0;
    rowMinX.fill(scanW);
    rowMaxX.fill(-1);

    let minX = scanW;
    let minY = scanH;
    let maxX = -1;
    let maxY = -1;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let weightSum = 0;

    for (let y = 0; y < scanH; y++) {
        const rowOffset = y * scanW * 4;
        for (let x = 0; x < scanW; x++) {
            const i = rowOffset + x * 4;
            const a = data[i + 3];
            if (a > TRIM_ALPHA_THRESHOLD) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                if (a > rowMaxAlpha[y]) rowMaxAlpha[y] = a;
                if (a > maxAlphaOverall) maxAlphaOverall = a;
                if (x < rowMinX[y]) rowMinX[y] = x;
                if (x > rowMaxX[y]) rowMaxX[y] = x;
                const w = a / 255;
                rSum += data[i] * w;
                gSum += data[i + 1] * w;
                bSum += data[i + 2] * w;
                weightSum += w;
            }
        }
    }

    if (maxX < minX || maxY < minY) {
        return { trim: null, topCapH: 0, solidTrim: null };
    }

    let maxRowW = 0;
    for (let y = minY; y <= maxY; y++) {
        if (rowMaxX[y] >= rowMinX[y]) {
            const rw = rowMaxX[y] - rowMinX[y] + 1;
            if (rw > maxRowW) maxRowW = rw;
        }
    }

    let capScanRows = 0;
    if (maxRowW >= 4) {
        const shaftThreshold = maxRowW * 0.96;
        for (let y = minY; y <= maxY; y++) {
            const rw =
                rowMaxX[y] >= rowMinX[y] ? rowMaxX[y] - rowMinX[y] + 1 : 0;
            if (rw >= shaftThreshold) break;
            capScanRows++;
        }
    }

    const trimmedScanH = maxY - minY + 1;
    const minCapRows = scale < 0.8 ? 1 : 2;
    const topCapH =
        capScanRows >= minCapRows && capScanRows < trimmedScanH * 0.85
            ? Math.round(capScanRows / scale)
            : 0;

    const sx = Math.max(0, Math.floor(minX / scale));
    const sy = Math.max(0, Math.floor(minY / scale));
    const ex = Math.min(natW, Math.ceil((maxX + 1) / scale));
    const ey = Math.min(natH, Math.ceil((maxY + 1) / scale));
    const sw = Math.max(1, ex - sx);
    const sh = Math.max(1, ey - sy);

    const solidThreshold = Math.max(
        TRIM_ALPHA_THRESHOLD + 1,
        Math.round(maxAlphaOverall * 0.85),
    );
    let solidMinY = minY;
    let solidMaxY = maxY;
    while (solidMinY < solidMaxY && rowMaxAlpha[solidMinY] < solidThreshold) {
        solidMinY++;
    }
    while (solidMaxY > solidMinY && rowMaxAlpha[solidMaxY] < solidThreshold) {
        solidMaxY--;
    }
    const solidSy = Math.max(sy, Math.ceil(solidMinY / scale));
    const solidEy = Math.min(ey, Math.floor((solidMaxY + 1) / scale));
    const solidTrim: SpriteBounds =
        solidEy - solidSy >= 2
            ? { sx, sy: solidSy, sw, sh: solidEy - solidSy }
            : { sx, sy, sw, sh };

    let avgColor: string | undefined;
    if (weightSum > 0) {
        const r = Math.min(255, Math.max(0, Math.round(rSum / weightSum)));
        const g = Math.min(255, Math.max(0, Math.round(gSum / weightSum)));
        const b = Math.min(255, Math.max(0, Math.round(bSum / weightSum)));
        avgColor = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
    }

    return { trim: { sx, sy, sw, sh }, solidTrim, topCapH, avgColor };
}

// Loads all sprite assets referenced by an imported skin into HTMLImageElements.
// Call `dispose()` when switching skins or unmounting to release Object URLs.
export async function loadSkinAtlas(skin: HiroSkin): Promise<LoadedSkinAtlas> {
    const assetPaths = collectSkinAssetPaths(skin);
    const maxTextureSize = detectMaxTextureSize();
    if (assetPaths.length === 0) {
        return {
            skinId: skin.id,
            images: new Map(),
            oversized: [],
            maxTextureSize,
            dispose: () => {},
        };
    }

    const images = new Map<string, LoadedSkinSprite>();
    const oversized: OversizedSkinSprite[] = [];
    const urls: string[] = [];

    await Promise.all(
        assetPaths.map(async (assetRel) => {
            try {
                const raw = await invoke<ArrayBuffer>("read_skin_asset", {
                    skinId: skin.id,
                    assetRel,
                });
                const decoded = await decodeBytes(raw, assetMime(assetRel));
                if (decoded) {
                    const metrics = measureSpriteMetrics(decoded.image);
                    const drawSource = bakeDrawSource(
                        decoded.image,
                        maxTextureSize,
                    );
                    images.set(assetRel, {
                        image: decoded.image,
                        trim: metrics.trim,
                        topCapH: metrics.topCapH,
                        avgColor: metrics.avgColor,
                        solidTrim: metrics.solidTrim,
                        ...(drawSource ? { drawSource } : {}),
                    });
                    if (drawSource) {
                        oversized.push({
                            assetRel,
                            width: decoded.image.naturalWidth,
                            height: decoded.image.naturalHeight,
                        });
                    }
                    urls.push(decoded.url);
                }
            } catch {
                // Missing individual sprite falls back to native vector drawing
            }
        }),
    );

    oversized.sort((a, b) => a.assetRel.localeCompare(b.assetRel));

    return {
        skinId: skin.id,
        images,
        oversized,
        maxTextureSize,
        dispose: () => {
            for (const url of urls) URL.revokeObjectURL(url);
        },
    };
}
