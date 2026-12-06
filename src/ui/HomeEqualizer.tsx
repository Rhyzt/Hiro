import { useEffect, useRef } from "react";

interface HomeEqualizerProps {
    analyser: AnalyserNode | null;
    // False while nothing is audible; bars fall to zero and the loop stops
    active: boolean;
}

const BAR_WIDTH_PX = 2;
const BAR_PITCH_PX = 6;
// Upper bins carry little energy in most songs; skip them
const USABLE_BIN_RATIO = 0.7;

// Decorative thin-bar spectrum drawn along the bottom of the Home screen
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
                gradient.addColorStop(0, "rgba(124, 155, 240, 0.75)");
                gradient.addColorStop(1, "rgba(124, 155, 240, 0)");
                gradientHeight = h;
            }

            const count = Math.max(1, Math.floor(cssW / BAR_PITCH_PX));
            if (levels.length !== count) levels = new Float32Array(count);

            const listening = active && analyser !== null && data !== null;
            if (listening && analyser && data) {
                analyser.getByteFrequencyData(data);
            }
            const bins = data ? Math.floor(data.length * USABLE_BIN_RATIO) : 0;

            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = gradient;
            const barW = Math.max(1, Math.round(BAR_WIDTH_PX * dpr));
            let anyVisible = false;

            for (let i = 0; i < count; i++) {
                let target = 0;
                if (listening && data && bins > 1) {
                    // Log-spaced bins give bass and mids more bars
                    const b0 = Math.floor(Math.pow(bins, i / count));
                    const b1 = Math.max(
                        b0 + 1,
                        Math.floor(Math.pow(bins, (i + 1) / count)),
                    );
                    let sum = 0;
                    for (let b = b0; b < b1; b++) sum += data[b];
                    target = Math.pow(sum / (b1 - b0) / 255, 1.6);
                }
                const prev = levels[i];
                const next =
                    target > prev ? prev + (target - prev) * 0.55 : prev * 0.9;
                levels[i] = next < 0.003 ? 0 : next;
                if (levels[i] === 0) continue;
                anyVisible = true;
                const barH = Math.max(1, levels[i] * h);
                const x = Math.round(i * BAR_PITCH_PX * dpr);
                ctx.fillRect(x, h - barH, barW, barH);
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
