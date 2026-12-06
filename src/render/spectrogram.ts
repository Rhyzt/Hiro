import {
    buildSpecDisplayLut,
    getSpectrogramPaletteLut,
    normalizeSpecFreqRange,
    specNormToFreqHz,
    type SpectrogramData,
    type SpectrogramPalette,
    type SpectrogramScale,
} from "../core/spectrogram";

export interface SpectrogramRenderState {
    data: SpectrogramData;
    audioOffsetMs: number;
    opacity: number;
    scale: SpectrogramScale;
    minHz: number;
    maxHz: number;
    gainDb: number;
    rangeDb: number;
    palette: SpectrogramPalette;
}

const TILE_FRAMES = 256;
const MAX_CACHED_TILES = 48;

interface ColumnBinMap {
    width: number;
    loBin: Int32Array;
    hiBin: Int32Array;
    frac: Float32Array;
    useInterp: Uint8Array;
}

interface SpectrogramTileCache {
    configKey: string;
    colMap: ColumnBinMap;
    displayLut: Uint8Array;
    paletteLut: Uint8ClampedArray;
    tiles: Map<number, HTMLCanvasElement>;
}

const tileCacheByData = new WeakMap<SpectrogramData, SpectrogramTileCache>();

// Reusable offscreen buffer for monotonic SV-warped spectrogram rendering
let svSpecCanvas: HTMLCanvasElement | null = null;
let svSpecImageData: ImageData | null = null;

function buildColumnBinMap(
    width: number,
    sampleRate: number,
    binCount: number,
    minHz: number,
    maxHz: number,
    scale: SpectrogramScale,
): ColumnBinMap {
    const nyquist = Math.max(1, sampleRate / 2);
    const maxBin = binCount - 1;
    const loBin = new Int32Array(width);
    const hiBin = new Int32Array(width);
    const frac = new Float32Array(width);
    const useInterp = new Uint8Array(width);

    for (let x = 0; x < width; x++) {
        const u0 = width <= 1 ? 0 : x / width;
        const u1 = width <= 1 ? 1 : (x + 1) / width;
        const uCenter = width <= 1 ? 0 : (x + 0.5) / width;

        const fLo = specNormToFreqHz(u0, minHz, maxHz, scale);
        const fHi = specNormToFreqHz(u1, minHz, maxHz, scale);
        const fMid = specNormToFreqHz(uCenter, minHz, maxHz, scale);

        const bLo = (fLo / nyquist) * maxBin;
        const bHi = (fHi / nyquist) * maxBin;
        const bMid = Math.min(maxBin, Math.max(0, (fMid / nyquist) * maxBin));

        if (bHi - bLo <= 1.25) {
            // Low/mid frequencies: smooth linear interpolation between adjacent bins
            const b0 = Math.min(maxBin, Math.max(0, Math.floor(bMid)));
            const b1 = Math.min(maxBin, b0 + 1);
            loBin[x] = b0;
            hiBin[x] = b1;
            frac[x] = bMid - b0;
            useInterp[x] = 1;
        } else {
            // High frequencies: max-pool across all bins covered by this pixel column
            const b0 = Math.min(maxBin, Math.max(0, Math.floor(bLo)));
            const b1 = Math.min(maxBin, Math.max(b0, Math.ceil(bHi)));
            loBin[x] = b0;
            hiBin[x] = b1;
            frac[x] = 0;
            useInterp[x] = 0;
        }
    }

    return { width, loBin, hiBin, frac, useInterp };
}

function sampleFrameColumn(
    mags: Uint8Array,
    rowOffset: number,
    colMap: ColumnBinMap,
    x: number,
): number {
    if (colMap.useInterp[x] === 1) {
        const v0 = mags[rowOffset + colMap.loBin[x]];
        const v1 = mags[rowOffset + colMap.hiBin[x]];
        return Math.round(v0 + (v1 - v0) * colMap.frac[x]);
    }
    let maxVal = 0;
    const end = colMap.hiBin[x];
    for (let b = colMap.loBin[x]; b <= end; b++) {
        const v = mags[rowOffset + b];
        if (v > maxVal) maxVal = v;
    }
    return maxVal;
}

