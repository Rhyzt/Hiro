import { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Player } from "../platform/player";

interface StageVideoProps {
    videoPath: string;
    videoOffsetMs: number;
    player: Player;
    timeMs: number;
    playing: boolean;
    playtestActive: boolean;
    playbackRate: number;
    seekVersion: number;
    onAvailabilityChange?: (available: boolean) => void;
}

const PLAY_DRIFT_TOLERANCE_SEC = 0.15;
const PAUSED_SEEK_TOLERANCE_SEC = 0.03;

export function StageVideo({
    videoPath,
    videoOffsetMs,
    player,
    timeMs,
    playing,
    playtestActive,
    playbackRate,
    seekVersion,
    onAvailabilityChange,
}: StageVideoProps) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const [failed, setFailed] = useState(false);
    const [ready, setReady] = useState(false);
    const [inRange, setInRange] = useState(false);
    const inRangeRef = useRef(false);
    const pendingSeekRef = useRef<number | null>(null);

    const timeRef = useRef(timeMs);
    timeRef.current = timeMs;
    const offsetRef = useRef(videoOffsetMs);
    offsetRef.current = videoOffsetMs;
    const rateRef = useRef(playbackRate);
    rateRef.current = playbackRate;

    const src = useMemo(() => convertFileSrc(videoPath), [videoPath]);

    useEffect(() => {
        setFailed(false);
        setReady(false);
        setInRange(false);
        inRangeRef.current = false;
        pendingSeekRef.current = null;
    }, [src]);

    useEffect(() => {
        onAvailabilityChange?.(ready && !failed);
        return () => onAvailabilityChange?.(false);
    }, [ready, failed, onAvailabilityChange]);

    function updateInRange(next: boolean) {
        if (inRangeRef.current !== next) {
            inRangeRef.current = next;
            setInRange(next);
        }
    }

    function requestPausedSeek(video: HTMLVideoElement, targetSec: number) {
        if (video.readyState < 1) return;
        const dur =
            Number.isFinite(video.duration) && video.duration > 0
                ? video.duration
                : Infinity;
        const clamped = Math.max(
            0,
            Math.min(targetSec, Math.max(0, dur - 0.01)),
        );
        if (
            Math.abs(video.currentTime - clamped) <= PAUSED_SEEK_TOLERANCE_SEC
        ) {
            return;
        }
        if (video.seeking) {
            pendingSeekRef.current = clamped;
            return;
        }
        pendingSeekRef.current = null;
        try {
            video.currentTime = clamped;
        } catch {
            // Ignore transient seek errors while metadata settles
        }
    }

    // Keep playbackRate synced whenever the user adjusts speed
    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;
        const safeRate = Math.min(3, Math.max(0.1, playbackRate));
        if (Math.abs(video.playbackRate - safeRate) > 1e-4) {
            video.playbackRate = safeRate;
        }
    }, [playbackRate, ready]);

    // Sync paused frame & explicit seeks (wheel scrubbing, timeline drag, jump)
    useEffect(() => {
        const video = videoRef.current;
        if (!video || failed || !ready) return;
        if (playing || playtestActive) return;

        const targetSec = (timeMs - videoOffsetMs) / 1000;
        const dur =
            Number.isFinite(video.duration) && video.duration > 0
                ? video.duration
                : Infinity;
        const active = targetSec >= 0 && targetSec < dur;
        updateInRange(active);

        if (!video.paused) video.pause();
        if (active) {
            requestPausedSeek(video, targetSec);
        }
    }, [
        timeMs,
        videoOffsetMs,
        playing,
        playtestActive,
        seekVersion,
        ready,
        failed,
    ]);

    // Continuous rAF sync during Editor playback and Playtest mode
    useEffect(() => {
        const video = videoRef.current;
        if (!video || failed || !ready) return;
        if (!playing && !playtestActive) {
            if (!video.paused) video.pause();
            return;
        }

        let raf = 0;
        function syncFrame() {
            const v = videoRef.current;
            if (!v) return;

            const audioRunning = player.playing;
            const songMs = audioRunning
                ? player.visualTimeMs()
                : timeRef.current;
            const targetSec = (songMs - offsetRef.current) / 1000;
            const dur =
                Number.isFinite(v.duration) && v.duration > 0
                    ? v.duration
                    : Infinity;
            const active = targetSec >= 0 && targetSec < dur;
            updateInRange(active);

            if (!active) {
                if (!v.paused) v.pause();
            } else if (audioRunning) {
                const safeRate = Math.min(3, Math.max(0.1, rateRef.current));
                if (Math.abs(v.playbackRate - safeRate) > 1e-4) {
                    v.playbackRate = safeRate;
                }
                if (
                    !v.seeking &&
                    Math.abs(v.currentTime - targetSec) >
                        PLAY_DRIFT_TOLERANCE_SEC
                ) {
                    try {
                        v.currentTime = targetSec;
                    } catch {
                        // Ignore transient seek errors
                    }
                }
                if (v.paused) {
                    void v.play().catch(() => {});
                }
            } else {
                if (!v.paused) v.pause();
                requestPausedSeek(v, targetSec);
            }

            raf = requestAnimationFrame(syncFrame);
        }

        raf = requestAnimationFrame(syncFrame);
        return () => {
            cancelAnimationFrame(raf);
            if (!video.paused) video.pause();
        };
    }, [player, playing, playtestActive, ready, failed]);

    if (failed) return null;

    return (
        <video
            ref={videoRef}
            className="stage-bg"
            src={src}
            muted
            playsInline
            preload="auto"
            disablePictureInPicture
            style={{
                opacity: ready && inRange ? 1 : 0,
                transition: "opacity 120ms ease",
            }}
            onLoadedMetadata={() => setReady(true)}
            onSeeked={() => {
                const v = videoRef.current;
                const pending = pendingSeekRef.current;
                if (!v || pending === null) return;
                pendingSeekRef.current = null;
                if (
                    Math.abs(v.currentTime - pending) >
                    PAUSED_SEEK_TOLERANCE_SEC
                ) {
                    try {
                        v.currentTime = pending;
                    } catch {
                        // Ignore
                    }
                }
            }}
            onError={() => {
                setFailed(true);
                setReady(false);
                updateInRange(false);
            }}
        />
    );
}
