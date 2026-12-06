export interface BpmCandidate {
    bpm: number;
    roundedBpm: number;
    confidence: number; // 0..100
    offsetMs: number; // chart-time ms of the first audible beat in the analyzed range
}

export interface BpmDetectionResult {
    candidates: BpmCandidate[];
    analyzedStartMs: number;
    analyzedEndMs: number;
    scope: "full" | "selection";
}

export interface BpmDetectOptions {
    minBpm?: number;
    maxBpm?: number;
    startMs?: number; // chart time ms (optional selection start)
    endMs?: number; // chart time ms (optional selection end)
    audioOffsetMs?: number; // player.audioOffsetMs (bufferMs = chartMs + audioOffsetMs)
    maxAnalysisSec?: number;
    maxCandidates?: number;
}

const DEFAULT_MIN_BPM = 70;
const DEFAULT_MAX_BPM = 240;
const DEFAULT_MAX_ANALYSIS_SEC = 120;
const DEFAULT_MAX_CANDIDATES = 4;
const TARGET_DS_RATE = 11025;
const ENV_HOP_SEC = 0.005; // ~200 Hz onset envelope
const MIN_AUDIO_MS = 1500;

export function mixAudioBufferToMono(
    buffer: AudioBuffer,
    startSample: number = 0,
    endSample: number = buffer.length,
): Float32Array {
    const s0 = Math.max(0, Math.min(buffer.length, Math.floor(startSample)));
    const s1 = Math.max(s0, Math.min(buffer.length, Math.ceil(endSample)));
    const len = s1 - s0;
    const mono = new Float32Array(len);
    const chCount = buffer.numberOfChannels;
    if (len === 0 || chCount === 0) return mono;

    if (chCount === 1) {
        mono.set(buffer.getChannelData(0).subarray(s0, s1));
        return mono;
    }

    const scale = 1 / chCount;
    for (let c = 0; c < chCount; c++) {
        const ch = buffer.getChannelData(c);
        for (let i = 0; i < len; i++) {
            mono[i] += ch[s0 + i] * scale;
        }
    }
    return mono;
}

function findFirstActiveSample(
    mono: Float32Array,
    sampleRate: number,
    s0: number,
    s1: number,
): number {
    const blockSize = Math.max(1, Math.round(sampleRate * 0.05));
    let maxRms = 0;
    for (let i = s0; i < s1; i += blockSize) {
        const end = Math.min(s1, i + blockSize);
        let sum = 0;
        for (let j = i; j < end; j++) {
            sum += mono[j] * mono[j];
        }
        const rms = Math.sqrt(sum / Math.max(1, end - i));
        if (rms > maxRms) maxRms = rms;
    }
    if (maxRms < 1e-4) return s0;

    const thresh = maxRms * 0.05;
    for (let i = s0; i < s1; i += blockSize) {
        const end = Math.min(s1, i + blockSize);
        let sum = 0;
        for (let j = i; j < end; j++) {
            sum += mono[j] * mono[j];
        }
        if (Math.sqrt(sum / Math.max(1, end - i)) >= thresh) {
            const margin = Math.round(sampleRate * 0.2);
            return Math.max(s0, i - margin);
        }
    }
    return s0;
}

interface OnsetFeatures {
    onset: Float32Array;
    beatEnv: Float32Array;
    frameRms: Float32Array;
    envRate: number;
    maxRms: number;
    maxBeatEnv: number;
}

