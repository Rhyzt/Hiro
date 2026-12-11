// Pings: marks at a time of the map another mapper (or this one) points
// at. Each one shows for PING_DURATION_MS; the playfield and the minimap
// read the store on every frame while one is active, without React renders.

import type { ClientId, CollabPing } from "./protocol";

export const PING_DURATION_MS = 6000;

export interface ActivePing {
    clientId: ClientId;
    time: number;
    // Lane widths from the left edge of the lanes (absent: the whole width)
    x?: number;
    color: string;
    label: string;
    avatar?: string;
    // When it arrived, on this mapper's clock (performance.now)
    shownAt: number;
}

export interface PingSender {
    color: string;
    label: string;
    avatar?: string;
}

export class PingStore {
    private pings: ActivePing[] = [];
    private readonly listeners = new Set<() => void>();

    add(ping: CollabPing, sender: PingSender, now: number): void {
        this.prune(now);
        // A newer ping of the same mapper replaces theirs
        this.pings = this.pings.filter((p) => p.clientId !== ping.clientId);
        this.pings.push({
            clientId: ping.clientId,
            time: ping.time,
            ...(ping.x !== undefined ? { x: ping.x } : {}),
            color: sender.color,
            label: sender.label,
            ...(sender.avatar !== undefined ? { avatar: sender.avatar } : {}),
            shownAt: now,
        });
        this.changed();
    }

    // The pings still showing at `now`
    active(now: number): readonly ActivePing[] {
        this.prune(now);
        return this.pings;
    }

    clear(): void {
        if (this.pings.length === 0) return;
        this.pings = [];
        this.changed();
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private prune(now: number): void {
        if (this.pings.some((p) => now - p.shownAt >= PING_DURATION_MS)) {
            this.pings = this.pings.filter((p) => now - p.shownAt < PING_DURATION_MS);
        }
    }

    private changed(): void {
        for (const listener of this.listeners) listener();
    }
}

// 0 → 1 over the ping's life (for the pulse and the fade)
export function pingProgress(ping: ActivePing, now: number): number {
    return Math.min(1, Math.max(0, (now - ping.shownAt) / PING_DURATION_MS));
}
