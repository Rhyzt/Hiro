import { isHoldNote, type Chart, type Note, type OriginalData } from "./model";
import { sanitizeNamePart } from "./newChart";
import { truncateUtf16 } from "./textEncoding";
import { clampBpm, roundBpm } from "./timingEdit";

export const MIN_CHART_RATE = 0.25;
export const MAX_CHART_RATE = 3.0;
export const DEFAULT_RATE_FROM = 1.0;
export const DEFAULT_RATE_TO = 1.2;
export const DEFAULT_RATE_STEP = 0.05;

export function clampChartRate(rate: number): number {
    if (!Number.isFinite(rate)) return 1;
    const clamped = Math.min(MAX_CHART_RATE, Math.max(MIN_CHART_RATE, rate));
    return Math.round(clamped * 100) / 100;
}

// Formats a rate cleanly: 1.0 -> "1.0x", 1.1 -> "1.1x", 1.05 -> "1.05x".
export function formatRateTag(rate: number): string {
    const clean = clampChartRate(rate);
    const fixed2 = clean.toFixed(2);
    if (fixed2.endsWith("0")) {
        return `${clean.toFixed(1)}x`;
    }
    return `${fixed2}x`;
}

export function isUnityRate(rate: number): boolean {
    return Math.abs(clampChartRate(rate) - 1) < 1e-4;
}

// Generates a sorted, deduplicated list of rates in [from, to] with `step`.
// Skips 1.00x by default unless `includeUnity` is true.
export function buildRateRangeList(
    from: number,
    to: number,
    step: number,
    includeUnity: boolean = false,
): number[] {
    const start = clampChartRate(Math.min(from, to));
    const end = clampChartRate(Math.max(from, to));
    const safeStep = Math.max(0.01, Math.round(Math.abs(step) * 100) / 100);

    const out: number[] = [];
    const seen = new Set<number>();

    const startInt = Math.round(start * 100);
    const endInt = Math.round(end * 100);
    const stepInt = Math.max(1, Math.round(safeStep * 100));

    for (let v = startInt; v <= endInt; v += stepInt) {
        const r = v / 100;
        if (!includeUnity && Math.abs(r - 1) < 1e-4) continue;
        if (!seen.has(v)) {
            seen.add(v);
            out.push(r);
        }
        if (out.length >= 60) break;
    }

    return out;
}

export function mergeRateList(
    rates: readonly number[],
    addRate: number,
): number[] {
    const r = clampChartRate(addRate);
    const key = Math.round(r * 100);
    const map = new Map<number, number>();
    for (const item of rates) {
        const c = clampChartRate(item);
        map.set(Math.round(c * 100), c);
    }
    map.set(key, r);
    return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([, val]) => val);
}

// "(Pitched)" marks a rate whose pitch changes with the speed, so it never
// shares its name with the keep-pitch one.
export function buildRateDiffName(
    baseDiffName: string,
    rate: number,
    keepPitch: boolean,
): string {
    const clean = baseDiffName.trim() || "Difficulty";
    const suffix = keepPitch || isUnityRate(rate) ? "" : " (Pitched)";
    return `${clean} ${formatRateTag(rate)}${suffix}`;
}

// Derives a deterministic MP3 filename inside the beatmapset folder for a given rate.
// Keeps pitch-shifted and keep-pitch files distinct so they never collide.
export function buildRateAudioFileName(
    sourceAudioFile: string,
    rate: number,
    keepPitch: boolean,
): string {
    if (isUnityRate(rate)) return sourceAudioFile;
    const base =
        sourceAudioFile.replace(/\\/g, "/").split("/").pop() || "audio";
    const stem = base.replace(/\.[^.]+$/, "");
    const safeStem = truncateUtf16(sanitizeNamePart(stem, "audio"), 80);
    const tag = formatRateTag(rate);
    const suffix = keepPitch ? "_kp" : "";
    return `${safeStem}_${tag}${suffix}.mp3`;
}

function roundTimingMs(ms: number): number {
    const rounded = Math.round(ms * 1000) / 1000;
    return Object.is(rounded, -0) ? 0 : rounded;
}