function extractOnsetFeatures(
    mono: Float32Array,
    sampleRate: number,
    s0: number,
    s1: number,
): OnsetFeatures | null {
    const decim = Math.max(1, Math.round(sampleRate / TARGET_DS_RATE));
    const dsRate = sampleRate / decim;
    const hop = Math.max(1, Math.round(dsRate * ENV_HOP_SEC));
    const envRate = dsRate / hop;

    const dsLen = Math.floor((s1 - s0) / decim);
    const numFrames = Math.floor(dsLen / hop);
    if (numFrames < 100) return null;

    const onset = new Float32Array(numFrames);
    const beatEnv = new Float32Array(numFrames);
    const frameRms = new Float32Array(numFrames);

    // Lightweight 1-pole crossover splitting into low (<200 Hz), mid (200-2500 Hz), high (>2500 Hz)
    const alphaLow = 1 - Math.exp((-2 * Math.PI * 200) / dsRate);
    const alphaMid = 1 - Math.exp((-2 * Math.PI * 2500) / dsRate);
    let lpLow = 0;
    let lpMid = 0;
    let prevLow = 0;
    let prevMid = 0;
    let prevHigh = 0;
    let maxRms = 0;

    const invDecim = 1 / decim;
    const invHop = 1 / hop;
    let srcIdx = s0;

    for (let f = 0; f < numFrames; f++) {
        let sumTotal = 0;
        let sumLow = 0;
        let sumMid = 0;
        let sumHigh = 0;

        for (let k = 0; k < hop; k++) {
            let x = 0;
            for (let d = 0; d < decim; d++) {
                x += mono[srcIdx++];
            }
            x *= invDecim;

            lpLow += alphaLow * (x - lpLow);
            lpMid += alphaMid * (x - lpMid);

            const low = lpLow;
            const mid = lpMid - lpLow;
            const high = x - lpMid;

            sumTotal += x * x;
            sumLow += low * low;
            sumMid += mid * mid;
            sumHigh += high * high;
        }

        const rms = Math.sqrt(sumTotal * invHop);
        frameRms[f] = rms;
        if (rms > maxRms) maxRms = rms;

        const eLow = Math.log1p(120 * Math.sqrt(sumLow * invHop));
        const eMid = Math.log1p(120 * Math.sqrt(sumMid * invHop));
        const eHigh = Math.log1p(120 * Math.sqrt(sumHigh * invHop));

        const dLow = Math.max(0, eLow - prevLow);
        const dMid = Math.max(0, eMid - prevMid);
        const dHigh = Math.max(0, eHigh - prevHigh);

        prevLow = eLow;
        prevMid = eMid;
        prevHigh = eHigh;

        onset[f] = 0.5 * dLow + 0.35 * dMid + 0.15 * dHigh;
        beatEnv[f] = 0.65 * dLow + 0.3 * dMid + 0.05 * dHigh;
    }

    if (maxRms < 1e-5) return null;

    // Adaptive local-mean subtraction sharpens percussive transients against sustained pads
    const prefix = new Float64Array(numFrames + 1);
    for (let i = 0; i < numFrames; i++) {
        prefix[i + 1] = prefix[i] + onset[i];
    }

    const halfWin = Math.max(6, Math.round(0.075 * envRate));
    let maxOnset = 0;
    for (let i = 0; i < numFrames; i++) {
        const lo = Math.max(0, i - halfWin);
        const hi = Math.min(numFrames, i + halfWin + 1);
        const mean = (prefix[hi] - prefix[lo]) / (hi - lo);
        const val = Math.max(0, onset[i] - mean * 1.05);
        onset[i] = val;
        if (val > maxOnset) maxOnset = val;
    }

    if (maxOnset < 1e-6) return null;

    const invMaxOnset = 1 / maxOnset;
    let maxBeatEnv = 0;
    for (let i = 0; i < numFrames; i++) {
        onset[i] *= invMaxOnset;
        if (beatEnv[i] > maxBeatEnv) maxBeatEnv = beatEnv[i];
    }

    return { onset, beatEnv, frameRms, envRate, maxRms, maxBeatEnv };
}

function tempoPrior(bpm: number): number {
    // Mild log-normal preference centered around 135 BPM to break pure octave ties
    const oct = Math.log2(Math.max(20, bpm) / 135);
    return 0.82 + 0.18 * Math.exp(-0.5 * (oct / 0.55) * (oct / 0.55));
}

interface PhaseFoldResult {
    peak: number;
    mean: number;
    phaseFrames: number;
}

