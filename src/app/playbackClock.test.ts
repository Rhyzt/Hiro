import { describe, expect, it } from "vitest";
import { PlaybackClock } from "./playbackClock";

function fakePlayer() {
    return { playing: false, songMs: 0, timeMs() { return this.songMs; } };
}

describe("PlaybackClock", () => {
    it("reads the audio clock only while it plays", () => {
        const player = fakePlayer();
        const clock = new PlaybackClock(player);
        clock.publish(1200);
        player.songMs = 5000;
        expect(clock.getNow()).toBe(1200);
        player.playing = true;
        expect(clock.getNow()).toBe(5000);
        expect(clock.getSnapshot()).toBe(1200);
    });

    it("notifies subscribers only when the time changes", () => {
        const clock = new PlaybackClock(fakePlayer());
        let calls = 0;
        const unsubscribe = clock.subscribe(() => calls++);
        clock.publish(10);
        clock.publish(10);
        clock.publish(20);
        expect(calls).toBe(2);
        unsubscribe();
        clock.publish(30);
        expect(calls).toBe(2);
        expect(clock.getSnapshot()).toBe(30);
    });
});
