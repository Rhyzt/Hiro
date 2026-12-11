// Soft clipper for the final audio output (music, hitsounds, metronome).
// Linear (bit-exact) up to the knee; above it the level bends smoothly
// towards full scale instead of hard clipping. Used as a WaveShaper curve,
// which has no lookahead, so nothing is delayed (a DynamicsCompressor
// limiter would delay the whole output by its fixed 6 ms lookahead).

// Level (0..1) where the curve stops being linear (about -0.45 dBFS)
export const SOFT_CLIP_KNEE = 0.95;
// Input range the curve covers: louder input is held at full scale
export const SOFT_CLIP_HEADROOM = 4;
// Odd, so input 0 maps exactly to the middle point
export const SOFT_CLIP_CURVE_SIZE = 16385;

export function softClip(x: number, knee: number = SOFT_CLIP_KNEE): number {
    const a = Math.abs(x);
    if (a <= knee) return x;
    const room = 1 - knee;
    const y = knee + room * Math.tanh((a - knee) / room);
    return x < 0 ? -y : y;
}

// WaveShaper curve for an input pre-scaled by 1 / headroom: index i maps the
// scaled input -1..1 to softClip(x * headroom)
export function softClipCurve(
    size: number = SOFT_CLIP_CURVE_SIZE,
    headroom: number = SOFT_CLIP_HEADROOM,
    knee: number = SOFT_CLIP_KNEE,
): Float32Array {
    const curve = new Float32Array(size);
    for (let i = 0; i < size; i++) {
        const scaled = (i / (size - 1)) * 2 - 1;
        curve[i] = softClip(scaled * headroom, knee);
    }
    return curve;
}
