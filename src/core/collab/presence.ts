// Live cursors and selections of the other mappers.
//
// Presence is not part of the chart: it is relayed, never sequenced, and an
// update may be dropped. PresenceStore keeps what the others last sent, for
// the playfield to draw on every frame without React renders. PresenceOutbox
// sends this client's own cursor and selection at a limited rate.

import {
    MAX_CURSOR_X,
    MAX_PRESENCE_SELECTION,
    type ClientId,
    type CollabCursor,
    type PresenceUpdate,
} from "./protocol";

// At most one update per this many ms (about 30 per second)
export const PRESENCE_INTERVAL_MS = 33;

// A mouse this many lane widths beyond the lanes still shows to the others;
// farther away it counts as off the playfield
export const CURSOR_MARGIN_LANES = 2;

// Cursor x of a mouse at `pointerX` px (see CollabCursor), or null when it
// is too far from the lanes to show
export function cursorXFromPointer(
    pointerX: number,
    fieldLeftPx: number,
    laneWidth: number,
    keyCount: number,
): number | null {
    if (!(laneWidth > 0)) return null;
    const x = (pointerX - fieldLeftPx) / laneWidth;
    const margin = Math.min(CURSOR_MARGIN_LANES, MAX_CURSOR_X - keyCount);
    if (!Number.isFinite(x) || x < -margin || x > keyCount + margin) {
        return null;
    }
    return x;
}

export interface PresencePeer {
    clientId: ClientId;
    color: string;
    label: string;
    avatar?: string;
}

export interface RemoteCursor extends CollabCursor {
    clientId: ClientId;
    color: string;
    label: string;
    avatar?: string;
    // The mouse left the playfield: this is where it was last
    parked?: boolean;
    // The mapper has not touched Hiro for a while
    afk?: boolean;
}

export interface PresenceSnapshot {
    cursors: readonly RemoteCursor[];
    // Note id -> color of the mapper who has it selected
    selection: ReadonlyMap<number, string>;
}

const EMPTY_SNAPSHOT: PresenceSnapshot = {
    cursors: [],
    selection: new Map(),
};

interface Entry {
    // The last spot on the playfield (null: never on it so far)
    cursor: CollabCursor | null;
    parked: boolean;
    afk: boolean;
    selection: readonly number[];
}

export class PresenceStore {
    private readonly entries = new Map<ClientId, Entry>();
    private peers = new Map<ClientId, PresencePeer>();
    private readonly listeners = new Set<() => void>();
    private cache: PresenceSnapshot | null = EMPTY_SNAPSHOT;

    // The other mappers online (entries of anyone else are dropped)
    setPeers(peers: readonly PresencePeer[]): void {
        this.peers = new Map(peers.map((p) => [p.clientId, p]));
        for (const id of [...this.entries.keys()]) {
            if (!this.peers.has(id)) this.entries.delete(id);
        }
        this.changed();
    }

    apply(clientId: ClientId, update: PresenceUpdate): void {
        if (!this.peers.has(clientId)) return;
        const prev = this.entries.get(clientId) ?? {
            cursor: null,
            parked: false,
            afk: false,
            selection: [],
        };
        this.entries.set(clientId, {
            // A mouse that leaves keeps its last spot until it comes back
            cursor: update.cursor ?? prev.cursor,
            parked:
                update.cursor !== undefined
                    ? update.cursor === null
                    : prev.parked,
            afk: update.afk ?? prev.afk,
            selection: update.selection ?? prev.selection,
        });
        this.changed();
    }

    clear(): void {
        this.entries.clear();
        this.peers.clear();
        this.changed();
    }

    // Where another mapper's mouse is, or was last (null: it has not been on
    // the playfield)
    cursorOf(clientId: ClientId): CollabCursor | null {
        return this.entries.get(clientId)?.cursor ?? null;
    }

