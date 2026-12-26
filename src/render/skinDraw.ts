import {
    BUILTIN_SKINS,
    resolveSkinLane,
    stageLightBox,
    stageLightFrame,
    type HiroSkin,
    type LnBodyStyle,
    type ResolvedLaneVisual,
    type SkinNoteShape,
} from "../core/skin";
import type { NoteType } from "../core/model";
import type { LoadedSkinSprite } from "../platform/skinStore";
import { ACCENT_HI_RGB } from "../ui/theme";

export interface SkinRenderContext {
    skin: HiroSkin;
    images?: ReadonlyMap<string, LoadedSkinSprite>;
}

export const DEFAULT_SKIN_RENDER_CONTEXT: SkinRenderContext = {
    skin: BUILTIN_SKINS[0],
};

// Color of selected notes (in a collab session, each mapper's own color)
export const SELECTION_COLOR = "#ffd166";

export interface DrawSkinNoteParams {
    skinCtx: SkinRenderContext;
    keyCount: number;
    lane: number;
    x0: number;
    laneWidth: number;
    baseNoteHeight: number;
    yHead: number;
    yTail?: number;
    noteType?: NoteType;
    upscroll: boolean;
    selected?: boolean;
    // Color of the selection highlight (SELECTION_COLOR by default)
    selectionColor?: string;
    alpha?: number;
    fake?: boolean;
    viewportHeight?: number;
    preservePercyCut?: boolean;
}

export interface DrawSkinReceptorParams {
    skinCtx: SkinRenderContext;
    keyCount: number;
    lane: number;
    x0: number;
    laneWidth: number;
    hitY: number;
    baseNoteHeight: number;
    upscroll: boolean;
    held: boolean;
}

export interface DrawSkinStageLightParams {
    skinCtx: SkinRenderContext;
    keyCount: number;
    lane: number;
    x0: number;
    laneWidth: number;
    hitY: number;
    upscroll: boolean;
    viewportHeight: number;
    // 1 while the key is held, down to 0 as it goes out (see LaneLights)
    level: number;
    // Clock of animated lights
    clockMs: number;
}

export interface MinimapLaneStyle {
    noteColor: string;
    lnBodyColor: string;
    lnTailColor: string;
    isCircle: boolean;
    noteSprite?: LoadedSkinSprite;
    lnHeadSprite?: LoadedSkinSprite;
    lnBodySprite?: LoadedSkinSprite;
    flipUpsideDown: boolean;
    lnTailSprite?: LoadedSkinSprite;
    flipLnTail: boolean;
}

function drawCroppedMaybeFlipped(
    ctx: CanvasRenderingContext2D,
    img: CanvasImageSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    flipY: boolean,
): void {
    if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;
    if (!flipY) {
        ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
        return;
    }
    ctx.save();
    ctx.translate(dx, dy + dh);
    ctx.scale(1, -1);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
    ctx.restore();
}

// Draws a region of a skin sprite given in natural pixels. Oversized sprites
// are drawn from their downscaled copy so the GPU never samples an image
// larger than its texture limit.
function drawSpriteRegion(
    ctx: CanvasRenderingContext2D,
    sprite: LoadedSkinSprite,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    flipY: boolean,
): void {
    const ds = sprite.drawSource;
    if (!ds) {
        drawCroppedMaybeFlipped(
            ctx,
            sprite.image,
            sx,
            sy,
            sw,
            sh,
            dx,
            dy,
            dw,
            dh,
            flipY,
        );
        return;
    }
    drawCroppedMaybeFlipped(
        ctx,
        ds.source,
        sx * ds.scaleX,
        sy * ds.scaleY,
        sw * ds.scaleX,
        sh * ds.scaleY,
        dx,
        dy,
        dw,
        dh,
        flipY,
    );
}

const croppedTileCache = new WeakMap<
    HTMLImageElement,
    Map<string, HTMLCanvasElement>
>();

// Returns a tightly cropped offscreen canvas so Canvas 2D bilinear filtering
// never bleeds transparent pixels from outside [srcY, srcY + srcH] when tiling.
// Returns null when the sprite itself should be drawn (via drawSpriteRegion).
function getTileSource(
    sprite: LoadedSkinSprite,
    srcY: number,
    srcH: number,
): HTMLCanvasElement | null {
    const img = sprite.image;
    if (
        (srcY === 0 && srcH === img.naturalHeight) ||
        img.naturalWidth > 1024 ||
        srcH > 1024 ||
        srcH <= 0
    ) {
        return null;
    }
    let byKey = croppedTileCache.get(img);
    if (!byKey) {
        byKey = new Map();
        croppedTileCache.set(img, byKey);
    }
    const key = `${srcY}:${srcH}`;
    const cached = byKey.get(key);
    if (cached) return cached;

    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = srcH;
    const cctx = c.getContext("2d");
    if (cctx) {
        drawSpriteRegion(
            cctx,
            sprite,
            0,
            srcY,
            img.naturalWidth,
            srcH,
            0,
            0,
            img.naturalWidth,
            srcH,
            false,
        );
    }
    byKey.set(key, c);
    return c;
}

function trimmedHeadHeight(
    sprite: LoadedSkinSprite,
    drawWidth: number,
    scale: number,
): number {
    const sw = sprite.trim?.sw ?? sprite.image.naturalWidth;
    const sh = sprite.trim?.sh ?? sprite.image.naturalHeight;
    if (sw <= 0 || sh <= 0) {
        return Math.max(8, Math.round(drawWidth * 0.35 * scale));
    }
    const raw = drawWidth * (sh / sw) * scale;
    return Math.max(4, Math.min(drawWidth * 2.5, Math.round(raw)));
}

