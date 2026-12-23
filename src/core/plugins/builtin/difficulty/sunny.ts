/*
 * Sunny's Star Rating (Star-Rating-Rebirth) for osu!mania.
 * Ported 1:1 from algorithm.py by [Crz]sunnyxxy:
 *   https://github.com/sunnyxxy/Star-Rating-Rebirth
 *   commit b6c1d8915fc06060804389a1120424d493a4f06e (2025-04-15)
 * All credit for the algorithm goes to its author. The repository ships no
 * license file; this port only reproduces the math to show the rating.
 * Because of that, this file is NOT covered by Hiro's MIT License and Hiro
 * grants no license to it (see THIRD-PARTY-NOTICES.md).
 *
 * Deviations, all required to run inside an editor:
 * - Notes come from the Hiro chart instead of a .osu file (mines and fakes
 *   ignored, rolls count as long notes, lifts as taps). Times are floored to
 *   whole ms exactly like the reference parser does, after applying the rate.
 * - Columns without notes are treated as idle (the reference crashes).
 * - Charts above 10K are reported as unsupported (no cross-column matrix).
 */

import {
    chartFormat,
    isHoldNote,
    noteEnd,
    type Chart,
    type Note,
} from "../../../model";
import type { AnalysisSeriesPoint } from "../../types";
import type {
    DifficultyBreakdownItem,
    DifficultyCalculator,
    DifficultyCalcOptions,
    DifficultyReport,
    HardestSection,
} from "./types";
import { playableChartNotes, unsupportedDifficultyReport } from "./types";

export const SUNNY_DEFAULT_OD = 8;
export const SUNNY_MAX_KEYS = 10;
const MAX_CURVE_POINTS = 240;
const MAX_HARDEST_SECTIONS = 10;
const SECTION_LENGTH_MS = 1000;

const CROSS_MATRIX: readonly (readonly number[])[] = [
    [-1],
    [0.075, 0.075],
    [0.125, 0.05, 0.125],
    [0.125, 0.125, 0.125, 0.125],
    [0.175, 0.25, 0.05, 0.25, 0.175],
    [0.175, 0.25, 0.175, 0.175, 0.25, 0.175],
    [0.225, 0.35, 0.25, 0.05, 0.25, 0.35, 0.225],
    [0.225, 0.35, 0.25, 0.225, 0.225, 0.25, 0.35, 0.225],
    [0.275, 0.45, 0.35, 0.25, 0.05, 0.25, 0.35, 0.45, 0.275],
    [0.275, 0.45, 0.35, 0.25, 0.275, 0.275, 0.25, 0.35, 0.45, 0.275],
    [0.325, 0.55, 0.45, 0.35, 0.25, 0.05, 0.25, 0.35, 0.45, 0.55, 0.325],
];

// (column, head, tail) with tail = -1 for taps, like the reference note_seq
interface SeqNote {
    k: number;
    h: number;
    t: number;
    id: number;
}

// -----Helpers (numpy / bisect equivalents)-----

// np.searchsorted(arr, q, side="left")
function ssLeft(arr: ArrayLike<number>, q: number): number {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid] < q) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

// np.searchsorted(arr, q, side="right") / bisect.bisect_right
function ssRight(arr: ArrayLike<number>, q: number): number {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid] <= q) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

function sortedCorners(set: Set<number>, T: number): Float64Array {
    const out: number[] = [];
    for (const s of set) if (s >= 0 && s <= T) out.push(s);
    out.sort((a, b) => a - b);
    return Float64Array.from(out);
}

// smooth_on_corners: exact sliding-window integral of a piecewise constant f
function smoothOnCorners(
    x: Float64Array,
    f: Float64Array,
    window: number,
    scale: number,
    mode: "sum" | "avg",
): Float64Array {
    const n = x.length;
    const F = new Float64Array(n);
    for (let i = 1; i < n; i++) {
        F[i] = F[i - 1] + f[i - 1] * (x[i] - x[i - 1]);
    }
    const x0 = x[0];
    const xLast = x[n - 1];
    const query = (q: number): number => {
        if (q <= x0) return 0;
        if (q >= xLast) return F[n - 1];
        const i = ssLeft(x, q) - 1;
        return F[i] + f[i] * (q - x[i]);
    };
    const g = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const s = x[i];
        const a = Math.max(s - window, x0);
        const b = Math.min(s + window, xLast);
        const val = query(b) - query(a);
        if (mode === "avg") {
            g[i] = b - a > 0 ? val / (b - a) : 0;
        } else {
            g[i] = scale * val;
        }
    }
    return g;
}

