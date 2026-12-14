import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type SetStateAction,
} from "react";
import { createLatestRunner } from "../core/latestRunner";
import type { PluginWaveformData } from "../core/plugins/types";
import {
    clampVolume,
    effectiveChannelVolume,
    MAX_CLICK_VOLUME,
    type Settings,
} from "../core/settings";
import type { SpectrogramData } from "../core/spectrogram";
import {
    DEFAULT_WAVEFORM_FILTER,
    type WaveformData,
    type WaveformFilterConfig,
} from "../core/waveform";
import type { ClickScheduler } from "../platform/clicks";
import type { MetronomeScheduler } from "../platform/metronome";
import type { Player } from "../platform/player";
import { saveWaveformToDisk } from "../platform/waveformDiskCache";
import {
    buildSpectrogram,
    getCachedSpectrogram,
} from "../platform/spectrogramBuilder";
import {
    buildFilteredWaveform,
    buildQuickWaveform,
    buildQuickWaveformSliced,
    buildRgbBands,
    buildRgbBandsSliced,
    getCachedWaveform,
    setCachedWaveform,
} from "../platform/waveformBuilder";
import type {
    SpectrogramRenderState,
    WaveformRenderState,
} from "../render/field";
import {
    volumeChannelAt,
    type VolumeChannel,
    type VolumeOverlay,
} from "../ui/VolumeOverlay";

export interface UseAudioVisualsOptions {
    player: Player;
    clicker: ClickScheduler;
    metronome: MetronomeScheduler;
    settings: Settings;
    setSettings: Dispatch<SetStateAction<Settings>>;
    audioVersion: number;
    effectiveAudioOffset: number;
}

export interface UseAudioVisualsResult {
    waveformFilter: WaveformFilterConfig;
    setWaveformFilter: Dispatch<SetStateAction<WaveformFilterConfig>>;
    auditionFilter: boolean;
    setAuditionFilter: Dispatch<SetStateAction<boolean>>;
    spectrogramLoading: boolean;
    waveformState: WaveformRenderState | undefined;
    spectrogramState: SpectrogramRenderState | undefined;
    effectiveMusicVolume: number;
    showVolumeHud: (channel: VolumeChannel) => void;
    isVolumeHudHovered: () => boolean;
    clearAudioVisuals: () => void;
    getPluginWaveformData: () => Promise<PluginWaveformData | undefined>;
    volumeOverlayProps: ComponentProps<typeof VolumeOverlay>;
}

function volumeKeyForChannel(
    channel: VolumeChannel,
): "masterVolume" | "musicVolume" | "clickVolume" | "metronomeVolume" {
    switch (channel) {
        case "master":
            return "masterVolume";
        case "music":
            return "musicVolume";
        case "clicks":
            return "clickVolume";
        case "metronome":
            return "metronomeVolume";
    }
}

// Hitsounds go up to MAX_CLICK_VOLUME, every other channel up to 1
function channelMax(channel: VolumeChannel): number {
    return channel === "clicks" ? MAX_CLICK_VOLUME : 1;
}

