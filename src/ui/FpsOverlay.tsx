import { useEffect, useState } from "react";
import { FpsTracker, type FpsSnapshot } from "../core/fps";

interface FpsOverlayProps {
    enabled: boolean;
}

const EMPTY_SNAPSHOT: FpsSnapshot = {
    fps: 0,
    avgMs: 0,
    low1PctFps: 0,
    maxMs: 0,
    sampleCount: 0,
};

export function FpsOverlay({ enabled }: FpsOverlayProps) {
    const [snap, setSnap] = useState<FpsSnapshot>(EMPTY_SNAPSHOT);

    useEffect(() => {
        if (!enabled) return;
        const tracker = new FpsTracker(500);
        let lastUiUpdate = performance.now();
        let rafId = 0;

        const step = (nowMs: number) => {
            tracker.record(nowMs);
            if (nowMs - lastUiUpdate >= 150) {
                lastUiUpdate = nowMs;
                setSnap(tracker.snapshot());
            }
            rafId = window.requestAnimationFrame(step);
        };

        rafId = window.requestAnimationFrame(step);

        return () => {
            window.cancelAnimationFrame(rafId);
            setSnap(EMPTY_SNAPSHOT);
        };
    }, [enabled]);

    if (!enabled) return null;

    const fpsRounded = Math.round(snap.fps);
    const lowRounded = Math.round(snap.low1PctFps);
    const fpsColor =
        snap.sampleCount === 0
            ? "#9aa5b1"
            : fpsRounded >= 55
              ? "#6ee787"
              : fpsRounded >= 35
                ? "#f5c451"
                : "#f07167";

    return (
        <div
            aria-label="FPS counter"
            style={{
                position: "fixed",
                top: 8,
                right: 10,
                zIndex: 9999,
                pointerEvents: "none",
                display: "flex",
                alignItems: "baseline",
                gap: 8,
                padding: "4px 9px",
                borderRadius: 6,
                background: "rgba(13, 16, 23, 0.9)",
                border: "1px solid rgba(255, 255, 255, 0.12)",
                fontFamily:
                    "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                fontSize: 11,
                lineHeight: 1.2,
                color: "#d7dde8",
                fontVariantNumeric: "tabular-nums",
                boxShadow: "0 2px 10px rgba(0, 0, 0, 0.35)",
            }}
        >
            <strong style={{ color: fpsColor, fontSize: 12 }}>
                {snap.sampleCount > 0 ? `${fpsRounded} FPS` : "… FPS"}
            </strong>
            <span style={{ opacity: 0.85 }}>
                {snap.sampleCount > 0 ? `${snap.avgMs.toFixed(1)} ms` : "— ms"}
            </span>
            <span style={{ opacity: 0.65 }}>
                1% {snap.sampleCount > 0 ? lowRounded : "—"}
            </span>
        </div>
    );
}
