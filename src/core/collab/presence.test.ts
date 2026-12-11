import { describe, expect, it } from "vitest";
import {
    CURSOR_MARGIN_LANES,
    cursorXFromPointer,
    PRESENCE_INTERVAL_MS,
    PresenceOutbox,
    PresenceStore,
    selectionForPresence,
} from "./presence";
import { MAX_PRESENCE_SELECTION, type PresenceUpdate } from "./protocol";
import { VirtualClock } from "./testHarness";

describe("PresenceStore", () => {
    it("keeps what each peer last sent and drops people who left", () => {
        const store = new PresenceStore();
        let changes = 0;
        store.subscribe(() => changes++);
        store.setPeers([
            { clientId: 2, color: "#f00", label: "Ana" },
            { clientId: 3, color: "#0f0", label: "Bo" },
        ]);
        store.apply(2, { cursor: { time: 100, x: 1.5 } });
        store.apply(2, { selection: [7, 8] });
        store.apply(3, { selection: [8] });
        // Unknown clients are ignored
        store.apply(9, { cursor: { time: 1, x: 0 } });

        const snap = store.snapshot();
        expect(snap).toBe(store.snapshot());
        expect(snap.cursors).toEqual([
            { clientId: 2, time: 100, x: 1.5, color: "#f00", label: "Ana" },
        ]);
        expect(snap.selection.get(7)).toBe("#f00");
        expect(snap.selection.has(8)).toBe(true);
        expect(store.cursorOf(2)).toEqual({ time: 100, x: 1.5 });
        expect(store.cursorOf(3)).toBeNull();

        store.apply(2, { cursor: null });
        expect(store.snapshot().cursors).toEqual([]);
        expect(store.cursorOf(2)).toBeNull();
        // The selection is kept when only the cursor changes
        expect(store.snapshot().selection.get(7)).toBe("#f00");

        store.setPeers([{ clientId: 3, color: "#0f0", label: "Bo" }]);
        expect(store.snapshot().selection.has(7)).toBe(false);
        expect(changes).toBeGreaterThan(0);
    });
});

describe("PresenceOutbox", () => {
    function outbox() {
        const clock = new VirtualClock();
        const sent: PresenceUpdate[] = [];
        const box = new PresenceOutbox((u) => sent.push(u), {
            now: () => clock.now,
            schedule: clock.schedule,
        });
        return { clock, sent, box };
    }

    it("sends at a limited rate and always ends with the latest cursor", () => {
        const { clock, sent, box } = outbox();
        box.setCursor({ time: 10.2, x: 0.123 });
        expect(sent).toEqual([{ cursor: { time: 10, x: 0.12 } }]);
        // Within the interval: held back, only the last one goes
        box.setCursor({ time: 20, x: 1 });
        box.setCursor({ time: 30, x: 2.5 });
        expect(sent).toHaveLength(1);
        clock.advance(PRESENCE_INTERVAL_MS);
        expect(sent[1]).toEqual({ cursor: { time: 30, x: 2.5 } });
        // The same position again (once rounded) sends nothing
        clock.advance(PRESENCE_INTERVAL_MS);
        box.setCursor({ time: 30.3, x: 2.501 });
        expect(sent).toHaveLength(2);
        box.setCursor(null);
        expect(sent[2]).toEqual({ cursor: null });
    });

    it("sends selection changes and everything again for a newcomer", () => {
        const { clock, sent, box } = outbox();
        box.setSelection(new Set([3, 1]));
        expect(sent).toEqual([{ selection: [1, 3] }]);
        clock.advance(PRESENCE_INTERVAL_MS);
        box.setSelection(new Set([1, 3]));
        expect(sent).toHaveLength(1);
        box.resendAll();
        expect(sent[1]).toEqual({ cursor: null, selection: [1, 3] });
        box.stop();
        clock.advance(PRESENCE_INTERVAL_MS);
        box.setSelection(new Set());
        expect(sent).toHaveLength(2);
    });

    it("measures the cursor in lane widths and hides it far from the lanes", () => {
        // 4 lanes of 50 px starting at 100 px
        expect(cursorXFromPointer(100, 100, 50, 4)).toBe(0);
        expect(cursorXFromPointer(225, 100, 50, 4)).toBe(2.5);
        // Within the margin around the lanes
        expect(cursorXFromPointer(0, 100, 50, 4)).toBe(-CURSOR_MARGIN_LANES);
        expect(cursorXFromPointer(400, 100, 50, 4)).toBe(4 + CURSOR_MARGIN_LANES);
        // Farther away it is off the playfield
        expect(cursorXFromPointer(-1, 100, 50, 4)).toBeNull();
        expect(cursorXFromPointer(401, 100, 50, 4)).toBeNull();
        expect(cursorXFromPointer(150, 100, 0, 4)).toBeNull();
    });

    it("sends no ids for a huge selection", () => {
        const ids = new Set(
            Array.from({ length: MAX_PRESENCE_SELECTION + 1 }, (_, i) => i + 1),
        );
        expect(selectionForPresence(ids)).toEqual([]);
    });
});
