// What a collab guest knows about the host's map files: the latest manifest
// entry per path and how far each download got. Pure bookkeeping; the
// downloads themselves run in Rust (see platform/collabTransport.ts).

import {
    cleanAssetPath,
    type AssetEntry,
    type AssetEvent,
    type AssetKind,
} from "./assets";

export type AssetStatus = "pending" | "downloading" | "done" | "failed";

export interface TrackedAsset {
    entry: AssetEntry;
    status: AssetStatus;
    received: number;
    // Local copy in the session folder (when done)
    path?: string;
    reason?: string;
}

export interface DownloadProgress {
    // Files of the current wave of downloads
    total: number;
    done: number;
    failed: number;
    receivedBytes: number;
    totalBytes: number;
    // Something is still downloading
    active: boolean;
}

function pathKey(path: string): string | null {
    return cleanAssetPath(path)?.toLowerCase() ?? null;
}

export class GuestAssetTable {
    private readonly byId = new Map<number, TrackedAsset>();
    // Latest id per path (a replaced file gets a new id)
    private readonly idByPath = new Map<string, number>();
    // Ids of the downloads since the last time nothing was downloading
    private wave = new Set<number>();

    // Adds or replaces manifest entries; returns the ones that are new
    add(entries: readonly AssetEntry[]): AssetEntry[] {
        const added: AssetEntry[] = [];
        for (const entry of entries) {
            const key = pathKey(entry.path);
            if (key === null || this.byId.has(entry.id)) continue;
            const previous = this.idByPath.get(key);
            if (previous !== undefined) {
                this.byId.delete(previous);
                this.wave.delete(previous);
            }
            this.idByPath.set(key, entry.id);
            this.byId.set(entry.id, { entry, status: "pending", received: 0 });
            added.push(entry);
        }
        return added;
    }

    get(id: number): TrackedAsset | undefined {
        return this.byId.get(id);
    }

    // The current entry for a file the chart references
    forPath(path: string | undefined): TrackedAsset | undefined {
        if (!path) return undefined;
        const key = pathKey(path);
        if (key === null) return undefined;
        const id = this.idByPath.get(key);
        return id === undefined ? undefined : this.byId.get(id);
    }

    // The local copy of a file the chart references, once downloaded
    localPathFor(path: string | undefined): string | undefined {
        const tracked = this.forPath(path);
        return tracked?.status === "done" ? tracked.path : undefined;
    }

    // Marks ids as asked for; returns the ones that were not already
    // downloading or done
    request(ids: readonly number[]): number[] {
        if (!this.isDownloading()) this.wave = new Set();
        const out: number[] = [];
        for (const id of ids) {
            const tracked = this.byId.get(id);
            if (
                !tracked ||
                tracked.status === "downloading" ||
                tracked.status === "done"
            ) {
                continue;
            }
            tracked.status = "downloading";
            tracked.received = 0;
            delete tracked.reason;
            this.wave.add(id);
            out.push(id);
        }
        return out;
    }

    // Applies a progress event; returns the asset it is about (null when
    // the id is unknown or was replaced)
    apply(event: AssetEvent): TrackedAsset | null {
        const tracked = this.byId.get(event.assetId);
        if (!tracked) return null;
        switch (event.type) {
            case "progress":
                if (tracked.status !== "done") {
                    tracked.status = "downloading";
                    tracked.received = Math.min(
                        event.received,
                        tracked.entry.size,
                    );
                }
                break;
            case "done":
                tracked.status = "done";
                tracked.received = tracked.entry.size;
                tracked.path = event.path;
                delete tracked.reason;
                break;
            case "failed":
                tracked.status = "failed";
                tracked.reason = event.reason;
                break;
        }
        return tracked;
    }

    // A dropped connection ended every transfer: they can be asked again
    resetInFlight(): void {
        for (const t of this.byId.values()) {
            if (t.status === "downloading") {
                t.status = "pending";
                t.received = 0;
            }
        }
    }

    isDownloading(): boolean {
        for (const t of this.byId.values()) {
            if (t.status === "downloading") return true;
        }
        return false;
    }

    // Ids not downloaded yet (pending or failed), optionally of some kinds
    missingIds(kinds?: readonly AssetKind[]): number[] {
        const out: number[] = [];
        for (const [id, t] of this.byId) {
            if (t.status === "done" || t.status === "downloading") continue;
            if (kinds && !kinds.includes(t.entry.kind)) continue;
            out.push(id);
        }
        return out;
    }

    progress(): DownloadProgress {
        const out: DownloadProgress = {
            total: 0,
            done: 0,
            failed: 0,
            receivedBytes: 0,
            totalBytes: 0,
            active: false,
        };
        for (const id of this.wave) {
            const t = this.byId.get(id);
            if (!t) continue;
            out.total++;
            out.totalBytes += t.entry.size;
            out.receivedBytes += t.received;
            if (t.status === "done") out.done++;
            else if (t.status === "failed") out.failed++;
            else out.active = true;
        }
        return out;
    }
}
