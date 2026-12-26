import {
    chartFormat,
    isHoldNote,
    isNoteTypeSupported,
    noteEnd,
    type BreakPeriod,
    type Chart,
    type Note,
    type NoteType,
} from "./model";
import { smBeatsApart, smWarpClock } from "./smNotes";
import { smNoteBeats } from "./smScroll";
import { chartGridPoints } from "./smGrid";
import { snapTime } from "./timing";

export type IssueSeverity = "error" | "warning";
export type IssueCategory = "breaks" | "notes" | "snap" | "timing" | "metadata";

export interface ChartIssue {
    id: string;
    ignoreKey: string;
    severity: IssueSeverity;
    category: IssueCategory;
    time: number | null;
    noteIds?: number[];
    message: string;
}

export interface CheckOptions {
    extraDivisors?: readonly number[];
    excludedDivisors?: readonly number[];
    autoDetectSnaps?: boolean;
    snapToleranceMs?: number;
    minLnLengthMs?: number;
    minLnReleaseGapMs?: number;
}

export interface MapCheckPrefs {
    ignoredKeys: string[];
    allowedSnaps: number[];
    disabledAutoSnaps: number[];
}

// 1/12 covers 1/1, 1/2, 1/3, 1/4, 1/6, 1/12; 1/16 covers 1/1, 1/2, 1/4, 1/8, 1/16.
const STANDARD_SNAP_DIVISORS = [12, 16];
const AUTO_DETECT_SNAP_CANDIDATES = [5, 7, 9, 10, 14, 20, 24, 32] as const;
const AUTO_DETECT_MIN_HITS = 3;
const DEFAULT_SNAP_TOLERANCE_MS = 2;
const DEFAULT_MIN_LN_LENGTH_MS = 40;
const DEFAULT_MIN_LN_RELEASE_GAP_MS = 30;
const MIN_BREAK_LEAD_OUT_MS = 150;
const MIN_BREAK_LEAD_IN_MS = 500;
const OVERLAP_EPS_MS = 0.5;

export function isStandardSnapDivisor(divisor: number): boolean {
    if (!Number.isFinite(divisor) || divisor <= 0) return true;
    const rounded = Math.round(divisor);
    if (Math.abs(divisor - rounded) > 1e-6) return false;
    return 12 % rounded === 0 || 16 % rounded === 0;
}

// --- Chart Checker panel helpers ---

export type IssueFilter = "all" | "error" | "warning" | "ignored";

const SNAP_MATCH_EPS = 1e-6;

function hasSnap(list: readonly number[], divisor: number): boolean {
    return list.some((d) => Math.abs(d - divisor) < SNAP_MATCH_EPS);
}

export function countIssueSeverities(issues: readonly ChartIssue[]): {
    errorCount: number;
    warningCount: number;
} {
    let errorCount = 0;
    let warningCount = 0;
    for (const item of issues) {
        if (item.severity === "error") errorCount++;
        else warningCount++;
    }
    return { errorCount, warningCount };
}

export function filterIssues(
    issues: readonly ChartIssue[],
    ignoredIssues: readonly ChartIssue[],
    filter: IssueFilter,
): readonly ChartIssue[] {
    if (filter === "ignored") return ignoredIssues;
    if (filter === "all") return issues;
    return issues.filter((i) => i.severity === filter);
}

// Snaps the mapper allowed by hand that auto-detection did not find
export function manualOnlySnaps(
    allowedSnaps: readonly number[],
    autoDetectedSnaps: readonly number[],
): number[] {
    return allowedSnaps.filter((d) => !hasSnap(autoDetectedSnaps, d));
}

// The current snap can be allowed when it is neither standard nor allowed yet
export function canAllowSnap(
    divisor: number,
    allowedSnaps: readonly number[],
    autoDetectedSnaps: readonly number[],
): boolean {
    return (
        !isStandardSnapDivisor(divisor) &&
        !hasSnap(allowedSnaps, divisor) &&
        !hasSnap(autoDetectedSnaps, divisor)
    );
}

// Breaks that contain at least one note (a real error).
export function breakConflicts(chart: Chart): BreakPeriod[] {
    return chart.breaks.filter((b) =>
        chart.notes.some((n) => n.time <= b.end && noteEnd(n) >= b.start),
    );
}

function minSnapDistance(
    chart: Chart,
    time: number,
    divisors: readonly number[],
): number {
    let best = Infinity;
    for (const d of divisors) {
        const snapped = snapTime(chartGridPoints(chart), time, d);
        const dist = Math.abs(time - snapped);
        if (dist < best) best = dist;
    }
    return best;
}

