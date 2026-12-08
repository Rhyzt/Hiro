// Runs `run` at most once per animation frame, always with the latest
// scheduled value. flush() runs a pending value right away (e.g. on pointer
// up, so the final position is never lost); cancel() drops it.
export interface FrameThrottle<T> {
    schedule(value: T): void;
    flush(): void;
    cancel(): void;
}

export function createFrameThrottle<T>(
    run: (value: T) => void,
    requestFrame: (callback: () => void) => number = (cb) =>
        window.requestAnimationFrame(cb),
    cancelFrame: (id: number) => void = (id) =>
        window.cancelAnimationFrame(id),
): FrameThrottle<T> {
    let frameId: number | null = null;
    let pending: { value: T } | null = null;

    const runPending = () => {
        frameId = null;
        const next = pending;
        pending = null;
        if (next) run(next.value);
    };

    return {
        schedule(value) {
            pending = { value };
            if (frameId === null) frameId = requestFrame(runPending);
        },
        flush() {
            if (frameId !== null) cancelFrame(frameId);
            runPending();
        },
        cancel() {
            if (frameId !== null) cancelFrame(frameId);
            frameId = null;
            pending = null;
        },
    };
}