    snapshot(): PresenceSnapshot {
        if (this.cache !== null) return this.cache;
        const cursors: RemoteCursor[] = [];
        const selection = new Map<number, string>();
        for (const [clientId, entry] of this.entries) {
            const peer = this.peers.get(clientId);
            if (peer === undefined) continue;
            if (entry.cursor !== null) {
                cursors.push({
                    ...entry.cursor,
                    clientId,
                    color: peer.color,
                    label: peer.label,
                    ...(peer.avatar !== undefined
                        ? { avatar: peer.avatar }
                        : {}),
                    ...(entry.parked ? { parked: true } : {}),
                    ...(entry.afk ? { afk: true } : {}),
                });
            }
            for (const id of entry.selection) selection.set(id, peer.color);
        }
        this.cache = { cursors, selection };
        return this.cache;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private changed(): void {
        this.cache = null;
        for (const listener of this.listeners) listener();
    }
}

// Cursors are sent with whole ms and x to a hundredth of a lane
function roundCursor(cursor: CollabCursor): CollabCursor {
    return {
        time: Math.round(cursor.time),
        x: Math.round(cursor.x * 100) / 100,
    };
}

function sameCursor(a: CollabCursor | null, b: CollabCursor | null): boolean {
    if (a === null || b === null) return a === b;
    return a.time === b.time && a.x === b.x;
}

// The ids a selection is sent as: sorted, none when it is too large
export function selectionForPresence(ids: ReadonlySet<number>): number[] {
    if (ids.size > MAX_PRESENCE_SELECTION) return [];
    return [...ids].sort((a, b) => a - b);
}

export interface OutboxClock {
    now: () => number;
    schedule: (run: () => void, delayMs: number) => void;
}

// Sends this client's cursor and selection, at most one update per
// PRESENCE_INTERVAL_MS, always ending with the latest values
export class PresenceOutbox {
    private sentCursor: CollabCursor | null = null;
    private sentSelection = "";
    private sentAfk = false;
    private pending: PresenceUpdate = {};
    private lastSentAt = -Infinity;
    private timerArmed = false;
    private stopped = false;

    constructor(
        private readonly send: (update: PresenceUpdate) => void,
        private readonly clock: OutboxClock,
    ) {}

    setCursor(cursor: CollabCursor | null): void {
        const rounded = cursor === null ? null : roundCursor(cursor);
        const current =
            this.pending.cursor !== undefined
                ? this.pending.cursor
                : this.sentCursor;
        if (sameCursor(rounded, current)) return;
        this.pending.cursor = rounded;
        this.flush();
    }

    setSelection(ids: ReadonlySet<number>): void {
        const selection = selectionForPresence(ids);
        const key = selection.join(",");
        if (this.pending.selection === undefined && key === this.sentSelection) {
            return;
        }
        this.pending.selection = selection;
        this.flush();
    }

    // Whether this mapper has been away from Hiro for a while
    setAfk(afk: boolean): void {
        if (afk === (this.pending.afk ?? this.sentAfk)) return;
        this.pending.afk = afk;
        this.flush();
    }

    // Someone joined: send everything again so they see it (what was waiting
    // to be sent is newer)
    resendAll(): void {
        this.pending = {
            ...(this.sentAfk ? { afk: true } : {}),
            cursor: this.sentCursor,
            selection: this.sentSelection
                ? this.sentSelection.split(",").map(Number)
                : [],
            ...this.pending,
        };
        this.flush();
    }

    stop(): void {
        this.stopped = true;
    }

    private flush(): void {
        if (this.stopped || this.timerArmed) return;
        const wait = this.lastSentAt + PRESENCE_INTERVAL_MS - this.clock.now();
        if (wait > 0) {
            this.timerArmed = true;
            this.clock.schedule(() => {
                this.timerArmed = false;
                this.flush();
            }, wait);
            return;
        }
        const update = this.pending;
        this.pending = {};
        if (
            update.cursor === undefined &&
            update.selection === undefined &&
            update.afk === undefined
        ) {
            return;
        }
        if (update.cursor !== undefined) this.sentCursor = update.cursor;
        if (update.selection !== undefined) {
            this.sentSelection = update.selection.join(",");
        }
        if (update.afk !== undefined) this.sentAfk = update.afk;
        this.lastSentAt = this.clock.now();
        this.send(update);
    }
}
