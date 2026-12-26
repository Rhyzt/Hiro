// `allowNegative`: from -max to -min as well as from min to max
export function clampFieldValue(
    value: number,
    min: number,
    max: number,
    allowNegative: boolean = false,
): number {
    if (allowNegative && value < 0) {
        return -Math.min(max, Math.max(min, -value));
    }
    return Math.min(max, Math.max(min, value));
}

// What leaving a number field commits, or null for nothing. An untouched value
// is never committed: a map can hold one out of the field's range, or with more
// decimals than an edit keeps.
export function numberFieldCommit(
    text: string,
    value: number,
    min: number,
    max: number,
    allowNegative: boolean = false,
): number | null {
    const parsed = Number(text);
    if (text.trim() === "" || !Number.isFinite(parsed) || parsed === value) {
        return null;
    }
    return clampFieldValue(parsed, min, max, allowNegative);
}
