import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORK_IDLE_LIMIT_MS } from "../core/workTimer";
import { ChartWorkTimer } from "./chartWorkTimer";

describe("ChartWorkTimer", () => {
    beforeEach(() => {
        vi.stubGlobal("document", {
            visibilityState: "visible",
            hasFocus: () => true,
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("tracks the target chart and notifies subscribers", () => {
        const timer = new ChartWorkTimer();
        const listener = vi.fn();
        const stop = timer.subscribe(listener);

        timer.setTarget("c:/s/song.ssc#2", true);
        expect(timer.snapshot()).toMatchObject({
            key: "c:/s/song.ssc#2",
            sessionMs: 0,
        });
        expect(listener).toHaveBeenCalled();

        stop();
        listener.mockClear();
        timer.setTarget(null, false);
        expect(listener).not.toHaveBeenCalled();
        expect(timer.snapshot().key).toBeNull();
    });

    it("follows its chart when the key is renamed", () => {
        const timer = new ChartWorkTimer();
        timer.setTarget("c:/s/song.sm#0", true);
        timer.renameKey("c:/s/song.sm#0", "c:/s/song.ssc#0");
        expect(timer.snapshot().key).toBe("c:/s/song.ssc#0");
    });

    it("moves to the new index after an earlier chart of its file is removed", () => {
        const timer = new ChartWorkTimer();
        timer.setTarget("c:/s/song.ssc#2", true);
        timer.shiftAfterChartRemoval("C:\\S\\song.ssc", 0);
        expect(timer.snapshot().key).toBe("c:/s/song.ssc#1");
        // Its own chart removed: no target left
        timer.shiftAfterChartRemoval("C:/s/song.ssc", 1);
        expect(timer.snapshot().key).toBeNull();
    });

    it("reports idle after the inactivity limit only while paused", () => {
        vi.useFakeTimers();
        vi.stubGlobal("window", {
            setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
            clearInterval: (id: number) => clearInterval(id),
            addEventListener: () => {},
            removeEventListener: () => {},
        });
        try {
            const timer = new ChartWorkTimer();
            timer.start();
            timer.setTarget("c:/s/song.osu#0", true);
            vi.advanceTimersByTime(WORK_IDLE_LIMIT_MS - 1000);
            expect(timer.snapshot().idle).toBe(false);
            vi.advanceTimersByTime(2000);
            expect(timer.snapshot().idle).toBe(true);
            expect(timer.snapshot().away).toBe(true);
            // Playback counts as activity
            timer.setPlaying(true);
            vi.advanceTimersByTime(1000);
            expect(timer.snapshot().idle).toBe(false);
            expect(timer.snapshot().away).toBe(false);
            // Leaving the editor is never idle, but may be away
            timer.setPlaying(false);
            timer.setTarget("c:/s/song.osu#0", false);
            vi.advanceTimersByTime(1000);
            expect(timer.snapshot().idle).toBe(false);
            expect(timer.snapshot().away).toBe(true);
            timer.stop();
        } finally {
            vi.useRealTimers();
        }
    });
});
