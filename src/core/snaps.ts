export const COMMON_SNAP_DIVISORS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32] as const;

const MIN_SNAP_DIVISOR = 0.25;
const MAX_SNAP_DIVISOR = 192;
const MAX_CUSTOM_SNAPS = 24;
const SNAP_EPS = 1e-4;

function clampSnapDivisor(value: number): number {
    if (!Number.isFinite(value) || value <= 0) return 4;
    const clamped = Math.min(
        MAX_SNAP_DIVISOR,
        Math.max(MIN_SNAP_DIVISOR, value),
    );
    return Math.round(clamped * 1000) / 1000;
}

// Parses user input like "5", "1.5", "1,5", or "1/2.5" into a valid divisor.
export function parseSnapInput(raw: string): number | null {
    const trimmed = raw.trim().replace(",", ".");
    if (!trimmed) return null;
    const body = trimmed.startsWith("1/") ? trimmed.slice(2).trim() : trimmed;
    if (!/^\d+(\.\d+)?$/.test(body)) return null;
    const parsed = Number(body);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return clampSnapDivisor(parsed);
}

export function formatSnapNumber(divisor: number): string {
    const rounded = Math.round(divisor * 1000) / 1000;
    return String(rounded);
}

export function formatSnapDivisor(divisor: number): string {
    return `1/${formatSnapNumber(divisor)}`;
}

export function isCommonSnap(divisor: number): boolean {
    return COMMON_SNAP_DIVISORS.some((d) => Math.abs(d - divisor) < SNAP_EPS);
}

// Text the snap picker's custom field starts with: the active snap when it
// is custom, empty for common snaps (they have their own buttons)
export function initialSnapDraft(divisor: number): string {
    return isCommonSnap(divisor) ? "" : formatSnapNumber(divisor);
}

// Custom divisor typed in the snap picker: the snap to apply (null while the
// text is not a valid divisor) and whether it can be saved as a custom snap
export function resolveSnapDraft(draft: string): {
    value: number | null;
    canSave: boolean;
} {
    const value = parseSnapInput(draft);
    return { value, canSave: value !== null && !isCommonSnap(value) };
}

// Cycles to the next finer (+1) or coarser (-1) divisor in COMMON_SNAP_DIVISORS,
// clamping at 1/1 and 1/32. Works smoothly even when starting from a custom snap.
export function cycleCommonSnap(current: number, direction: 1 | -1): number {
    if (direction > 0) {
        for (const d of COMMON_SNAP_DIVISORS) {
            if (d > current + SNAP_EPS) return d;
        }
        return COMMON_SNAP_DIVISORS[COMMON_SNAP_DIVISORS.length - 1];
    }
    for (let i = COMMON_SNAP_DIVISORS.length - 1; i >= 0; i--) {
        const d = COMMON_SNAP_DIVISORS[i];
        if (d < current - SNAP_EPS) return d;
    }
    return COMMON_SNAP_DIVISORS[0];
}

// Maps Shift+1..Shift+9 to 1/1..1/9 and Shift+0 to 1/10 (top row or numpad).
export function directSnapForKeyCode(code: string): number | null {
    const match = /^(?:Digit|Numpad)([0-9])$/.exec(code);
    if (!match) return null;
    const digit = Number(match[1]);
    return digit === 0 ? 10 : digit;
}

export function directShortcutForSnap(divisor: number): string | null {
    if (Math.abs(divisor - 10) < SNAP_EPS) return "0";
    for (let d = 1; d <= 9; d++) {
        if (Math.abs(divisor - d) < SNAP_EPS) return String(d);
    }
    return null;
}

export function sanitizeCustomSnaps(raw: unknown): number[] {
    if (!Array.isArray(raw)) return [];
    const unique: number[] = [];
    for (const item of raw) {
        if (typeof item !== "number" || !Number.isFinite(item) || item <= 0) {
            continue;
        }
        const val = clampSnapDivisor(item);
        if (isCommonSnap(val)) continue;
        if (unique.some((u) => Math.abs(u - val) < SNAP_EPS)) continue;
        unique.push(val);
        if (unique.length >= MAX_CUSTOM_SNAPS) break;
    }
    unique.sort((a, b) => a - b);
    return unique;
}

export function addCustomSnap(
    list: readonly number[],
    divisor: number,
): number[] {
    const val = clampSnapDivisor(divisor);
    if (isCommonSnap(val)) return [...list];
    if (list.some((u) => Math.abs(u - val) < SNAP_EPS)) return [...list];
    return sanitizeCustomSnaps([...list, val]);
}

export function removeCustomSnap(
    list: readonly number[],
    divisor: number,
): number[] {
    return list.filter((u) => Math.abs(u - divisor) >= SNAP_EPS);
}