function drawLnBodySprite(
    ctx: CanvasRenderingContext2D,
    sprite: LoadedSkinSprite,
    laneX: number,
    laneWidth: number,
    bodyTop: number,
    bodyBottom: number,
    style: LnBodyStyle,
    upscroll: boolean,
    flipY: boolean,
    viewportHeight: number,
    isHd: boolean,
    preservePercyCut: boolean,
): void {
    const bodyH = bodyBottom - bodyTop;
    if (bodyH <= 0.5 || sprite.trim === null) return;

    const img = sprite.image;
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (natW <= 0 || natH <= 0) return;

    // Trim empty top/bottom rows in Stretch mode and in Editor/Reference views
    // so Percy LNs still show their true release snap while charting.
    const trimVertical = style === 0 || !preservePercyCut;
    const srcY = trimVertical ? sprite.trim.sy : 0;
    const srcH = trimVertical ? sprite.trim.sh : natH;
    if (srcH <= 0) return;

    if (style === 0) {
        const capH = sprite.topCapH ?? 0;
        if (trimVertical && capH > 0 && capH < srcH - 2) {
            const capPx = Math.min(
                bodyH,
                natW < 16
                    ? capH * (laneWidth / 64) * (isHd ? 0.5 : 1)
                    : laneWidth * (capH / natW),
            );
            const shaftH = bodyH - capPx;
            if (upscroll) {
                if (shaftH > 0.5) {
                    drawSpriteRegion(
                        ctx,
                        sprite,
                        0,
                        srcY + capH,
                        natW,
                        srcH - capH,
                        laneX,
                        bodyTop,
                        laneWidth,
                        shaftH,
                        flipY,
                    );
                }
                drawSpriteRegion(
                    ctx,
                    sprite,
                    0,
                    srcY,
                    natW,
                    capH,
                    laneX,
                    bodyBottom - capPx,
                    laneWidth,
                    capPx,
                    flipY,
                );
            } else {
                drawSpriteRegion(
                    ctx,
                    sprite,
                    0,
                    srcY,
                    natW,
                    capH,
                    laneX,
                    bodyTop,
                    laneWidth,
                    capPx,
                    flipY,
                );
                if (shaftH > 0.5) {
                    drawSpriteRegion(
                        ctx,
                        sprite,
                        0,
                        srcY + capH,
                        natW,
                        srcH - capH,
                        laneX,
                        bodyTop + capPx,
                        laneWidth,
                        shaftH,
                        flipY,
                    );
                }
            }
            return;
        }
        drawSpriteRegion(
            ctx,
            sprite,
            0,
            srcY,
            natW,
            srcH,
            laneX,
            bodyTop,
            laneWidth,
            bodyH,
            flipY,
        );
        return;
    }

    // For flat repeating tiles (non-Percy), skip semi-transparent outer edge
    // rows so soft anti-aliased borders don't create seams between tiles.
    const useSolidTile =
        trimVertical &&
        (sprite.topCapH ?? 0) === 0 &&
        srcH <= 512 &&
        sprite.solidTrim !== undefined &&
        sprite.solidTrim !== null;
    const tileSrcY = useSolidTile ? sprite.solidTrim!.sy : srcY;
    const tileSrcH = useSolidTile ? sprite.solidTrim!.sh : srcH;

    const tileH =
        natW < 16
            ? tileSrcH * (laneWidth / 64) * (isHd ? 0.5 : 1)
            : laneWidth * (tileSrcH / natW);

    if (tileH <= 2) {
        drawSpriteRegion(
            ctx,
            sprite,
            0,
            tileSrcY,
            natW,
            tileSrcH,
            laneX,
            bodyTop,
            laneWidth,
            bodyH,
            flipY,
        );
        return;
    }

    const visTop = Math.max(bodyTop, 0);
    const visBottom = Math.min(bodyBottom, viewportHeight);
    if (visBottom <= visTop) return;

    const tileSource = getTileSource(sprite, tileSrcY, tileSrcH);
    const drawTile = (dy: number, dh: number) => {
        if (tileSource) {
            drawCroppedMaybeFlipped(
                ctx,
                tileSource,
                0,
                0,
                natW,
                tileSrcH,
                laneX,
                dy,
                laneWidth,
                dh,
                flipY,
            );
        } else {
            drawSpriteRegion(
                ctx,
                sprite,
                0,
                tileSrcY,
                natW,
                tileSrcH,
                laneX,
                dy,
                laneWidth,
                dh,
                flipY,
            );
        }
    };

    // Snap tile boundaries to exact physical device pixels so adjacent tiles
    // meet seamlessly with zero subpixel Porter-Duff background bleed.
    const dpr = Math.abs(ctx.getTransform().d) || 1;
    const snapPx = (v: number) => Math.round(v * dpr) / dpr;
    const clipTop = snapPx(visTop);
    const clipBottom = snapPx(visBottom);
    if (clipBottom <= clipTop) return;

    // Style 1: tile from tail -> head (top->down in downscroll, bottom->up in upscroll)
    // Style 2: tile from head -> tail (bottom->up in downscroll, top->down in upscroll)
    const tileDownFromTop = style === 1 ? !upscroll : upscroll;

    ctx.save();
    ctx.beginPath();
    ctx.rect(laneX, clipTop, laneWidth, clipBottom - clipTop);
    ctx.clip();

    if (tileDownFromTop) {
        const startIdx = Math.max(0, Math.floor((visTop - bodyTop) / tileH));
        for (let i = startIdx; ; i++) {
            const y0 = bodyTop + i * tileH;
            if (y0 >= visBottom) break;
            const py0 = snapPx(y0);
            const py1 = snapPx(y0 + tileH);
            if (py1 > py0) drawTile(py0, py1 - py0);
        }
    } else {
        const startIdx = Math.max(
            0,
            Math.floor((bodyBottom - visBottom) / tileH),
        );
        for (let i = startIdx; ; i++) {
            const yEnd = bodyBottom - i * tileH;
            if (yEnd <= visTop) break;
            const py1 = snapPx(yEnd);
            const py0 = snapPx(yEnd - tileH);
            if (py1 > py0) drawTile(py0, py1 - py0);
        }
    }

    ctx.restore();
}

function drawRoundedRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
): void {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.arcTo(x + w, y, x + w, y + radius, radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
    ctx.lineTo(x + radius, y + h);
    ctx.arcTo(x, y + h, x, y + h - radius, radius);
    ctx.lineTo(x, y + radius);
    ctx.arcTo(x, y, x + radius, y, radius);
    ctx.closePath();
}

function drawVectorHead(
    ctx: CanvasRenderingContext2D,
    shape: SkinNoteShape,
    x: number,
    headTop: number,
    w: number,
    h: number,
    fill: string,
): void {
    if (shape === "bar") {
        ctx.fillStyle = fill;
        ctx.fillRect(x, headTop, w, h);
        return;
    }

    if (shape === "rounded") {
        drawRoundedRectPath(ctx, x, headTop, w, h, Math.min(6, h * 0.4));
        ctx.fillStyle = fill;
        ctx.fill();
        return;
    }

    // Circle shape
    const d = Math.min(w, h);
    const cx = x + w / 2;
    const cy = headTop + h / 2;
    const radius = Math.max(2, d / 2 - 0.5);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (radius >= 5) {
        ctx.strokeStyle = "rgba(0, 0, 0, 0.28)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.45, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
        ctx.fill();
    }
}

function vectorHeadHeight(
    resolved: ResolvedLaneVisual,
    laneWidth: number,
    baseNoteHeight: number,
): number {
    if (resolved.shape === "circle") {
        const margin = Math.min(20, Math.max(4, Math.round(laneWidth * 0.285)));
        const base = Math.max(8, laneWidth - margin);
        const scaled = Math.round(base * resolved.noteHeightScale);
        return Math.max(6, Math.min(Math.max(6, laneWidth - 2), scaled));
    }
    const raw = Math.round(baseNoteHeight * resolved.noteHeightScale);
    return Math.max(6, Math.min(Math.round(laneWidth * 1.4), raw));
}

function visibleSprite(
    images: ReadonlyMap<string, LoadedSkinSprite> | undefined,
    rel: string | undefined,
    usedFallback: boolean,
): LoadedSkinSprite | undefined {
    if (usedFallback || !rel || !images) return undefined;
    const sp = images.get(rel);
    return sp && sp.trim !== null ? sp : undefined;
}

function drawMineNote(
    ctx: CanvasRenderingContext2D,
    x: number,
    headTop: number,
    w: number,
    h: number,
    selected: boolean,
    selectionColor: string,
): void {
    const cx = x + w / 2;
    const cy = headTop + h / 2;
    const outerR = Math.max(4, Math.min(w * 0.46, Math.max(h * 0.8, 12)));
    const innerR = outerR * 0.62;
    const spikes = 8;

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const angle = (i * Math.PI) / spikes - Math.PI / 2;
        const px = cx + Math.cos(angle) * r;
        const py = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = "#2b1218";
    ctx.fill();
    ctx.strokeStyle = selected ? selectionColor : "#ff4757";
    ctx.lineWidth = selected ? 2 : 1.5;
    ctx.stroke();

    // Glowing red core
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2, outerR * 0.34), 0, Math.PI * 2);
    ctx.fillStyle = "#ff4757";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, outerR * 0.14), 0, Math.PI * 2);
    ctx.fillStyle = "#ffccd2";
    ctx.fill();
    ctx.restore();
}

