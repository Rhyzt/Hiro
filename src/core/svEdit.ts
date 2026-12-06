import type { Chart, SVPoint, TimingPoint } from "./model";
import { mergeLineSound, type LineSoundPatch } from "./hitsounds";

export const MAX_ABS_SV = 1e150;
export const MIN_SV = -MAX_ABS_SV;
export const MAX_SV = MAX_ABS_SV;

const MAX_TRACK_SPEED = 1e150;
const NORMAL_DELTA_LIMIT = 1e7;
const HUGE_SPEED_LIMIT = 1e6;
const BUCKET_LOG_WIDTH = 8; // 8 orders of magnitude per bucket => >= 7 digits precision

export interface SvPatch {
    time?: number;
    multiplier?: number;
    sound?: LineSoundPatch;
}

export interface SvScrollBlock {
    startIdx: number;
    endIdx: number; // inclusive
    minPos: number;
    maxPos: number;
    uniformHuge: boolean;
    hugePos?: readonly number[];
}

export interface SvScrollTrack {
    initialSpeed: number;
    initialBucketSlot: number;
    monotonic: boolean;
    hugeBuckets: number[];
    segments: SvScrollSegment[];
    blocks?: SvScrollBlock[];
}

export interface SvAnchor {
    track: SvScrollTrack;
    anchorTime: number;
    anchorIdx: number;
    normal: number;
    huge: number[] | null;
}

export interface SvSegmentCursor {
    segIdx: number;
}

export interface SvScrollSegment {
    startTime: number;
    startPos: number;
    speed: number;
    // Internal precision-bucket metadata (populated only when huge jumps exist)
    bucketSlot: number;
    hugePos?: number[];
}

export interface SvTimeRange {
    start: number;
    end: number;
}

export function roundSv(multiplier: number): number {
    if (!Number.isFinite(multiplier) || multiplier === 0) return 0;
    const abs = Math.abs(multiplier);
    if (abs >= 1e12) return multiplier;
    if (abs < 1e-3) return Number(multiplier.toPrecision(6));
    return Math.round(multiplier * 1000) / 1000;
}

export function formatSv(multiplier: number): string {
    if (!Number.isFinite(multiplier)) return "1";
    const r = roundSv(multiplier);
    if (r === 0) return "0";
    const abs = Math.abs(r);
    if (abs >= 1e6 || abs < 1e-3) {
        return r
            .toExponential(2)
            .replace(/\.?0+e/, "e")
            .replace("e+", "e");
    }
    return String(r);
}

export function clampSv(multiplier: number): number {
    if (!Number.isFinite(multiplier)) return 1;
    const bounded = Math.min(MAX_ABS_SV, Math.max(-MAX_ABS_SV, multiplier));
    return roundSv(bounded);
}

// Active green-line multiplier at `time` (ms).
// Matches osu!mania rules: a red line resets SV to 1.0 unless a green line
// shares the exact same timestamp (green wins ties).
export function activeSvAt(
    timingPoints: readonly TimingPoint[],
    svPoints: readonly SVPoint[],
    time: number,
): number {
    let lastRedTime = -Infinity;
    for (const tp of timingPoints) {
        if (tp.time <= time + 0.5) lastRedTime = tp.time;
        else break;
    }

    let mult = 1;
    let lastSvTime = -Infinity;
    for (const sv of svPoints) {
        if (sv.time <= time + 0.5) {
            mult = sv.multiplier;
            lastSvTime = sv.time;
        } else {
            break;
        }
    }

    return lastSvTime >= lastRedTime - 0.5 ? mult : 1;
}

// Adds a green line at `time` (ms). Missing multiplier inherits active SV.
// Skips if another green line already exists at the same ms.
export function addSvPoint(
    chart: Chart,
    time: number,
    multiplier?: number,
): Chart {
    if (!Number.isFinite(time)) return chart;
    const roundedTime = Math.round(time);
    if (chart.svPoints.some((sv) => Math.abs(sv.time - roundedTime) < 0.5)) {
        return chart;
    }

    const baseMult =
        multiplier ??
        activeSvAt(chart.timingPoints, chart.svPoints, roundedTime);
    const nextPoint: SVPoint = {
        time: roundedTime,
        multiplier: clampSv(baseMult),
    };

    const svPoints = [...chart.svPoints, nextPoint].sort(
        (a, b) => a.time - b.time,
    );
    return { ...chart, svPoints };
}

