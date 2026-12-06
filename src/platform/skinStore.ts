import { invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import {
    collectSkinAssetPaths,
    parseHiroSkin,
    type HiroSkin,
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
}

export interface LoadedSkinAtlas {
    skinId: string;
    images: ReadonlyMap<string, LoadedSkinSprite>;
    dispose: () => void;
}

export async function hiroSkinsDir(): Promise<string> {
    return join(await appDataDir(), "skins");
}

export async function listUserSkins(): Promise<HiroSkin[]> {
    const skinsDir = await hiroSkinsDir();
    const rawList = await invoke<string[]>("list_native_skins", { skinsDir });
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
    const skinsDir = await hiroSkinsDir();
    await invoke("save_native_skin", {
        skinsDir,
        skinId: skin.id,
        skinJson: JSON.stringify(skin, null, 4),
    });
}

export async function deleteUserSkin(skinId: string): Promise<void> {
    const skinsDir = await hiroSkinsDir();
    await invoke("delete_native_skin", { skinsDir, skinId });
}

export async function importOsuSkin(
    sourcePath: string,
): Promise<ImportedSkinSummary[]> {
    const skinsDir = await hiroSkinsDir();
    const raw = await invoke<RawImportedSkinResult[]>("import_osu_skin", {
        sourcePath,
        skinsDir,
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

export async function importSkinAsset(
    skinId: string,
    sourceFile: string,
    slotHint: string,
): Promise<string> {
    const skinsDir = await hiroSkinsDir();
    return invoke<string>("import_skin_asset", {
        skinsDir,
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
    if (assetPaths.length === 0) {
        return {
            skinId: skin.id,
            images: new Map(),
            dispose: () => {},
        };
    }

    const skinsDir = await hiroSkinsDir();
    const images = new Map<string, LoadedSkinSprite>();
    const urls: string[] = [];

    await Promise.all(
        assetPaths.map(async (assetRel) => {
            try {
                const raw = await invoke<ArrayBuffer>("read_skin_asset", {
                    skinsDir,
                    skinId: skin.id,
                    assetRel,
                });
                const decoded = await decodeBytes(raw, assetMime(assetRel));
                if (decoded) {
                    const metrics = measureSpriteMetrics(decoded.image);
                    images.set(assetRel, {
                        image: decoded.image,
                        trim: metrics.trim,
                        topCapH: metrics.topCapH,
                        avgColor: metrics.avgColor,
                        solidTrim: metrics.solidTrim,
                    });
                    urls.push(decoded.url);
                }
            } catch {
                // Missing individual sprite falls back to native vector drawing
            }
        }),
    );

    return {
        skinId: skin.id,
        images,
        dispose: () => {
            for (const url of urls) URL.revokeObjectURL(url);
        },
    };
}