// Results per chart object (charts are immutable) and per divisor set, so the
// Checks panel list and runChartChecks share one detection per edit
const detectedSnapCache = new WeakMap<Chart, Map<string, number[]>>();

// Detects non-standard snap divisors that appear consistently across the chart
// (at least 3 distinct off-standard note/tail timestamps matching the divisor).
export function detectChartSnapDivisors(
    chart: Chart,
    baseDivisors: readonly number[] = STANDARD_SNAP_DIVISORS,
    snapToleranceMs: number = DEFAULT_SNAP_TOLERANCE_MS,
): number[] {
    // The order of baseDivisors does not change the result
    const key = `${[...baseDivisors].sort((a, b) => a - b).join(",")}|${snapToleranceMs}`;
    let byKey = detectedSnapCache.get(chart);
    const cached = byKey?.get(key);
    if (cached) return [...cached];
    const detected = detectChartSnapDivisorsUncached(
        chart,
        baseDivisors,
        snapToleranceMs,
    );
    if (!byKey) {
        byKey = new Map();
        detectedSnapCache.set(chart, byKey);
    }
    byKey.set(key, detected);
    return [...detected];
}

function detectChartSnapDivisorsUncached(
    chart: Chart,
    baseDivisors: readonly number[],
    snapToleranceMs: number,
): number[] {
    if (
        chart.timingPoints.length === 0 ||
        !chart.timingPoints.every((tp) => Number.isFinite(tp.bpm) && tp.bpm > 0)
    ) {
        return [];
    }

    const unmatched = new Set<number>();
    for (const note of chart.notes) {
        if (note.time >= 0) {
            const t = Math.round(note.time);
            if (minSnapDistance(chart, t, baseDivisors) > snapToleranceMs) {
                unmatched.add(t);
            }
        }
        if (isHoldNote(note) && note.release > note.time) {
            const r = Math.round(note.release);
            if (minSnapDistance(chart, r, baseDivisors) > snapToleranceMs) {
                unmatched.add(r);
            }
        }
    }

    if (unmatched.size < AUTO_DETECT_MIN_HITS) return [];

    const remaining = [...unmatched];
    const detected: number[] = [];

    for (const candidate of AUTO_DETECT_SNAP_CANDIDATES) {
        if (baseDivisors.includes(candidate)) continue;
        const matchedIndices: number[] = [];
        for (let i = 0; i < remaining.length; i++) {
            const t = remaining[i];
            if (
                Math.abs(t - snapTime(chartGridPoints(chart), t, candidate)) <=
                snapToleranceMs
            ) {
                matchedIndices.push(i);
            }
        }
        if (matchedIndices.length >= AUTO_DETECT_MIN_HITS) {
            detected.push(candidate);
            const matchedSet = new Set(matchedIndices);
            let write = 0;
            for (let i = 0; i < remaining.length; i++) {
                if (!matchedSet.has(i)) remaining[write++] = remaining[i];
            }
            remaining.length = write;
            if (remaining.length < AUTO_DETECT_MIN_HITS) break;
        }
    }

    return detected;
}