function getOrCreateCache(
    spec: SpectrogramRenderState,
    texWidth: number,
    upscroll: boolean,
): SpectrogramTileCache {
    const nyquist = spec.data.sampleRate / 2;
    const { minHz, maxHz } = normalizeSpecFreqRange(
        spec.minHz,
        spec.maxHz,
        nyquist,
    );
    const configKey = `${texWidth}|${spec.scale}|${minHz}|${maxHz}|${spec.gainDb}|${spec.rangeDb}|${spec.palette}|${upscroll ? 1 : 0}`;

    const existing = tileCacheByData.get(spec.data);
    if (existing && existing.configKey === configKey) {
        return existing;
    }

    const created: SpectrogramTileCache = {
        configKey,
        colMap: buildColumnBinMap(
            texWidth,
            spec.data.sampleRate,
            spec.data.binCount,
            minHz,
            maxHz,
            spec.scale,
        ),
        displayLut: buildSpecDisplayLut(spec.gainDb, spec.rangeDb),
        paletteLut: getSpectrogramPaletteLut(spec.palette),
        tiles: new Map(),
    };
    tileCacheByData.set(spec.data, created);
    return created;
}

function renderTile(
    data: SpectrogramData,
    cache: SpectrogramTileCache,
    tileIdx: number,
    upscroll: boolean,
): HTMLCanvasElement {
    const startFrame = tileIdx * TILE_FRAMES;
    const frameSpan = Math.min(TILE_FRAMES, data.frameCount - startFrame);
    const w = cache.colMap.width;

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = frameSpan;
    const tCtx = canvas.getContext("2d");
    if (!tCtx) return canvas;

    const img = tCtx.createImageData(w, frameSpan);
    const pixels = img.data;
    const mags = data.magnitudes;
    const binCount = data.binCount;
    const { colMap, displayLut, paletteLut } = cache;

    for (let f = 0; f < frameSpan; f++) {
        const srcFrame = startFrame + f;
        const rowOffset = srcFrame * binCount;
        // Downscroll: higher time is at top (y smaller) -> flip rows inside tile
        // Upscroll: higher time is at bottom (y larger) -> natural row order
        const dstRow = upscroll ? f : frameSpan - 1 - f;
        let p = dstRow * w * 4;

        for (let x = 0; x < w; x++) {
            const raw = sampleFrameColumn(mags, rowOffset, colMap, x);
            const cIdx = displayLut[raw] << 2;
            pixels[p++] = paletteLut[cIdx];
            pixels[p++] = paletteLut[cIdx + 1];
            pixels[p++] = paletteLut[cIdx + 2];
            pixels[p++] = paletteLut[cIdx + 3];
        }
    }

    tCtx.putImageData(img, 0, 0);
    return canvas;
}

function getTile(
    data: SpectrogramData,
    cache: SpectrogramTileCache,
    tileIdx: number,
    upscroll: boolean,
): HTMLCanvasElement {
    const hit = cache.tiles.get(tileIdx);
    if (hit) {
        // Refresh LRU position
        cache.tiles.delete(tileIdx);
        cache.tiles.set(tileIdx, hit);
        return hit;
    }

    const built = renderTile(data, cache, tileIdx, upscroll);
    cache.tiles.set(tileIdx, built);
    if (cache.tiles.size > MAX_CACHED_TILES) {
        const oldestKey = cache.tiles.keys().next().value;
        if (oldestKey !== undefined) cache.tiles.delete(oldestKey);
    }
    return built;
}