// Updates a green line by index, preserving its sound metadata and keeping
// the array sorted by time.
export function updateSvPoint(
    chart: Chart,
    index: number,
    patch: SvPatch,
): Chart {
    const current = chart.svPoints[index];
    if (!current) return chart;

    const nextTime =
        patch.time !== undefined && Number.isFinite(patch.time)
            ? Math.round(patch.time)
            : current.time;
    const nextMult =
        patch.multiplier !== undefined && Number.isFinite(patch.multiplier)
            ? clampSv(patch.multiplier)
            : current.multiplier;

    const nextSound = patch.sound
        ? mergeLineSound(current.sound, patch.sound)
        : current.sound;
    const soundChanged =
        patch.sound !== undefined &&
        (nextSound?.sampleSet !== current.sound?.sampleSet ||
            nextSound?.sampleIndex !== current.sound?.sampleIndex ||
            nextSound?.volume !== current.sound?.volume ||
            nextSound?.effects !== current.sound?.effects);

    if (
        nextTime === current.time &&
        Math.abs(nextMult - current.multiplier) < 1e-6 &&
        !soundChanged
    ) {
        return chart;
    }

    const updated: SVPoint = {
        ...current,
        time: nextTime,
        multiplier: nextMult,
        ...(nextSound ? { sound: nextSound } : {}),
    };

    const svPoints = [...chart.svPoints];
    svPoints[index] = updated;
    svPoints.sort((a, b) => a.time - b.time);
    return { ...chart, svPoints };
}

// Removes a green line by index (charts are allowed to have 0 green lines).
export function removeSvPoint(chart: Chart, index: number): Chart {
    if (index < 0 || index >= chart.svPoints.length) return chart;
    const svPoints = chart.svPoints.filter((_, i) => i !== index);
    return { ...chart, svPoints };
}

function bpmDurationKey(bpm: number): number {
    const abs = Math.abs(bpm);
    if (abs >= 1e-3 && abs < 1e12) return Math.round(bpm * 1000) / 1000;
    return bpm;
}

// Dominant BPM of the chart (the BPM covering the longest total duration),
// used as the 1.0x reference speed in osu!mania. Extreme teleport BPMs do not
// hijack the reference speed when normal BPM sections exist.
export function dominantBpm(
    timingPoints: readonly TimingPoint[],
    songEndMs: number,
): number {
    const valid = timingPoints.filter(
        (tp) => Number.isFinite(tp.bpm) && tp.bpm !== 0,
    );
    if (valid.length === 0) return 120;
    if (valid.length === 1) return Math.abs(valid[0].bpm);

    const allDurations = new Map<number, number>();
    const normalDurations = new Map<number, number>();

    for (let i = 0; i < valid.length; i++) {
        const tp = valid[i];
        const nextTime =
            i + 1 < valid.length
                ? valid[i + 1].time
                : Math.max(songEndMs, tp.time);
        const span = Math.max(0, nextTime - tp.time);
        const absBpm = Math.abs(tp.bpm);
        const key = bpmDurationKey(absBpm);
        allDurations.set(key, (allDurations.get(key) ?? 0) + span);
        if (tp.bpm > 0 && absBpm >= 1 && absBpm <= 10000) {
            normalDurations.set(key, (normalDurations.get(key) ?? 0) + span);
        }
    }

    const pickLongest = (map: Map<number, number>): [number, number] => {
        let bestBpm = 0;
        let bestDur = -1;
        for (const [bpm, dur] of map) {
            if (dur > bestDur) {
                bestDur = dur;
                bestBpm = bpm;
            }
        }
        return [bestBpm, bestDur];
    };

    const [bestAll, bestAllDur] = pickLongest(allDurations);
    if (bestAll >= 1 && bestAll <= 10000) return bestAll;

    const [bestNormal, bestNormalDur] = pickLongest(normalDurations);
    if (bestNormal > 0 && (bestNormalDur > 0 || bestAllDur <= 0)) {
        return bestNormal;
    }

    return bestAll > 0 ? bestAll : 120;
}