function drawLiftNote(
    ctx: CanvasRenderingContext2D,
    x: number,
    headTop: number,
    w: number,
    h: number,
    upscroll: boolean,
    selected: boolean,
    selectionColor: string,
): void {
    const barH = Math.max(6, Math.min(h, Math.round(w * 0.42)));
    const top = upscroll ? headTop : headTop + h - barH;
    const radius = Math.min(5, barH * 0.4);

    ctx.save();
    drawRoundedRectPath(ctx, x + 0.5, top + 0.5, w - 1, barH - 1, radius);
    ctx.fillStyle = "rgba(92, 225, 230, 0.2)";
    ctx.fill();
    ctx.strokeStyle = selected ? selectionColor : "#5ce1e6";
    ctx.lineWidth = selected ? 2.2 : 1.8;
    ctx.stroke();

    // Inner release chevron pointing away from the judgment line
    if (w >= 14 && barH >= 6) {
        const cx = x + w / 2;
        const cy = top + barH / 2;
        const chevW = Math.min(w * 0.24, 9);
        const chevH = Math.min(barH * 0.26, 3.5);
        const dir = upscroll ? 1 : -1;
        ctx.beginPath();
        ctx.moveTo(cx - chevW, cy - dir * chevH);
        ctx.lineTo(cx, cy + dir * chevH);
        ctx.lineTo(cx + chevW, cy - dir * chevH);
        ctx.strokeStyle = selected ? selectionColor : "#b8f7fa";
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
    }
    ctx.restore();
}

// Returns the exact rendered head height (px) for a note in `lane`, matching drawSkinNote.
export function skinNoteHeadHeight(
    skinCtx: SkinRenderContext,
    keyCount: number,
    lane: number,
    laneWidth: number,
    baseNoteHeight: number,
    noteType: NoteType = "rice",
): number {
    if (noteType === "mine" || noteType === "lift") {
        return Math.max(8, Math.min(laneWidth - 2, baseNoteHeight));
    }
    const resolved = resolveSkinLane(skinCtx.skin, keyCount, lane);
    const images = skinCtx.images;
    const isLn = noteType === "ln";
    const isRoll = noteType === "roll";
    const noteSp = visibleSprite(
        images,
        resolved.sprites?.note,
        resolved.usedFallback,
    );
    const headSp =
        visibleSprite(
            images,
            resolved.sprites?.lnHead,
            resolved.usedFallback,
        ) ?? noteSp;
    const activeHeadSp = isRoll ? undefined : isLn ? headSp : noteSp;
    const useSpriteHead = activeHeadSp !== undefined;
    const pad = laneWidth >= 24 ? 2 : 1;
    const spriteHadSideMargin =
        activeHeadSp !== undefined &&
        activeHeadSp.trim !== null &&
        activeHeadSp.trim.sw < activeHeadSp.image.naturalWidth - 2;
    const headPad = !useSpriteHead || spriteHadSideMargin ? pad : 0;
    const w = Math.max(2, laneWidth - headPad * 2);

    return activeHeadSp
        ? trimmedHeadHeight(activeHeadSp, w, resolved.noteHeightScale)
        : vectorHeadHeight(resolved, laneWidth, baseNoteHeight);
}

// Returns the exact rendered tail cap height (px) extending past yTail for a
// hold note in `lane`, matching drawSkinNote (0 for flat blank-tail sprites).
export function skinLnTailCapHeight(
    skinCtx: SkinRenderContext,
    keyCount: number,
    lane: number,
    laneWidth: number,
    baseNoteHeight: number,
    noteType: NoteType = "ln",
): number {
    if (noteType !== "ln" && noteType !== "roll") return 0;

    const styleLane = Math.max(0, Math.min(keyCount - 1, lane));
    const resolved = resolveSkinLane(skinCtx.skin, keyCount, styleLane);
    const images = skinCtx.images;
    const isRoll = noteType === "roll";

    const bodySp = visibleSprite(
        images,
        resolved.sprites?.lnBody,
        resolved.usedFallback,
    );
    const tailSp = visibleSprite(
        images,
        resolved.sprites?.lnTail,
        resolved.usedFallback,
    );

    // 1. Dedicated tail sprite (standard osu!mania LN)
    if (tailSp && tailSp.trim && !isRoll) {
        const natW = tailSp.image.naturalWidth;
        const rawTailH =
            natW > 0
                ? laneWidth * (tailSp.trim.sh / natW) * resolved.noteHeightScale
                : Math.max(8, Math.round(laneWidth * 0.35));
        return Math.max(4, Math.round(rawTailH));
    }

    // 2. Tapered / Percy LN body sprite with no separate tail sprite
    if (
        bodySp &&
        !tailSp &&
        !isRoll &&
        bodySp.trim &&
        (bodySp.topCapH ?? 0) > 0
    ) {
        const natW = bodySp.image.naturalWidth;
        const topCapH = bodySp.topCapH!;
        const isHd = skinCtx.skin.resolution === "hd";
        const rawCap =
            natW < 16
                ? topCapH * (laneWidth / 64) * (isHd ? 0.5 : 1)
                : laneWidth * (topCapH / natW);
        return Math.max(0, Math.min(laneWidth * 1.5, rawCap));
    }

    // 3. Vector skins & Rolls (semicircle for circles, cap bar for bars/rounded)
    if (!bodySp || isRoll) {
        const noteSp = visibleSprite(
            images,
            resolved.sprites?.note,
            resolved.usedFallback,
        );
        const headSp =
            visibleSprite(
                images,
                resolved.sprites?.lnHead,
                resolved.usedFallback,
            ) ?? noteSp;
        const useSpriteHead = !isRoll && headSp !== undefined;
        const isCircular = !useSpriteHead && resolved.shape === "circle";

        if (isCircular) {
            const pad = laneWidth >= 24 ? 2 : 1;
            const w = Math.max(2, laneWidth - pad * 2);
            const headH = vectorHeadHeight(resolved, laneWidth, baseNoteHeight);
            const capW = Math.max(4, Math.round(Math.min(w, headH) * 0.9));
            return capW / 2;
        }
        return Math.max(4, Math.min(6, Math.round(baseNoteHeight * 0.3)));
    }

    // 4. Flat sprite body with no tail cap (ends directly at yTail)
    return 0;
}

