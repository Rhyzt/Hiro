// Test-only helpers: a virtual clock for the loopback sequencer and a client
// wired the same way the editor wires it (useCollabSession).

import type { Chart } from "../model";
import {
    applyLocalChange,
    applyLocalUndo,
    createCollabClient,
    receiveBatch,
    receiveIdBlock,
    rejectBatch,
    rejoinCollabClient,
    type CollabClient,
    type LocalChangeOptions,
    type LocalChangeResult,
    type RejoinResult,
} from "./clientState";
import type {
    LoopbackConnection,
    LoopbackMember,
    LoopbackSequencer,
} from "./loopback";
import type { ServerMessage } from "./protocol";

export class VirtualClock {
    now = 0;
    private order = 0;
    private tasks: { at: number; order: number; run: () => void }[] = [];

    schedule = (run: () => void, delayMs: number): void => {
        this.tasks.push({ at: this.now + delayMs, order: this.order++, run });
    };

    get pending(): number {
        return this.tasks.length;
    }

    // Runs every task due by `now + ms` in time order
    advance(ms: number): void {
        const until = this.now + ms;
        for (;;) {
            this.tasks.sort((a, b) => a.at - b.at || a.order - b.order);
            const next = this.tasks[0];
            if (next === undefined || next.at > until) break;
            this.tasks.shift();
            this.now = Math.max(this.now, next.at);
            next.run();
        }
        this.now = until;
    }

    // Delivers everything still in flight (and what that triggers)
    flush(): void {
        while (this.tasks.length > 0) this.advance(60_000);
    }
}

// Deterministic PRNG (mulberry32)
export function seededRandom(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export class TestClient {
    client: CollabClient;
    selection: ReadonlySet<number> = new Set();
    connection: LoopbackConnection;

    constructor(sequencer: LoopbackSequencer, member?: LoopbackMember) {
        this.connection = sequencer.connect((msg) => this.onMessage(msg), member);
        this.client = createCollabClient(this.connection.welcome);
    }

    // The connection drops (messages still on their way to the sequencer
    // are lost) and the client joins again, like useCollabSession's
    // reconnect. Returns null when the client had to start over.
    rejoin(
        sequencer: LoopbackSequencer,
        member?: LoopbackMember,
    ): RejoinResult | null {
        this.connection.close();
        this.connection = sequencer.connect((msg) => this.onMessage(msg), member);
        const kept = rejoinCollabClient(this.client, this.connection.welcome);
        this.client = kept?.client ?? createCollabClient(this.connection.welcome);
        for (const batch of kept?.resend ?? []) {
            this.connection.send({
                type: "submit",
                batchId: batch.batchId,
                ops: [...batch.ops],
            });
        }
        return kept;
    }

    get view(): Chart {
        return this.client.state.view;
    }

    get confirmed(): Chart {
        return this.client.state.confirmed;
    }

    private onMessage(msg: ServerMessage): void {
        if (msg.type === "batch") {
            this.client = receiveBatch(this.client, msg.batch);
        } else if (msg.type === "idBlock") {
            this.client = receiveIdBlock(this.client, msg.block);
        } else if (msg.type === "batchRejected") {
            this.client = rejectBatch(this.client, msg.batchId);
        }
    }

    private apply(result: LocalChangeResult | null): LocalChangeResult | null {
        if (result === null) return null;
        this.client = result.client;
        this.selection = result.selection;
        if (result.batch !== null) {
            this.connection.send({
                type: "submit",
                batchId: result.batch.batchId,
                ops: [...result.batch.ops],
            });
        }
        if (result.requestIdBlock) {
            this.connection.send({ type: "requestIdBlock" });
        }
        return result;
    }

    edit(
        change: (c: Chart) => Chart,
        options: Partial<LocalChangeOptions> = {},
    ): LocalChangeResult | null {
        return this.apply(
            applyLocalChange(this.client, change, this.selection, {
                skipUnchanged: true,
                ...options,
            }),
        );
    }

    undo(): LocalChangeResult | null {
        return this.apply(applyLocalUndo(this.client, "undo", this.selection));
    }

    redo(): LocalChangeResult | null {
        return this.apply(applyLocalUndo(this.client, "redo", this.selection));
    }
}
