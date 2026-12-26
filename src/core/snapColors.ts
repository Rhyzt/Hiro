import type { GridKind } from "./grid";

export interface SnapColorConfig {
    measure: string; // bar / measure line (beat 0, 4, 8...)
    default: string; // fallback for any snap divisor not listed in byDivisor
    byDivisor: Record<string, string>; // key = canonical divisor string ("1", "2", "4", "1.5", ...)
}

export const DEFAULT_SNAP_DIVISOR_KEYS = [
    "1",
    "2",
    "3",
    "4",
    "6",
    "8",
    "12",
    "16",
] as const;

export const DEFAULT_SNAP_COLORS: SnapColorConfig = {
    measure: "#ffffff",
    default: "#5c5c74",
    byDivisor: {
        "1": "#e1e1ea",
        "2": "#cc4e4e",
        "3": "#9d5ce6",
        "4": "#4a8ce0",
        "6": "#cf5ca8",
        "8": "#d4ad3b",
        "12": "#3eb8c9",
        "16": "#d97d3b",
    },
};

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const MIN_SNAP_COLOR_DIVISOR = 0.25;
const MAX_SNAP_COLOR_DIVISOR = 192;

export function isValidHexColor(value: unknown): value is string {
    return typeof value === "string" && HEX_COLOR_RE.test(value.trim());
}

function normalizeHexColor(value: unknown, fallback: string): string {
    return isValidHexColor(value) ? value.trim().toLowerCase() : fallback;
}

function formatSnapDivisorKey(divisor: number): string {
    const rounded = Math.round(divisor * 10000) / 10000;
    return String(rounded);
}

// Parses user input such as "5", "1/5", "1.5", or "1/1.5" into a canonical divisor key.
export function parseSnapDivisorInput(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const normalized = trimmed.replace(/^1\s*\/\s*/, "");
    const value = Number(normalized);
    if (
        !Number.isFinite(value) ||
        value < MIN_SNAP_COLOR_DIVISOR ||
        value > MAX_SNAP_COLOR_DIVISOR
    ) {
        return null;
    }
    return formatSnapDivisorKey(value);
}

export function cloneSnapColors(
    config: Readonly<SnapColorConfig> = DEFAULT_SNAP_COLORS,
): SnapColorConfig {
    return {
        measure: config.measure,
        default: config.default,
        byDivisor: { ...config.byDivisor },
    };
}

export function sanitizeSnapColors(raw: unknown): SnapColorConfig {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return cloneSnapColors(DEFAULT_SNAP_COLORS);
    }
    const obj = raw as Record<string, unknown>;
    const measure = normalizeHexColor(obj.measure, DEFAULT_SNAP_COLORS.measure);
    const fallback = normalizeHexColor(
        obj.default,
        DEFAULT_SNAP_COLORS.default,
    );

    const byDivisor: Record<string, string> = {
        ...DEFAULT_SNAP_COLORS.byDivisor,
    };
    if (
        typeof obj.byDivisor === "object" &&
        obj.byDivisor !== null &&
        !Array.isArray(obj.byDivisor)
    ) {
        const customMap = obj.byDivisor as Record<string, unknown>;
        // Start from provided entries so explicitly removed defaults stay removed if desired,
        // while keeping valid default keys when `byDivisor` was empty/missing.
        const entries = Object.entries(customMap);
        if (entries.length > 0) {
            const parsed: Record<string, string> = {};
            for (const [k, v] of entries) {
                const key = parseSnapDivisorInput(k);
                if (!key || !isValidHexColor(v)) continue;
                parsed[key] = v.trim().toLowerCase();
            }
            if (Object.keys(parsed).length > 0) {
                return { measure, default: fallback, byDivisor: parsed };
            }
        }
    }

    return { measure, default: fallback, byDivisor };
}

// `onHalfGrid`: the line is also one of the snap with half its divisor
// (1/5.5 for 1/11), whose color it takes when that snap has one
export function resolveSnapLineColor(
    config: Readonly<SnapColorConfig>,
    kind: GridKind,
    snapDivisor: number,
    onHalfGrid = false,
): string {
    if (kind === "measure") return config.measure;
    if (kind === "sub" && onHalfGrid) {
        const half = config.byDivisor[formatSnapDivisorKey(snapDivisor / 2)];
        if (half !== undefined) return half;
    }
    const key = formatSnapDivisorKey(kind === "beat" ? 1 : snapDivisor);
    return config.byDivisor[key] ?? config.default;
}

export function setSnapDivisorColor(
    config: Readonly<SnapColorConfig>,
    divisorKey: string,
    color: string,
): SnapColorConfig {
    const cleanKey = parseSnapDivisorInput(divisorKey);
    if (!cleanKey || !isValidHexColor(color)) return cloneSnapColors(config);
    return {
        measure: config.measure,
        default: config.default,
        byDivisor: {
            ...config.byDivisor,
            [cleanKey]: color.trim().toLowerCase(),
        },
    };
}

export function removeSnapDivisorColor(
    config: Readonly<SnapColorConfig>,
    divisorKey: string,
): SnapColorConfig {
    if (!(divisorKey in config.byDivisor)) return cloneSnapColors(config);
    const nextMap = { ...config.byDivisor };
    delete nextMap[divisorKey];
    return {
        measure: config.measure,
        default: config.default,
        byDivisor: nextMap,
    };
}

export function sortedSnapDivisorKeys(
    byDivisor: Readonly<Record<string, string>>,
): string[] {
    return Object.keys(byDivisor).sort((a, b) => Number(a) - Number(b));
}