export function drawSkinNote(
    ctx: CanvasRenderingContext2D,
    params: DrawSkinNoteParams,
): void {
    const {
        skinCtx,
        keyCount,
        lane,
        x0,
        laneWidth,
        baseNoteHeight,
        yHead,
        yTail,
        noteType,
        upscroll,
        selected = false,
        selectionColor = SELECTION_COLOR,
        alpha = 1,
        viewportHeight = 2000,
        preservePercyCut = false,
        fake = false,
    } = params;

    const styleLane = Math.max(0, Math.min(keyCount - 1, lane));
    const resolved = resolveSkinLane(skinCtx.skin, keyCount, styleLane);
    const images = skinCtx.images;
    const isLn = yTail !== undefined;

    const resolvedType: NoteType = noteType ?? (isLn ? "ln" : "rice");
    const isRoll = resolvedType === "roll";

    if (resolvedType === "mine" || resolvedType === "lift") {
        const pad = laneWidth >= 24 ? 2 : 1;
        const laneX = x0 + lane * laneWidth;
        const x = laneX + pad;
        const w = Math.max(2, laneWidth - pad * 2);
        const headH = Math.max(8, Math.min(laneWidth - 2, baseNoteHeight));
        const headTop = upscroll ? yHead : yHead - headH;
        const safeMinY = -Math.max(2000, viewportHeight * 2);
        const safeMaxY = Math.max(4000, viewportHeight * 3);
        if (headTop < safeMinY || headTop > safeMaxY) return;

        const prevAlpha = ctx.globalAlpha;
        const effectiveAlpha = fake ? alpha * 0.62 : alpha;
        if (effectiveAlpha !== 1) ctx.globalAlpha = prevAlpha * effectiveAlpha;

        if (resolvedType === "mine") {
            drawMineNote(ctx, x, headTop, w, headH, selected, selectionColor);
        } else {
            drawLiftNote(
                ctx,
                x,
                headTop,
                w,
                headH,
                upscroll,
                selected,
                selectionColor,
            );
        }
        if (effectiveAlpha !== 1) ctx.globalAlpha = prevAlpha;
        return;
    }

    const noteSp = visibleSprite(
        images,
        resolved.sprites?.note,
        resolved.usedFallback,
    );
    const headSp =
        visibleSprite(
            images,
            resolved.sprites?.lnHead,
            resolved.usedFallback,
        ) ?? noteSp;
    const bodySp = visibleSprite(
        images,
        resolved.sprites?.lnBody,
        resolved.usedFallback,
    );
    const tailSp = visibleSprite(
        images,
        resolved.sprites?.lnTail,
        resolved.usedFallback,
    );

    const activeHeadSp = isRoll ? undefined : isLn ? headSp : noteSp;
    const useSpriteHead = activeHeadSp !== undefined;

    const pad = laneWidth >= 24 ? 2 : 1;
    const bodyInset = laneWidth >= 24 ? 4 : 2;
    const laneX = x0 + lane * laneWidth;

    // If a trimmed sprite originally had horizontal margins (circles/arrows),
    // keep a small lane gap so adjacent notes don't visually fuse.
    const spriteHadSideMargin =
        activeHeadSp !== undefined &&
        activeHeadSp.trim !== null &&
        activeHeadSp.trim.sw < activeHeadSp.image.naturalWidth - 2;
    const headPad = !useSpriteHead || spriteHadSideMargin ? pad : 0;
    const x = laneX + headPad;
    const w = Math.max(2, laneWidth - headPad * 2);

    const headH = activeHeadSp
        ? trimmedHeadHeight(activeHeadSp, w, resolved.noteHeightScale)
        : vectorHeadHeight(resolved, laneWidth, baseNoteHeight);
    const headTop = upscroll ? yHead : yHead - headH;
    const flipY = upscroll && resolved.flipUpsideDown;

    const safeMinY = -Math.max(2000, viewportHeight * 2);
    const safeMaxY = Math.max(4000, viewportHeight * 3);
    const headInSafeRange = headTop >= safeMinY && headTop <= safeMaxY;

    const prevAlpha = ctx.globalAlpha;
    const effectiveAlpha = fake ? alpha * 0.62 : alpha;
    if (effectiveAlpha !== 1) ctx.globalAlpha = prevAlpha * effectiveAlpha;

    if (isLn) {
        const isCircular = !useSpriteHead && resolved.shape === "circle";

        // Anchor the LN body at the vertical midpoint of the head so circles/arrows
        // never show a box underneath and bar skins never leave a gap above the head.
        const headMidY = headTop + headH / 2;

        // With negative SVs, an LN tail can flip to the opposite side of the head.
        const visualUpscroll =
            Math.abs(yTail - yHead) > 0.5 ? yTail > yHead : upscroll;
        const bodyFlipY = visualUpscroll && resolved.flipUpsideDown;

        // If the LN body sprite itself has a tapered/pointed tip (e.g. Percy LN
        // with blank tail), extend the tail end past yTail by the tip height so
        // the tip base sits right on the release snap line (matching circle tails).
        let bodyCapPx = 0;
        if (
            bodySp &&
            !tailSp &&
            !preservePercyCut &&
            bodySp.trim &&
            (bodySp.topCapH ?? 0) > 0
        ) {
            const natW = bodySp.image.naturalWidth;
            const topCapH = bodySp.topCapH!;
            const isHd = skinCtx.skin.resolution === "hd";
            const rawCap =
                natW < 16
                    ? topCapH * (laneWidth / 64) * (isHd ? 0.5 : 1)
                    : laneWidth * (topCapH / natW);
            bodyCapPx = Math.max(0, Math.min(laneWidth * 1.5, rawCap));
        }

        const tailInSafeRange = yTail >= safeMinY && yTail <= safeMaxY;
        const clampedHeadMid = Math.max(safeMinY, Math.min(safeMaxY, headMidY));
        const clampedTail = Math.max(safeMinY, Math.min(safeMaxY, yTail));
        const capOffset = tailInSafeRange ? bodyCapPx : 0;

        const bodyTop = visualUpscroll
            ? clampedHeadMid
            : clampedTail - capOffset;
        const bodyBottom = visualUpscroll
            ? clampedTail + capOffset
            : clampedHeadMid;
        const bodyH = Math.max(0, bodyBottom - bodyTop);

        // 1. LN body
        if (bodyH > 0.5) {
            if (bodySp && !isRoll) {
                drawLnBodySprite(
                    ctx,
                    bodySp,
                    laneX,
                    laneWidth,
                    bodyTop,
                    bodyBottom,
                    resolved.lnBodyStyle,
                    visualUpscroll,
                    bodyFlipY,
                    viewportHeight,
                    skinCtx.skin.resolution === "hd",
                    preservePercyCut,
                );
            } else {
                const circleDiam = Math.min(w, headH);
                const bw = isCircular
                    ? Math.max(4, Math.round(circleDiam * 0.9))
                    : Math.max(1, w - bodyInset * 2);
                const bx = laneX + (laneWidth - bw) / 2;
                ctx.fillStyle = selected
                    ? "#5b72bd"
                    : isRoll
                      ? "#b86312"
                      : resolved.color.lnBody;
                ctx.fillRect(bx, bodyTop, bw, bodyH);

                if (isRoll && bw >= 6 && bodyH >= 6) {
                    const clipTop = Math.max(bodyTop, 0);
                    const clipBot = Math.min(bodyBottom, viewportHeight);
                    if (clipBot > clipTop) {
                        ctx.save();
                        ctx.beginPath();
                        ctx.rect(bx, clipTop, bw, clipBot - clipTop);
                        ctx.clip();
                        ctx.strokeStyle = "rgba(255, 224, 150, 0.32)";
                        ctx.lineWidth = 2;
                        const step = 12;
                        const startY = Math.floor((clipTop - bw) / step) * step;
                        for (let sy = startY; sy < clipBot + bw; sy += step) {
                            ctx.beginPath();
                            ctx.moveTo(bx, sy);
                            ctx.lineTo(bx + bw, sy + bw);
                            ctx.stroke();
                        }
                        ctx.restore();
                    }
                }
            }
        }

        // 2. LN tail cap
        if (tailInSafeRange) {
            if (tailSp && tailSp.trim && !isRoll) {
                const natW = tailSp.image.naturalWidth;
                const rawTailH =
                    natW > 0
                        ? laneWidth *
                          (tailSp.trim.sh / natW) *
                          resolved.noteHeightScale
                        : Math.max(8, Math.round(laneWidth * 0.35));
                const tailH = Math.max(4, Math.round(rawTailH));
                const capTop = visualUpscroll ? yTail : yTail - tailH;
                const tailFlipY = resolved.flipUpsideDown
                    ? resolved.flipLnTail !== visualUpscroll
                    : resolved.flipLnTail;
                drawSpriteRegion(
                    ctx,
                    tailSp,
                    0,
                    tailSp.trim.sy,
                    natW,
                    tailSp.trim.sh,
                    laneX,
                    capTop,
                    laneWidth,
                    tailH,
                    tailFlipY,
                );
                if (selected) {
                    ctx.strokeStyle = selectionColor;
                    ctx.lineWidth = 1.5;
                    ctx.strokeRect(
                        laneX + 1,
                        capTop + 1,
                        Math.max(1, laneWidth - 2),
                        Math.max(1, tailH - 2),
                    );
                    ctx.lineWidth = 1;
                }
            } else if (!bodySp || isRoll) {
                const circleDiam = Math.min(w, headH);
                if (isCircular) {
                    const capW = Math.max(4, Math.round(circleDiam * 0.9));
                    const r = capW / 2;
                    const cx = laneX + laneWidth / 2;
                    ctx.fillStyle = selected
                        ? selectionColor
                        : isRoll
                          ? "#ffbe55"
                          : resolved.color.lnTail;
                    ctx.beginPath();
                    if (visualUpscroll) {
                        ctx.arc(cx, yTail, r, 0, Math.PI, false);
                    } else {
                        ctx.arc(cx, yTail, r, Math.PI, 0, false);
                    }
                    ctx.closePath();
                    ctx.fill();
                } else {
                    const tailHeight = Math.max(
                        4,
                        Math.min(6, Math.round(baseNoteHeight * 0.3)),
                    );
                    const capTop = visualUpscroll ? yTail : yTail - tailHeight;
                    const capW = Math.max(2, w - pad * 2);
                    const capX = laneX + (laneWidth - capW) / 2;
                    ctx.fillStyle = selected
                        ? selectionColor
                        : isRoll
                          ? "#ffbe55"
                          : resolved.color.lnTail;
                    if (resolved.shape === "rounded") {
                        drawRoundedRectPath(
                            ctx,
                            capX,
                            capTop,
                            capW,
                            tailHeight,
                            3,
                        );
                        ctx.fill();
                    } else {
                        ctx.fillRect(capX, capTop, capW, tailHeight);
                    }
                }
            }
        }
    }

    // 3. Note head (Rice or LN head)
    if (headInSafeRange) {
        if (activeHeadSp && activeHeadSp.trim) {
            drawSpriteRegion(
                ctx,
                activeHeadSp,
                activeHeadSp.trim.sx,
                activeHeadSp.trim.sy,
                activeHeadSp.trim.sw,
                activeHeadSp.trim.sh,
                x,
                headTop,
                w,
                headH,
                flipY,
            );
        } else {
            drawVectorHead(
                ctx,
                resolved.shape,
                x,
                headTop,
                w,
                headH,
                isRoll ? "#ff9f1c" : resolved.color.note,
            );
            if (isRoll && !selected) {
                ctx.strokeStyle = "#ffe0a3";
                ctx.lineWidth = 1.5;
                if (resolved.shape === "circle") {
                    const d = Math.min(w, headH);
                    ctx.beginPath();
                    ctx.arc(
                        x + w / 2,
                        headTop + headH / 2,
                        Math.max(2, d / 2 - 0.5),
                        0,
                        Math.PI * 2,
                    );
                    ctx.stroke();
                } else {
                    ctx.strokeRect(
                        x + 0.75,
                        headTop + 0.75,
                        Math.max(1, w - 1.5),
                        Math.max(1, headH - 1.5),
                    );
                }
                ctx.lineWidth = 1;
            }
        }

        // 4. Fake note indicator
        if (fake) {
            ctx.save();
            ctx.strokeStyle = "#d580ff";
            ctx.lineWidth = 1.5;
            ctx.setLineDash([3, 2]);
            ctx.strokeRect(
                x + 1,
                headTop + 1,
                Math.max(1, w - 2),
                Math.max(1, headH - 2),
            );
            ctx.setLineDash([]);
            if (w >= 14 && headH >= 9) {
                ctx.fillStyle = "#f2ccff";
                ctx.font =
                    "700 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText("F", x + w / 2, headTop + headH / 2);
            }
            ctx.restore();
        }

        // 5. Selection highlight
        if (selected) {
            ctx.strokeStyle = selectionColor;
            ctx.lineWidth = 2;
            if (!useSpriteHead && resolved.shape === "circle") {
                const d = Math.min(w, headH);
                ctx.beginPath();
                ctx.arc(
                    x + w / 2,
                    headTop + headH / 2,
                    Math.max(2, d / 2),
                    0,
                    Math.PI * 2,
                );
                ctx.stroke();
            } else {
                ctx.strokeRect(
                    x + 1,
                    headTop + 1,
                    Math.max(1, w - 2),
                    Math.max(1, headH - 2),
                );
            }
            ctx.lineWidth = 1;
        }
    }

    if (effectiveAlpha !== 1) ctx.globalAlpha = prevAlpha;
}

