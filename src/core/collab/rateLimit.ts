// Sliding-window limits for chat messages and pings (take_slot in
// sequencer.rs). The sequencer drops what goes over the limit; clients run
// the same check first so the mapper is told instead.

export interface Rate {
    max: number;
    windowMs: number;
}

// True when another one fits the window at `now`; then `times` (send
// times, oldest first) records it
export function takeRateSlot(times: number[], now: number, rate: Rate): boolean {
    while (times.length > 0 && now - times[0] >= rate.windowMs) times.shift();
    if (times.length >= rate.max) return false;
    times.push(now);
    return true;
}
