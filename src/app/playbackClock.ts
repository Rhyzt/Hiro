// Editor playback time, kept outside React state: publishing a new time only
// re-renders the components that subscribe to it (useSyncExternalStore),
// not the whole App.

// What the clock needs from the audio player (the master clock)
export interface PlaybackSource {
    readonly playing: boolean;
    timeMs(): number;
}

export class PlaybackClock {
    private published = 0;
    private readonly listeners = new Set<() => void>();
    private readonly source: PlaybackSource;

    constructor(source: PlaybackSource) {
        this.source = source;
    }

    // Last published editor time. Stable between publishes, as
    // useSyncExternalStore requires.
    readonly getSnapshot = (): number => this.published;

    // Current song position: the audio clock while it runs, otherwise the
    // editor time. The single place that decides which time is "now".
    getNow(): number {
        return this.source.playing ? this.source.timeMs() : this.published;
    }

    publish(ms: number): void {
        if (Object.is(ms, this.published)) return;
        this.published = ms;
        for (const listener of this.listeners) listener();
    }

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };
}