export type DrawSkinGhostParams = Omit<
    DrawSkinNoteParams,
    "selected" | "alpha" | "fake"
> & {
    invalid?: boolean;
};

let ghostTintCanvas: HTMLCanvasElement | null = null;

// Draws a placement/move/resize ghost matching the active skin's exact note shape.
// Invalid ghosts are red-tinted onto an offscreen canvas using source-atop so
// circular, arrow, sprite, mine, and lift silhouettes stay intact.
export function drawSkinGhost(
    ctx: CanvasRenderingContext2D,
    params: DrawSkinGhostParams,
): void {
    const {
        invalid = false,
        skinCtx,
        keyCount,
        lane,
        x0,
        laneWidth,
        baseNoteHeight,
        yHead,
        yTail,
        noteType,
        viewportHeight = 2000,
    } = params;

    if (!invalid) {
        drawSkinNote(ctx, {
            ...params,
            selected: false,
            alpha: 0.48,
            fake: false,
        });
        return;
    }

    if (typeof document === "undefined") {
        drawSkinNote(ctx, {
            ...params,
            selected: false,
            alpha: 0.35,
            fake: false,
        });
        return;
    }

    const styleLane = Math.max(0, Math.min(keyCount - 1, lane));
    const resolvedType: NoteType =
        noteType ?? (yTail !== undefined ? "ln" : "rice");
    const headH = skinNoteHeadHeight(
        skinCtx,
        keyCount,
        styleLane,
        laneWidth,
        baseNoteHeight,
        resolvedType,
    );

    const rawMinY = yTail !== undefined ? Math.min(yHead, yTail) : yHead;
    const rawMaxY = yTail !== undefined ? Math.max(yHead, yTail) : yHead;
    const padY = Math.max(headH, laneWidth) + 12;
    const topY = Math.max(0, Math.floor(rawMinY - padY));
    const botY = Math.min(viewportHeight, Math.ceil(rawMaxY + padY));
    const leftX = Math.floor(x0 + lane * laneWidth - 6);
    const boxW = Math.ceil(laneWidth + 12);
    const boxH = botY - topY;
    if (boxW <= 0 || boxH <= 0) return;

    const dpr = Math.max(1, Math.min(3, Math.abs(ctx.getTransform().d) || 1));
    const pxW = Math.max(1, Math.ceil(boxW * dpr));
    const pxH = Math.max(1, Math.ceil(boxH * dpr));

    if (!ghostTintCanvas) {
        ghostTintCanvas = document.createElement("canvas");
    }
    if (ghostTintCanvas.width < pxW) ghostTintCanvas.width = pxW;
    if (ghostTintCanvas.height < pxH) ghostTintCanvas.height = pxH;

    const gCtx = ghostTintCanvas.getContext("2d");
    if (!gCtx) return;

    gCtx.setTransform(1, 0, 0, 1, 0, 0);
    gCtx.clearRect(0, 0, pxW, pxH);
    gCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    gCtx.save();
    gCtx.beginPath();
    gCtx.rect(0, 0, boxW, boxH);
    gCtx.clip();
    gCtx.translate(-leftX, -topY);
    drawSkinNote(gCtx, {
        ...params,
        selected: false,
        alpha: 1,
        fake: false,
        viewportHeight,
    });
    gCtx.restore();

    gCtx.save();
    gCtx.globalCompositeOperation = "source-atop";
    gCtx.fillStyle = "rgba(232, 65, 65, 0.85)";
    gCtx.fillRect(0, 0, boxW, boxH);
    gCtx.restore();

    ctx.save();
    ctx.globalAlpha = ctx.globalAlpha * 0.58;
    ctx.drawImage(ghostTintCanvas, 0, 0, pxW, pxH, leftX, topY, boxW, boxH);
    ctx.restore();
}

