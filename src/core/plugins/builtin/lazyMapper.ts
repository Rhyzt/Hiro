import { isHoldNote, noteEnd, type Chart, type Note } from "../../model";
import { isNoteLocked, isTimeLocked } from "../../sections";
import { chartGridPoints } from "../../smGrid";
import { snapStep, snapTime, timingPointAt } from "../../timing";
import { sampleWaveformAt, spectralPositionFromBands } from "../../waveform";
import {
    beatGrid,
    filterUnlockedNotes,
    groupByTime,
    isLaneRangeOccupied,
    nextNoteId,
    selectedNotes,
} from "../helpers";
import type { HiroPlugin, PluginWaveformData } from "../types";
import { advanceBeatsMs, roundTimeMs, selectionTimeRange } from "./svHelpers";

export type LazyMapMode =
    | "generate-selection"
    | "generate-cursor"
    | "repattern-selection";

export type LazyPatternStyle =
    | "stream"
    | "js-2121"
    | "js-2111"
    | "hs-3111"
    | "hs-3121"
    | "cj-4242"
    | "cj-4332"
    | "cj-3232"
    | "auto"
    | "custom";

export type LazyMovementStyle = "mixed" | "wide" | "smooth";

export interface LazyMapOptions {
    mode: LazyMapMode;
    durationBeats: number;
    snapDivisor: number;
    replaceExisting: boolean;
    keepChordSizes: boolean;
    style: LazyPatternStyle;
    customPattern: string;
    waveformFollow: number; // 0..100
    invertDirection: boolean;
    silenceThreshold: number; // 0..80 (% of segment peak RMS)
    maxConsecutiveJacks: number; // 1..4
    randomness: number; // 0..100
    seed: number; // 0 = random
    selectedIds: readonly number[];
    currentTime: number;
    limitAnchors?: boolean;
    movementStyle?: LazyMovementStyle;
    anchorSnapDivisor?: number;
    maxAnchorLength?: number; // 1..16 (1 = no repeated anchors at anchorSnapDivisor)
    waveform?: PluginWaveformData;
}

export interface LazyMapReport {
    chart: Chart;
    placedIds: number[];
    ticksProcessed: number;
    skippedSilent: number;
    usedWaveformBands: boolean;
    seedUsed: number;
}

const PRESET_PATTERNS: Record<
    Exclude<LazyPatternStyle, "auto" | "custom">,
    string
> = {
    stream: "1111",
    "js-2121": "2121",
    "js-2111": "2111",
    "hs-3111": "3111",
    "hs-3121": "3121",
    "cj-4242": "4242",
    "cj-4332": "4332",
    "cj-3232": "3232",
};

const EPS = 0.5;
const MAX_ENUM_COMBOS = 128;

