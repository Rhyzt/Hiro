// Repeating timer that keeps its rate while the window is minimized (the
// ticks come from a dedicated worker, see tickWorker.ts). The callback still
// runs on the main thread, so it can schedule Web Audio nodes. Falls back to
// window.setInterval when workers are unavailable or the worker fails.

interface Ticker {
    intervalMs: number;
    onTick: () => void;
    // Set once the ticker runs on the main-thread fallback
    fallbackTimer: number | null;
}

let worker: Worker | null = null;
let workerFailed = false;
let nextTickerId = 1;
const tickers = new Map<number, Ticker>();

function startFallback(ticker: Ticker): void {
    if (ticker.fallbackTimer !== null) return;
    ticker.fallbackTimer = window.setInterval(ticker.onTick, ticker.intervalMs);
}

function getWorker(): Worker | null {
    if (worker) return worker;
    if (workerFailed || typeof Worker === "undefined") return null;
    try {
        const w = new Worker(new URL("./tickWorker.ts", import.meta.url), {
            type: "module",
        });
        w.onmessage = (e: MessageEvent<number>) => {
            const ticker = tickers.get(e.data);
            if (ticker && ticker.fallbackTimer === null) ticker.onTick();
        };
        w.onerror = () => {
            // Running tickers move to the main thread instead of going silent
            workerFailed = true;
            worker = null;
            w.terminate();
            for (const ticker of tickers.values()) startFallback(ticker);
        };
        worker = w;
        return w;
    } catch {
        workerFailed = true;
        return null;
    }
}

// Calls `onTick` every `intervalMs` until the returned function is called
export function startBackgroundTicker(
    intervalMs: number,
    onTick: () => void,
): () => void {
    const id = nextTickerId++;
    const ticker: Ticker = { intervalMs, onTick, fallbackTimer: null };
    tickers.set(id, ticker);
    const w = getWorker();
    if (w) w.postMessage({ type: "start", id, intervalMs });
    else startFallback(ticker);
    return () => {
        tickers.delete(id);
        if (ticker.fallbackTimer !== null) {
            window.clearInterval(ticker.fallbackTimer);
        } else {
            worker?.postMessage({ type: "stop", id });
        }
    };
}