function clampTrackSpeed(raw: number): number {
    if (!Number.isFinite(raw) || raw === 0) return 0;
    return Math.max(-MAX_TRACK_SPEED, Math.min(MAX_TRACK_SPEED, raw));
}

function hugeBucketKey(magnitude: number): number {
    const log10 = Math.log10(Math.max(NORMAL_DELTA_LIMIT, magnitude));
    return Math.floor(log10 / BUCKET_LOG_WIDTH) + 1;
}

// Builds a piecewise-linear scroll curve supporting negative/zero SVs and
// extreme BPM teleports (e.g. 1e100) without floating-point cancellation.
export function buildSvTrack(
    timingPoints: readonly TimingPoint[],
    svPoints: readonly SVPoint[],
    songEndMs: number,
): SvScrollTrack {
    type SpeedEvent =
        | { time: number; kind: "red"; bpm: number }
        | { time: number; kind: "green"; multiplier: number };

    const events: SpeedEvent[] = [];
    for (const tp of timingPoints) {
        if (Number.isFinite(tp.bpm) && tp.bpm !== 0) {
            events.push({ time: tp.time, kind: "red", bpm: tp.bpm });
        }
    }
    for (const sv of svPoints) {
        if (Number.isFinite(sv.multiplier)) {
            events.push({
                time: sv.time,
                kind: "green",
                multiplier: sv.multiplier,
            });
        }
    }
    if (events.length === 0) {
        return {
            initialSpeed: 1,
            initialBucketSlot: -1,
            monotonic: true,
            hugeBuckets: [],
            segments: [{ startTime: 0, startPos: 0, speed: 1, bucketSlot: -1 }],
        };
    }

    // Red lines run before green lines when both share a timestamp
    events.sort(
        (a, b) =>
            a.time - b.time ||
            (a.kind === b.kind ? 0 : a.kind === "red" ? -1 : 1),
    );

    const baseBpm = dominantBpm(timingPoints, songEndMs);
    const firstRed = timingPoints.find(
        (tp) => Number.isFinite(tp.bpm) && tp.bpm !== 0,
    );
    const initialBpm = firstRed ? firstRed.bpm : baseBpm;
    const initialSpeed = clampTrackSpeed(initialBpm / baseBpm);

    // Pass 1: resolve segment boundaries and speeds
    const rawSegs: { startTime: number; speed: number; bucketKey: number }[] =
        [];
    let curBpm = initialBpm;
    let curMult = 1;
    let i = 0;

    while (i < events.length) {
        const t = events[i].time;
        while (i < events.length && Math.abs(events[i].time - t) < 1e-6) {
            const ev = events[i];
            if (ev.kind === "red") {
                curBpm = ev.bpm;
                curMult = 1;
            } else {
                curMult = ev.multiplier;
            }
            i++;
        }

        const speed = clampTrackSpeed((curBpm / baseBpm) * curMult);
        rawSegs.push({ startTime: t, speed, bucketKey: 0 });
    }

    return buildSvTrackFromSpeedSegments(initialSpeed, rawSegs);
}

