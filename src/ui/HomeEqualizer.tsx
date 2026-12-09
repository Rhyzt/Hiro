import { useEffect, useRef } from "react";
import { ACCENT_HI_RGB } from "./theme";

interface HomeEqualizerProps {
    analyser: AnalyserNode | null;
    // False while nothing is audible; bars fall to zero and the loop stops
    active: boolean;
}

const BAR_WIDTH_PX = 2;
const BAR_PITCH_PX = 6;
// Visible range: most musical energy lives below ~8 kHz
const MIN_HZ = 35;
const MAX_HZ = 8000;
// High-frequency tilt so treble bars react as much as bass bars
const TILT_DB_PER_OCTAVE = 4;
const TILT_PIVOT_HZ = 200;

interface BandMap {
    count: number;
    startBin: Int32Array;
    endBin: Int32Array;
    // Fractional bin at the band center, or -1 when the band spans several
    // bins (averaged instead). Bands narrower than one bin interpolate
    // between neighbor bins so adjacent bass bars do not move as one block.
    centerBin: Float32Array;
    // Tilt boost expressed in byte units of getByteFrequencyData
    boost: Float32Array;
}

function buildBandMap(count: number, analyser: AnalyserNode): BandMap {
    const binCount = analyser.frequencyBinCount;
    const binHz = analyser.context.sampleRate / analyser.fftSize;
    const dbRange = Math.max(1, analyser.maxDecibels - analyser.minDecibels);
    const startBin = new Int32Array(count);
    const endBin = new Int32Array(count);
    const centerBin = new Float32Array(count);
    const boost = new Float32Array(count);
    const ratio = MAX_HZ / MIN_HZ;
    for (let k = 0; k < count; k++) {
        const f0 = MIN_HZ * Math.pow(ratio, k / count);
        const f1 = MIN_HZ * Math.pow(ratio, (k + 1) / count);
        const b0 = Math.min(binCount - 1, Math.floor(f0 / binHz));
        const b1 = Math.min(binCount, Math.max(b0 + 1, Math.ceil(f1 / binHz)));
        startBin[k] = b0;
        endBin[k] = b1;
        const center = Math.sqrt(f0 * f1);
        centerBin[k] =
            f1 - f0 < binHz
                ? Math.min(binCount - 1.001, Math.max(0, center / binHz))
                : -1;
        const tiltDb = Math.max(
            0,
            TILT_DB_PER_OCTAVE * Math.log2(center / TILT_PIVOT_HZ),
        );
        boost[k] = (tiltDb / dbRange) * 255;
    }
    return { count, startBin, endBin, centerBin, boost };
}

// Decorative mirrored thin-bar spectrum (bass in the center, treble towards
// both edges) drawn along the bottom of the Home screen
export function HomeEqualizer({ analyser, active }: HomeEqualizerProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;

        const data = analyser
            ? new Uint8Array(analyser.frequencyBinCount)
            : null;
        let levels = new Float32Array(0);
        let bands: BandMap | null = null;
        let gradient: CanvasGradient | null = null;
        let gradientHeight = 0;
        let raf = 0;

        function frame() {
            if (!canvas || !ctx) return;
            const dpr = window.devicePixelRatio || 1;
            const cssW = canvas.clientWidth;
            const cssH = canvas.clientHeight;
            const w = Math.max(1, Math.round(cssW * dpr));
            const h = Math.max(1, Math.round(cssH * dpr));
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
            }
            if (!gradient || gradientHeight !== h) {
                gradient = ctx.createLinearGradient(0, h, 0, 0);
                gradient.addColorStop(0, `rgba(${ACCENT_HI_RGB}, 0.8)`);
                gradient.addColorStop(1, `rgba(${ACCENT_HI_RGB}, 0)`);
                gradientHeight = h;
            }

            // Bars per side
            const half = Math.max(1, Math.floor(cssW / 2 / BAR_PITCH_PX));
            if (levels.length !== half) levels = new Float32Array(half);
            if (analyser && (!bands || bands.count !== half)) {
                bands = buildBandMap(half, analyser);
            }

            const listening =
                active && analyser !== null && data !== null && bands !== null;
            if (listening && analyser && data) {
                analyser.getByteFrequencyData(data);
            }

            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = gradient;
            const barW = Math.max(1, Math.round(BAR_WIDTH_PX * dpr));
            const centerX = (cssW / 2) * dpr;
            const pitch = BAR_PITCH_PX * dpr;
            let anyVisible = false;

            for (let k = 0; k < half; k++) {
                let target = 0;
                if (listening && data && bands) {
                    let avg: number;
                    const c = bands.centerBin[k];
                    if (c >= 0) {
                        const lo = Math.floor(c);
                        const t = c - lo;
                        avg = data[lo] * (1 - t) + data[lo + 1] * t;
                    } else {
                        const b0 = bands.startBin[k];
                        const b1 = bands.endBin[k];
                        let sum = 0;
                        for (let b = b0; b < b1; b++) sum += data[b];
                        avg = sum / Math.max(1, b1 - b0);
                    }
                    // Silent bins stay silent; the tilt only lifts real signal
                    const lifted = avg > 0 ? avg + bands.boost[k] : 0;
                    target = Math.pow(Math.min(1, lifted / 255), 1.6);
                }
                const prev = levels[k];
                const next =
                    target > prev ? prev + (target - prev) * 0.55 : prev * 0.9;
                levels[k] = next < 0.003 ? 0 : next;
                if (levels[k] === 0) continue;
                anyVisible = true;
                const barH = Math.max(1, levels[k] * h);
                // The two center bars keep the same gap as any other pair
                const offset = (pitch - barW) / 2 + k * pitch;
                ctx.fillRect(
                    Math.round(centerX + offset),
                    h - barH,
                    barW,
                    barH,
                );
                ctx.fillRect(
                    Math.round(centerX - offset - barW),
                    h - barH,
                    barW,
                    barH,
                );
            }

            raf = listening || anyVisible ? requestAnimationFrame(frame) : 0;
        }

        raf = requestAnimationFrame(frame);
        return () => {
            if (raf) cancelAnimationFrame(raf);
        };
    }, [analyser, active]);

    return (
        <canvas className="home-equalizer" ref={canvasRef} aria-hidden="true" />
    );
}