// np.interp(newX, oldX, oldVals) for sorted inputs
function interpValues(
    newX: Float64Array,
    oldX: Float64Array,
    oldVals: Float64Array,
): Float64Array {
    const out = new Float64Array(newX.length);
    const last = oldX.length - 1;
    let j = 0;
    for (let i = 0; i < newX.length; i++) {
        const q = newX[i];
        if (q <= oldX[0]) {
            out[i] = oldVals[0];
            continue;
        }
        if (q >= oldX[last]) {
            out[i] = oldVals[last];
            continue;
        }
        while (j < last && oldX[j + 1] <= q) j++;
        const x0 = oldX[j];
        const x1 = oldX[j + 1];
        out[i] =
            q === x0
                ? oldVals[j]
                : oldVals[j] +
                  ((oldVals[j + 1] - oldVals[j]) / (x1 - x0)) * (q - x0);
    }
    return out;
}

// step_interp: zero-order hold on the greatest oldX <= newX
function stepInterp(
    newX: Float64Array,
    oldX: Float64Array,
    oldVals: ArrayLike<number>,
): Float64Array {
    const out = new Float64Array(newX.length);
    const maxIdx = oldVals.length - 1;
    for (let i = 0; i < newX.length; i++) {
        const idx = Math.min(maxIdx, Math.max(0, ssRight(oldX, newX[i]) - 1));
        out[i] = oldVals[idx];
    }
    return out;
}

function rescaleHigh(sr: number): number {
    if (sr <= 9) return sr;
    return 9 + (sr - 9) * (1 / 1.2);
}

// -----Algorithm-----

function getCorners(
    T: number,
    noteSeq: readonly SeqNote[],
): { all: Float64Array; base: Float64Array; A: Float64Array } {
    const baseSet = new Set<number>();
    for (const n of noteSeq) {
        baseSet.add(n.h);
        if (n.t >= 0) baseSet.add(n.t);
    }
    for (const s of [...baseSet]) {
        baseSet.add(s + 501);
        baseSet.add(s - 499);
        baseSet.add(s + 1);
    }
    baseSet.add(0);
    baseSet.add(T);
    const base = sortedCorners(baseSet, T);

    const aSet = new Set<number>();
    for (const n of noteSeq) {
        aSet.add(n.h);
        if (n.t >= 0) aSet.add(n.t);
    }
    for (const s of [...aSet]) {
        aSet.add(s + 1000);
        aSet.add(s - 1000);
    }
    aSet.add(0);
    aSet.add(T);
    const A = sortedCorners(aSet, T);

    const allSet = new Set<number>(base);
    for (const s of A) allSet.add(s);
    const all = sortedCorners(allSet, T);
    return { all, base, A };
}

function getKeyUsage(
    K: number,
    T: number,
    noteSeq: readonly SeqNote[],
    base: Float64Array,
): Uint8Array[] {
    const usage = Array.from({ length: K }, () => new Uint8Array(base.length));
    for (const n of noteSeq) {
        const startTime = Math.max(n.h - 150, 0);
        const endTime = n.t < 0 ? n.h + 150 : Math.min(n.t + 150, T - 1);
        const l = ssLeft(base, startTime);
        const r = ssLeft(base, endTime);
        usage[n.k].fill(1, l, Math.max(l, r));
    }
    return usage;
}

function getKeyUsage400(
    K: number,
    T: number,
    noteSeq: readonly SeqNote[],
    base: Float64Array,
): Float64Array[] {
    const usage = Array.from(
        { length: K },
        () => new Float64Array(base.length),
    );
    const ramp = 3.75 / 400 ** 2;
    for (const n of noteSeq) {
        const startTime = Math.max(n.h, 0);
        const endTime = n.t < 0 ? n.h : Math.min(n.t, T - 1);
        const left400 = ssLeft(base, startTime - 400);
        const left = ssLeft(base, startTime);
        const right = ssLeft(base, endTime);
        const right400 = ssLeft(base, endTime + 400);
        const col = usage[n.k];
        const body = 3.75 + Math.min(endTime - startTime, 1500) / 150;
        for (let i = left; i < right; i++) col[i] += body;
        for (let i = left400; i < left; i++) {
            col[i] += 3.75 - ramp * (base[i] - startTime) ** 2;
        }
        for (let i = right; i < right400; i++) {
            col[i] += 3.75 - ramp * Math.abs(base[i] - endTime) ** 2;
        }
    }
    return usage;
}

function computeAnchor(
    K: number,
    usage400: readonly Float64Array[],
    base: Float64Array,
): Float64Array {
    const anchor = new Float64Array(base.length);
    const counts = new Float64Array(K);
    for (let idx = 0; idx < base.length; idx++) {
        for (let k = 0; k < K; k++) counts[k] = usage400[k][idx];
        const sorted = Array.from(counts).sort((a, b) => b - a);
        const nz = sorted.filter((c) => c !== 0);
        let a = 0;
        if (nz.length > 1) {
            let walk = 0;
            let maxWalk = 0;
            for (let j = 0; j < nz.length - 1; j++) {
                walk += nz[j] * (1 - 4 * (0.5 - nz[j + 1] / nz[j]) ** 2);
                maxWalk += nz[j];
            }
            a = walk / maxWalk;
        }
        anchor[idx] = 1 + Math.min(a - 0.18, 5 * (a - 0.22) ** 3);
    }
    return anchor;
}

