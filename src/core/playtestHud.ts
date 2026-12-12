import {
    defaultHudElement,
    resolveHudCenter,
    sanitizeHudLayout,
    type HudLayout,
    type HudPoint,
    type HudSize,
} from "./hudLayout";

export const PLAYTEST_HUD_ELEMENTS = [
    "combo",
    "judgment",
    "accuracy",
    "errorBar",
    "auto",
] as const;

export type PlaytestHudElementId = (typeof PLAYTEST_HUD_ELEMENTS)[number];
export type PlaytestHudLayout = HudLayout<PlaytestHudElementId>;

export const PLAYTEST_HUD_LABELS: Record<PlaytestHudElementId, string> = {
    combo: "Combo",
    judgment: "Judgment",
    accuracy: "Accuracy",
    errorBar: "Timing bar",
    auto: "Auto badge",
};

export function defaultPlaytestHud(): PlaytestHudLayout {
    const out = {} as PlaytestHudLayout;
    for (const id of PLAYTEST_HUD_ELEMENTS) out[id] = defaultHudElement();
    return out;
}

export function sanitizePlaytestHud(raw: unknown): PlaytestHudLayout {
    return sanitizeHudLayout(raw, PLAYTEST_HUD_ELEMENTS, defaultPlaytestHud());
}

// Where the playfield sits in the pane, for the default spots
export interface PlaytestHudGeometry {
    width: number;
    height: number;
    fieldCenterX: number;
    fieldWidth: number;
    upscroll: boolean;
    // Measured width of the accuracy pill (it grows with the counters)
    accuracyWidth?: number;
}

export interface HudBox extends HudPoint, HudSize {
    scale: number;
    visible: boolean;
}

export const DEFAULT_ACCURACY_WIDTH = 200;

export function errorBarWidth(fieldWidth: number): number {
    return Math.min(200, Math.max(110, fieldWidth * 0.85));
}

// Unscaled sizes of the elements
export function playtestHudSizes(
    geom: PlaytestHudGeometry,
): Record<PlaytestHudElementId, HudSize> {
    return {
        combo: { w: 120, h: 40 },
        judgment: { w: 110, h: 26 },
        accuracy: { w: geom.accuracyWidth ?? DEFAULT_ACCURACY_WIDTH, h: 42 },
        errorBar: { w: errorBarWidth(geom.fieldWidth) + 4, h: 12 },
        auto: { w: 52, h: 22 },
    };
}

// The spots the HUD always had: combo, judgment and timing bar under the
// middle of the field (lower with upscroll), accuracy top right, AUTO top
// left
export function playtestHudDefaultCenters(
    geom: PlaytestHudGeometry,
): Record<PlaytestHudElementId, HudPoint> {
    const sizes = playtestHudSizes(geom);
    const hudCenterY = geom.upscroll ? geom.height * 0.58 : geom.height * 0.36;
    const cx = geom.fieldCenterX;
    return {
        combo: { x: cx, y: hudCenterY },
        judgment: { x: cx, y: hudCenterY + 34 },
        errorBar: {
            x: cx,
            y: Math.min(geom.height - 24, Math.max(24, hudCenterY + 62)),
        },
        accuracy: {
            x: geom.width - 8 - sizes.accuracy.w / 2,
            y: 8 + sizes.accuracy.h / 2,
        },
        auto: { x: 8 + sizes.auto.w / 2, y: 8 + sizes.auto.h / 2 },
    };
}

// Final box of every element (center, unscaled size, scale, visibility)
export function playtestHudBoxes(
    geom: PlaytestHudGeometry,
    hud: PlaytestHudLayout,
): Record<PlaytestHudElementId, HudBox> {
    const sizes = playtestHudSizes(geom);
    const defaults = playtestHudDefaultCenters(geom);
    const out = {} as Record<PlaytestHudElementId, HudBox>;
    for (const id of PLAYTEST_HUD_ELEMENTS) {
        const el = hud[id];
        const center = resolveHudCenter(
            el,
            defaults[id],
            geom.width,
            geom.height,
            { ...sizes[id], scale: el.scale },
        );
        out[id] = {
            ...center,
            ...sizes[id],
            scale: el.scale,
            visible: el.visible,
        };
    }
    return out;
}