// Draws the spectrogram onto the playfield lane strip [x0, x0 + fieldWidth].
// Uses cached offscreen tiles in normal mode (<0.2ms/frame) and row-sampled
// rendering when monotonic Preview SV is active.
export function drawFieldSpectrogram(
    ctx: CanvasRenderingContext2D,
    spec: SpectrogramRenderState,
    x0: number,
    fieldWidth: number,
    height: number,
    currentTime: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean,
    svToTime?: (y: number) => number,
): void {
    const { data } = spec;
    if (data.frameCount === 0 || data.hopMs <= 0 || fieldWidth <= 2) return;

    // Quantize texture width to multiples of 32px (capped at 256px) so slight
    // window resizes don't thrash the tile cache.
    const texWidth = Math.min(
        256,
        Math.max(64, Math.ceil(fieldWidth / 32) * 32),
    );
    const cache = getOrCreateCache(spec, texWidth, upscroll);

    ctx.save();
    ctx.globalAlpha = Math.min(1, Math.max(0, spec.opacity));
    ctx.imageSmoothingEnabled = true;

    if (!svToTime) {
        // Fast tiled path (linear scroll)
        const invPxPerMs = 1 / pxPerMs;
        const tTop =
            currentTime +
            spec.audioOffsetMs +
            (upscroll ? -hitY : hitY) * invPxPerMs;
        const tBot =
            currentTime +
            spec.audioOffsetMs +
            (upscroll ? height - hitY : hitY - height) * invPxPerMs;
        const tMin = Math.min(tTop, tBot);
        const tMax = Math.max(tTop, tBot);

        if (tMax < 0 || tMin > data.durationMs) {
            ctx.restore();
            return;
        }

        const totalTiles = Math.ceil(data.frameCount / TILE_FRAMES);
        const firstTile = Math.max(
            0,
            Math.floor(tMin / (TILE_FRAMES * data.hopMs)),
        );
        const lastTile = Math.min(
            totalTiles - 1,
            Math.floor(tMax / (TILE_FRAMES * data.hopMs)),
        );

        const timeToScreenY = (bufMs: number) => {
            const chartMs = bufMs - spec.audioOffsetMs;
            const dy = (chartMs - currentTime) * pxPerMs;
            return upscroll ? hitY + dy : hitY - dy;
        };

        for (let tIdx = firstTile; tIdx <= lastTile; tIdx++) {
            const startFrame = tIdx * TILE_FRAMES;
            const frameSpan = Math.min(
                TILE_FRAMES,
                data.frameCount - startFrame,
            );
            const tileStartMs = (startFrame - 0.5) * data.hopMs;
            const tileEndMs = (startFrame + frameSpan - 0.5) * data.hopMs;

            const yA = timeToScreenY(tileStartMs);
            const yB = timeToScreenY(tileEndMs);
            const yTop = Math.min(yA, yB);
            const drawH = Math.abs(yB - yA);
            if (drawH <= 0.5 || yTop + drawH < 0 || yTop > height) continue;

            const tile = getTile(data, cache, tIdx, upscroll);
            ctx.drawImage(tile, x0, yTop, fieldWidth, drawH);
        }

        ctx.restore();
        return;
    }

    // Monotonic Preview SV path: sample 1 row per 2px into a reusable ImageData
    const stepPx = 2;
    const rows = Math.max(1, Math.ceil(height / stepPx));
    if (!svSpecCanvas) svSpecCanvas = document.createElement("canvas");
    if (svSpecCanvas.width !== texWidth || svSpecCanvas.height !== rows) {
        svSpecCanvas.width = texWidth;
        svSpecCanvas.height = rows;
        svSpecImageData = null;
    }
    const sCtx = svSpecCanvas.getContext("2d");
    if (!sCtx) {
        ctx.restore();
        return;
    }
    if (
        !svSpecImageData ||
        svSpecImageData.width !== texWidth ||
        svSpecImageData.height !== rows
    ) {
        svSpecImageData = sCtx.createImageData(texWidth, rows);
    }

    const pixels = svSpecImageData.data;
    const mags = data.magnitudes;
    const binCount = data.binCount;
    const invHopMs = 1 / data.hopMs;
    const { colMap, displayLut, paletteLut } = cache;

    for (let r = 0; r < rows; r++) {
        const screenY = r * stepPx + stepPx * 0.5;
        const bufMs = svToTime(screenY) + spec.audioOffsetMs;
        let p = r * texWidth * 4;

        if (!Number.isFinite(bufMs) || bufMs < 0 || bufMs > data.durationMs) {
            for (let x = 0; x < texWidth; x++) {
                pixels[p + 3] = 0;
                p += 4;
            }
            continue;
        }

        const frame = Math.min(
            data.frameCount - 1,
            Math.max(0, Math.round(bufMs * invHopMs)),
        );
        const rowOffset = frame * binCount;
        for (let x = 0; x < texWidth; x++) {
            const raw = sampleFrameColumn(mags, rowOffset, colMap, x);
            const cIdx = displayLut[raw] << 2;
            pixels[p++] = paletteLut[cIdx];
            pixels[p++] = paletteLut[cIdx + 1];
            pixels[p++] = paletteLut[cIdx + 2];
            pixels[p++] = paletteLut[cIdx + 3];
        }
    }

    sCtx.putImageData(svSpecImageData, 0, 0);
    ctx.drawImage(svSpecCanvas, x0, 0, fieldWidth, height);
    ctx.restore();
}
