export interface DecodeLagEstimate {
    // Positive = `b` plays the same content later than `a`
    lagMs: number;
    // Normalized correlation at that lag (1 = identical shape)
    score: number;
}

export interface DecodeLagOptions {
    maxLagMs?: number;
    windowMs?: number;
}

const COARSE_RATE_HZ = 6000;
const SILENCE_THRESHOLD = 0.02;

function firstAudible(samples: Float32Array): number {
    for (let i = 0; i < samples.length; i++) {
        if (Math.abs(samples[i]) > SILENCE_THRESHOLD) return i;
    }
    return 0;
}

// Normalized correlation of a[start..start+len) against b shifted by `lag` samples
function correlationAt(
    a: Float32Array,
    b: Float32Array,
    start: number,
    len: number,
    lag: number,
): number {
    let dot = 0;
    let energyA = 0;
    let energyB = 0;
    for (let i = start; i < start + len; i++) {
        const j = i + lag;
        if (i >= a.length || j < 0 || j >= b.length) continue;
        const x = a[i];
        const y = b[j];
        dot += x * y;
        energyA += x * x;
        energyB += y * y;
    }
    const norm = Math.sqrt(energyA * energyB);
    return norm > 1e-12 ? dot / norm : 0;
}

function decimate(samples: Float32Array, factor: number): Float32Array {
    if (factor <= 1) return samples;
    const out = new Float32Array(Math.floor(samples.length / factor));
    for (let i = 0; i < out.length; i++) {
        let sum = 0;
        for (let k = 0; k < factor; k++) sum += samples[i * factor + k];
        out[i] = sum / factor;
    }
    return out;
}

// Estimates how much later `b` plays the same audio than `a` (both mono-compared at the
// same sample rate). Used to check that two decoders place the song on the same timeline.
export function estimateDecodeLagMs(
    a: Float32Array,
    b: Float32Array,
    sampleRate: number,
    options: DecodeLagOptions = {},
): DecodeLagEstimate {
    const maxLagMs = options.maxLagMs ?? 100;
    const windowMs = options.windowMs ?? 2000;
    const windowLen = Math.round((windowMs / 1000) * sampleRate);

    // Coarse search on a decimated copy, then a sample-exact refinement
    const factor = Math.max(1, Math.round(sampleRate / COARSE_RATE_HZ));
    const maxCoarseLag = Math.ceil(((maxLagMs / 1000) * sampleRate) / factor);
    const margin = maxCoarseLag * factor;
    // Leave room before the window so negative lags can be searched in `b`
    const start = Math.max(firstAudible(a), margin);
    const coarseA = decimate(a.subarray(start, start + windowLen), factor);
    const coarseB = decimate(
        b.subarray(start - margin, start + windowLen + margin),
        factor,
    );
    let bestCoarse = 0;
    let bestCoarseScore = -Infinity;
    for (let lag = -maxCoarseLag; lag <= maxCoarseLag; lag++) {
        // coarseB begins `maxCoarseLag` bins before the window, hence the shift
        const score = correlationAt(
            coarseA,
            coarseB,
            0,
            coarseA.length,
            lag + maxCoarseLag,
        );
        if (score > bestCoarseScore) {
            bestCoarseScore = score;
            bestCoarse = lag;
        }
    }

    let bestLag = bestCoarse * factor;
    let bestScore = -Infinity;
    for (let lag = bestCoarse * factor - factor; lag <= bestCoarse * factor + factor; lag++) {
        const score = correlationAt(a, b, start, windowLen, lag);
        if (score > bestScore) {
            bestScore = score;
            bestLag = lag;
        }
    }

    return { lagMs: (bestLag / sampleRate) * 1000, score: bestScore };
}