interface LnRep {
    points: number[];
    cumsum: number[];
    values: number[];
}

function lnBodiesCountSparse(lnSeq: readonly SeqNote[], T: number): LnRep {
    const diff = new Map<number, number>();
    const add = (key: number, v: number) =>
        diff.set(key, (diff.get(key) ?? 0) + v);
    for (const n of lnSeq) {
        const t0 = Math.min(n.h + 60, n.t);
        const t1 = Math.min(n.h + 120, n.t);
        add(t0, 1.3);
        add(t1, -1.3 + 1);
        add(n.t, -1);
    }
    const points = [...new Set<number>([0, T, ...diff.keys()])].sort(
        (a, b) => a - b,
    );
    const values: number[] = [];
    const cumsum: number[] = [0];
    let curr = 0;
    for (let i = 0; i < points.length - 1; i++) {
        const t = points[i];
        const d = diff.get(t);
        if (d !== undefined) curr += d;
        const v = Math.min(curr, 2.5 + 0.5 * curr);
        values.push(v);
        cumsum.push(cumsum[cumsum.length - 1] + (points[i + 1] - points[i]) * v);
    }
    return { points, cumsum, values };
}

function lnSum(a: number, b: number, rep: LnRep): number {
    const { points, cumsum, values } = rep;
    const i = ssRight(points, a) - 1;
    const j = ssRight(points, b) - 1;
    if (i === j) return (b - a) * values[i];
    let total = (points[i + 1] - a) * values[i];
    total += cumsum[j] - cumsum[i + 1];
    total += (b - points[j]) * values[j];
    return total;
}

function computeJbar(
    K: number,
    x: number,
    byColumn: readonly (readonly SeqNote[])[],
    base: Float64Array,
): { deltaKs: Float64Array[]; Jbar: Float64Array } {
    const n = base.length;
    const Jks = Array.from({ length: K }, () => new Float64Array(n));
    const deltaKs = Array.from({ length: K }, () =>
        new Float64Array(n).fill(1e9),
    );
    const jackNerfer = (delta: number) =>
        1 - 7e-5 * (0.15 + Math.abs(delta - 0.08)) ** -4;
    for (let k = 0; k < K; k++) {
        const notes = byColumn[k];
        for (let i = 0; i < notes.length - 1; i++) {
            const start = notes[i].h;
            const end = notes[i + 1].h;
            const l = ssLeft(base, start);
            const r = ssLeft(base, end);
            if (r <= l) continue;
            const delta = 0.001 * (end - start);
            const val = delta ** -1 * (delta + 0.11 * x ** (1 / 4)) ** -1;
            const J = val * jackNerfer(delta);
            Jks[k].fill(J, l, r);
            deltaKs[k].fill(delta, l, r);
        }
    }
    const JbarKs = Jks.map((J) => smoothOnCorners(base, J, 500, 0.001, "sum"));
    const Jbar = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        let num = 0;
        let den = 0;
        for (let k = 0; k < K; k++) {
            const w = 1 / deltaKs[k][i];
            num += Math.max(JbarKs[k][i], 0) ** 5 * w;
            den += w;
        }
        Jbar[i] = (num / Math.max(1e-9, den)) ** (1 / 5);
    }
    return { deltaKs, Jbar };
}

// heapq.merge by head time: on ties the earlier column comes first
function mergeByHead(
    a: readonly SeqNote[],
    b: readonly SeqNote[],
): SeqNote[] {
    const out: SeqNote[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (b[j].h < a[i].h) out.push(b[j++]);
        else out.push(a[i++]);
    }
    while (i < a.length) out.push(a[i++]);
    while (j < b.length) out.push(b[j++]);
    return out;
}