export function runChartChecks(
    chart: Chart,
    options: CheckOptions = {},
): ChartIssue[] {
    const issues: ChartIssue[] = [];
    const snapTol = options.snapToleranceMs ?? DEFAULT_SNAP_TOLERANCE_MS;
    const minLnLen = options.minLnLengthMs ?? DEFAULT_MIN_LN_LENGTH_MS;
    const minLnGap = options.minLnReleaseGapMs ?? DEFAULT_MIN_LN_RELEASE_GAP_MS;

    const excluded = (options.excludedDivisors ?? []).filter(
        (d) => Number.isFinite(d) && d > 0 && !isStandardSnapDivisor(d),
    );
    const isExcluded = (d: number) =>
        excluded.some((ex) => Math.abs(ex - d) < 1e-6);

    const divisorSet = new Set<number>(STANDARD_SNAP_DIVISORS);
    for (const d of options.extraDivisors ?? []) {
        if (Number.isFinite(d) && d > 0 && !isExcluded(d)) {
            divisorSet.add(d);
        }
    }
    const baseDivisors = [...divisorSet];
    if (options.autoDetectSnaps !== false) {
        for (const d of detectChartSnapDivisors(chart, baseDivisors, snapTol)) {
            if (!isExcluded(d)) divisorSet.add(d);
        }
    }
    const divisors = [...divisorSet];

    // 1. Timing sanity
    const hasValidTiming =
        chart.timingPoints.length > 0 &&
        chart.timingPoints.every((tp) => Number.isFinite(tp.bpm) && tp.bpm > 0);
    if (chart.timingPoints.length === 0) {
        issues.push({
            id: "timing-empty",
            severity: "error",
            category: "timing",
            time: 0,
            message: "Chart has no BPM timing points.",
            ignoreKey: "timing-empty",
        });
    } else if (!hasValidTiming) {
        issues.push({
            id: "timing-invalid-bpm",
            severity: "error",
            category: "timing",
            time: chart.timingPoints[0].time,
            message: "One or more timing points have an invalid BPM.",
            ignoreKey: "timing-invalid-bpm",
        });
    }

    // 2. Break conflicts and tight break margins
    for (let i = 0; i < chart.breaks.length; i++) {
        const br = chart.breaks[i];
        const inside = chart.notes.filter(
            (n) => n.time <= br.end && noteEnd(n) >= br.start,
        );
        if (inside.length > 0) {
            issues.push({
                id: `break-conflict-${i}`,
                severity: "error",
                category: "breaks",
                time: inside[0].time,
                noteIds: inside.map((n) => n.id),
                message: `Break #${i + 1} overlaps ${inside.length} ${inside.length === 1 ? "note" : "notes"}.`,
                ignoreKey: `break-conflict:${Math.round(br.start)}:${Math.round(br.end)},`,
            });
            continue;
        }

        // Check lead-out before break start and lead-in after break end
        let prevEnd: number | null = null;
        let nextStart: number | null = null;
        for (const n of chart.notes) {
            const end = noteEnd(n);
            if (end < br.start) {
                prevEnd = prevEnd === null ? end : Math.max(prevEnd, end);
            }
            if (n.time > br.end) {
                nextStart =
                    nextStart === null ? n.time : Math.min(nextStart, n.time);
            }
        }
        if (prevEnd !== null && br.start - prevEnd < MIN_BREAK_LEAD_OUT_MS) {
            issues.push({
                id: `break-leadout-${i}`,
                severity: "warning",
                category: "breaks",
                time: br.start,
                message: `Break #${i + 1} starts only ${Math.round(br.start - prevEnd)} ms after the previous note.`,
                ignoreKey: `break-leadout:${Math.round(br.start)}`,
            });
        }
        if (nextStart !== null && nextStart - br.end < MIN_BREAK_LEAD_IN_MS) {
            issues.push({
                id: `break-leadin-${i}`,
                severity: "warning",
                category: "breaks",
                time: br.end,
                message: `Break #${i + 1} ends only ${Math.round(nextStart - br.end)} ms before the next note.`,
                ignoreKey: `break-leadin:${Math.round(br.end)}`,
            });
        }
    }

    // 3. Per-note checks (timestamps, hold lengths, snapping, format support) + lane grouping
    const format = chartFormat(chart);
    const unsupportedByType = new Map<
        NoteType,
        { ids: number[]; firstTime: number }
    >();
    const byLane = new Map<number, Note[]>();
    for (const note of chart.notes) {
        const laneLabel = `K${note.lane + 1}`;
        const list = byLane.get(note.lane);
        if (list) list.push(note);
        else byLane.set(note.lane, [note]);

        if (!isNoteTypeSupported(format, note.type)) {
            const entry = unsupportedByType.get(note.type);
            if (entry) {
                entry.ids.push(note.id);
                if (note.time < entry.firstTime) entry.firstTime = note.time;
            } else {
                unsupportedByType.set(note.type, {
                    ids: [note.id],
                    firstTime: Math.max(0, note.time),
                });
            }
        }

        if (note.time < 0) {
            issues.push({
                id: `note-neg-${note.id}`,
                severity: "error",
                category: "notes",
                time: 0,
                noteIds: [note.id],
                message: `Note in ${laneLabel} has a negative timestamp (${Math.round(note.time)} ms).`,
                ignoreKey: `note-neg:${note.lane}:${Math.round(note.time)}`,
            });
        }

        const isHold = isHoldNote(note);
        const holdLabel = note.type === "roll" ? "Roll" : "LN";

        if (isHold) {
            const len = note.release - note.time;
            // StepMania: a hold inside a warp takes beats but no time
            const takesBeats =
                note.smBeat !== undefined &&
                note.smEndBeat !== undefined &&
                note.smEndBeat > note.smBeat;
            if (len < 0 || (len === 0 && !takesBeats)) {
                issues.push({
                    id: `ln-invalid-${note.id}`,
                    severity: "error",
                    category: "notes",
                    time: Math.max(0, note.time),
                    noteIds: [note.id],
                    message: `Invalid ${holdLabel} in ${laneLabel} (release <= start).`,
                    ignoreKey: `ln-invalid:${note.lane}:${Math.round(note.time)}`,
                });
            } else if (len > 0 && len < minLnLen) {
                issues.push({
                    id: `ln-short-${note.id}`,
                    severity: "warning",
                    category: "notes",
                    time: note.time,
                    noteIds: [note.id],
                    message: `Very short ${holdLabel} in ${laneLabel} (${Math.round(len)} ms).`,
                    ignoreKey: `ln-short:${note.lane}:${Math.round(note.time)}:${Math.round(note.release)}`,
                });
            }
        }

        if (hasValidTiming && note.time >= 0) {
            const headDist = minSnapDistance(chart, note.time, divisors);
            const tailDist =
                isHold && note.release > note.time
                    ? minSnapDistance(chart, note.release, divisors)
                    : 0;

            if (isHold && headDist > snapTol && tailDist > snapTol) {
                issues.push({
                    id: `snap-both-${note.id}`,
                    ignoreKey: `snap-both:${note.lane}:${Math.round(note.time)}:${Math.round(note.release)}`,
                    severity: "warning",
                    category: "snap",
                    time: note.time,
                    noteIds: [note.id],
                    message: `${holdLabel} head & tail off-snap in ${laneLabel} (~${Math.round(headDist)} ms).`,
                });
            } else if (headDist > snapTol) {
                issues.push({
                    id: `snap-head-${note.id}`,
                    severity: "warning",
                    category: "snap",
                    time: note.time,
                    noteIds: [note.id],
                    message: `Note off-snap in ${laneLabel} (~${Math.round(headDist)} ms).`,
                    ignoreKey: `snap-head:${note.lane}:${Math.round(note.time)}`,
                });
            } else if (isHold && tailDist > snapTol) {
                issues.push({
                    id: `snap-tail-${note.id}`,
                    severity: "warning",
                    category: "snap",
                    time: note.release,
                    noteIds: [note.id],
                    message: `${holdLabel} tail off-snap in ${laneLabel} (~${Math.round(tailDist)} ms).`,
                    ignoreKey: `snap-tail:${note.lane}:${Math.round(note.release)}`,
                });
            }
        }
    }

    for (const [type, info] of unsupportedByType) {
        const label =
            type === "mine" ? "Mine" : type === "lift" ? "Lift" : "Roll";
        const action =
            type === "roll"
                ? "will be saved as LNs"
                : "will be omitted when saving";
        issues.push({
            id: `unsupported-${type}`,
            severity: "warning",
            category: "notes",
            time: info.firstTime,
            noteIds: info.ids,
            message: `${label} notes (${info.ids.length}) are not supported in .${format} and ${action}.`,
            ignoreKey: `unsupported:${type}`,
        });
    }

    // 4. Same-lane overlaps and tight LN release gaps
    // Notes on different rows of a StepMania warp share a time, not a place
    const warpClock = smWarpClock(chart.smTiming);
    const onOtherRows = (a: Note, b: Note) =>
        warpClock !== null &&
        smBeatsApart(
            warpClock,
            smNoteBeats(warpClock, a),
            smNoteBeats(warpClock, b),
        );
    for (const [lane, laneNotes] of byLane) {
        const sorted = [...laneNotes].sort((a, b) =>
            warpClock
                ? smNoteBeats(warpClock, a).head -
                      smNoteBeats(warpClock, b).head || a.time - b.time
                : a.time - b.time,
        );
        const laneLabel = `K${lane + 1}`;
        // Note that ends last so far: an LN goes on after the rices on its body
        let longest = sorted[0];
        for (let i = 1; i < sorted.length; i++) {
            const before = sorted[i - 1];
            const curr = sorted[i];
            if (noteEnd(before) >= noteEnd(longest)) longest = before;
            const prev =
                curr.time - noteEnd(before) > OVERLAP_EPS_MS &&
                !onOtherRows(longest, curr)
                    ? longest
                    : before;
            const prevEnd = noteEnd(prev);
            const gap = curr.time - prevEnd;

            if (gap <= OVERLAP_EPS_MS) {
                if (onOtherRows(prev, curr)) continue;
                issues.push({
                    id: `overlap-${prev.id}-${curr.id}`,
                    severity: "error",
                    category: "notes",
                    time: Math.max(0, curr.time),
                    noteIds: [prev.id, curr.id],
                    message: `Overlapping notes in ${laneLabel}.`,
                    ignoreKey: `overlap:${lane}:${Math.round(prev.time)}:${Math.round(curr.time)}`,
                });
            } else if (
                isHoldNote(prev) &&
                curr.type !== "mine" &&
                gap < minLnGap
            ) {
                const holdLabel = prev.type === "roll" ? "Roll" : "LN";
                issues.push({
                    id: `ln-gap-${prev.id}-${curr.id}`,
                    severity: "warning",
                    category: "notes",
                    time: prev.release,
                    noteIds: [prev.id, curr.id],
                    message: `Tight gap after ${holdLabel} release in ${laneLabel} (${Math.round(gap)} ms).`,
                    ignoreKey: `ln-gap:${lane}:${Math.round(prev.release)}:${Math.round(curr.time)}`,
                });
            }
        }
    }

    // 5. Missing core metadata
    const missingMeta: string[] = [];
    if (!chart.metadata.title.trim()) missingMeta.push("Title");
    if (!chart.metadata.artist.trim()) missingMeta.push("Artist");
    if (!chart.metadata.mapper.trim()) missingMeta.push("Mapper");
    if (!chart.metadata.diffName.trim()) missingMeta.push("Difficulty");
    if (missingMeta.length > 0) {
        issues.push({
            id: "meta-missing",
            severity: "warning",
            category: "metadata",
            time: null,
            message: `Missing metadata: ${missingMeta.join(", ")}.`,
            ignoreKey: "meta-missing",
        });
    }

    // Sort: errors first, then warnings; chronologically inside each severity
    issues.sort((a, b) => {
        if (a.severity !== b.severity) {
            return a.severity === "error" ? -1 : 1;
        }
        const ta = a.time ?? Number.POSITIVE_INFINITY;
        const tb = b.time ?? Number.POSITIVE_INFINITY;
        return ta - tb;
    });

    return issues;
}

