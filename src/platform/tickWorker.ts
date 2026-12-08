// Dedicated worker that only keeps time: Chromium throttles main-thread
// timers in a hidden or minimized window, but not a worker's, and messages
// posted to the page are not throttled. See backgroundTicker.ts.

export {};

type TickRequest =
    | { type: "start"; id: number; intervalMs: number }
    | { type: "stop"; id: number };

const timers = new Map<number, ReturnType<typeof setInterval>>();

self.onmessage = (e: MessageEvent<TickRequest>) => {
    const msg = e.data;
    const existing = timers.get(msg.id);
    if (existing !== undefined) {
        clearInterval(existing);
        timers.delete(msg.id);
    }
    if (msg.type === "start") {
        const id = msg.id;
        timers.set(
            id,
            setInterval(() => {
                self.postMessage(id);
            }, msg.intervalMs),
        );
    }
};