function computeXbar(
    K: number,
    x: number,
    byColumn: readonly (readonly SeqNote[])[],
    activeColumns: readonly (readonly number[])[],
    base: Float64Array,
): Float64Array {
    const n = base.length;
    const Xks = Array.from({ length: K + 1 }, () => new Float64Array(n));
    const fastCross = Array.from({ length: K + 1 }, () => new Float64Array(n));
    const crossCoeff = CROSS_MATRIX[K];
    for (let k = 0; k <= K; k++) {
        const notesInPair =
            k === 0
                ? byColumn[0]
                : k === K
                  ? byColumn[K - 1]
                  : mergeByHead(byColumn[k - 1], byColumn[k]);
        for (let i = 1; i < notesInPair.length; i++) {
            const start = notesInPair[i - 1].h;
            const end = notesInPair[i].h;
            const idxStart = ssLeft(base, start);
            const idxEnd = ssLeft(base, end);
            if (idxEnd <= idxStart) continue;
            const delta = 0.001 * (end - start);
            let val = 0.16 * Math.max(x, delta) ** -2;
            const aS = activeColumns[idxStart];
            const aE = activeColumns[idxEnd];
            if (
                (!aS.includes(k - 1) && !aE.includes(k - 1)) ||
                (!aS.includes(k) && !aE.includes(k))
            ) {
                val *= 1 - crossCoeff[k];
            }
            const fast = Math.max(
                0,
                0.4 * Math.max(delta, 0.06, 0.75 * x) ** -2 - 80,
            );
            Xks[k].fill(val, idxStart, idxEnd);
            fastCross[k].fill(fast, idxStart, idxEnd);
        }
    }
    const Xbase = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        let s1 = 0;
        for (let k = 0; k <= K; k++) s1 += Xks[k][i] * crossCoeff[k];
        let s2 = 0;
        for (let k = 0; k < K; k++) {
            s2 += Math.sqrt(
                fastCross[k][i] *
                    crossCoeff[k] *
                    fastCross[k + 1][i] *
                    crossCoeff[k + 1],
            );
        }
        Xbase[i] = s1 + s2;
    }
    return smoothOnCorners(base, Xbase, 500, 0.001, "sum");
}

function computePbar(
    x: number,
    noteSeq: readonly SeqNote[],
    lnRep: LnRep,
    anchor: Float64Array,
    base: Float64Array,
): Float64Array {
    const streamBooster = (delta: number) => {
        const r = 7.5 / delta;
        return 160 < r && r < 360
            ? 1 + 1.7e-7 * (r - 160) * (r - 360) ** 2
            : 1;
    };
    const Pstep = new Float64Array(base.length);
    const spike = 1000 * (0.02 * (4 / x - 24)) ** (1 / 4);
    for (let i = 0; i < noteSeq.length - 1; i++) {
        const hL = noteSeq[i].h;
        const hR = noteSeq[i + 1].h;
        const deltaTime = hR - hL;
        if (deltaTime < 1e-9) {
            // Dirac delta: one spike per extra simultaneous note
            const l = ssLeft(base, hL);
            const r = ssRight(base, hL);
            for (let j = l; j < r; j++) Pstep[j] += spike;
            continue;
        }
        const l = ssLeft(base, hL);
        const r = ssLeft(base, hR);
        if (r <= l) continue;
        const delta = 0.001 * deltaTime;
        const v = 1 + 6 * 0.001 * lnSum(hL, hR, lnRep);
        const bVal = streamBooster(delta);
        const inc =
            delta < (2 * x) / 3
                ? delta ** -1 *
                  (0.08 * x ** -1 * (1 - 24 * x ** -1 * (delta - x / 2) ** 2)) **
                      (1 / 4) *
                  Math.max(bVal, v)
                : delta ** -1 *
                  (0.08 * x ** -1 * (1 - 24 * x ** -1 * (x / 6) ** 2)) **
                      (1 / 4) *
                  Math.max(bVal, v);
        const cap = Math.max(inc, inc * 2 - 10);
        for (let j = l; j < r; j++) {
            Pstep[j] += Math.min(inc * anchor[j], cap);
        }
    }
    return smoothOnCorners(base, Pstep, 500, 0.001, "sum");
}

function computeAbar(
    K: number,
    activeColumns: readonly (readonly number[])[],
    deltaKs: readonly Float64Array[],
    Acorners: Float64Array,
    base: Float64Array,
): Float64Array {
    const dks = Array.from(
        { length: Math.max(0, K - 1) },
        () => new Float64Array(base.length),
    );
    for (let i = 0; i < base.length; i++) {
        const cols = activeColumns[i];
        for (let j = 0; j < cols.length - 1; j++) {
            const k0 = cols[j];
            const k1 = cols[j + 1];
            const d0 = deltaKs[k0][i];
            const d1 = deltaKs[k1][i];
            dks[k0][i] =
                Math.abs(d0 - d1) + 0.4 * Math.max(0, Math.max(d0, d1) - 0.11);
        }
    }
    const Astep = new Float64Array(Acorners.length).fill(1);
    for (let i = 0; i < Acorners.length; i++) {
        let idx = ssLeft(base, Acorners[i]);
        if (idx >= base.length) idx = base.length - 1;
        const cols = activeColumns[idx];
        for (let j = 0; j < cols.length - 1; j++) {
            const k0 = cols[j];
            const k1 = cols[j + 1];
            const dVal = dks[k0][idx];
            const maxDelta = Math.max(deltaKs[k0][idx], deltaKs[k1][idx]);
            if (dVal < 0.02) {
                Astep[i] *= Math.min(0.75 + 0.5 * maxDelta, 1);
            } else if (dVal < 0.07) {
                Astep[i] *= Math.min(0.65 + 5 * dVal + 0.5 * maxDelta, 1);
            }
        }
    }
    return smoothOnCorners(Acorners, Astep, 250, 1, "avg");
}

