import { noteTimesInWindow } from "../core/schedule";
import type { Note } from "../core/model";
import type { Player } from "./player";

const LOOKAHEAD_MS = 200; // how much of the song is scheduled in advance

export class ClickScheduler {
    private ctx: AudioContext;
    private player: Player;
    private master: GainNode; // overall volume of the clicks
    private scheduledUntil = 0; // song time (ms) up to which clicks are scheduled
    private pending = new Set<OscillatorNode>();

    constructor(player: Player) {
        this.player = player;
        this.ctx = player.ctx; // the same clock as the music
        this.master = this.ctx.createGain();
        this.master.connect(this.ctx.destination);
    }

    // Volume of the clicks, from 0 to 1
    setVolume(volume: number): void {
        this.master.gain.value = volume;
    }

    // Playback started or jumped: forget what was scheduled and cancel it
    reset(songMs: number): void {
        this.scheduledUntil = songMs;
        for (const osc of this.pending) osc.stop();
        this.pending.clear();
    }

    // Call on every screen frame while playing.
    // offsetMs > 0 makes the clicks sound earlier.
    tick(notes: Note[], offsetMs: number): void {
        const player = this.player;
        if (!player.playing) return;

        const now = this.ctx.currentTime;
        const until = player.timeMs() + LOOKAHEAD_MS * player.rate;

        for (const t of noteTimesInWindow(notes, this.scheduledUntil, until)) {
            // The same song-to-sound-card link the music uses
            const when = player.toCtxTime(t) - offsetMs / 1000;
            if (when < now - 0.02) continue; // too late to be useful
            this.click(Math.max(when, now));
        }
        this.scheduledUntil = until;
    }

    // A short beep, scheduled to start exactly at `when`
    private click(when: number): void {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "square"; // brighter than a sine: easier to hear over music
        osc.frequency.value = 1600;
        gain.gain.setValueAtTime(1, when);
        gain.gain.exponentialRampToValueAtTime(0.001, when + 0.04);
        osc.connect(gain);
        gain.connect(this.master);
        osc.onended = () => this.pending.delete(osc);
        this.pending.add(osc);
        osc.start(when);
        osc.stop(when + 0.04);
    }
}