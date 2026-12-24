import { takeRateSlot, type Rate } from "../core/collab/rateLimit";
import type { Player } from "./player";

// Several messages in a row make one sound
const SOUND_RATE: Rate = { max: 1, windowMs: 1500 };
// Two short rising notes (Hz, seconds after the start)
const NOTES = [
    { hz: 660, at: 0 },
    { hz: 880, at: 0.08 },
];
const NOTE_SEC = 0.16;

// The sound of a new collab chat message, through the player's output (so
// it follows the output device like everything else)
export class ChatSound {
    private times: number[] = [];

    constructor(private readonly player: Player) {}

    play(volume: number): void {
        if (volume <= 0) return;
        if (!takeRateSlot(this.times, performance.now(), SOUND_RATE)) return;
        const { ctx } = this.player;
        if (ctx.state === "running") this.schedule(volume);
        else ctx.resume().then(() => this.schedule(volume), () => {});
    }

    private schedule(volume: number): void {
        const { ctx, output } = this.player;
        for (const note of NOTES) {
            const start = ctx.currentTime + note.at;
            const osc = ctx.createOscillator();
            const env = ctx.createGain();
            osc.type = "sine";
            osc.frequency.value = note.hz;
            env.gain.setValueAtTime(0.0001, start);
            env.gain.linearRampToValueAtTime(volume * 0.5, start + 0.008);
            env.gain.exponentialRampToValueAtTime(0.0001, start + NOTE_SEC);
            osc.connect(env);
            env.connect(output);
            osc.onended = () => {
                osc.disconnect();
                env.disconnect();
            };
            osc.start(start);
            osc.stop(start + NOTE_SEC + 0.01);
        }
    }
}