function computeRbar(
    x: number,
    byColumn: readonly (readonly SeqNote[])[],
    tailSeq: readonly SeqNote[],
    base: Float64Array,
): Float64Array {
    const Rstep = new Float64Array(base.length);
    const timesByColumn = byColumn.map((col) => col.map((n) => n.h));

    const Ilist: number[] = [];
    for (const tail of tailSeq) {
        const times = timesByColumn[tail.k];
        const col = byColumn[tail.k];
        const idx = ssLeft(times, tail.h);
        const hJ = idx + 1 < col.length ? col[idx + 1].h : 1e9;
        const Ih = (0.001 * Math.abs(tail.t - tail.h - 80)) / x;
        const It = (0.001 * Math.abs(hJ - tail.t - 80)) / x;
        Ilist.push(
            2 / (2 + Math.exp(-5 * (Ih - 0.75)) + Math.exp(-5 * (It - 0.75))),
        );
    }

    for (let i = 0; i < tailSeq.length - 1; i++) {
        const tStart = tailSeq[i].t;
        const tEnd = tailSeq[i + 1].t;
        const l = ssLeft(base, tStart);
        const r = ssLeft(base, tEnd);
        if (r <= l) continue;
        const deltaR = 0.001 * (tEnd - tStart);
        const val =
            0.08 * deltaR ** -0.5 * x ** -1 * (1 + 0.8 * (Ilist[i] + Ilist[i + 1]));
        Rstep.fill(val, l, r);
    }
    return smoothOnCorners(base, Rstep, 500, 0.001, "sum");
}

// -----Public core-----

export interface SunnyNoteInput {
    lane: number;
    head: number; // ms, already rate-scaled and floored
    tail: number; // ms (rate-scaled, floored) or -1 for taps
    id: number;
}

export interface SunnyCoreResult {
    sr: number;
    corners: Float64Array; // rate-scaled ms
    D: Float64Array;
    Jbar: Float64Array;
    Xbar: Float64Array;
    Pbar: Float64Array;
    Rbar: Float64Array;
    Abar: Float64Array;
    weights: Float64Array; // density * gap per corner
    noteSeq: readonly SeqNote[];
}

// Hit leniency x from OD
export function sunnyHitLeniency(od: number): number {
    const x = 0.3 * ((64.5 - Math.ceil(od * 3)) / 500) ** 0.5;
    return Math.min(x, 0.6 * (x - 0.09) + 0.09);
}