const tintedLightCache = new WeakMap<
    HTMLImageElement,
    Map<string, CanvasImageSource>
>();

// The whole sprite with its colors multiplied by `rgb` ("#rrggbb")
function tintedSprite(
    sprite: LoadedSkinSprite,
    rgb: string,
): LoadedSkinSprite {
    if (rgb.toLowerCase() === "#ffffff") return sprite;
    const natW = sprite.image.naturalWidth;
    const natH = sprite.image.naturalHeight;
    const scaleX = sprite.drawSource?.scaleX ?? 1;
    const scaleY = sprite.drawSource?.scaleY ?? 1;
    let byColor = tintedLightCache.get(sprite.image);
    if (!byColor) {
        byColor = new Map();
        tintedLightCache.set(sprite.image, byColor);
    }
    let source = byColor.get(rgb);
    if (!source) {
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(natW * scaleX));
        c.height = Math.max(1, Math.round(natH * scaleY));
        const cctx = c.getContext("2d");
        if (!cctx) return sprite;
        const original = sprite.drawSource?.source ?? sprite.image;
        cctx.drawImage(original, 0, 0);
        cctx.globalCompositeOperation = "multiply";
        cctx.fillStyle = rgb;
        cctx.fillRect(0, 0, c.width, c.height);
        // The fill also covered the transparent pixels
        cctx.globalCompositeOperation = "destination-in";
        cctx.drawImage(original, 0, 0);
        source = c;
        byColor.set(rgb, source);
    }
    return { ...sprite, drawSource: { source, scaleX, scaleY } };
}

