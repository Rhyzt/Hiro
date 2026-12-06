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
}

// Plays random library songs back to back from their preview point.
// The player lives inside the effect so StrictMode remounts get a fresh one.
export function useHomeMusic(
    maps: readonly LibraryMapEntry[],
    enabled: boolean,
    volume: number,
): HomeMusicState {
    const mapsRef = useRef(maps);
    mapsRef.current = maps;
    const volumeRef = useRef(volume);
    volumeRef.current = volume;
    const hasMaps = maps.length > 0;
    const playerRef = useRef<HomeMusicPlayer | null>(null);
    const skipRef = useRef<() => void>(() => {});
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

        async function playNext() {
            const mySeq = ++seq;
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
            if (!disposed && mySeq === seq) setNowPlaying(null);
        }

        player.onEnded = () => {
            void playNext();
        };
        skipRef.current = () => {
            void playNext();
        };
        void playNext();

        return () => {
            disposed = true;
            player.dispose();
            playerRef.current = null;
            skipRef.current = () => {};
            setNowPlaying(null);
            setAnalyser(null);
        };
    }, [enabled, hasMaps]);

    const skip = useCallback(() => skipRef.current(), []);
    return { nowPlaying, analyser, skip };
}