// Converts raw (startTime, speed) segments into a precision-bucketed SvScrollTrack.
export function buildSvTrackFromSpeedSegments(
    initialSpeed: number,
    inputSegs: readonly { startTime: number; speed: number }[],
): SvScrollTrack {
    const safeInitial = clampTrackSpeed(initialSpeed);
    if (inputSegs.length === 0) {
        return {
            initialSpeed: safeInitial,
            initialBucketSlot: -1,
            monotonic: safeInitial > 0,
            hugeBuckets: [],
            segments: [
                {
                    startTime: 0,
                    startPos: 0,
                    speed: safeInitial,
                    bucketSlot: -1,
                },
            ],
        };
    }

    const rawSegs = inputSegs.map((s) => ({
        startTime: s.startTime,
        speed: clampTrackSpeed(s.speed),
        bucketKey: 0,
    }));

    // Pass 2: assign precision buckets (0 = normal, >=1 = huge teleport scales)
    const hugeBucketSet = new Set<number>();
    const initialBucketKey =
        Math.abs(safeInitial) >= HUGE_SPEED_LIMIT
            ? hugeBucketKey(Math.abs(safeInitial))
            : 0;
    if (initialBucketKey > 0) hugeBucketSet.add(initialBucketKey);

    let monotonic = safeInitial > 0;
    for (let k = 0; k < rawSegs.length; k++) {
        const seg = rawSegs[k];
        if (!(seg.speed > 0)) monotonic = false;

        const absSpeed = Math.abs(seg.speed);
        const dt =
            k + 1 < rawSegs.length
                ? Math.max(0, rawSegs[k + 1].startTime - seg.startTime)
                : 0;
        const absDelta = dt * absSpeed;

        if (absDelta >= NORMAL_DELTA_LIMIT || absSpeed >= HUGE_SPEED_LIMIT) {
            const bk = hugeBucketKey(Math.max(absDelta, absSpeed));
            seg.bucketKey = bk;
            hugeBucketSet.add(bk);
        }
    }

    const hugeBuckets = [...hugeBucketSet].sort((a, b) => a - b);
    const bucketToSlot = new Map<number, number>();
    hugeBuckets.forEach((bk, slot) => bucketToSlot.set(bk, slot));

    const initialBucketSlot =
        initialBucketKey > 0 ? (bucketToSlot.get(initialBucketKey) ?? -1) : -1;

    // Pass 3: accumulate normalPos and per-bucket hugePos cleanly
    const segments: SvScrollSegment[] = [];
    let normalPos = 0;
    const hugeAcc =
        hugeBuckets.length > 0
            ? new Array<number>(hugeBuckets.length).fill(0)
            : null;

    for (let k = 0; k < rawSegs.length; k++) {
        const seg = rawSegs[k];
        const slot =
            seg.bucketKey > 0 ? (bucketToSlot.get(seg.bucketKey) ?? -1) : -1;
        segments.push({
            startTime: seg.startTime,
            startPos: normalPos,
            speed: seg.speed,
            bucketSlot: slot,
            ...(hugeAcc ? { hugePos: [...hugeAcc] } : {}),
        });

        if (k + 1 < rawSegs.length) {
            const dt = rawSegs[k + 1].startTime - seg.startTime;
            const delta = dt * seg.speed;
            if (slot === -1) {
                normalPos += delta;
            } else if (hugeAcc) {
                hugeAcc[slot] += delta;
            }
        }
    }

    const BLOCK_SIZE = 64;
    let blocks: SvScrollBlock[] | undefined;
    if (!monotonic && segments.length > BLOCK_SIZE) {
        blocks = [];
        for (let bStart = 0; bStart < segments.length; bStart += BLOCK_SIZE) {
            const bEnd = Math.min(segments.length - 1, bStart + BLOCK_SIZE - 1);
            let minPos = segments[bStart].startPos;
            let maxPos = minPos;
            let uniformHuge = bEnd < segments.length - 1;

            for (let k = bStart; k <= bEnd; k++) {
                const seg = segments[k];
                if (seg.startPos < minPos) minPos = seg.startPos;
                if (seg.startPos > maxPos) maxPos = seg.startPos;
                if (seg.bucketSlot >= 0) uniformHuge = false;
                if (k + 1 < segments.length) {
                    const nextPos = segments[k + 1].startPos;
                    if (nextPos < minPos) minPos = nextPos;
                    if (nextPos > maxPos) maxPos = nextPos;
                }
            }

            blocks.push({
                startIdx: bStart,
                endIdx: bEnd,
                minPos,
                maxPos,
                uniformHuge,
                ...(uniformHuge && segments[bStart].hugePos
                    ? { hugePos: segments[bStart].hugePos }
                    : {}),
            });
        }
    }

    return {
        initialSpeed: safeInitial,
        initialBucketSlot,
        monotonic,
        hugeBuckets,
        segments,
        ...(blocks ? { blocks } : {}),
    };
}