// The reference algorithm on rate-scaled integer note times. Needs at least
// 2 notes, 1 <= keyCount <= 10 and lanes in [0, keyCount).
export function computeSunnyCore(
    input: readonly SunnyNoteInput[],
    keyCount: number,
    od: number,
): SunnyCoreResult {
    const K = keyCount;
    const x = sunnyHitLeniency(od);

    const noteSeq: SeqNote[] = input.map((n) => ({
        k: n.lane,
        h: n.head,
        t: n.tail,
        id: n.id,
    }));
    // Stable sort by (head, column) like note_seq.sort(key=(h, k))
    const order = noteSeq.map((_, i) => i);
    order.sort(
        (a, b) =>
            noteSeq[a].h - noteSeq[b].h || noteSeq[a].k - noteSeq[b].k || a - b,
    );
    const seq = order.map((i) => noteSeq[i]);

    const byColumn: SeqNote[][] = Array.from({ length: K }, () => []);
    for (const n of seq) byColumn[n.k].push(n);

    const lnSeq = seq.filter((n) => n.t >= 0);
    const tailSeq = lnSeq
        .map((n, i) => ({ n, i }))
        .sort((a, b) => a.n.t - b.n.t || a.i - b.i)
        .map((e) => e.n);

    let T = -Infinity;
    for (const n of seq) T = Math.max(T, n.h, n.t);
    T += 1;

    const { all, base, A } = getCorners(T, seq);

    const keyUsage = getKeyUsage(K, T, seq, base);
    const activeColumns: number[][] = new Array(base.length);
    for (let i = 0; i < base.length; i++) {
        const cols: number[] = [];
        for (let k = 0; k < K; k++) if (keyUsage[k][i]) cols.push(k);
        activeColumns[i] = cols;
    }

    const keyUsage400 = getKeyUsage400(K, T, seq, base);
    const anchor = computeAnchor(K, keyUsage400, base);

    const { deltaKs, Jbar: JbarBase } = computeJbar(K, x, byColumn, base);
    const Jbar = interpValues(all, base, JbarBase);

    const Xbar = interpValues(
        all,
        base,
        computeXbar(K, x, byColumn, activeColumns, base),
    );

    const lnRep = lnBodiesCountSparse(lnSeq, T);
    const Pbar = interpValues(
        all,
        base,
        computePbar(x, seq, lnRep, anchor, base),
    );

    const Abar = interpValues(
        all,
        A,
        computeAbar(K, activeColumns, deltaKs, A, base),
    );

    const Rbar = interpValues(all, base, computeRbar(x, byColumn, tailSeq, base));

    // C(s): notes within 500 ms; Ks: active columns (minimum 1)
    const hitTimes = seq.map((n) => n.h).sort((a, b) => a - b);
    const Cstep = new Float64Array(base.length);
    const KsStep = new Float64Array(base.length);
    for (let i = 0; i < base.length; i++) {
        const s = base[i];
        Cstep[i] = ssLeft(hitTimes, s + 500) - ssLeft(hitTimes, s - 500);
        KsStep[i] = Math.max(activeColumns[i].length, 1);
    }
    const C = stepInterp(all, base, Cstep);
    const Ks = stepInterp(all, base, KsStep);

    const n = all.length;
    const D = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const aKs = Abar[i] ** (3 / Ks[i]);
        const S =
            (0.4 * (aKs * Math.min(Jbar[i], 8 + 0.85 * Jbar[i])) ** 1.5 +
                (1 - 0.4) *
                    (Abar[i] ** (2 / 3) *
                        (0.8 * Pbar[i] + (Rbar[i] * 35) / (C[i] + 8))) **
                        1.5) **
            (2 / 3);
        const Tv = (aKs * Xbar[i]) / (Xbar[i] + S + 1);
        D[i] = 2.7 * S ** 0.5 * Tv ** 1.5 + S * 0.27;
    }

    const weights = new Float64Array(n);
    if (n >= 2) {
        for (let i = 0; i < n; i++) {
            const gap =
                i === 0
                    ? (all[1] - all[0]) / 2
                    : i === n - 1
                      ? (all[n - 1] - all[n - 2]) / 2
                      : (all[i + 1] - all[i - 1]) / 2;
            weights[i] = C[i] * gap;
        }
    }

    const sortedIdx = Array.from({ length: n }, (_, i) => i).sort(
        (a, b) => D[a] - D[b] || a - b,
    );
    const cum = new Float64Array(n);
    let running = 0;
    for (let i = 0; i < n; i++) {
        running += weights[sortedIdx[i]];
        cum[i] = running;
    }
    const total = running;
    const norm = cum.map((c) => c / total);
    const targets = [0.945, 0.935, 0.925, 0.915, 0.845, 0.835, 0.825, 0.815];
    const picked = targets.map(
        (p) => D[sortedIdx[Math.min(n - 1, ssLeft(norm, p))]],
    );
    const percentile93 = (picked[0] + picked[1] + picked[2] + picked[3]) / 4;
    const percentile83 = (picked[4] + picked[5] + picked[6] + picked[7]) / 4;

    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
        const w = weights[sortedIdx[i]];
        num += D[sortedIdx[i]] ** 5 * w;
        den += w;
    }
    const weightedMean = (num / den) ** (1 / 5);

    let sr =
        0.88 * percentile93 * 0.25 +
        0.94 * percentile83 * 0.2 +
        weightedMean * 0.55;
    sr = (sr ** 1.0 / 8 ** 1.0) * 8;

    let lnBonus = 0;
    for (const ln of lnSeq) lnBonus += Math.min(ln.t - ln.h, 1000) / 200;
    const totalNotes = seq.length + 0.5 * lnBonus;
    sr *= totalNotes / (totalNotes + 60);
    sr = rescaleHigh(sr);
    sr *= 0.975;

    return {
        sr,
        corners: all,
        D,
        Jbar,
        Xbar,
        Pbar,
        Rbar,
        Abar,
        weights,
        noteSeq: seq,
    };
}

// -----Hiro integration-----

// Applies the rate and floors to whole ms (DT/HT match the reference exactly)
function scaleTime(ms: number, rate: number): number {
    let v: number;
    if (Math.abs(rate - 1.5) < 1e-9) v = (ms * 2) / 3;
    else if (Math.abs(rate - 0.75) < 1e-9) v = (ms * 4) / 3;
    else if (Math.abs(rate - 1) < 1e-9) v = ms;
    else v = ms / rate;
    return Math.max(0, Math.floor(v));
}

export function buildSunnyInput(
    notes: readonly Note[],
    keyCount: number,
    rate: number,
): SunnyNoteInput[] {
    const out: SunnyNoteInput[] = [];
    for (const n of notes) {
        if (n.type === "mine" || n.lane < 0 || n.lane >= keyCount) continue;
        out.push({
            lane: n.lane,
            head: scaleTime(n.time, rate),
            tail: isHoldNote(n) ? scaleTime(n.release, rate) : -1,
            id: n.id,
        });
    }
    return out;
}

export interface SunnyOdResolution {
    od: number;
    source: "chart" | "default" | "custom";
}

