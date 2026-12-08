// Runs async tasks one at a time, keeping only the latest one that arrives
// while another is running: intermediate tasks are dropped. Meant for work
// that cannot be aborted once started (e.g. an OfflineAudioContext render),
// so rapid changes do not pile up renders.
export interface LatestRunner {
    run(task: () => Promise<unknown>): void;
}

export function createLatestRunner(): LatestRunner {
    let busy = false;
    let pending: (() => Promise<unknown>) | null = null;

    function start(task: () => Promise<unknown>): void {
        busy = true;
        let promise: Promise<unknown>;
        try {
            promise = task();
        } catch {
            promise = Promise.resolve();
        }
        void promise
            .catch(() => {})
            .finally(() => {
                busy = false;
                const next = pending;
                pending = null;
                if (next) start(next);
            });
    }

    return {
        run(task) {
            if (busy) pending = task;
            else start(task);
        },
    };
}