export function useAudioVisuals({
    player,
    clicker,
    metronome,
    settings,
    setSettings,
    audioVersion,
    effectiveAudioOffset,
}: UseAudioVisualsOptions): UseAudioVisualsResult {
    const [baseWaveform, setBaseWaveform] = useState<WaveformData | null>(null);
    const baseWaveformRef = useRef<WaveformData | null>(baseWaveform);
    baseWaveformRef.current = baseWaveform;
    const [filteredWaveform, setFilteredWaveform] =
        useState<WaveformData | null>(null);
    const [waveformFilter, setWaveformFilter] = useState<WaveformFilterConfig>(
        DEFAULT_WAVEFORM_FILTER,
    );
    // Serializes filtered-waveform renders (see the effect below)
    const [filterRunner] = useState(createLatestRunner);
    const [spectrogramData, setSpectrogramData] =
        useState<SpectrogramData | null>(null);
    // The song (AudioBuffer) `spectrogramData` was computed from
    const spectrogramBufferRef = useRef<AudioBuffer | null>(null);
    const [spectrogramLoading, setSpectrogramLoading] = useState(false);
    const [auditionFilter, setAuditionFilter] = useState(false);

    const [volumeHud, setVolumeHud] = useState<{
        visible: boolean;
        channel: VolumeChannel;
    }>({ visible: false, channel: "master" });
    const hoveredChannelRef = useRef<VolumeChannel | null>(null);
    const hudHoveredRef = useRef(false);
    const hudDraggingRef = useRef(false);
    const volumeHideTimerRef = useRef<number | null>(null);

    const effectiveAudioOffsetRef = useRef(effectiveAudioOffset);
    effectiveAudioOffsetRef.current = effectiveAudioOffset;

    const scheduleVolumeHide = useCallback(() => {
        if (volumeHideTimerRef.current !== null) {
            window.clearTimeout(volumeHideTimerRef.current);
            volumeHideTimerRef.current = null;
        }
        if (hudHoveredRef.current || hudDraggingRef.current) return;
        volumeHideTimerRef.current = window.setTimeout(() => {
            if (!hudHoveredRef.current && !hudDraggingRef.current) {
                setVolumeHud((prev) => ({ ...prev, visible: false }));
            }
            volumeHideTimerRef.current = null;
        }, 1600);
    }, []);

    const showVolumeHud = useCallback(
        (channel: VolumeChannel) => {
            setVolumeHud({ visible: true, channel });
            scheduleVolumeHide();
        },
        [scheduleVolumeHide],
    );

    const setChannelVolume = useCallback(
        (channel: VolumeChannel, value: number) => {
            const key = volumeKeyForChannel(channel);
            const next = clampVolume(value, channelMax(channel));
            setSettings((prev) =>
                prev[key] === next ? prev : { ...prev, [key]: next },
            );
            showVolumeHud(channel);
        },
        [setSettings, showVolumeHud],
    );

    const stepVolume = useCallback(
        (channel: VolumeChannel, direction: 1 | -1, fine: boolean = false) => {
            const key = volumeKeyForChannel(channel);
            const step = fine ? 0.01 : 0.05;
            setSettings((prev) => {
                const next = clampVolume(
                    prev[key] + direction * step,
                    channelMax(channel),
                );
                return next === prev[key] ? prev : { ...prev, [key]: next };
            });
            showVolumeHud(channel);
        },
        [setSettings, showVolumeHud],
    );

    const stepVolumeRef = useRef(stepVolume);
    stepVolumeRef.current = stepVolume;

    const toggleChannelMute = useCallback(
        (channel: VolumeChannel) => {
            if (channel === "master") {
                setSettings((prev) => ({
                    ...prev,
                    masterMuted: !prev.masterMuted,
                }));
            } else if (channel === "music") {
                setSettings((prev) => ({
                    ...prev,
                    musicMuted: !prev.musicMuted,
                }));
            } else if (channel === "clicks") {
                setSettings((prev) => ({ ...prev, clicksOn: !prev.clicksOn }));
                clicker.reset(player.timeMs());
            } else {
                setSettings((prev) => ({
                    ...prev,
                    metronomeOn: !prev.metronomeOn,
                }));
                metronome.reset();
            }
            showVolumeHud(channel);
        },
        [setSettings, clicker, player, metronome, showVolumeHud],
    );

    const isVolumeHudHovered = useCallback(() => hudHoveredRef.current, []);

    const clearAudioVisuals = useCallback(() => {
        baseWaveformRef.current = null;
        setBaseWaveform(null);
        setFilteredWaveform(null);
        setSpectrogramData(null);
        setSpectrogramLoading(false);
    }, []);

    const getPluginWaveformData = useCallback(async (): Promise<
        PluginWaveformData | undefined
    > => {
        let wf = baseWaveformRef.current;
        const buffer = player.audioBuffer;
        if (buffer) {
            if (!wf) {
                wf = buildQuickWaveform(buffer);
            }
            if (!wf.low || !wf.mid || !wf.high) {
                const bands = await buildRgbBands(buffer);
                if (player.audioBuffer === buffer) {
                    wf = { ...wf, ...bands };
                    setCachedWaveform(buffer, wf);
                    baseWaveformRef.current = wf;
                    setBaseWaveform(wf);
                }
            }
        }
        if (!wf) return undefined;
        return {
            durationMs: wf.durationMs,
            bucketMs: wf.bucketMs,
            audioOffsetMs: effectiveAudioOffsetRef.current,
            peaks: wf.peaks,
            rms: wf.rms,
            ...(wf.low ? { low: wf.low } : {}),
            ...(wf.mid ? { mid: wf.mid } : {}),
            ...(wf.high ? { high: wf.high } : {}),
        };
    }, [player]);

    const effectiveMusicVolume = effectiveChannelVolume(
        settings.masterVolume,
        settings.masterMuted,
        settings.musicVolume,
        !settings.musicMuted,
    );
    // Editor playback already gates clicks via clicksOn, while Playtest uses playtestHitsoundsOn,
    // so Master mute silences both without breaking independent Playtest hitsounds.
    const effectiveClickVolume = effectiveChannelVolume(
        settings.masterVolume,
        settings.masterMuted,
        settings.clickVolume,
        true,
        MAX_CLICK_VOLUME,
    );
    const effectiveMetronomeVolume = effectiveChannelVolume(
        settings.masterVolume,
        settings.masterMuted,
        settings.metronomeVolume,
        settings.metronomeOn,
    );

    useEffect(() => {
        player.setVolume(effectiveMusicVolume);
    }, [player, effectiveMusicVolume]);

    useEffect(() => {
        clicker.setVolume(effectiveClickVolume);
    }, [clicker, effectiveClickVolume]);

    useEffect(() => {
        clicker.setEqualChordVolume(settings.equalChordVolume);
    }, [clicker, settings.equalChordVolume]);

    useEffect(() => {
        clicker.setLineVolume(settings.defaultHitsoundLineVolume);
    }, [clicker, settings.defaultHitsoundLineVolume]);

    useEffect(() => {
        clicker.setChordVolumes(settings.chordVolumes);
    }, [clicker, settings.chordVolumes]);

    useEffect(() => {
        metronome.setVolume(effectiveMetronomeVolume);
    }, [metronome, effectiveMetronomeVolume]);

    // Build the base waveform after the editor's first frame (only while the
    // Waveform visual is shown), then enrich it with RGB bands. Results are
    // cached per AudioBuffer, so a reused song shows its waveform instantly.
    useEffect(() => {
        const buffer = player.audioBuffer;
        if (!buffer) {
            setBaseWaveform(null);
            return;
        }
        const cached = getCachedWaveform(buffer);
        // Never keep a waveform that belongs to a previous song
        setBaseWaveform(cached ?? null);
        if (settings.audioVisualMode !== "waveform") return;
        if (cached?.low && cached.mid && cached.high) return;

        let cancelled = false;
        let timer: number | null = null;
        // Background slices stop only when the song itself is replaced, so a
        // mode toggle mid-build still fills the cache for later
        const songReplaced = () => player.audioBuffer !== buffer;
        // Complete waveforms are also kept on disk for the next time this song opens
        const songKey = player.audioKey;

        async function build(target: AudioBuffer) {
            const quick =
                cached ??
                (await buildQuickWaveformSliced(target, songReplaced));
            if (!quick) return;
            if (!getCachedWaveform(target)) setCachedWaveform(target, quick);
            if (!cancelled) setBaseWaveform(quick);

            const bands = await buildRgbBandsSliced(target, songReplaced);
            if (!bands) return;
            const enriched = { ...quick, ...bands };
            if (getCachedWaveform(target) === quick) {
                setCachedWaveform(target, enriched);
            }
            if (songKey !== null) saveWaveformToDisk(songKey, enriched);
            if (cancelled) return;
            setBaseWaveform((prev) => (prev === quick ? enriched : prev));
        }

        const raf = window.requestAnimationFrame(() => {
            timer = window.setTimeout(() => {
                if (!cancelled) void build(buffer);
            }, 0);
        });
        return () => {
            cancelled = true;
            window.cancelAnimationFrame(raf);
            if (timer !== null) window.clearTimeout(timer);
        };
    }, [player, audioVersion, settings.audioVisualMode]);

    // Build filtered waveform when LPF / HPF / BPF is active (debounced for smooth dragging)
    useEffect(() => {
        const buffer = player.audioBuffer;
        if (!buffer || waveformFilter.mode === "off") {
            setFilteredWaveform(null);
            return;
        }
        let cancelled = false;
        const isCancelled = () => cancelled;
        // One render at a time: a render that cannot be aborted finishes,
        // and only the latest filter change waits for it
        const timer = window.setTimeout(() => {
            filterRunner.run(async () => {
                if (cancelled) return;
                const data = await buildFilteredWaveform(
                    buffer,
                    waveformFilter,
                    isCancelled,
                );
                if (data && !cancelled) setFilteredWaveform(data);
            });
        }, 70);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [player, audioVersion, waveformFilter, filterRunner]);

    // Compute STFT spectrogram lazily in a Web Worker only when Spectrogram mode is active
    useEffect(() => {
        const buffer = player.audioBuffer;
        // Data of another song (a map switch): never show it, and let it be
        // freed even while Waveform mode is active
        if (spectrogramBufferRef.current !== buffer) {
            spectrogramBufferRef.current = null;
            setSpectrogramData(null);
        }
        if (!buffer || settings.audioVisualMode !== "spectrogram") {
            setSpectrogramLoading(false);
            return;
        }

        const cached = getCachedSpectrogram(buffer);
        if (cached) {
            spectrogramBufferRef.current = buffer;
            setSpectrogramData(cached);
            setSpectrogramLoading(false);
            return;
        }

        let cancelled = false;
        setSpectrogramLoading(true);
        void buildSpectrogram(buffer)
            .then((data) => {
                if (!cancelled) {
                    spectrogramBufferRef.current = buffer;
                    setSpectrogramData(data);
                    setSpectrogramLoading(false);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setSpectrogramLoading(false);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [player, audioVersion, settings.audioVisualMode]);

    // Sync live playback audition filter (only affects music, never clicks/metronome)
    useEffect(() => {
        if (!auditionFilter || waveformFilter.mode === "off") {
            player.setFilter("off", waveformFilter.freqHz, waveformFilter.q);
        } else {
            player.setFilter(
                waveformFilter.mode,
                waveformFilter.freqHz,
                waveformFilter.q,
            );
        }
    }, [player, auditionFilter, waveformFilter]);

    // Global Alt + Wheel volume control (works from Home, Library, and Editor)
    useEffect(() => {
        let accumulated = 0;
        function onWheel(e: WheelEvent) {
            if (!e.altKey) return;
            const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
            if (delta === 0) return;
            e.preventDefault();
            accumulated += delta;
            // The dial under the mouse, read from the event itself: hover
            // events may not arrive after Alt+Tab
            const pointed = volumeChannelAt(e.target);
            while (Math.abs(accumulated) >= 100) {
                const dir: 1 | -1 = accumulated < 0 ? 1 : -1;
                const channel =
                    pointed ?? hoveredChannelRef.current ?? "master";
                stepVolumeRef.current(channel, dir, e.shiftKey);
                accumulated -= Math.sign(accumulated) * 100;
            }
        }
        // Leaving the window (Alt+Tab) may skip mouseleave / pointerup:
        // forget hover and drag so the HUD can hide and follow the mouse again
        function onBlur() {
            hoveredChannelRef.current = null;
            hudHoveredRef.current = false;
            hudDraggingRef.current = false;
            scheduleVolumeHide();
        }
        window.addEventListener("wheel", onWheel, { passive: false });
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("wheel", onWheel);
            window.removeEventListener("blur", onBlur);
            if (volumeHideTimerRef.current !== null) {
                window.clearTimeout(volumeHideTimerRef.current);
            }
        };
    }, [scheduleVolumeHide]);

    const activeWaveformData =
        waveformFilter.mode === "off" ? baseWaveform : filteredWaveform;

    const waveformState: WaveformRenderState | undefined = useMemo(() => {
        if (settings.audioVisualMode !== "waveform" || !activeWaveformData) {
            return undefined;
        }
        return {
            data: activeWaveformData,
            audioOffsetMs: effectiveAudioOffset,
            opacity: settings.waveformOpacity,
            gain: settings.waveformGain,
            threshold: settings.waveformThreshold,
            colorMode: settings.waveformColorMode,
            filterMode: waveformFilter.mode,
        };
    }, [
        settings.audioVisualMode,
        settings.waveformOpacity,
        settings.waveformGain,
        settings.waveformThreshold,
        settings.waveformColorMode,
        activeWaveformData,
        effectiveAudioOffset,
        waveformFilter.mode,
    ]);

    const spectrogramState: SpectrogramRenderState | undefined = useMemo(() => {
        if (settings.audioVisualMode !== "spectrogram" || !spectrogramData) {
            return undefined;
        }
        return {
            data: spectrogramData,
            audioOffsetMs: effectiveAudioOffset,
            opacity: settings.spectrogramOpacity,
            scale: settings.spectrogramScale,
            minHz: settings.spectrogramMinHz,
            maxHz: settings.spectrogramMaxHz,
            gainDb: settings.spectrogramGainDb,
            rangeDb: settings.spectrogramRangeDb,
            palette: settings.spectrogramPalette,
        };
    }, [
        settings.audioVisualMode,
        spectrogramData,
        effectiveAudioOffset,
        settings.spectrogramOpacity,
        settings.spectrogramScale,
        settings.spectrogramMinHz,
        settings.spectrogramMaxHz,
        settings.spectrogramGainDb,
        settings.spectrogramRangeDb,
        settings.spectrogramPalette,
    ]);

    const volumeOverlayProps: ComponentProps<typeof VolumeOverlay> = {
        visible: volumeHud.visible,
        activeChannel: volumeHud.channel,
        masterVolume: settings.masterVolume,
        masterMuted: settings.masterMuted,
        musicVolume: settings.musicVolume,
        musicMuted: settings.musicMuted,
        clickVolume: settings.clickVolume,
        clicksOn: settings.clicksOn,
        metronomeVolume: settings.metronomeVolume,
        metronomeOn: settings.metronomeOn,
        onHoverHud: (hovered) => {
            hudHoveredRef.current = hovered;
            if (hovered) {
                if (volumeHideTimerRef.current !== null) {
                    window.clearTimeout(volumeHideTimerRef.current);
                    volumeHideTimerRef.current = null;
                }
            } else {
                scheduleVolumeHide();
            }
        },
        onHoverChannel: (ch) => {
            hoveredChannelRef.current = ch;
            if (ch !== null) showVolumeHud(ch);
        },
        onDragStateChange: (dragging) => {
            hudDraggingRef.current = dragging;
            if (dragging) {
                if (volumeHideTimerRef.current !== null) {
                    window.clearTimeout(volumeHideTimerRef.current);
                    volumeHideTimerRef.current = null;
                }
            } else {
                scheduleVolumeHide();
            }
        },
        onToggleMute: toggleChannelMute,
        onSetChannel: setChannelVolume,
        onStepChannel: stepVolume,
    };

    return {
        waveformFilter,
        setWaveformFilter,
        auditionFilter,
        setAuditionFilter,
        spectrogramLoading,
        waveformState,
        spectrogramState,
        effectiveMusicVolume,
        showVolumeHud,
        isVolumeHudHovered,
        clearAudioVisuals,
        getPluginWaveformData,
        volumeOverlayProps,
    };
}
