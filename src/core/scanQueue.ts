// Runs library scans one at a time, in the order they were asked for: they
// share one progress banner, and compete for the disk when they overlap.

export interface ScanQueueHandlers {
    // The first scan of a batch was added
    onStart: () => void;
    // Scans waiting behind the running one
    onWaitingChange: (waiting: number) => void;
    // The last scan ended. Not called between two scans of a batch.
    onIdle: () => void;
}

export interface ScanQueue {
    isBusy: () => boolean;
    // Settles like `scan`. A scan that fails does not stop the next ones.
    run: <T>(scan: () => Promise<T>) => Promise<T>;
}

export function createScanQueue(handlers: ScanQueueHandlers): ScanQueue {
    // Running scan included
    let pending = 0;
    let last: Promise<unknown> = Promise.resolve();

    return {
        isBusy: () => pending > 0,
        run(scan) {
            pending++;
            if (pending === 1) handlers.onStart();
            else handlers.onWaitingChange(pending - 1);

            const result = last
                .then(() => scan())
                .finally(() => {
                    pending--;
                    if (pending === 0) handlers.onIdle();
                    else handlers.onWaitingChange(pending - 1);
                });
            last = result.catch(() => {});
            return result;
        },
    };
}
