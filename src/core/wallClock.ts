// Song time that advances with real time at the playback rate, for when the
// audio player cannot give it: a chart without a song, or the lead-in before
// the song starts (the player has no negative times).

export interface WallClock {
    anchorPerf: number; // performance.now() of the anchor
    anchorSong: number; // song ms at that moment (may be negative)
    rate: number;
}

export function wallClockMs(clock: WallClock, perf: number): number {
    return clock.anchorSong + (perf - clock.anchorPerf) * clock.rate;
}

// Same moment of the song at `perf`, advancing at `rate` from there on
export function wallClockAtRate(
    clock: WallClock,
    perf: number,
    rate: number,
): WallClock {
    if (clock.rate === rate) return clock;
    return { anchorPerf: perf, anchorSong: wallClockMs(clock, perf), rate };
}