function findSegmentIndex(
    segs: readonly SvScrollSegment[],
    time: number,
): number {
    if (segs.length === 0 || time < segs[0].startTime) return -1;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (segs[mid].startTime <= time) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

function findSegmentIndexWithHint(
    segs: readonly SvScrollSegment[],
    time: number,
    hint: number,
): number {
    const len = segs.length;
    if (len === 0 || time < segs[0].startTime) return -1;
    if (hint >= 0 && hint < len && segs[hint].startTime <= time) {
        const probeLimit = Math.min(len - 1, hint + 8);
        for (let k = hint; k <= probeLimit; k++) {
            if (k + 1 >= len || segs[k + 1].startTime > time) {
                return k;
            }
        }
    }
    return findSegmentIndex(segs, time);
}

interface PositionEval {
    normal: number;
    huge: number[] | null;
}

function evalPositionAt(
    track: SvScrollTrack,
    time: number,
    segIdx: number,
): PositionEval {
    const segs = track.segments;
    const hugeCount = track.hugeBuckets.length;

    if (segIdx < 0) {
        const dt = time - segs[0].startTime;
        const partial = dt * track.initialSpeed;
        if (hugeCount === 0) {
            return { normal: segs[0].startPos + partial, huge: null };
        }
        const huge = new Array<number>(hugeCount).fill(0);
        if (track.initialBucketSlot >= 0) {
            huge[track.initialBucketSlot] = partial;
            return { normal: segs[0].startPos, huge };
        }
        return { normal: segs[0].startPos + partial, huge };
    }

    const seg = segs[segIdx];
    const partial = (time - seg.startTime) * seg.speed;
    if (hugeCount === 0) {
        return { normal: seg.startPos + partial, huge: null };
    }

    const huge = seg.hugePos
        ? [...seg.hugePos]
        : new Array<number>(hugeCount).fill(0);
    if (seg.bucketSlot >= 0) {
        huge[seg.bucketSlot] += partial;
        return { normal: seg.startPos, huge };
    }
    return { normal: seg.startPos + partial, huge };
}

function deltaFromBoundary(
    anchor: PositionEval,
    seg: SvScrollSegment,
    hugeCount: number,
): number {
    let delta = seg.startPos - anchor.normal;
    if (hugeCount > 0 && anchor.huge && seg.hugePos) {
        for (let b = 0; b < hugeCount; b++) {
            const dH = seg.hugePos[b] - anchor.huge[b];
            if (dH !== 0) delta += dH;
        }
    }
    return delta;
}

// Precomputes the scroll-position anchor at `anchorTime` once per frame so
// thousands of note/grid projections run with zero allocations.
export function createSvAnchor(
    track: SvScrollTrack,
    anchorTime: number,
): SvAnchor {
    const segs = track.segments;
    if (segs.length === 0) {
        return {
            track,
            anchorTime,
            anchorIdx: -1,
            normal: anchorTime,
            huge: null,
        };
    }
    const anchorIdx = findSegmentIndex(segs, anchorTime);
    const ev = evalPositionAt(track, anchorTime, anchorIdx);
    return {
        track,
        anchorTime,
        anchorIdx,
        normal: ev.normal,
        huge: ev.huge,
    };
}

// Allocation-free scroll displacement from a precomputed frame anchor to `toTime`.
// Passing a `cursor` makes sorted scans O(1) amortized instead of O(log S).
export function svDeltaPosAnchored(
    anchor: SvAnchor,
    toTime: number,
    cursor?: SvSegmentCursor,
): number {
    if (toTime === anchor.anchorTime) return 0;
    const track = anchor.track;
    const segs = track.segments;
    if (segs.length === 0) return toTime - anchor.anchorTime;

    const iTo = cursor
        ? findSegmentIndexWithHint(segs, toTime, cursor.segIdx)
        : findSegmentIndex(segs, toTime);
    if (cursor) cursor.segIdx = iTo;

    if (iTo === anchor.anchorIdx) {
        const speed = iTo < 0 ? track.initialSpeed : segs[iTo].speed;
        return (toTime - anchor.anchorTime) * speed;
    }

    let toNormal: number;
    let toHugeBase: readonly number[] | null = null;
    let toExtraSlot = -1;
    let toExtraDelta = 0;

    if (iTo < 0) {
        const partial = (toTime - segs[0].startTime) * track.initialSpeed;
        if (track.initialBucketSlot >= 0) {
            toNormal = segs[0].startPos;
            toExtraSlot = track.initialBucketSlot;
            toExtraDelta = partial;
        } else {
            toNormal = segs[0].startPos + partial;
        }
    } else {
        const seg = segs[iTo];
        const partial = (toTime - seg.startTime) * seg.speed;
        toHugeBase = seg.hugePos ?? null;
        if (seg.bucketSlot >= 0) {
            toNormal = seg.startPos;
            toExtraSlot = seg.bucketSlot;
            toExtraDelta = partial;
        } else {
            toNormal = seg.startPos + partial;
        }
    }

    let delta = toNormal - anchor.normal;
    const anchorHuge = anchor.huge;
    if (anchorHuge !== null) {
        for (let b = 0; b < anchorHuge.length; b++) {
            let toVal = toHugeBase ? toHugeBase[b] : 0;
            if (b === toExtraSlot) toVal += toExtraDelta;
            const dH = toVal - anchorHuge[b];
            if (dH !== 0) delta += dH;
        }
    }
    return delta;
}

// Exact scroll displacement between `fromTime` and `toTime` (in ms-equivalent
// units at 1.0x speed). Immune to floating-point loss from prior 1e100 jumps.
export function svDeltaPos(
    track: SvScrollTrack,
    fromTime: number,
    toTime: number,
): number {
    if (fromTime === toTime) return 0;
    const segs = track.segments;
    if (segs.length === 0) return toTime - fromTime;

    const iFrom = findSegmentIndex(segs, fromTime);
    const iTo = findSegmentIndex(segs, toTime);

    if (iFrom === iTo) {
        const speed = iFrom < 0 ? track.initialSpeed : segs[iFrom].speed;
        return (toTime - fromTime) * speed;
    }

    const hugeCount = track.hugeBuckets.length;
    if (hugeCount === 0) {
        const fromNormal =
            iFrom < 0
                ? segs[0].startPos +
                  (fromTime - segs[0].startTime) * track.initialSpeed
                : segs[iFrom].startPos +
                  (fromTime - segs[iFrom].startTime) * segs[iFrom].speed;
        const toNormal =
            iTo < 0
                ? segs[0].startPos +
                  (toTime - segs[0].startTime) * track.initialSpeed
                : segs[iTo].startPos +
                  (toTime - segs[iTo].startTime) * segs[iTo].speed;
        return toNormal - fromNormal;
    }

    const anchor = createSvAnchor(track, fromTime);
    return svDeltaPosAnchored(anchor, toTime);
}

export function svTimeToPos(track: SvScrollTrack, time: number): number {
    const segs = track.segments;
    if (segs.length === 0) return time;
    return svDeltaPos(track, segs[0].startTime, time);
}

export function svPosToTime(track: SvScrollTrack, pos: number): number {
    const segs = track.segments;
    if (segs.length === 0) return pos;
    return svDeltaPosToTime(track, segs[0].startTime, pos);
}

// Resolves the time corresponding to `targetDelta` scroll units from `anchorTime`.
// Works both for monotonic charts (O(log S)) and non-monotonic charts with
// negative or 0x SVs (picking the nearest matching branch to `anchorTime`).
export function svDeltaPosToTime(
    track: SvScrollTrack,
    anchorTime: number,
    targetDelta: number,
): number {
    if (targetDelta === 0) return anchorTime;
    const segs = track.segments;
    if (segs.length === 0) return anchorTime + targetDelta;

    const hugeCount = track.hugeBuckets.length;
    const anchorIdx = findSegmentIndex(segs, anchorTime);
    const anchorEval = evalPositionAt(track, anchorTime, anchorIdx);

    if (track.monotonic) {
        const d0 = deltaFromBoundary(anchorEval, segs[0], hugeCount);
        if (targetDelta < d0) {
            return segs[0].startTime + (targetDelta - d0) / track.initialSpeed;
        }
        let lo = 0;
        let hi = segs.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            const dMid = deltaFromBoundary(anchorEval, segs[mid], hugeCount);
            if (dMid <= targetDelta) lo = mid;
            else hi = mid - 1;
        }
        const seg = segs[lo];
        const dSeg = deltaFromBoundary(anchorEval, seg, hugeCount);
        return seg.startTime + (targetDelta - dSeg) / seg.speed;
    }

    // Non-monotonic chart (negative or 0x SVs): search outward from anchorIdx
    const trySegment = (idx: number): number | null => {
        if (idx < 0) {
            if (track.initialSpeed === 0) return null;
            const d0 = deltaFromBoundary(anchorEval, segs[0], hugeCount);
            const t =
                segs[0].startTime + (targetDelta - d0) / track.initialSpeed;
            return t <= segs[0].startTime + 1e-6 ? t : null;
        }
        const seg = segs[idx];
        const dStart = deltaFromBoundary(anchorEval, seg, hugeCount);
        if (seg.speed === 0) {
            return Math.abs(targetDelta - dStart) < 1e-6 ? seg.startTime : null;
        }
        if (idx === segs.length - 1) {
            const t = seg.startTime + (targetDelta - dStart) / seg.speed;
            return t >= seg.startTime - 1e-6 ? t : null;
        }
        const dEnd = deltaFromBoundary(anchorEval, segs[idx + 1], hugeCount);
        const lo = Math.min(dStart, dEnd);
        const hi = Math.max(dStart, dEnd);
        if (targetDelta >= lo - 1e-6 && targetDelta <= hi + 1e-6) {
            const t = seg.startTime + (targetDelta - dStart) / seg.speed;
            return Math.max(
                seg.startTime,
                Math.min(segs[idx + 1].startTime, t),
            );
        }
        return null;
    };

    const atAnchor = trySegment(anchorIdx);
    if (atAnchor !== null) return atAnchor;

    const maxStep = Math.max(segs.length - 1 - anchorIdx, anchorIdx + 1);
    for (let step = 1; step <= maxStep; step++) {
        const fwd = anchorIdx + step;
        if (fwd < segs.length) {
            const res = trySegment(fwd);
            if (res !== null) return res;
        }
        const bwd = anchorIdx - step;
        if (bwd >= -1) {
            const res = trySegment(bwd);
            if (res !== null) return res;
        }
    }

    return anchorTime + targetDelta;
}

