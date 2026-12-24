import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
    invoke: vi.fn(async () => ({ audioPath: "song.mp3", previewTimeMs: 5000 })),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
    readFile: vi.fn(async () => new Uint8Array(4)),
}));

type ParamCall = [method: string, value: number, time: number];

class FakeParam {
    value = 1;
    calls: ParamCall[] = [];
    cancelScheduledValues(time: number) {
        this.calls.push(["cancel", 0, time]);
    }
    setValueAtTime(value: number, time: number) {
        this.calls.push(["set", value, time]);
    }
    linearRampToValueAtTime(value: number, time: number) {
        this.calls.push(["ramp", value, time]);
    }
    setTargetAtTime(value: number, time: number) {
        this.calls.push(["target", value, time]);
    }
}

class FakeNode {
    gain = new FakeParam();
    connect() {}
    disconnect() {}
}

let autoplayBlocked = false;
let context: FakeContext;
let audio: FakeAudio;

class FakeContext {
    state = autoplayBlocked ? "suspended" : "running";
    currentTime = 0;
    destination = {};
    onstatechange: (() => void) | null = null;
    // Created in this order by the player: fade, volume
    gains: FakeNode[] = [];
    constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        context = this;
    }
    createAnalyser() {
        return new FakeNode();
    }
    createGain() {
        const node = new FakeNode();
        this.gains.push(node);
        return node;
    }
    createMediaElementSource() {
        return new FakeNode();
    }
    async resume() {
        if (autoplayBlocked || this.state === "running") return;
        this.state = "running";
        this.onstatechange?.();
    }
    async close() {}
}

class FakeAudio {
    src = "";
    preload = "";
    readyState = 1;
    duration = 60;
    currentTime = 0;
    paused = true;
    onended: (() => void) | null = null;
    onplaying: (() => void) | null = null;
    constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        audio = this;
    }
    async play() {
        if (autoplayBlocked) throw new Error("NotAllowedError");
        this.paused = false;
        this.onplaying?.();
    }
    pause() {
        this.paused = true;
    }
    load() {}
}

const last = (calls: ParamCall[]) => calls[calls.length - 1];
const fadeCalls = () => context.gains[0].gain.calls;
const lastRamp = () => last(fadeCalls().filter(([m]) => m === "ramp"));

describe("HomeMusicPlayer", () => {
    let win: EventTarget;

    async function createPlayer() {
        const { HomeMusicPlayer } = await import("./homeMusic");
        return new HomeMusicPlayer();
    }

    beforeEach(() => {
        // The opening fade happens once per app run
        vi.resetModules();
        autoplayBlocked = false;
        win = new EventTarget();
        vi.stubGlobal("window", win);
        vi.stubGlobal("Audio", FakeAudio);
        vi.stubGlobal("AudioContext", FakeContext);
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:song");
        vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("fades the first song in over 3 s and the next ones as before", async () => {
        const player = await createPlayer();
        expect(await player.play("a.osu")).toBe("playing");
        expect(lastRamp()).toEqual(["ramp", 1, 3]);

        fadeCalls().length = 0;
        context.currentTime = 10;
        await player.play("b.osu");
        expect(lastRamp()).toBeUndefined();
        expect(last(fadeCalls())).toEqual(["target", 1, 10]);
    });

    it("keeps the fade going when the volume changes", async () => {
        const player = await createPlayer();
        await player.play("a.osu");
        const before = fadeCalls().length;
        player.setVolume(0.2);
        expect(fadeCalls()).toHaveLength(before);
        expect(last(context.gains[1].gain.calls)).toEqual(["target", 0.2, 0]);
    });

    it("pauses and resumes from the same position", async () => {
        const player = await createPlayer();
        await player.play("a.osu");
        audio.currentTime = 42;
        const song = audio;

        player.pause();
        expect(song.paused).toBe(true);
        player.resume();
        expect(audio).toBe(song);
        expect(song.paused).toBe(false);
        expect(song.currentTime).toBe(42);
    });

    it("stays silent when paused while the song loads", async () => {
        const player = await createPlayer();
        const loading = player.play("a.osu");
        player.pause();
        expect(await loading).toBe("playing");
        expect(audio.paused).toBe(true);
        expect(lastRamp()).toBeUndefined();

        player.resume();
        expect(audio.paused).toBe(false);
        expect(lastRamp()).toEqual(["ramp", 1, 3]);
    });

    it("starts the fade at the gesture that unlocks a blocked autoplay", async () => {
        autoplayBlocked = true;
        const player = await createPlayer();
        await player.play("a.osu");
        expect(player.isWaitingForGesture()).toBe(true);
        expect(lastRamp()).toBeUndefined();

        autoplayBlocked = false;
        context.currentTime = 7;
        win.dispatchEvent(new Event("pointerdown"));
        await vi.waitFor(() => expect(lastRamp()).toEqual(["ramp", 1, 10]));
        expect(player.isWaitingForGesture()).toBe(false);
    });

    it("leaves the pause gestures to the pause control", async () => {
        autoplayBlocked = true;
        const player = await createPlayer();
        player.ignoreGesture = (e) => e.type === "keydown";
        await player.play("a.osu");

        autoplayBlocked = false;
        win.dispatchEvent(new Event("keydown"));
        expect(audio.paused).toBe(true);
        expect(player.isWaitingForGesture()).toBe(true);
    });

    it("does not resume a paused song on the next click", async () => {
        const player = await createPlayer();
        await player.play("a.osu");
        player.pause();
        win.dispatchEvent(new Event("pointerdown"));
        expect(audio.paused).toBe(true);
    });
});