// Light of a pressed key: the skin's own, or Hiro's beam. The beam is left out
// where a pressed receptor image already shows the press (it would be seen
// through the gaps of arrows and circles).
export function drawSkinStageLight(
    ctx: CanvasRenderingContext2D,
    params: DrawSkinStageLightParams,
): void {
    const {
        skinCtx,
        keyCount,
        lane,
        x0,
        laneWidth,
        hitY,
        upscroll,
        viewportHeight,
        level,
        clockMs,
    } = params;
    if (level <= 0) return;

    const resolved = resolveSkinLane(skinCtx.skin, keyCount, lane);
    // A skin.ini can set it for a keymode without images of its own
    const km = skinCtx.skin.keymodes[keyCount];
    const lx = x0 + lane * laneWidth;

    if (km?.stageLight) {
        const sprite = visibleSprite(
            skinCtx.images,
            stageLightFrame(km.stageLight, clockMs),
            false,
        );
        if (!sprite) return;
        const natW = sprite.image.naturalWidth;
        const natH = sprite.image.naturalHeight;
        const box = stageLightBox(km, lane, natW, natH, laneWidth);
        const color = km.stageLight.colors?.[lane] ?? "#ffffffff";
        // Goes out fading and shrinking towards its base
        const h = box.height * level;
        const base = upscroll ? hitY - box.offset : hitY + box.offset;
        ctx.save();
        ctx.globalAlpha *= level * (parseInt(color.slice(7, 9), 16) / 255);
        drawSpriteRegion(
            ctx,
            tintedSprite(sprite, color.slice(0, 7)),
            0,
            0,
            natW,
            natH,
            lx,
            upscroll ? base : base - h,
            laneWidth,
            h,
            upscroll,
        );
        ctx.restore();
        return;
    }

    if (
        level < 1 ||
        visibleSprite(
            skinCtx.images,
            resolved.sprites?.keyDown,
            resolved.usedFallback,
        )
    ) {
        return;
    }
    const beamH = Math.min(160, viewportHeight * 0.3);
    const grad = upscroll
        ? ctx.createLinearGradient(0, hitY, 0, hitY + beamH)
        : ctx.createLinearGradient(0, hitY, 0, hitY - beamH);
    grad.addColorStop(0, `rgba(${ACCENT_HI_RGB}, 0.34)`);
    grad.addColorStop(1, `rgba(${ACCENT_HI_RGB}, 0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(
        lx + 1,
        upscroll ? hitY : hitY - beamH,
        laneWidth - 2,
        beamH,
    );
}

export function drawSkinReceptor(
    ctx: CanvasRenderingContext2D,
    params: DrawSkinReceptorParams,
): void {
    const {
        skinCtx,
        keyCount,
        lane,
        x0,
        laneWidth,
        hitY,
        baseNoteHeight,
        upscroll,
        held,
    } = params;

    const resolved = resolveSkinLane(skinCtx.skin, keyCount, lane);
    const images = skinCtx.images;
    const laneX = x0 + lane * laneWidth;

    const keyDownSp = visibleSprite(
        images,
        resolved.sprites?.keyDown,
        resolved.usedFallback,
    );
    const keyUpSp = visibleSprite(
        images,
        resolved.sprites?.key,
        resolved.usedFallback,
    );
    const sprite = held ? (keyDownSp ?? keyUpSp) : keyUpSp;

    if (sprite && sprite.trim) {
        const pad = laneWidth >= 24 ? 2 : 1;
        const spriteHadSideMargin =
            sprite.trim.sw < sprite.image.naturalWidth - 2;
        const recPad = spriteHadSideMargin ? pad : 0;
        const rx = laneX + recPad;
        const rw = Math.max(2, laneWidth - recPad * 2);
        const keyH = trimmedHeadHeight(sprite, rw, resolved.noteHeightScale);
        const topY = upscroll ? hitY : hitY - keyH;
        drawSpriteRegion(
            ctx,
            sprite,
            sprite.trim.sx,
            sprite.trim.sy,
            sprite.trim.sw,
            sprite.trim.sh,
            rx,
            topY,
            rw,
            keyH,
            upscroll && resolved.flipUpsideDown,
        );
        return;
    }

    const pad = laneWidth >= 24 ? 2 : 1;
    const x = laneX + pad;
    const w = Math.max(2, laneWidth - pad * 2);
    const h = vectorHeadHeight(resolved, laneWidth, baseNoteHeight);
    const topY = upscroll ? hitY : hitY - h;

    ctx.save();
    ctx.globalAlpha = held ? 0.55 : 0.2;
    drawVectorHead(
        ctx,
        resolved.shape,
        x,
        topY,
        w,
        h,
        held ? "#ffffff" : resolved.color.note,
    );
    ctx.restore();
}

// Gently lifts near-black sprite averages so dark skins remain legible on the minimap.
function ensureReadableHex(hex: string): string {
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum >= 55) return hex;
    const boost = Math.round(55 - lum);
    const nr = Math.min(255, r + boost);
    const ng = Math.min(255, g + boost);
    const nb = Math.min(255, b + boost);
    return `#${nr.toString(16).padStart(2, "0")}${ng.toString(16).padStart(2, "0")}${nb.toString(16).padStart(2, "0")}`;
}

export function resolveMinimapLaneStyle(
    skinCtx: SkinRenderContext,
    keyCount: number,
    lane: number,
): MinimapLaneStyle {
    const resolved = resolveSkinLane(skinCtx.skin, keyCount, lane);
    const noteSp = visibleSprite(
        skinCtx.images,
        resolved.sprites?.note,
        resolved.usedFallback,
    );
    const headSp =
        visibleSprite(
            skinCtx.images,
            resolved.sprites?.lnHead,
            resolved.usedFallback,
        ) ?? noteSp;
    const bodySp = visibleSprite(
        skinCtx.images,
        resolved.sprites?.lnBody,
        resolved.usedFallback,
    );
    const tailSp = visibleSprite(
        skinCtx.images,
        resolved.sprites?.lnTail,
        resolved.usedFallback,
    );

    const noteColor = noteSp?.avgColor
        ? ensureReadableHex(noteSp.avgColor)
        : resolved.color.note;
    const lnBodyColor = bodySp?.avgColor
        ? ensureReadableHex(bodySp.avgColor)
        : noteSp?.avgColor
          ? noteColor
          : resolved.color.lnBody;
    const lnTailColor = tailSp?.avgColor
        ? ensureReadableHex(tailSp.avgColor)
        : resolved.color.lnTail;

    return {
        noteColor,
        lnBodyColor,
        lnTailColor,
        isCircle: !noteSp && resolved.shape === "circle",
        noteSprite: noteSp,
        lnHeadSprite: headSp,
        lnBodySprite: bodySp,
        flipUpsideDown: resolved.flipUpsideDown,
        lnTailSprite: tailSp,
        flipLnTail: resolved.flipLnTail,
    };
}

export function drawMinimapLnBody(
    ctx: CanvasRenderingContext2D,
    style: MinimapLaneStyle | undefined,
    x: number,
    yTop: number,
    w: number,
    h: number,
    upscroll: boolean,
    selected: boolean,
    isRoll: boolean = false,
    selectionColor: string = SELECTION_COLOR,
): void {
    if (selected) {
        ctx.save();
        ctx.globalAlpha *= 0.55;
        ctx.fillStyle = selectionColor;
        ctx.fillRect(x, yTop, w, h);
        ctx.restore();
        return;
    }

    if (isRoll) {
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.fillStyle = "#e07b18";
        ctx.fillRect(x, yTop, w, h);
        ctx.restore();
        return;
    }

    const bodySp = style?.lnBodySprite;
    if (bodySp && bodySp.trim && w >= 2.5) {
        // Skip tapered Percy tip in the body shaft so drawMinimapLnTail renders it cleanly
        const skipTip =
            !style?.lnTailSprite &&
            (bodySp.topCapH ?? 0) > 0 &&
            (bodySp.topCapH ?? 0) < bodySp.trim.sh - 2;
        const srcY = skipTip
            ? bodySp.trim.sy + bodySp.topCapH!
            : (bodySp.solidTrim?.sy ?? bodySp.trim.sy);
        const srcH = skipTip
            ? bodySp.trim.sh - bodySp.topCapH!
            : (bodySp.solidTrim?.sh ?? bodySp.trim.sh);

        ctx.save();
        ctx.globalAlpha = 0.85;
        drawSpriteRegion(
            ctx,
            bodySp,
            0,
            srcY,
            bodySp.image.naturalWidth,
            Math.max(1, srcH),
            x,
            yTop,
            w,
            h,
            upscroll && (style?.flipUpsideDown ?? true),
        );
        ctx.restore();
        return;
    }

    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = style?.lnBodyColor ?? "#5a7bd8";
    ctx.fillRect(x, yTop, w, h);
    ctx.restore();
}

export function drawMinimapLnTail(
    ctx: CanvasRenderingContext2D,
    style: MinimapLaneStyle | undefined,
    x: number,
    yTail: number,
    w: number,
    upscroll: boolean,
    selected: boolean,
    isRoll: boolean = false,
    selectionColor: string = SELECTION_COLOR,
): void {
    if (isRoll) {
        ctx.fillStyle = selected ? selectionColor : "#ffbe55";
        const h = 1.5;
        ctx.fillRect(x, upscroll ? yTail : yTail - h, w, h);
        return;
    }

    const tailSp = style?.lnTailSprite;
    if (tailSp && tailSp.trim && w >= 2.5) {
        const natW = Math.max(1, tailSp.image.naturalWidth);
        const h = Math.max(2, Math.min(w * 1.4, w * (tailSp.trim.sh / natW)));
        const top = upscroll ? yTail : yTail - h;
        const flipUd = style?.flipUpsideDown ?? true;
        const baseFlip = style?.flipLnTail ?? false;
        const tailFlipY = flipUd ? baseFlip !== upscroll : baseFlip;

        drawSpriteRegion(
            ctx,
            tailSp,
            0,
            tailSp.trim.sy,
            natW,
            tailSp.trim.sh,
            x,
            top,
            w,
            h,
            tailFlipY,
        );
        if (selected) {
            ctx.strokeStyle = selectionColor;
            ctx.lineWidth = 1;
            ctx.strokeRect(x - 0.5, top - 0.5, w + 1, h + 1);
        }
        return;
    }

    // Percy LN without separate tail sprite: draw the tapered tip at yTail
    const bodySp = style?.lnBodySprite;
    if (bodySp && bodySp.trim && (bodySp.topCapH ?? 0) > 0 && w >= 2.5) {
        const natW = Math.max(1, bodySp.image.naturalWidth);
        const capH = bodySp.topCapH!;
        const h = Math.max(2.5, Math.min(w * 1.4, w * (capH / natW)));
        const top = upscroll ? yTail : yTail - h;
        ctx.save();
        ctx.globalAlpha = selected ? 1 : 0.9;
        drawSpriteRegion(
            ctx,
            bodySp,
            0,
            bodySp.trim.sy,
            natW,
            capH,
            x,
            top,
            w,
            h,
            upscroll && (style?.flipUpsideDown ?? true),
        );
        ctx.restore();
        return;
    }

    // Vector skin tail cap
    ctx.fillStyle = selected ? selectionColor : (style?.lnTailColor ?? "#7a9bf0");
    if (style?.isCircle && w >= 3) {
        const r = Math.min(w / 2, 2.3);
        ctx.beginPath();
        if (upscroll) {
            ctx.arc(x + w / 2, yTail, r, 0, Math.PI, false);
        } else {
            ctx.arc(x + w / 2, yTail, r, Math.PI, 0, false);
        }
        ctx.closePath();
        ctx.fill();
    } else if (!bodySp) {
        const h = 1.5;
        ctx.fillRect(x, upscroll ? yTail : yTail - h, w, h);
    }
}

export function minimapNoteHeadHeight(
    style: MinimapLaneStyle | undefined,
    w: number,
    isLn: boolean,
): number {
    const sprite = isLn
        ? (style?.lnHeadSprite ?? style?.noteSprite)
        : style?.noteSprite;
    if (sprite && sprite.trim && w >= 2.5) {
        const ratio = sprite.trim.sh / Math.max(1, sprite.trim.sw);
        return Math.max(2.5, Math.min(w * 1.4, w * ratio));
    }
    return 0;
}

export function drawMinimapNoteHead(
    ctx: CanvasRenderingContext2D,
    style: MinimapLaneStyle | undefined,
    x: number,
    yHead: number,
    w: number,
    noteType: NoteType | boolean,
    upscroll: boolean,
    selected: boolean,
    selectionColor: string = SELECTION_COLOR,
): void {
    const resolvedType: NoteType =
        typeof noteType === "boolean" ? (noteType ? "ln" : "rice") : noteType;

    if (resolvedType === "mine") {
        ctx.fillStyle = selected ? selectionColor : "#ff4757";
        const r = Math.max(1.2, Math.min(w * 0.45, 2.3));
        ctx.beginPath();
        ctx.arc(x + w / 2, yHead, r, 0, Math.PI * 2);
        ctx.fill();
        return;
    }

    if (resolvedType === "lift") {
        ctx.fillStyle = selected ? selectionColor : "#5ce1e6";
        ctx.fillRect(x, yHead - 1, w, 2);
        return;
    }

    if (resolvedType === "roll") {
        ctx.fillStyle = selected ? selectionColor : "#ff9f1c";
        ctx.fillRect(x, yHead - 1, w, 2.5);
        return;
    }

    const isLn = resolvedType === "ln";
    const sprite = isLn
        ? (style?.lnHeadSprite ?? style?.noteSprite)
        : style?.noteSprite;

    if (sprite && sprite.trim && w >= 2.5) {
        const h = minimapNoteHeadHeight(style, w, isLn);
        const top = upscroll ? yHead : yHead - h;
        drawSpriteRegion(
            ctx,
            sprite,
            sprite.trim.sx,
            sprite.trim.sy,
            sprite.trim.sw,
            sprite.trim.sh,
            x,
            top,
            w,
            h,
            upscroll && (style?.flipUpsideDown ?? true),
        );
        if (selected) {
            ctx.strokeStyle = selectionColor;
            ctx.lineWidth = 1.25;
            ctx.strokeRect(x - 0.5, top - 0.5, w + 1, h + 1);
            ctx.lineWidth = 1;
        }
        return;
    }

    ctx.fillStyle = selected ? selectionColor : (style?.noteColor ?? "#7a9bf0");
    if (style?.isCircle && w >= 3) {
        const r = Math.min(w / 2, 2.3);
        ctx.beginPath();
        ctx.arc(x + w / 2, yHead, r, 0, Math.PI * 2);
        ctx.fill();
    } else {
        ctx.fillRect(x, yHead - 1, w, 2.5);
    }
}

// Draws a compact static preview of a skin (receptors + sample Rice + LN notes).
export function drawSkinPreview(
    ctx: CanvasRenderingContext2D,
    skinCtx: SkinRenderContext,
    keyCount: number,
    width: number,
    height: number,
    upscroll: boolean = false,
): void {
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#0e0f15";
    ctx.fillRect(0, 0, width, height);

    const safeKeys = Math.max(1, Math.min(18, keyCount));
    const laneWidth = Math.max(
        10,
        Math.min(44, Math.floor((width - 24) / safeKeys)),
    );
    const fieldWidth = safeKeys * laneWidth;
    const x0 = Math.floor((width - fieldWidth) / 2);
    const baseNoteHeight = Math.max(
        10,
        Math.min(18, Math.round(laneWidth * 0.4)),
    );
    const hitY = upscroll ? 36 : height - 36;

    // Lane backdrop & separators
    ctx.fillStyle = "rgba(24, 25, 34, 0.92)";
    ctx.fillRect(x0, 0, fieldWidth, height);

    // Shown as pressed: its light and its receptor
    const heldLane = Math.floor(safeKeys / 2);
    drawSkinStageLight(ctx, {
        skinCtx,
        keyCount: safeKeys,
        lane: heldLane,
        x0,
        laneWidth,
        hitY,
        upscroll,
        viewportHeight: height,
        level: 1,
        clockMs: 0,
    });

    ctx.strokeStyle = "#33333f";
    ctx.lineWidth = 1;
    for (let i = 0; i <= safeKeys; i++) {
        const x = x0 + i * laneWidth + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
    }

    // Judgment line
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(x0, hitY);
    ctx.lineTo(x0 + fieldWidth, hitY);
    ctx.stroke();

    // Receptors
    for (let lane = 0; lane < safeKeys; lane++) {
        drawSkinReceptor(ctx, {
            skinCtx,
            keyCount: safeKeys,
            lane,
            x0,
            laneWidth,
            hitY,
            baseNoteHeight,
            upscroll,
            held: lane === heldLane,
        });
    }

    // Sample staircase + LN
    const dir = upscroll ? 1 : -1;
    for (let lane = 0; lane < safeKeys; lane++) {
        const dist = 26 + ((lane * 22) % Math.max(44, height - 96));
        const yHead = hitY + dir * dist;
        const isSampleLn = lane === 0 || lane === safeKeys - 1;
        const yTail = isSampleLn ? yHead + dir * 48 : undefined;
        drawSkinNote(ctx, {
            skinCtx,
            keyCount: safeKeys,
            lane,
            x0,
            laneWidth,
            baseNoteHeight,
            yHead,
            yTail,
            upscroll,
            viewportHeight: height,
        });
    }
}