// Returns all time intervals whose scroll position overlaps [minDeltaPos, maxDeltaPos]
// relative to `currentTime`. Handles both monotonic and folded negative-SV charts.
export function svVisibleTimeRanges(
    track: SvScrollTrack,
    currentTime: number,
    minDeltaPos: number,
    maxDeltaPos: number,
): SvTimeRange[] {
    const segs = track.segments;
    if (segs.length === 0) {
        return [
            {
                start: currentTime + minDeltaPos,
                end: currentTime + maxDeltaPos,
            },
        ];
    }

    if (track.monotonic) {
        const tA = svDeltaPosToTime(track, currentTime, minDeltaPos);
        const tB = svDeltaPosToTime(track, currentTime, maxDeltaPos);
        return [{ start: Math.min(tA, tB), end: Math.max(tA, tB) }];
    }

    const hugeCount = track.hugeBuckets.length;
    const anchorIdx = findSegmentIndex(segs, currentTime);
    const anchorEval = evalPositionAt(track, currentTime, anchorIdx);
    const raw: SvTimeRange[] = [];

    // Pre-segment (-Infinity .. segs[0].startTime)
    const dFirst = deltaFromBoundary(anchorEval, segs[0], hugeCount);
    if (track.initialSpeed === 0) {
        if (dFirst >= minDeltaPos && dFirst <= maxDeltaPos) {
            raw.push({
                start: Math.min(segs[0].startTime, currentTime) - 10000,
                end: segs[0].startTime,
            });
        }
    } else {
        const t1 =
            segs[0].startTime + (minDeltaPos - dFirst) / track.initialSpeed;
        const t2 =
            segs[0].startTime + (maxDeltaPos - dFirst) / track.initialSpeed;
        const lo = Math.min(t1, t2);
        const hi = Math.min(segs[0].startTime, Math.max(t1, t2));
        if (lo <= segs[0].startTime && hi >= lo) {
            raw.push({ start: lo, end: hi });
        }
    }

    const processSegment = (k: number) => {
        const seg = segs[k];
        const dStart = deltaFromBoundary(anchorEval, seg, hugeCount);
        const isLast = k === segs.length - 1;

        if (seg.speed === 0) {
            if (dStart >= minDeltaPos && dStart <= maxDeltaPos) {
                const end = isLast
                    ? Math.max(seg.startTime, currentTime) + 10000
                    : segs[k + 1].startTime;
                raw.push({ start: seg.startTime, end });
            }
            return;
        }

        if (isLast) {
            const t1 = seg.startTime + (minDeltaPos - dStart) / seg.speed;
            const t2 = seg.startTime + (maxDeltaPos - dStart) / seg.speed;
            const lo = Math.max(seg.startTime, Math.min(t1, t2));
            const hi = Math.max(t1, t2);
            if (hi >= seg.startTime && hi >= lo) {
                raw.push({ start: lo, end: hi });
            }
            return;
        }

        const dEnd = deltaFromBoundary(anchorEval, segs[k + 1], hugeCount);
        const segLo = Math.min(dStart, dEnd);
        const segHi = Math.max(dStart, dEnd);
        if (segHi < minDeltaPos || segLo > maxDeltaPos) return;

        const clipLo = Math.max(segLo, minDeltaPos);
        const clipHi = Math.min(segHi, maxDeltaPos);
        const t1 = seg.startTime + (clipLo - dStart) / seg.speed;
        const t2 = seg.startTime + (clipHi - dStart) / seg.speed;
        raw.push({
            start: Math.max(seg.startTime, Math.min(t1, t2)),
            end: Math.min(segs[k + 1].startTime, Math.max(t1, t2)),
        });
    };

    if (track.blocks && track.blocks.length > 0) {
        for (const blk of track.blocks) {
            if (blk.uniformHuge) {
                let hugeOffset = 0;
                if (hugeCount > 0 && anchorEval.huge) {
                    const bHuge = blk.hugePos;
                    for (let b = 0; b < hugeCount; b++) {
                        const dH = (bHuge ? bHuge[b] : 0) - anchorEval.huge[b];
                        if (dH !== 0) hugeOffset += dH;
                    }
                }
                const blkMin = blk.minPos - anchorEval.normal + hugeOffset;
                const blkMax = blk.maxPos - anchorEval.normal + hugeOffset;
                if (blkMax < minDeltaPos || blkMin > maxDeltaPos) continue;
            }
            for (let k = blk.startIdx; k <= blk.endIdx; k++) {
                processSegment(k);
            }
        }
    } else {
        for (let k = 0; k < segs.length; k++) {
            processSegment(k);
        }
    }

    if (raw.length === 0) {
        return [{ start: currentTime - 1000, end: currentTime + 1000 }];
    }

    raw.sort((a, b) => a.start - b.start);
    const merged: SvTimeRange[] = [raw[0]];
    for (let k = 1; k < raw.length; k++) {
        const last = merged[merged.length - 1];
        if (raw[k].start <= last.end + 1) {
            last.end = Math.max(last.end, raw[k].end);
        } else {
            merged.push(raw[k]);
        }
    }
    return merged;
}

export function svTimeToY(
    track: SvScrollTrack,
    time: number,
    currentTime: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    const deltaPos = svDeltaPos(track, currentTime, time);
    return upscroll ? hitY + deltaPos * pxPerMs : hitY - deltaPos * pxPerMs;
}

export function svTimeToYAnchored(
    anchor: SvAnchor,
    time: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
    cursor?: SvSegmentCursor,
): number {
    const deltaPos = svDeltaPosAnchored(anchor, time, cursor);
    return upscroll ? hitY + deltaPos * pxPerMs : hitY - deltaPos * pxPerMs;
}

export function svYToTime(
    track: SvScrollTrack,
    y: number,
    currentTime: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    if (!(pxPerMs > 0) || !Number.isFinite(pxPerMs)) return currentTime;
    const signedDy = upscroll ? y - hitY : hitY - y;
    return svDeltaPosToTime(track, currentTime, signedDy / pxPerMs);
}