function evaluatePhaseFold(
    env: Float32Array,
    periodFrames: number,
    bins: number,
): PhaseFoldResult {
    const hist = new Float64Array(bins);
    const invPeriod = 1 / periodFrames;

    for (let f = 0; f < env.length; f++) {
        const v = env[f];
        if (v <= 0) continue;
        const frac = (f * invPeriod) % 1;
        const pos = frac * bins;
        const b0 = Math.floor(pos) % bins;
        const b1 = (b0 + 1) % bins;
        const w1 = pos - Math.floor(pos);
        hist[b0] += v * (1 - w1);
        hist[b1] += v * w1;
    }

    // Small circular smoothing kernel absorbs minor micro-timing jitter
    const smoothed = new Float64Array(bins);
    let total = 0;
    let bestBin = 0;
    let bestVal = -1;

    for (let b = 0; b < bins; b++) {
        const prev = hist[(b - 1 + bins) % bins];
        const cur = hist[b];
        const next = hist[(b + 1) % bins];
        const s = 0.25 * prev + 0.5 * cur + 0.25 * next;
        smoothed[b] = s;
        total += s;
        if (s > bestVal) {
            bestVal = s;
            bestBin = b;
        }
    }

    // Parabolic sub-bin interpolation around the best phase peak
    const yL = smoothed[(bestBin - 1 + bins) % bins];
    const yC = smoothed[bestBin];
    const yR = smoothed[(bestBin + 1) % bins];
    const denom = yL - 2 * yC + yR;
    let delta = 0;
    if (Math.abs(denom) > 1e-12) {
        delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
    }

    const wrappedBin = (((bestBin + delta) % bins) + bins) % bins;
    return {
        peak: bestVal,
        mean: total / bins,
        phaseFrames: (wrappedBin / bins) * periodFrames,
    };
}

function estimateFirstBeatBufMs(
    features: OnsetFeatures,
    bufStartMs: number,
    bpm: number,
): number {
    const { beatEnv, frameRms, envRate, maxRms, maxBeatEnv } = features;
    const periodFrames = (60 / bpm) * envRate;
    const periodMs = 60000 / bpm;
    const fold = evaluatePhaseFold(beatEnv, periodFrames, 128);

    const frameMs = 1000 / envRate;
    let phaseMs = fold.phaseFrames * frameMs;
    // Handle wraparound when the true first beat sits right at bufStartMs (0 ms)
    if (phaseMs > periodMs * 0.85 && periodMs - phaseMs <= 18) {
        phaseMs -= periodMs;
    }

    const rmsThresh = maxRms * 0.03;
    const envThresh = maxBeatEnv * 0.08;
    const halfSearchFrames = Math.max(2, Math.round(0.03 * envRate));
    const maxBeats = Math.ceil(beatEnv.length / periodFrames);

    for (let k = 0; k < maxBeats; k++) {
        const relMs = phaseMs + k * periodMs;
        if (relMs < -15) continue;
        const centerFrame = Math.round(relMs / frameMs);
        if (centerFrame >= beatEnv.length) break;

        let localRms = 0;
        let localEnv = 0;
        const lo = Math.max(0, centerFrame - halfSearchFrames);
        const hi = Math.min(beatEnv.length - 1, centerFrame + halfSearchFrames);
        for (let f = lo; f <= hi; f++) {
            if (frameRms[f] > localRms) localRms = frameRms[f];
            if (beatEnv[f] > localEnv) localEnv = beatEnv[f];
        }

        if (localRms >= rmsThresh && localEnv >= envThresh) {
            return Math.max(0, bufStartMs + relMs);
        }
    }

    return Math.max(0, bufStartMs + Math.max(0, phaseMs));
}