export function resolveSunnyOd(
    chart: Chart,
    options: DifficultyCalcOptions,
): SunnyOdResolution {
    if (
        typeof options.odOverride === "number" &&
        Number.isFinite(options.odOverride)
    ) {
        return {
            od: Math.min(10, Math.max(0, options.odOverride)),
            source: "custom",
        };
    }
    const format = options.format ?? chartFormat(chart);
    const od = chart.difficulty?.od;
    if (format === "osu" && typeof od === "number" && Number.isFinite(od)) {
        return { od: Math.min(10, Math.max(0, od)), source: "chart" };
    }
    return { od: SUNNY_DEFAULT_OD, source: "default" };
}

function downsampleCurve(
    core: SunnyCoreResult,
    rate: number,
): AnalysisSeriesPoint[] {
    const { corners, D } = core;
    const n = corners.length;
    if (n === 0) return [];
    const tEnd = corners[n - 1];
    const bucketW = Math.max(1, tEnd / MAX_CURVE_POINTS);
    const points: AnalysisSeriesPoint[] = [];
    let bucket = -1;
    let bestIdx = -1;
    const flush = () => {
        if (bestIdx < 0) return;
        points.push({
            timeMs: Math.max(0, Math.round(corners[bestIdx] * rate)),
            value: D[bestIdx],
            label: `D ${D[bestIdx].toFixed(2)}`,
        });
    };
    for (let i = 0; i < n; i++) {
        const b = Math.min(MAX_CURVE_POINTS - 1, Math.floor(corners[i] / bucketW));
        if (b !== bucket) {
            flush();
            bucket = b;
            bestIdx = i;
        } else if (D[i] > D[bestIdx]) {
            bestIdx = i;
        }
    }
    flush();
    return points;
}

function weightedMeanOf(values: Float64Array, weights: Float64Array): number {
    let num = 0;
    let den = 0;
    for (let i = 0; i < values.length; i++) {
        num += values[i] * weights[i];
        den += weights[i];
    }
    return den > 0 ? num / den : 0;
}

function argExtreme(values: Float64Array, wantMax: boolean): number {
    let best = 0;
    for (let i = 1; i < values.length; i++) {
        if (wantMax ? values[i] > values[best] : values[i] < values[best]) {
            best = i;
        }
    }
    return best;
}