// Deterministic Mulberry32 PRNG for reproducible pattern generation.
function createPrng(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function parseChordPattern(raw: string, keyCount: number): number[] {
    const out: number[] = [];
    const maxK = Math.max(1, keyCount);
    for (const ch of raw) {
        if (ch >= "0" && ch <= "9") {
            const digit = Number(ch);
            out.push(Math.min(maxK, digit));
        }
    }
    return out;
}

function binomial(n: number, k: number): number {
    if (k < 0 || k > n) return 0;
    if (k === 0 || k === n) return 1;
    const m = Math.min(k, n - k);
    let res = 1;
    for (let i = 1; i <= m; i++) {
        res = (res * (n - m + i)) / i;
    }
    return Math.round(res);
}

function enumerateCombinations(
    pool: readonly number[],
    size: number,
): number[][] {
    const out: number[][] = [];
    const current: number[] = [];

    function dfs(start: number) {
        if (current.length === size) {
            out.push([...current]);
            return;
        }
        const need = size - current.length;
        for (let i = start; i <= pool.length - need; i++) {
            current.push(pool[i]);
            dfs(i + 1);
            current.pop();
        }
    }

    if (size > 0 && size <= pool.length) {
        dfs(0);
    }
    return out;
}

// Builds either all combinations (for <= 8K / small pools) or a curated diverse
// candidate set so high keymodes (10K-18K) stay instant.
function candidateChords(
    availableLanes: readonly number[],
    size: number,
    targetCenter: number,
    prevSet: ReadonlySet<number>,
    rng: () => number,
): number[][] {
    if (size <= 0 || size > availableLanes.length) return [];
    if (size === availableLanes.length) return [[...availableLanes]];

    if (binomial(availableLanes.length, size) <= MAX_ENUM_COMBOS) {
        return enumerateCombinations(availableLanes, size);
    }

    const seen = new Set<string>();
    const out: number[][] = [];
    const addCandidate = (lanes: number[]) => {
        if (lanes.length !== size) return;
        const sorted = [...lanes].sort((a, b) => a - b);
        const key = sorted.join(",");
        if (seen.has(key)) return;
        seen.add(key);
        out.push(sorted);
    };

    // 1. Closest lanes to spectral target center
    const byTarget = [...availableLanes].sort(
        (a, b) =>
            Math.abs(a - targetCenter) - Math.abs(b - targetCenter) || a - b,
    );
    addCandidate(byTarget.slice(0, size));

    // 2. Non-jack lanes closest to spectral target center
    const nonPrev = byTarget.filter((l) => !prevSet.has(l));
    if (nonPrev.length >= size) {
        addCandidate(nonPrev.slice(0, size));
    }

    // 3. Sliding contiguous windows across available lanes
    for (let start = 0; start <= availableLanes.length - size; start++) {
        addCandidate(availableLanes.slice(start, start + size));
    }

    // 4. Random diverse samples biased toward non-jack and target proximity
    for (let iter = 0; iter < 64; iter++) {
        const weighted = availableLanes.map((l) => {
            const dist = Math.abs(l - targetCenter);
            const jackPenalty = prevSet.has(l) ? 2.5 : 0;
            return { lane: l, key: dist * 0.45 + jackPenalty + rng() * 3.5 };
        });
        weighted.sort((a, b) => a.key - b.key);
        addCandidate(weighted.slice(0, size).map((w) => w.lane));
    }

    return out;
}

function sameLaneArray(a: readonly number[], b: readonly number[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

function meanLane(lanes: readonly number[]): number {
    if (lanes.length === 0) return 0;
    let sum = 0;
    for (const l of lanes) sum += l;
    return sum / lanes.length;
}

interface TickSignal {
    timeMs: number;
    rms: number;
    rawSpectralPos: number;
    effectivePos: number;
}

function sampleTickSignals(
    times: readonly number[],
    waveform: PluginWaveformData | undefined,
    invertDirection: boolean,
): { signals: TickSignal[]; maxRms: number; hasBands: boolean } {
    const hasBands = Boolean(
        waveform && waveform.low && waveform.mid && waveform.high,
    );
    const offset = waveform?.audioOffsetMs ?? 0;

    let maxRms = 0;
    const raw: { timeMs: number; rms: number; rawPos: number }[] = [];

    for (let i = 0; i < times.length; i++) {
        const t = times[i];
        const prevGap = i > 0 ? t - times[i - 1] : 60;
        const nextGap = i + 1 < times.length ? times[i + 1] - t : prevGap;
        const windowMs = Math.min(
            60,
            Math.max(16, Math.min(prevGap, nextGap) * 0.65),
        );

        const slice = sampleWaveformAt(waveform, t, windowMs, offset);
        const rms = slice.rms;
        if (rms > maxRms) maxRms = rms;

        const rawPos = hasBands
            ? spectralPositionFromBands(slice.low, slice.mid, slice.high)
            : 0.5;
        raw.push({ timeMs: t, rms, rawPos });
    }

    // Mild contrast stretch across active ticks so real tracks span the full playfield width.
    let minPos = 1;
    let maxPos = 0;
    const activeCutoff = maxRms * 0.08;
    for (const item of raw) {
        if (maxRms > 0 && item.rms < activeCutoff) continue;
        if (item.rawPos < minPos) minPos = item.rawPos;
        if (item.rawPos > maxPos) maxPos = item.rawPos;
    }
    const span = maxPos - minPos;

    const signals: TickSignal[] = raw.map((item) => {
        let pos = item.rawPos;
        if (hasBands && span >= 0.08) {
            const stretched = Math.min(1, Math.max(0, (pos - minPos) / span));
            pos = 0.45 * pos + 0.55 * stretched;
        }
        const directed = invertDirection ? 1 - pos : pos;
        return {
            timeMs: item.timeMs,
            rms: item.rms,
            rawSpectralPos: item.rawPos,
            effectivePos: directed,
        };
    });

    return { signals, maxRms, hasBands };
}

function autoChordSize(
    rms: number,
    maxRms: number,
    tickIndex: number,
    snapDivisor: number,
    keyCount: number,
): number {
    const normRms = maxRms > 1e-4 ? rms / maxRms : 0.5;
    const div = Math.max(1, Math.round(snapDivisor));
    const isWholeBeat = tickIndex % div === 0;
    const isHalfBeat =
        div >= 2 && tickIndex % Math.max(1, Math.round(div / 2)) === 0;
    const accent = isWholeBeat ? 1 : isHalfBeat ? 0.55 : 0;
    const score = normRms * 0.78 + accent * 0.22;

    const maxAuto = Math.min(keyCount, keyCount >= 7 ? 5 : 4);
    if (score >= 0.88 && maxAuto >= 5) return 5;
    if (score >= 0.8) return Math.min(maxAuto, 4);
    if (score >= 0.6) return Math.min(maxAuto, 3);
    if (score >= 0.36) return Math.min(maxAuto, 2);
    return 1;
}

interface AnchorEntry {
    timeMs: number;
    chainLen: number;
}

interface ChordPickState {
    keyCount: number;
    prevLanes: number[];
    prevPrevLanes: number[];
    prevCenter: number | null;
    prevPos: number | null;
    jackStreak: number[];
    laneHeat: number[];
    anchorHistory: AnchorEntry[][];
    adjacentRun: number;
    recentChords: string[];
    recentTransitions: string[];
    lastChordCompact: boolean | null;
}

function nextAnchorLengthForLane(
    history: readonly AnchorEntry[],
    timeMs: number,
    anchorStepMs: number,
): number {
    if (!(anchorStepMs > 0)) return 1;
    const tol = Math.min(8, Math.max(2, anchorStepMs * 0.06));
    let bestPrev = 0;
    for (let i = history.length - 1; i >= 0; i--) {
        const dt = timeMs - history[i].timeMs;
        if (dt > anchorStepMs + tol) break;
        if (Math.abs(dt - anchorStepMs) <= tol) {
            if (history[i].chainLen > bestPrev) {
                bestPrev = history[i].chainLen;
            }
        }
    }
    return bestPrev + 1;
}

function chordSpread(lanes: readonly number[]): number {
    if (lanes.length < 2) return 0;
    return (lanes[lanes.length - 1] - lanes[0]) / (lanes.length - 1);
}

function pickBestChord(
    state: ChordPickState,
    availableLanes: readonly number[],
    size: number,
    timeMs: number,
    effectivePos: number,
    opts: {
        waveformFollow: number;
        maxConsecutiveJacks: number;
        anchorStepMs: number;
        maxAnchorLength: number;
        movementStyle: LazyMovementStyle;
        randomness: number;
        rng: () => number;
    },
): number[] {
    const clampedSize = Math.min(size, availableLanes.length);
    if (clampedSize <= 0) return [];

    const k = state.keyCount;
    const targetCenter = effectivePos * Math.max(0, k - 1);
    const prevSet = new Set(state.prevLanes);
    const prevKey = state.prevLanes.join(",");
    const candidates = candidateChords(
        availableLanes,
        clampedSize,
        targetCenter,
        prevSet,
        opts.rng,
    );
    if (candidates.length === 0) return [];

    const wWave = Math.min(1, Math.max(0, opts.waveformFollow / 100));
    const wRand = Math.min(1, Math.max(0, opts.randomness / 100));
    const varietyScale = 1 - 0.45 * wWave;
    const maxJacks = Math.max(1, Math.round(opts.maxConsecutiveJacks));
    const deltaSignal =
        state.prevPos !== null ? effectivePos - state.prevPos : 0;
    const halfK = k / 2;

    interface ScoredCandidate {
        cand: number[];
        score: number;
        violationTier: number;
    }

    const scored: ScoredCandidate[] = [];
    let minViolationTier = Infinity;

    for (const cand of candidates) {
        let score = 0;
        const center = meanLane(cand);
        const candKey = cand.join(",");

        // 1. Waveform spectral positioning (bass -> left, treble -> right)
        if (wWave > 0 && k > 1) {
            const distNorm = Math.abs(center - targetCenter) / (k - 1);
            score +=
                wWave * 3.2 * (1 - distNorm) -
                wWave * 1.4 * distNorm * distNorm;

            // Reward following upward/downward spectral contour between consecutive ticks
            if (state.prevCenter !== null && Math.abs(deltaSignal) >= 0.08) {
                const deltaLane = center - state.prevCenter;
                if (deltaLane * deltaSignal > 0.05) {
                    score += wWave * 0.9;
                } else if (deltaLane * deltaSignal < -0.05) {
                    score -= wWave * 0.55;
                }
            }
        }

        // 2. Jack & anchor control (strict tier so randomness never creates illegal jacks)
        let overLimitCount = 0;
        let maxNewStreak = 1;
        let jackOverlap = 0;
        let heatSum = 0;

        for (const l of cand) {
            const nextStreak = prevSet.has(l) ? state.jackStreak[l] + 1 : 1;
            if (nextStreak > 1) jackOverlap++;
            if (nextStreak > maxNewStreak) maxNewStreak = nextStreak;
            if (nextStreak > maxJacks) {
                overLimitCount++;
            }
            heatSum += state.laneHeat[l];
        }

        if (overLimitCount > 0) {
            score -= overLimitCount * 16 + (maxNewStreak - maxJacks) * 6;
        } else if (jackOverlap > 0) {
            score -= jackOverlap * 0.45;
        }

        // 2b. Snap anchor length limit (e.g. 1/2 anchors inside 1/4 streams)
        let anchorOverCount = 0;
        if (opts.anchorStepMs > 0 && opts.maxAnchorLength >= 1) {
            let anchorExcessMax = 0;
            let nearLimitPenalty = 0;

            for (const l of cand) {
                const nextLen = nextAnchorLengthForLane(
                    state.anchorHistory[l],
                    timeMs,
                    opts.anchorStepMs,
                );
                if (nextLen > opts.maxAnchorLength) {
                    anchorOverCount++;
                    anchorExcessMax = Math.max(
                        anchorExcessMax,
                        nextLen - opts.maxAnchorLength,
                    );
                } else if (nextLen >= 2 && nextLen === opts.maxAnchorLength) {
                    nearLimitPenalty += 0.35;
                }
            }

            if (anchorOverCount > 0) {
                score -= anchorOverCount * 11 + anchorExcessMax * 5;
            } else if (nearLimitPenalty > 0) {
                score -= nearLimitPenalty;
            }
        }

        // 3. Anti-repetition & recent transition/chord novelty
        if (
            state.prevLanes.length > 0 &&
            clampedSize < k &&
            sameLaneArray(cand, state.prevLanes)
        ) {
            score -= 2.4;
        }
        if (
            state.prevPrevLanes.length > 0 &&
            clampedSize < k &&
            sameLaneArray(cand, state.prevPrevLanes)
        ) {
            score -= 0.85;
        }

        if (clampedSize < k && state.recentChords.length > 0) {
            for (let r = state.recentChords.length - 1; r >= 0; r--) {
                if (state.recentChords[r] === candKey) {
                    const age = state.recentChords.length - r;
                    score -= (0.6 / age) * varietyScale;
                    break;
                }
            }
        }

        if (prevKey && clampedSize < k && state.recentTransitions.length > 0) {
            const transKey = `${prevKey}->${candKey}`;
            let transHits = 0;
            for (const tr of state.recentTransitions) {
                if (tr === transKey) transHits++;
            }
            if (transHits > 0) {
                score -= Math.min(1.6, transHits * 0.65) * varietyScale;
            }
        }

        // 4. Rolling column balance
        score -= (heatSum / clampedSize) * 0.48;

        // 5. Ergonomic hand balance & chord separation variety (JS/HS/CJ)
        if (k >= 4 && clampedSize >= 2 && clampedSize < k) {
            let leftCount = 0;
            for (const l of cand) {
                if (l < halfK) leftCount++;
            }
            const rightCount = clampedSize - leftCount;
            if (Math.abs(leftCount - rightCount) <= 1) {
                score += 0.3;
            }

            const spread = chordSpread(cand);
            const isCompact = spread <= 1.05;
            if (opts.movementStyle === "wide") {
                score += isCompact ? -0.35 : 0.85;
            } else if (opts.movementStyle === "smooth") {
                score += isCompact ? 0.35 : 0;
            } else if (state.lastChordCompact !== null) {
                // In mixed mode, alternate compact and separated/split chord shapes
                score += isCompact !== state.lastChordCompact ? 0.45 : -0.15;
            }
        }

        // 6. Stream / single-note separation, hand alternation & staircase breaking
        if (clampedSize === 1 && state.prevCenter !== null && k >= 3) {
            const stepDist = Math.abs(cand[0] - state.prevCenter);
            const isSeparated = stepDist >= 1.75;
            const crossesHand =
                k >= 4 &&
                ((state.prevCenter < halfK && cand[0] >= halfK) ||
                    (state.prevCenter >= halfK && cand[0] < halfK));

            if (opts.movementStyle === "wide") {
                if (isSeparated) score += 1.35;
                else if (stepDist > 0.25) score -= 0.55;
                if (crossesHand) score += 0.55;
            } else if (opts.movementStyle === "smooth") {
                if (stepDist >= 0.75 && stepDist <= 1.5) score += 0.65;
                else if (isSeparated) score -= 0.25;
            } else {
                // Balanced (mixed): weave separated skips & cross-hand transitions into rolls
                if (isSeparated) score += 0.28;
                if (crossesHand) score += 0.22;
                if (state.adjacentRun >= 2) {
                    const excess = Math.min(3, state.adjacentRun - 1);
                    if (isSeparated) {
                        score += 0.55 * excess * varietyScale;
                    } else if (stepDist > 0.25) {
                        score -= 0.65 * excess * varietyScale;
                    }
                }
            }
        }

        // 7. Controlled randomization jitter
        if (wRand > 0) {
            score += wRand * 3.0 * (opts.rng() - 0.5);
        }

        const violationTier = overLimitCount * 100 + anchorOverCount * 10;
        if (violationTier < minViolationTier) {
            minViolationTier = violationTier;
        }
        scored.push({ cand, score, violationTier });
    }

    // Only pick among candidates in the cleanest jack/anchor tier
    const tierPool = scored.filter((s) => s.violationTier === minViolationTier);
    tierPool.sort((a, b) => b.score - a.score);

    let best = tierPool[0].cand;
    if (wRand >= 0.15 && tierPool.length > 1) {
        // Softmax over top safe candidates adds genuine pattern diversity without breaking constraints
        const top = tierPool.slice(0, Math.min(4, tierPool.length));
        const temp = 0.2 + wRand * 1.1;
        const maxS = top[0].score;
        const weights = top.map((item) => Math.exp((item.score - maxS) / temp));
        let sumW = 0;
        for (const w of weights) sumW += w;
        let roll = opts.rng() * sumW;
        for (let i = 0; i < top.length; i++) {
            roll -= weights[i];
            if (roll <= 0) {
                best = top[i].cand;
                break;
            }
        }
    }

    // Update rolling ergonomic & diversity state
    const chosenSet = new Set(best);
    const bestCenter = meanLane(best);
    const bestKey = best.join(",");

    if (state.prevCenter !== null && clampedSize === 1) {
        const moved = Math.abs(bestCenter - state.prevCenter);
        if (moved >= 0.25 && moved <= 1.25) {
            state.adjacentRun++;
        } else {
            state.adjacentRun = 0;
        }
    } else {
        state.adjacentRun = 0;
    }

    if (prevKey) {
        state.recentTransitions.push(`${prevKey}->${bestKey}`);
        if (state.recentTransitions.length > 8) {
            state.recentTransitions.shift();
        }
    }
    state.recentChords.push(bestKey);
    if (state.recentChords.length > 6) {
        state.recentChords.shift();
    }
    if (clampedSize >= 2 && clampedSize < k) {
        state.lastChordCompact = chordSpread(best) <= 1.05;
    }

    for (let l = 0; l < k; l++) {
        state.jackStreak[l] = chosenSet.has(l) ? state.jackStreak[l] + 1 : 0;
        state.laneHeat[l] =
            state.laneHeat[l] * 0.82 + (chosenSet.has(l) ? 1 : 0);
    }
    if (opts.anchorStepMs > 0) {
        const pruneBefore = timeMs - opts.anchorStepMs * 1.25 - 12;
        for (let l = 0; l < k; l++) {
            const hist = state.anchorHistory[l];
            while (hist.length > 0 && hist[0].timeMs < pruneBefore) {
                hist.shift();
            }
            if (chosenSet.has(l)) {
                const chainLen = nextAnchorLengthForLane(
                    hist,
                    timeMs,
                    opts.anchorStepMs,
                );
                hist.push({ timeMs, chainLen });
            }
        }
    }

    state.prevPrevLanes = state.prevLanes;
    state.prevLanes = best;
    state.prevCenter = bestCenter;
    state.prevPos = effectivePos;

    return best;
}

function createPickState(keyCount: number): ChordPickState {
    return {
        keyCount,
        prevLanes: [],
        prevPrevLanes: [],
        prevCenter: null,
        prevPos: null,
        jackStreak: new Array<number>(keyCount).fill(0),
        laneHeat: new Array<number>(keyCount).fill(0),
        anchorHistory: Array.from({ length: keyCount }, () => []),
        adjacentRun: 0,
        recentChords: [],
        recentTransitions: [],
        lastChordCompact: null,
    };
}

export function generateLazyPattern(
    chart: Chart,
    opts: LazyMapOptions,
): LazyMapReport | { error: string } {
    if (chart.timingPoints.length === 0) {
        return { error: "Chart has no red timing points." };
    }

    const keyCount = Math.max(1, chart.keyCount);
    const snapDivisor =
        Number.isFinite(opts.snapDivisor) && opts.snapDivisor > 0
            ? opts.snapDivisor
            : 4;
    const seedUsed =
        Number.isFinite(opts.seed) && opts.seed > 0
            ? Math.floor(opts.seed)
            : Math.max(1, Math.floor(Math.random() * 999_999));
    const rng = createPrng(seedUsed);

    let patternSeq: number[] | null = null;
    if (opts.style !== "auto") {
        const patternText =
            opts.style === "custom"
                ? opts.customPattern
                : PRESET_PATTERNS[opts.style];
        patternSeq = parseChordPattern(patternText, keyCount);
        if (patternSeq.length === 0 || !patternSeq.some((v) => v > 0)) {
            return {
                error: "Custom pattern must contain at least one digit between 1 and 9 (e.g. 2121, 3121, 4332).",
            };
        }
    }

    const limitAnchors = Boolean(opts.limitAnchors);
    const anchorSnapDivisor =
        Number.isFinite(opts.anchorSnapDivisor) &&
        (opts.anchorSnapDivisor as number) > 0
            ? (opts.anchorSnapDivisor as number)
            : 2;
    const maxAnchorLength = Math.max(
        1,
        Math.round(
            Number.isFinite(opts.maxAnchorLength)
                ? (opts.maxAnchorLength as number)
                : 3,
        ),
    );

    const movementStyle: LazyMovementStyle = opts.movementStyle ?? "mixed";

    const makePickOpts = (timeMs: number) => {
        const activeBpm = timingPointAt(chart.timingPoints, timeMs)?.bpm ?? 120;
        const anchorStepMs = limitAnchors
            ? snapStep(activeBpm, anchorSnapDivisor)
            : 0;
        return {
            waveformFollow: opts.waveformFollow,
            maxConsecutiveJacks: opts.maxConsecutiveJacks,
            anchorStepMs,
            maxAnchorLength,
            movementStyle,
            randomness: opts.randomness,
            rng,
        };
    };

    // Mode 1: Repattern selected notes in place
    if (opts.mode === "repattern-selection") {
        const unlockedSelected = filterUnlockedNotes(
            selectedNotes(chart, opts.selectedIds),
            chart.sections,
        );
        if (unlockedSelected.length === 0) {
            return {
                error: "Select at least one unlocked note to repattern, or switch Mode to generate on the beat grid.",
            };
        }

        const selIdSet = new Set(unlockedSelected.map((n) => n.id));
        const untouchedNotes = chart.notes.filter((n) => !selIdSet.has(n.id));
        const groups = groupByTime(unlockedSelected, 2);
        const times = groups.map((g) => g.time);
        const { signals, maxRms, hasBands } = sampleTickSignals(
            times,
            opts.waveform,
            opts.invertDirection,
        );

        const state = createPickState(keyCount);
        const activeHoldUntil = new Array<number>(keyCount).fill(-Infinity);
        const placed: Note[] = [];
        let nextId = nextNoteId(chart.notes);

        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            const sig = signals[i];

            if (opts.keepChordSizes) {
                const notesInGroup = [...group.notes].sort(
                    (a, b) => a.lane - b.lane || a.id - b.id,
                );
                const maxEndInGroup = notesInGroup.reduce(
                    (m, n) => Math.max(m, noteEnd(n)),
                    group.time,
                );

                const available: number[] = [];
                for (let l = 0; l < keyCount; l++) {
                    if (activeHoldUntil[l] >= group.time - EPS) continue;
                    if (
                        isLaneRangeOccupied(
                            untouchedNotes,
                            l,
                            group.time,
                            maxEndInGroup,
                        )
                    ) {
                        continue;
                    }
                    available.push(l);
                }

                if (available.length < notesInGroup.length) {
                    // Preserve original lanes if holds or untouched notes block reassignment
                    for (const n of notesInGroup) {
                        placed.push({ ...n });
                        if (isHoldNote(n)) {
                            activeHoldUntil[n.lane] = Math.max(
                                activeHoldUntil[n.lane],
                                n.release,
                            );
                        }
                    }
                    continue;
                }

                const chosen = pickBestChord(
                    state,
                    available,
                    notesInGroup.length,
                    group.time,
                    sig.effectivePos,
                    makePickOpts(group.time),
                );

                for (let j = 0; j < notesInGroup.length; j++) {
                    const orig = notesInGroup[j];
                    const lane = chosen[j] ?? orig.lane;
                    placed.push({ ...orig, lane });
                    if (isHoldNote(orig)) {
                        activeHoldUntil[lane] = Math.max(
                            activeHoldUntil[lane],
                            orig.release,
                        );
                    }
                }
            } else {
                const targetSize =
                    patternSeq !== null
                        ? patternSeq[i % patternSeq.length]
                        : autoChordSize(
                              sig.rms,
                              maxRms,
                              i,
                              snapDivisor,
                              keyCount,
                          );
                if (targetSize <= 0) continue;

                const available: number[] = [];
                for (let l = 0; l < keyCount; l++) {
                    if (
                        !isLaneRangeOccupied(
                            untouchedNotes,
                            l,
                            group.time,
                            group.time,
                        )
                    ) {
                        available.push(l);
                    }
                }
                if (available.length === 0) continue;

                const chosen = pickBestChord(
                    state,
                    available,
                    targetSize,
                    group.time,
                    sig.effectivePos,
                    makePickOpts(group.time),
                );
                for (const lane of chosen) {
                    placed.push({
                        id: nextId++,
                        type: "rice",
                        lane,
                        time: group.time,
                    });
                }
            }
        }

        const mergedNotes = [...untouchedNotes, ...placed].sort(
            (a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id,
        );

        return {
            chart: { ...chart, notes: mergedNotes },
            placedIds: placed.map((n) => n.id),
            ticksProcessed: groups.length,
            skippedSilent: 0,
            usedWaveformBands: hasBands && opts.waveformFollow > 0,
            seedUsed,
        };
    }

    // Mode 2 & 3: Generate on beat grid (selection span or cursor + durationBeats)
    let startMs: number;
    let endMs: number;

    if (opts.mode === "generate-selection") {
        const range = selectionTimeRange(chart, opts.selectedIds);
        if (!range || range.endMs - range.startMs <= EPS) {
            return {
                error: "Select at least two notes at different times (or a single LN), or switch Mode to 'Generate from cursor'.",
            };
        }
        startMs = roundTimeMs(range.startMs);
        endMs = roundTimeMs(range.endMs);
    } else {
        const beats =
            Number.isFinite(opts.durationBeats) && opts.durationBeats > 0
                ? opts.durationBeats
                : 16;
        const snappedStart = snapTime(
            chartGridPoints(chart),
            Math.max(0, opts.currentTime),
            snapDivisor,
        );
        startMs = roundTimeMs(Math.max(0, snappedStart));
        endMs = advanceBeatsMs(chart.timingPoints, startMs, beats);
        if (endMs - startMs <= EPS) {
            return { error: "Duration must be greater than 0 beats." };
        }
    }

    const ticks = beatGrid(
        chartGridPoints(chart),
        startMs,
        endMs,
        snapDivisor,
    );
    if (ticks.length === 0) {
        return { error: "No beat grid ticks found in the target range." };
    }

    const baseNotes = opts.replaceExisting
        ? chart.notes.filter((n) => {
              const inRange =
                  n.time <= endMs + EPS && noteEnd(n) >= startMs - EPS;
              if (!inRange) return true;
              return isNoteLocked(chart.sections, n);
          })
        : [...chart.notes];

    const { signals, maxRms, hasBands } = sampleTickSignals(
        ticks,
        opts.waveform,
        opts.invertDirection,
    );

    const silenceCutoff =
        opts.waveform && maxRms > 1e-4 && opts.silenceThreshold > 0
            ? maxRms * (Math.min(80, Math.max(0, opts.silenceThreshold)) / 100)
            : 0;

    const state = createPickState(keyCount);
    const placed: Note[] = [];
    let nextId = nextNoteId(chart.notes);
    let skippedSilent = 0;

    for (let i = 0; i < signals.length; i++) {
        const sig = signals[i];
        if (isTimeLocked(chart.sections, sig.timeMs)) continue;

        if (silenceCutoff > 0 && sig.rms < silenceCutoff) {
            skippedSilent++;
            continue;
        }

        const targetSize =
            patternSeq !== null
                ? patternSeq[i % patternSeq.length]
                : autoChordSize(sig.rms, maxRms, i, snapDivisor, keyCount);
        if (targetSize <= 0) continue;

        const available: number[] = [];
        for (let l = 0; l < keyCount; l++) {
            if (!isLaneRangeOccupied(baseNotes, l, sig.timeMs, sig.timeMs)) {
                available.push(l);
            }
        }
        if (available.length === 0) continue;

        const chosen = pickBestChord(
            state,
            available,
            targetSize,
            sig.timeMs,
            sig.effectivePos,
            makePickOpts(sig.timeMs),
        );
        for (const lane of chosen) {
            placed.push({
                id: nextId++,
                type: "rice",
                lane,
                time: sig.timeMs,
            });
        }
    }

    if (placed.length === 0) {
        return {
            error:
                skippedSilent > 0
                    ? "All ticks were below the silence threshold. Lower Silence threshold (or set it to 0%)."
                    : "No notes could be placed (range may be locked or fully occupied).",
        };
    }

    const mergedNotes = [...baseNotes, ...placed].sort(
        (a, b) => a.time - b.time || a.lane - b.lane || a.id - b.id,
    );

    return {
        chart: { ...chart, notes: mergedNotes },
        placedIds: placed.map((n) => n.id),
        ticksProcessed: ticks.length,
        skippedSilent,
        usedWaveformBands: hasBands && opts.waveformFollow > 0,
        seedUsed,
    };
}

export const lazyMapperPlugin: HiroPlugin = {
    meta: {
        id: "builtin.waveform-lazymapper",
        name: "Waveform Lazymapper",
        version: "1.0.0",
        author: "Hiro",
        description:
            "Generates or repatterns VSRG patterns (JS/HS/CJ/Stream) guided by waveform frequency bands (bass left, treble right) and ergonomic rules.",
        category: "patterns",
        kind: "transform",
        source: "builtin",
        params: [
            {
                key: "mode",
                label: "Mode",
                type: "select",
                default: "generate-cursor",
                options: [
                    {
                        value: "generate-cursor",
                        label: "Generate from cursor (beats)",
                    },
                    {
                        value: "generate-selection",
                        label: "Generate over selection range",
                    },
                    {
                        value: "repattern-selection",
                        label: "Repattern selected notes",
                    },
                ],
                description:
                    "Build fresh notes on the snap grid or reassign columns of already-selected notes.",
            },
            {
                key: "durationBeats",
                label: "Duration",
                type: "number",
                default: 16,
                min: 1,
                max: 256,
                step: 1,
                unit: "beats",
                visibleWhen: { key: "mode", equals: "generate-cursor" },
            },
            {
                key: "snapDivisor",
                label: "Grid snap",
                type: "snap",
                default: 4,
                description:
                    "Beat subdivision for generated notes (1/4 for standard JS/HS/CJ/streams).",
                visibleWhen: {
                    key: "mode",
                    in: ["generate-cursor", "generate-selection"],
                },
            },
            {
                key: "replaceExisting",
                label: "Replace existing notes in range",
                type: "boolean",
                default: true,
                description:
                    "Clears unlocked notes in the target span first so you can re-roll patterns cleanly.",
                visibleWhen: {
                    key: "mode",
                    in: ["generate-cursor", "generate-selection"],
                },
            },
            {
                key: "keepChordSizes",
                label: "Keep original chord sizes & LNs",
                type: "boolean",
                default: true,
                description:
                    "Preserves each selected chord's note count and LN lengths, only reassigning columns.",
                visibleWhen: { key: "mode", equals: "repattern-selection" },
            },
            {
                key: "style",
                label: "Pattern style",
                type: "select",
                default: "js-2121",
                options: [
                    { value: "stream", label: "Stream (1111)" },
                    { value: "js-2121", label: "Jumpstream (2121)" },
                    { value: "js-2111", label: "Light Jumpstream (2111)" },
                    { value: "hs-3111", label: "Handstream (3111)" },
                    { value: "hs-3121", label: "Dense Handstream (3121)" },
                    { value: "cj-4242", label: "Chordjack (4242)" },
                    { value: "cj-4332", label: "Chordjack (4332)" },
                    { value: "cj-3232", label: "Light Chordjack (3232)" },
                    { value: "auto", label: "Auto (energy-driven)" },
                    { value: "custom", label: "Custom sequence…" },
                ],
                description:
                    "Repeating chord-density template (clamped automatically to the active keymode).",
            },
            {
                key: "customPattern",
                label: "Custom chord sequence",
                type: "text",
                default: "2121",
                placeholder: "e.g. 2121, 3121, 4332, 2011",
                description:
                    "Digits 1–9 set chord size per tick; 0 inserts a rest.",
                visibleWhen: { key: "style", equals: "custom" },
            },
            {
                key: "movementStyle",
                label: "Movement style",
                type: "select",
                default: "mixed",
                options: [
                    { value: "mixed", label: "Balanced (stairs + skips)" },
                    {
                        value: "wide",
                        label: "Separated / Cross-hand skips",
                    },
                    { value: "smooth", label: "Smooth / Flowing stairs" },
                ],
                description:
                    "Controls how often consecutive notes jump across separated columns or alternate split vs. compact chords.",
            },
            {
                key: "waveformFollow",
                label: "Waveform follow",
                type: "number",
                default: 75,
                min: 0,
                max: 100,
                step: 5,
                unit: "%",
                description:
                    "How strongly low frequencies pull left and high frequencies pull right (0% = pure structured randomizer).",
            },
            {
                key: "invertDirection",
                label: "Invert direction (treble left / bass right)",
                type: "boolean",
                default: false,
            },
            {
                key: "silenceThreshold",
                label: "Silence threshold",
                type: "number",
                default: 10,
                min: 0,
                max: 80,
                step: 5,
                unit: "%",
                description:
                    "Skips grid ticks quieter than this percentage of the range's peak energy (0% fills all ticks).",
                visibleWhen: {
                    key: "mode",
                    in: ["generate-cursor", "generate-selection"],
                },
            },
            {
                key: "maxConsecutiveJacks",
                label: "Max consecutive jacks",
                type: "number",
                default: 1,
                min: 1,
                max: 4,
                step: 1,
                description:
                    "1 avoids minijacks whenever possible (stream/JS/HS); 2–3 allows controlled chordjack anchors.",
            },
            {
                key: "limitAnchors",
                label: "Limit anchors",
                type: "boolean",
                default: true,
                description:
                    "Caps how many times the same column can repeat in a row at the chosen snap interval (especially useful in streams).",
            },
            {
                key: "anchorSnap",
                label: "Anchor snap",
                type: "snap",
                default: 2,
                description:
                    "Snap interval checked for repeated anchors (e.g. 1/2 for 1/4 streams, 1/4 for 1/8 streams).",
                visibleWhen: { key: "limitAnchors", equals: true },
            },
            {
                key: "maxAnchorLength",
                label: "Max anchor length",
                type: "number",
                default: 3,
                min: 1,
                max: 16,
                step: 1,
                unit: "notes",
                description:
                    "Maximum consecutive hits on the same column spaced by the anchor snap (1 = forbid anchors at that snap).",
                visibleWhen: { key: "limitAnchors", equals: true },
            },
            {
                key: "randomness",
                label: "Randomness",
                type: "number",
                default: 35,
                min: 0,
                max: 100,
                step: 5,
                unit: "%",
                description:
                    "Adds controlled variation so similar sections stay fresh.",
            },
            {
                key: "seed",
                label: "Seed (0 = random)",
                type: "number",
                default: 0,
                min: 0,
                max: 999999,
                step: 1,
                description:
                    "Set a positive number to reproduce the exact same roll while tweaking other settings.",
            },
        ],
    },
    run(ctx, params) {
        const mode = (params.mode as LazyMapMode) ?? "generate-cursor";
        const waveformFollow =
            typeof params.waveformFollow === "number"
                ? params.waveformFollow
                : 75;

        const res = generateLazyPattern(ctx.chart, {
            mode,
            durationBeats:
                typeof params.durationBeats === "number"
                    ? params.durationBeats
                    : 16,
            snapDivisor:
                typeof params.snapDivisor === "number"
                    ? params.snapDivisor
                    : ctx.snapDivisor,
            replaceExisting: Boolean(params.replaceExisting),
            keepChordSizes: Boolean(params.keepChordSizes),
            style: (params.style as LazyPatternStyle) ?? "js-2121",
            customPattern:
                typeof params.customPattern === "string"
                    ? params.customPattern
                    : "2121",
            waveformFollow,
            invertDirection: Boolean(params.invertDirection),
            silenceThreshold:
                typeof params.silenceThreshold === "number"
                    ? params.silenceThreshold
                    : 10,
            maxConsecutiveJacks:
                typeof params.maxConsecutiveJacks === "number"
                    ? params.maxConsecutiveJacks
                    : 1,
            limitAnchors: Boolean(params.limitAnchors),
            movementStyle:
                (params.movementStyle as LazyMovementStyle) ?? "mixed",
            anchorSnapDivisor:
                typeof params.anchorSnap === "number" ? params.anchorSnap : 2,
            maxAnchorLength:
                typeof params.maxAnchorLength === "number"
                    ? params.maxAnchorLength
                    : 3,
            randomness:
                typeof params.randomness === "number" ? params.randomness : 35,
            seed: typeof params.seed === "number" ? params.seed : 0,
            selectedIds: ctx.selectedIds,
            currentTime: ctx.currentTime,
            waveform: ctx.waveform,
        });

        if ("error" in res) {
            return { type: "error", message: res.error };
        }

        const warnings: string[] = [];
        if (waveformFollow > 0 && !res.usedWaveformBands) {
            warnings.push(
                "No RGB audio waveform loaded; generated patterns using rhythmic ergonomics and randomization only.",
            );
        }

        const actionLabel =
            mode === "repattern-selection" ? "Repatterned" : "Generated";
        const silentPart =
            res.skippedSilent > 0
                ? `, skipped ${res.skippedSilent} silent tick(s)`
                : "";

        return {
            type: "chart",
            chart: res.chart,
            selectedIds: res.placedIds,
            summary: `${actionLabel} ${res.placedIds.length} note(s) across ${res.ticksProcessed} tick(s)${silentPart} (seed ${res.seedUsed}).`,
            ...(warnings.length > 0 ? { warnings } : {}),
        };
    },
};
