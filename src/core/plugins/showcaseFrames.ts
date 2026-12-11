import type { ShowcaseFrame } from "./types";

// Timelines returned by "showcase" plugins: what to show and when. A plugin
// runs once (its worker is gone afterwards); Hiro draws the frames in sync.

const MAX_FRAMES = 20_000;
const MAX_FRAME_TEXT = 80;
const MAX_FRAME_LABEL = 60;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

// Valid frames sorted by start and without overlaps (a frame ends when the
// next one starts; of two that start together the last one stays)
export function sanitizeShowcaseFrames(raw: unknown): ShowcaseFrame[] {
    if (!Array.isArray(raw)) return [];
    const frames: ShowcaseFrame[] = [];
    for (const item of raw.slice(0, MAX_FRAMES)) {
        if (!item || typeof item !== "object") continue;
        const f = item as Record<string, unknown>;
        if (
            typeof f.startMs !== "number" ||
            typeof f.endMs !== "number" ||
            !Number.isFinite(f.startMs) ||
            !Number.isFinite(f.endMs) ||
            f.endMs <= f.startMs ||
            typeof f.text !== "string"
        ) {
            continue;
        }
        frames.push({
            startMs: f.startMs,
            endMs: f.endMs,
            text: f.text.slice(0, MAX_FRAME_TEXT),
            ...(typeof f.label === "string" && f.label !== ""
                ? { label: f.label.slice(0, MAX_FRAME_LABEL) }
                : {}),
            ...(typeof f.color === "string" && HEX_COLOR.test(f.color)
                ? { color: f.color }
                : {}),
        });
    }
    frames.sort((a, b) => a.startMs - b.startMs);
    const out: ShowcaseFrame[] = [];
    for (let i = 0; i < frames.length; i++) {
        const next = frames[i + 1];
        const endMs = next
            ? Math.min(frames[i].endMs, next.startMs)
            : frames[i].endMs;
        if (endMs > frames[i].startMs) out.push({ ...frames[i], endMs });
    }
    return out;
}

// Frame showing at `ms` (frames as returned by sanitizeShowcaseFrames)
export function showcaseFrameAt(
    frames: readonly ShowcaseFrame[],
    ms: number,
): ShowcaseFrame | null {
    let lo = 0;
    let hi = frames.length - 1;
    let found = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid].startMs <= ms) {
            found = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    if (found < 0) return null;
    return ms < frames[found].endMs ? frames[found] : null;
}
