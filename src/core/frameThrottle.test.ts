import { describe, expect, it } from "vitest";
import { createFrameThrottle } from "./frameThrottle";

function fakeFrames() {
    const callbacks = new Map<number, () => void>();
    let nextId = 1;
    return {
        request: (cb: () => void) => {
            const id = nextId++;
            callbacks.set(id, cb);
            return id;
        },
        cancel: (id: number) => {
            callbacks.delete(id);
        },
        tick: () => {
            const pending = [...callbacks.values()];
            callbacks.clear();
            for (const cb of pending) cb();
        },
        size: () => callbacks.size,
    };
}

describe("createFrameThrottle", () => {
    it("runs once per frame with the latest value", () => {
        const frames = fakeFrames();
        const seen: number[] = [];
        const t = createFrameThrottle<number>(
            (v) => seen.push(v),
            frames.request,
            frames.cancel,
        );
        t.schedule(1);
        t.schedule(2);
        t.schedule(3);
        expect(frames.size()).toBe(1);
        expect(seen).toEqual([]);
        frames.tick();
        expect(seen).toEqual([3]);
        frames.tick();
        expect(seen).toEqual([3]);
    });

    it("flushes the pending value immediately and cancels its frame", () => {
        const frames = fakeFrames();
        const seen: number[] = [];
        const t = createFrameThrottle<number>(
            (v) => seen.push(v),
            frames.request,
            frames.cancel,
        );
        t.schedule(7);
        t.flush();
        expect(seen).toEqual([7]);
        expect(frames.size()).toBe(0);
        t.flush();
        expect(seen).toEqual([7]);

        t.schedule(8);
        t.cancel();
        frames.tick();
        expect(seen).toEqual([7]);
    });
});
