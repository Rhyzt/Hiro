import {
    createContext,
    useContext,
    useSyncExternalStore,
    type ReactNode,
} from "react";
import type { PlaybackClock } from "./playbackClock";

export const PlaybackClockContext = createContext<PlaybackClock | null>(null);

// Pass `clock` when calling from outside the provider (App itself)
export function usePlaybackClock(clock?: PlaybackClock): PlaybackClock {
    const fromContext = useContext(PlaybackClockContext);
    const resolved = clock ?? fromContext;
    if (!resolved) {
        throw new Error("PlaybackClockContext is missing.");
    }
    return resolved;
}

// Re-renders on every published time (~12 Hz while playing)
export function usePlaybackTime(clock?: PlaybackClock): number {
    const c = usePlaybackClock(clock);
    return useSyncExternalStore(c.subscribe, c.getSnapshot);
}

// Re-renders only when `select` returns a different value (Object.is), e.g.
// the index of the active row. `select` must return primitives or values
// that keep their identity (array items), never fresh objects.
export function usePlaybackSelector<T>(
    select: (timeMs: number) => T,
    clock?: PlaybackClock,
): T {
    const c = usePlaybackClock(clock);
    return useSyncExternalStore(c.subscribe, () => select(c.getSnapshot()));
}

// Render prop for elements built inside App: only this subtree re-renders
// when the time changes
export function PlaybackTime({
    children,
}: {
    children: (timeMs: number) => ReactNode;
}) {
    return <>{children(usePlaybackTime())}</>;
}