function buildScaledOsuOriginal(
    source: Chart,
    rate: number,
): OriginalData | undefined {
    if (source.original?.format !== "osu") return undefined;
    const srcSections = source.original.sections;
    const nextSections: Record<string, string[]> = {};

    for (const [name, lines] of Object.entries(srcSections)) {
        if (name === "General") {
            nextSections[name] = lines.map((line) => {
                const idx = line.indexOf(":");
                if (idx === -1) return line;
                const key = line.slice(0, idx).trim();
                const val = line.slice(idx + 1).trim();
                if (key === "PreviewTime") {
                    const n = Number(val);
                    if (Number.isFinite(n) && n >= 0) {
                        return `PreviewTime: ${Math.round(n / rate)}`;
                    }
                } else if (key === "AudioLeadIn") {
                    const n = Number(val);
                    if (Number.isFinite(n) && n > 0) {
                        return `AudioLeadIn: ${Math.round(n / rate)}`;
                    }
                }
                return line;
            });
            continue;
        }

        if (name === "Metadata") {
            // Strip BeatmapID so osu! assigns a fresh local ID to the new rate diff
            nextSections[name] = lines.filter((line) => {
                const idx = line.indexOf(":");
                if (idx === -1) return true;
                return line.slice(0, idx).trim() !== "BeatmapID";
            });
            continue;
        }

        if (name === "Events") {
            // Drop video lines because osu! does not time-stretch background videos
            nextSections[name] = lines.filter((line) => {
                const trimmed = line.trim();
                return !/^Video\s*,/i.test(trimmed) && !/^1\s*,/.test(trimmed);
            });
            continue;
        }

        nextSections[name] = [...lines];
    }

    return { format: "osu", sections: nextSections };
}

// Scales an osu!mania Chart to `rate` (>1 faster, <1 slower), preserving
// original HP/OD, hitsounds, SVs, breaks, bookmarks, and background.
export function scaleOsuChartForRate(
    source: Chart,
    rate: number,
    audioFile: string,
    options?: { diffName?: string; keepPitch?: boolean },
): Chart {
    const r = clampChartRate(rate);
    const inv = 1 / r;

    const notes: Note[] = source.notes.map((n, idx) => {
        const time = Math.max(0, Math.round(n.time * inv));
        if (isHoldNote(n)) {
            const release = Math.max(time + 1, Math.round(n.release * inv));
            return { ...n, id: idx + 1, time, release };
        }
        return { ...n, id: idx + 1, time };
    });

    const timingPoints = source.timingPoints.map((tp) => ({
        ...tp,
        time: roundTimingMs(tp.time * inv),
        bpm: clampBpm(roundBpm(tp.bpm * r)),
        ...(tp.sound ? { sound: { ...tp.sound } } : {}),
    }));

    const svPoints = source.svPoints.map((sv) => ({
        ...sv,
        time: roundTimingMs(sv.time * inv),
        ...(sv.sound ? { sound: { ...sv.sound } } : {}),
    }));

    const breaks = source.breaks
        .map((br) => ({
            start: Math.max(0, Math.round(br.start * inv)),
            end: Math.round(br.end * inv),
        }))
        .filter((br) => br.end > br.start);

    const bookmarks = source.bookmarks
        ? source.bookmarks.map((t) => Math.max(0, Math.round(t * inv)))
        : undefined;

    const diffName =
        options?.diffName?.trim() ||
        buildRateDiffName(
            source.metadata.diffName,
            r,
            options?.keepPitch ?? false,
        );

    const scaledOriginal = buildScaledOsuOriginal(source, r);

    const {
        videoFile: _v,
        videoOffsetMs: _vo,
        sections: _sec,
        ...rest
    } = source;

    return {
        ...rest,
        audioFile,
        metadata: {
            ...source.metadata,
            diffName,
            tags: [...source.metadata.tags],
        },
        ...(source.difficulty ? { difficulty: { ...source.difficulty } } : {}),
        ...(scaledOriginal ? { original: scaledOriginal } : {}),
        timingPoints,
        svPoints,
        breaks,
        ...(bookmarks ? { bookmarks } : {}),
        notes,
    };
}