export function partitionIssuesByIgnored(
    issues: readonly ChartIssue[],
    ignoredKeys: ReadonlySet<string>,
): { active: ChartIssue[]; ignored: ChartIssue[] } {
    if (ignoredKeys.size === 0) {
        return { active: [...issues], ignored: [] };
    }
    const active: ChartIssue[] = [];
    const ignored: ChartIssue[] = [];
    for (const issue of issues) {
        // Real errors can never be silenced; only warnings are ignorable
        if (issue.severity === "warning" && ignoredKeys.has(issue.ignoreKey)) {
            ignored.push(issue);
        } else {
            active.push(issue);
        }
    }
    return { active, ignored };
}

export function normalizeCheckPrefsKey(rawKey: string): string {
    const norm = rawKey.trim().replace(/\\/g, "/");
    return /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
}

export function parseCheckPrefsStore(
    raw: string | null,
): Record<string, MapCheckPrefs> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (
            typeof parsed !== "object" ||
            parsed === null ||
            Array.isArray(parsed)
        ) {
            return {};
        }
        const out: Record<string, MapCheckPrefs> = {};
        for (const [k, v] of Object.entries(
            parsed as Record<string, unknown>,
        )) {
            const key = normalizeCheckPrefsKey(k);
            if (!key || typeof v !== "object" || v === null || Array.isArray(v))
                continue;
            const rec = v as Record<string, unknown>;
            const ignoredKeys = Array.isArray(rec.ignoredKeys)
                ? [
                      ...new Set(
                          rec.ignoredKeys.filter(
                              (item): item is string =>
                                  typeof item === "string" &&
                                  item.trim() !== "",
                          ),
                      ),
                  ]
                : [];
            const allowedSnaps = Array.isArray(rec.allowedSnaps)
                ? [
                      ...new Set(
                          rec.allowedSnaps.filter(
                              (n): n is number =>
                                  typeof n === "number" &&
                                  Number.isFinite(n) &&
                                  n > 0 &&
                                  !isStandardSnapDivisor(n),
                          ),
                      ),
                  ].sort((a, b) => a - b)
                : [];
            const disabledAutoSnaps = Array.isArray(rec.disabledAutoSnaps)
                ? [
                      ...new Set(
                          rec.disabledAutoSnaps.filter(
                              (n): n is number =>
                                  typeof n === "number" &&
                                  Number.isFinite(n) &&
                                  n > 0 &&
                                  !isStandardSnapDivisor(n),
                          ),
                      ),
                  ].sort((a, b) => a - b)
                : [];
            if (
                ignoredKeys.length > 0 ||
                allowedSnaps.length > 0 ||
                disabledAutoSnaps.length > 0
            ) {
                out[key] = { ignoredKeys, allowedSnaps, disabledAutoSnaps };
            }
        }
        return out;
    } catch {
        return {};
    }
}

export function serializeCheckPrefsStore(
    store: Readonly<Record<string, MapCheckPrefs>>,
): string {
    return JSON.stringify(store);
}