export function calculateSunnyDifficulty(
    chart: Chart,
    options: DifficultyCalcOptions,
): DifficultyReport {
    const rate = Math.min(3, Math.max(0.1, options.rate || 1));
    const keyCount = Math.max(1, chart.keyCount);

    if (keyCount > SUNNY_MAX_KEYS) {
        return unsupportedDifficultyReport(
            sunnyCalculator,
            rate,
            `Sunny's Star Rating only supports 1K–${SUNNY_MAX_KEYS}K charts; this chart is ${keyCount}K.`,
        );
    }

    const { od, source } = resolveSunnyOd(chart, options);
    const playable = playableChartNotes(chart);
    const input = buildSunnyInput(playable, keyCount, rate);
    if (input.length < 2) {
        return unsupportedDifficultyReport(
            sunnyCalculator,
            rate,
            "Sunny's Star Rating needs at least 2 playable notes.",
        );
    }

    const warnings: string[] = [];
    if (source === "default") {
        warnings.push(
            `Sunny's SR uses OD ${SUNNY_DEFAULT_OD} because this chart is not an osu! (.osu) chart.`,
        );
    }
    const used = new Uint8Array(keyCount);
    const stackKeys = new Set<string>();
    let stacked = 0;
    for (const n of input) {
        used[n.lane] = 1;
        const key = `${n.lane}:${n.head}`;
        if (stackKeys.has(key)) stacked++;
        else stackKeys.add(key);
    }
    const emptyCols: string[] = [];
    used.forEach((u, lane) => {
        if (!u) emptyCols.push(`K${lane + 1}`);
    });
    if (emptyCols.length > 0) {
        warnings.push(
            `Column(s) ${emptyCols.join(", ")} have no notes: the reference implementation cannot rate such charts, so Hiro treats them as idle columns.`,
        );
    }
    if (stacked > 0) {
        warnings.push(
            `${stacked} stacked note(s) (same column and time) are each counted by Sunny's algorithm.`,
        );
    }

    const core = computeSunnyCore(input, keyCount, od);
    const sr = core.sr;
    const n = core.corners.length;

    let peakIdx = 0;
    for (let i = 1; i < n; i++) if (core.D[i] > core.D[peakIdx]) peakIdx = i;
    const peakStrain = n > 0 ? core.D[peakIdx] : 0;
    const avgStrain = weightedMeanOf(core.D, core.weights);

    let firstTime = Infinity;
    let lastTime = 0;
    for (const nt of playable) {
        if (nt.time < firstTime) firstTime = nt.time;
        const end = noteEnd(nt);
        if (end > lastTime) lastTime = end;
    }
    const activeSec =
        Number.isFinite(firstTime) && lastTime > firstTime
            ? (lastTime - firstTime) / 1000 / rate
            : 1;
    const overallNps = playable.length / Math.max(0.5, activeSec);

    const toChartMs = (t: number) => Math.max(0, Math.round(t * rate));
    const component = (
        label: string,
        values: Float64Array,
        color: string,
    ): DifficultyBreakdownItem => {
        const mean = weightedMeanOf(values, core.weights);
        return {
            label,
            value: mean,
            valueLabel: mean.toFixed(2),
            color,
            timeMs: toChartMs(core.corners[argExtreme(values, true)]),
        };
    };
    const unevenness = (1 - weightedMeanOf(core.Abar, core.weights)) * 100;
    const breakdown: DifficultyBreakdownItem[] = [
        component("Jack", core.Jbar, "#f07a5a"),
        component("Cross-column", core.Xbar, "#5ab0f0"),
        component("Pressing", core.Pbar, "#8ad06a"),
        component("Release", core.Rbar, "#c58af0"),
        {
            label: "Unevenness",
            value: Math.max(0, unevenness),
            valueLabel: `${Math.max(0, unevenness).toFixed(1)}%`,
            color: "#f0c85a",
            timeMs: toChartMs(core.corners[argExtreme(core.Abar, false)]),
        },
    ];

    // Hardest 1 s windows (rate-scaled time), rated by their peak D
    const windowPeak = new Map<number, number>();
    for (let i = 0; i < n; i++) {
        const w = Math.floor(core.corners[i] / SECTION_LENGTH_MS);
        const prev = windowPeak.get(w);
        if (prev === undefined || core.D[i] > prev) windowPeak.set(w, core.D[i]);
    }
    const windowNotes = new Map<number, number[]>();
    for (const nt of core.noteSeq) {
        const w = Math.floor(nt.h / SECTION_LENGTH_MS);
        const list = windowNotes.get(w);
        if (list) list.push(nt.id);
        else windowNotes.set(w, [nt.id]);
    }
    const hardestSections: HardestSection[] = [...windowNotes.entries()]
        .map(([w, ids]) => ({ w, ids, strain: windowPeak.get(w) ?? 0 }))
        .filter((s) => s.strain > 0)
        .sort((a, b) => b.strain - a.strain || a.w - b.w)
        .slice(0, MAX_HARDEST_SECTIONS)
        .map((s) => ({
            startMs: toChartMs(s.w * SECTION_LENGTH_MS),
            endMs: toChartMs((s.w + 1) * SECTION_LENGTH_MS),
            strain: s.strain,
            noteCount: s.ids.length,
            noteIds: s.ids,
        }));

    const odHint =
        source === "chart"
            ? "From the .osu file"
            : source === "custom"
              ? "Custom override"
              : `Default (chart is not .osu)`;

    return {
        calculatorId: sunnyCalculator.id,
        calculatorName: sunnyCalculator.name,
        rating: Math.round(sr * 100) / 100,
        unit: "★",
        rate,
        overallNps,
        peakStrain,
        avgStrain,
        metrics: [
            {
                label: "Star Rating",
                value: `${sr.toFixed(2)}★`,
                hint: `Sunny's Star-Rating-Rebirth at ${rate.toFixed(2)}x`,
                accent: sr >= 6 ? "danger" : sr >= 4 ? "warn" : "accent",
            },
            {
                label: "Peak difficulty",
                value: peakStrain.toFixed(2),
                hint: `Highest local difficulty D(t) · density-weighted average ${avgStrain.toFixed(2)}`,
            },
            {
                label: "OD used",
                value: od.toFixed(1),
                hint: odHint,
                accent: source === "default" ? "warn" : "default",
            },
            {
                label: "Avg NPS",
                value: `${overallNps.toFixed(1)}/s`,
                hint: `Effective rate ${rate.toFixed(2)}x`,
            },
        ],
        breakdownTitle: "Skill components (density-weighted, click to jump)",
        breakdown,
        strainCurve: downsampleCurve(core, rate),
        strainMaxTimeMs: Math.max(1, lastTime),
        hardestSections,
        ...(warnings.length > 0 ? { warnings } : {}),
    };
}

export const sunnyCalculator: DifficultyCalculator = {
    id: "sunny",
    name: "Sunny's Star Rating (Star-Rating-Rebirth)",
    shortName: "Sunny's SR",
    unit: "★",
    description:
        "Port of [Crz]sunnyxxy's Star-Rating-Rebirth (github.com/sunnyxxy/Star-Rating-Rebirth): jack, cross-column, pressing, release and unevenness components combined into a density-weighted star rating.",
    supportedKeysLabel: `1K–${SUNNY_MAX_KEYS}K`,
    supports: (chart) => chart.keyCount >= 1 && chart.keyCount <= SUNNY_MAX_KEYS,
    workerSafe: true,
    compute: calculateSunnyDifficulty,
};
