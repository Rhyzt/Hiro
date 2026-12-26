import { useCallback, useEffect, useRef, useState } from "react";
import {
    pickRandomMap,
    pushShuffleHistory,
    shuffleSetKey,
} from "../core/homeShuffle";
import type { LibraryMapEntry } from "../core/library";
import { HomeMusicPlayer } from "../platform/homeMusic";
import { loadAmbientBackground } from "../platform/thumbnailCache";

const BACKGROUND_ROTATE_MS = 15000;
const MAX_PICK_ATTEMPTS = 5;

export interface AmbientLayers {
    urls: [string | null, string | null];
    front: 0 | 1;
}

const EMPTY_LAYERS: AmbientLayers = { urls: [null, null], front: 0 };

// Cycles random library backgrounds through two cross-faded layers.
// Stays empty (static page color) when the libraries have no maps.
export function useAmbientBackgrounds(
    maps: readonly LibraryMapEntry[],
    enabled: boolean,
): AmbientLayers {
    const mapsRef = useRef(maps);
    mapsRef.current = maps;
    const hasMaps = maps.length > 0;
    const [layers, setLayers] = useState<AmbientLayers>(EMPTY_LAYERS);

    useEffect(() => {
        if (!enabled || !hasMaps) return;
        const controller = new AbortController();
        const owned: [string | null, string | null] = [null, null];
        let front: 0 | 1 = 1;
        let history: string[] = [];
        let timer: number | null = null;

        function show(url: string) {
            const back: 0 | 1 = front === 0 ? 1 : 0;
            // The back layer has been invisible since the previous swap
            const previous = owned[back];
            owned[back] = url;
            front = back;
            setLayers({ urls: [owned[0], owned[1]], front });
            if (previous) URL.revokeObjectURL(previous);
        }

        async function loadNext() {
            for (let attempt = 0; attempt < MAX_PICK_ATTEMPTS; attempt++) {
                const pick = pickRandomMap(mapsRef.current, history);
                if (!pick) break;
                history = pushShuffleHistory(history, shuffleSetKey(pick));
                const url = await loadAmbientBackground(
                    pick.mapPath,
                    controller.signal,
                );
                if (controller.signal.aborted) {
                    if (url) URL.revokeObjectURL(url);
                    return;
                }
                if (url) {
                    show(url);
                    break;
                }
            }
            if (controller.signal.aborted) return;
            timer = window.setTimeout(() => {
                void loadNext();
            }, BACKGROUND_ROTATE_MS);
        }

        void loadNext();
        return () => {
            controller.abort();
            if (timer !== null) window.clearTimeout(timer);
            for (const url of owned) {
                if (url) URL.revokeObjectURL(url);
            }
            setLayers(EMPTY_LAYERS);
        };
    }, [enabled, hasMaps]);

    return layers;
}

export interface HomeMusicTrack {
    title: string;
    artist: string;
}

export interface HomeMusicState {
    nowPlaying: HomeMusicTrack | null;
    analyser: AnalyserNode | null;
    skip: () => void;
    // Pauses, or goes on from the same position
    togglePause: () => void;
}

// Marks the pause button (see ignoreGesture in HomeMusicPlayer)
export const HOME_MUSIC_TOGGLE_ATTR = "data-home-music-toggle";

function isPauseGesture(e: Event): boolean {
    return (
        (e instanceof KeyboardEvent && e.code === "Space") ||
        (e.target instanceof Element &&
            e.target.closest(`[${HOME_MUSIC_TOGGLE_ATTR}]`) !== null)
    );
}

// Plays random library songs back to back from their preview point.
// The player lives inside the effect so StrictMode remounts get a fresh one.
export function useHomeMusic(
    maps: readonly LibraryMapEntry[],
    enabled: boolean,
    volume: number,
    paused: boolean,
    onPausedChange: (paused: boolean) => void,
): HomeMusicState {
    const mapsRef = useRef(maps);
    mapsRef.current = maps;
    const volumeRef = useRef(volume);
    volumeRef.current = volume;
    const pausedRef = useRef(paused);
    pausedRef.current = paused;
    const onPausedChangeRef = useRef(onPausedChange);
    onPausedChangeRef.current = onPausedChange;
    const hasMaps = maps.length > 0;
    const playerRef = useRef<HomeMusicPlayer | null>(null);
    const skipRef = useRef<() => void>(() => {});
    const togglePauseRef = useRef<() => void>(() => {});
    const [nowPlaying, setNowPlaying] = useState<HomeMusicTrack | null>(null);
    const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);

    useEffect(() => {
        playerRef.current?.setVolume(volume);
    }, [volume]);

    useEffect(() => {
        if (!enabled || !hasMaps) return;
        const player = new HomeMusicPlayer();
        player.setVolume(volumeRef.current);
        playerRef.current = player;
        let disposed = false;
        let seq = 0;
        let history: string[] = [];
        // A song is loaded or on its way
        let hasSong = false;

        function setPaused(next: boolean) {
            pausedRef.current = next;
            onPausedChangeRef.current(next);
        }

        async function playNext() {
            const mySeq = ++seq;
            hasSong = true;
            for (let attempt = 0; attempt < MAX_PICK_ATTEMPTS; attempt++) {
                const pick = pickRandomMap(mapsRef.current, history);
                if (!pick) break;
                history = pushShuffleHistory(history, shuffleSetKey(pick));
                const result = await player.play(pick.mapPath);
                if (disposed || mySeq !== seq || result === "cancelled") return;
                if (result === "playing") {
                    setNowPlaying({
                        title: pick.title || pick.folderName,
                        artist: pick.artist,
                    });
                    setAnalyser(player.getAnalyser());
                    return;
                }
            }
            if (!disposed && mySeq === seq) {
                hasSong = false;
                setNowPlaying(null);
            }
        }

        player.onEnded = () => {
            void playNext();
        };
        player.ignoreGesture = isPauseGesture;
        skipRef.current = () => {
            if (pausedRef.current) {
                // Drops the paused song first so it is not heard again
                player.stop();
                player.resume();
                setPaused(false);
            }
            void playNext();
        };
        togglePauseRef.current = () => {
            if (pausedRef.current) {
                setPaused(false);
                player.resume();
                if (!hasSong) void playNext();
            } else if (!hasSong) {
                void playNext();
            } else if (player.isWaitingForGesture()) {
                player.resume();
            } else {
                player.pause();
                setPaused(true);
            }
        };
        // Paused in an earlier session: nothing loads until it is resumed
        if (!pausedRef.current) void playNext();

        return () => {
            disposed = true;
            player.dispose();
            playerRef.current = null;
            skipRef.current = () => {};
            togglePauseRef.current = () => {};
            setNowPlaying(null);
            setAnalyser(null);
        };
    }, [enabled, hasMaps]);

    const skip = useCallback(() => skipRef.current(), []);
    const togglePause = useCallback(() => togglePauseRef.current(), []);
    return { nowPlaying, analyser, skip, togglePause };
}