export function detectBpmFromPcm(
    mono: Float32Array,
    sampleRate: number,
    opts?: BpmDetectOptions,
): BpmDetectionResult {
    const minBpm = Math.max(40, opts?.minBpm ?? DEFAULT_MIN_BPM);
    const maxBpm = Math.min(
        360,
        Math.max(minBpm + 10, opts?.maxBpm ?? DEFAULT_MAX_BPM),
    );
    const audioOffsetMs = opts?.audioOffsetMs ?? 0;
    const maxAnalysisSec = Math.max(
        10,
        opts?.maxAnalysisSec ?? DEFAULT_MAX_ANALYSIS_SEC,
    );
    const maxCandidates = Math.max(
        1,
        opts?.maxCandidates ?? DEFAULT_MAX_CANDIDATES,
    );

    const hasRange = opts?.startMs !== undefined && opts?.endMs !== undefined;
    const scope: "full" | "selection" = hasRange ? "selection" : "full";
    const totalBufferMs =
        sampleRate > 0 ? (mono.length / sampleRate) * 1000 : 0;

    if (sampleRate <= 0 || mono.length === 0 || totalBufferMs < MIN_AUDIO_MS) {
        return {
            candidates: [],
            analyzedStartMs: opts?.startMs ?? 0,
            analyzedEndMs: opts?.endMs ?? totalBufferMs,
            scope,
        };
    }

    let bufStartMs = hasRange
        ? Math.max(0, (opts.startMs as number) + audioOffsetMs)
        : 0;
    let bufEndMs = hasRange
        ? Math.min(totalBufferMs, (opts.endMs as number) + audioOffsetMs)
        : totalBufferMs;

    if (bufEndMs - bufStartMs < MIN_AUDIO_MS) {
        return {
            candidates: [],
            analyzedStartMs: bufStartMs - audioOffsetMs,
            analyzedEndMs: bufEndMs - audioOffsetMs,
            scope,
        };
    }

    let s0 = Math.floor((bufStartMs / 1000) * sampleRate);
    let s1 = Math.min(mono.length, Math.ceil((bufEndMs / 1000) * sampleRate));

    // Cap analysis span on very long tracks while starting at the first active audio
    const maxSamples = Math.round(maxAnalysisSec * sampleRate);
    if (s1 - s0 > maxSamples) {
        if (!hasRange) {
            s0 = findFirstActiveSample(mono, sampleRate, s0, s1);
            bufStartMs = (s0 / sampleRate) * 1000;
        }
        s1 = Math.min(s1, s0 + maxSamples);
        bufEndMs = (s1 / sampleRate) * 1000;
    }

    const features = extractOnsetFeatures(mono, sampleRate, s0, s1);
    if (!features) {
        return {
            candidates: [],
            analyzedStartMs: Math.round(bufStartMs - audioOffsetMs),
            analyzedEndMs: Math.round(bufEndMs - audioOffsetMs),
            scope,
        };
    }

    const { onset, envRate } = features;
    const n = onset.length;

    const minLag = Math.max(4, Math.floor((60 / (maxBpm + 20)) * envRate));
    const maxBaseLag = Math.min(
        Math.floor(n * 0.45),
        Math.ceil((60 / Math.max(40, minBpm - 10)) * envRate),
    );
    const maxAcfLag = Math.min(Math.floor(n * 0.55), maxBaseLag * 4 + 2);

    if (maxBaseLag <= minLag + 2) {
        return {
            candidates: [],
            analyzedStartMs: Math.round(bufStartMs - audioOffsetMs),
            analyzedEndMs: Math.round(bufEndMs - audioOffsetMs),
            scope,
        };
    }

    // Zero-lag energy for normalization
    let acf0 = 0;
    for (let i = 0; i < n; i++) {
        acf0 += onset[i] * onset[i];
    }
    acf0 /= n;

    // Sparse autocorrelation cache (computes only lags needed by comb + interpolation)
    const acfCache = new Float64Array(maxAcfLag + 2);
    const acfComputed = new Uint8Array(maxAcfLag + 2);

    const getAcf = (lag: number): number => {
        if (lag <= 0 || lag > maxAcfLag) return 0;
        if (acfComputed[lag]) return acfCache[lag];
        let sum = 0;
        const limit = n - lag;
        for (let i = 0; i < limit; i++) {
            sum += onset[i] * onset[i + lag];
        }
        const val = limit > 0 ? sum / limit : 0;
        acfCache[lag] = val;
        acfComputed[lag] = 1;
        return val;
    };

    const getAcfInterp = (lagFloat: number): number => {
        const lo = Math.floor(lagFloat);
        if (lo <= 0 || lo + 1 > maxAcfLag) return getAcf(Math.round(lagFloat));
        const frac = lagFloat - lo;
        return getAcf(lo) * (1 - frac) + getAcf(lo + 1) * frac;
    };

    const combAcfAt = (lagFloat: number): number => {
        const weights = [1.0, 0.75, 0.45, 0.35];
        let num = 0;
        let den = 0;
        for (let m = 1; m <= weights.length; m++) {
            const harmonicLag = lagFloat * m;
            if (harmonicLag > maxAcfLag) break;
            num += weights[m - 1] * getAcfInterp(harmonicLag);
            den += weights[m - 1];
        }
        return den > 0 ? num / den : 0;
    };

    // Pass 1: coarse comb scan across integer lags
    const combScores = new Float64Array(maxBaseLag + 2);
    for (let lag = minLag; lag <= maxBaseLag; lag++) {
        const bpm = (60 * envRate) / lag;
        combScores[lag] = combAcfAt(lag) * tempoPrior(bpm);
    }

    const coarsePeaks: { bpm: number; score: number }[] = [];
    for (let lag = minLag + 1; lag < maxBaseLag; lag++) {
        const s = combScores[lag];
        if (s > combScores[lag - 1] && s >= combScores[lag + 1] && s > 0) {
            const bpm = (60 * envRate) / lag;
            if (bpm >= minBpm && bpm <= maxBpm) {
                coarsePeaks.push({ bpm, score: s });
            }
        }
    }
    coarsePeaks.sort((a, b) => b.score - a.score);

    // Collect distinct coarse seeds plus their half/double octaves
    const seedBpms: number[] = [];
    const addSeed = (bpm: number) => {
        if (bpm < minBpm || bpm > maxBpm) return;
        if (
            seedBpms.some((existing) => Math.abs(existing - bpm) / bpm < 0.025)
        ) {
            return;
        }
        seedBpms.push(bpm);
    };

    for (const p of coarsePeaks.slice(0, 8)) {
        addSeed(p.bpm);
        addSeed(p.bpm * 2);
        addSeed(p.bpm / 2);
    }

    if (seedBpms.length === 0) {
        return {
            candidates: [],
            analyzedStartMs: Math.round(bufStartMs - audioOffsetMs),
            analyzedEndMs: Math.round(bufEndMs - audioOffsetMs),
            scope,
        };
    }

    // Pass 2: fine phase-folding refinement around each seed
    const scoreFineBpm = (
        bpm: number,
    ): {
        totalScore: number;
        acfRatio: number;
        phaseRatio: number;
    } => {
        const periodFrames = (60 / bpm) * envRate;
        const fold = evaluatePhaseFold(onset, periodFrames, 64);
        const directAcf = getAcfInterp(periodFrames);
        const harmonicAcf = combAcfAt(periodFrames);
        // Combining direct lag ACF with harmonic comb prevents double-time false ties
        const acfStrength = 0.65 * directAcf + 0.35 * harmonicAcf;
        const acfRatio = acf0 > 1e-9 ? Math.max(0, directAcf / acf0) : 0;
        const phaseRatio = fold.mean > 1e-9 ? fold.peak / fold.mean : 0;
        const totalScore =
            fold.peak * (acfStrength + 0.015 * acf0) * tempoPrior(bpm);
        return { totalScore, acfRatio, phaseRatio };
    };

    interface RefinedCandidate {
        bpm: number;
        totalScore: number;
        acfRatio: number;
        phaseRatio: number;
    }

    const refined: RefinedCandidate[] = [];
    for (const seed of seedBpms) {
        // Medium grid: ±2.5 BPM in 0.2 BPM steps
        let bestBpm = seed;
        let bestEval = scoreFineBpm(seed);
        const lo1 = Math.max(minBpm, seed - 2.5);
        const hi1 = Math.min(maxBpm, seed + 2.5);
        for (let b = lo1; b <= hi1 + 1e-6; b += 0.2) {
            const ev = scoreFineBpm(b);
            if (ev.totalScore > bestEval.totalScore) {
                bestEval = ev;
                bestBpm = b;
            }
        }

        // Ultra-fine grid: ±0.35 BPM in 0.025 BPM steps
        const center = bestBpm;
        const lo2 = Math.max(minBpm, center - 0.35);
        const hi2 = Math.min(maxBpm, center + 0.35);
        for (let b = lo2; b <= hi2 + 1e-6; b += 0.025) {
            const ev = scoreFineBpm(b);
            if (ev.totalScore > bestEval.totalScore) {
                bestEval = ev;
                bestBpm = b;
            }
        }

        // Check exact integer BPM if very close (avoids 140.02 when true tempo is 140)
        const nearestInt = Math.round(bestBpm);
        if (
            nearestInt >= minBpm &&
            nearestInt <= maxBpm &&
            Math.abs(nearestInt - bestBpm) <= 0.12
        ) {
            const intEval = scoreFineBpm(nearestInt);
            if (intEval.totalScore >= bestEval.totalScore * 0.992) {
                bestBpm = nearestInt;
                bestEval = intEval;
            }
        }

        refined.push({
            bpm: Math.round(bestBpm * 100) / 100,
            ...bestEval,
        });
    }

    refined.sort((a, b) => b.totalScore - a.totalScore);

    // Deduplicate candidates that converged to the same BPM (within 1.5%)
    const unique: RefinedCandidate[] = [];
    for (const cand of refined) {
        if (
            unique.some(
                (u) => Math.abs(u.bpm - cand.bpm) / Math.max(1, u.bpm) < 0.015,
            )
        ) {
            continue;
        }
        unique.push(cand);
        if (unique.length >= maxCandidates) break;
    }

    const topScore = unique[0]?.totalScore ?? 1;
    const candidates: BpmCandidate[] = unique.map((c, idx) => {
        const rel = topScore > 0 ? c.totalScore / topScore : 0;
        const absStrength =
            0.55 * Math.min(1, c.acfRatio / 0.4) +
            0.45 * Math.min(1, Math.max(0, c.phaseRatio - 1.1) / 3.5);
        const blended =
            idx === 0 ? absStrength : absStrength * (0.4 + 0.6 * rel);
        const confidence = Math.round(Math.min(99, Math.max(5, blended * 100)));
        const firstBeatBufMs = estimateFirstBeatBufMs(
            features,
            bufStartMs,
            c.bpm,
        );
        return {
            bpm: c.bpm,
            roundedBpm: Math.round(c.bpm),
            confidence,
            offsetMs: Math.round(firstBeatBufMs - audioOffsetMs),
        };
    });

    return {
        candidates,
        analyzedStartMs: Math.round(bufStartMs - audioOffsetMs),
        analyzedEndMs: Math.round(bufEndMs - audioOffsetMs),
        scope,
    };
}

export function detectBpmFromAudioBuffer(
    buffer: AudioBuffer,
    opts?: BpmDetectOptions,
): BpmDetectionResult {
    const audioOffsetMs = opts?.audioOffsetMs ?? 0;
    const hasRange = opts?.startMs !== undefined && opts?.endMs !== undefined;
    if (hasRange) {
        const s0 = Math.max(
            0,
            Math.floor(
                (((opts.startMs as number) + audioOffsetMs) / 1000) *
                    buffer.sampleRate,
            ),
        );
        const s1 = Math.min(
            buffer.length,
            Math.ceil(
                (((opts.endMs as number) + audioOffsetMs) / 1000) *
                    buffer.sampleRate,
            ),
        );
        const slice = mixAudioBufferToMono(buffer, s0, s1);
        const sliceStartBufMs = (s0 / buffer.sampleRate) * 1000;
        const res = detectBpmFromPcm(slice, buffer.sampleRate, {
            ...opts,
            startMs: undefined,
            endMs: undefined,
            audioOffsetMs: 0,
        });
        return {
            scope: "selection",
            analyzedStartMs: Math.round(sliceStartBufMs - audioOffsetMs),
            analyzedEndMs: Math.round(
                sliceStartBufMs +
                    (slice.length / buffer.sampleRate) * 1000 -
                    audioOffsetMs,
            ),
            candidates: res.candidates.map((c) => ({
                ...c,
                offsetMs: Math.round(
                    sliceStartBufMs + c.offsetMs - audioOffsetMs,
                ),
            })),
        };
    }

    const mono = mixAudioBufferToMono(buffer);
    return detectBpmFromPcm(mono, buffer.sampleRate, opts);
}
