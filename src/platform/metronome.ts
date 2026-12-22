import type { TimingPoint } from "../core/model";
import { gridLines } from "../core/grid";
import type { Player } from "./player";

const LOOKAHEAD_MS = 100;
const MIN_BEEP_GAP_MS = 25; // caps audible metronome clicks at 40 Hz (2400 BPM)
const MAX_BEEPS_PER_TICK = 12;

// Schedules synthesized beat clicks directly on Player's AudioContext clock.
// Downbeats (measure lines) play a higher accent than regular beats.
export class MetronomeScheduler {
    private volume: GainNode;
    private active = new Set<OscillatorNode>();
    private lastScheduledMs = -Infinity;

    constructor(private readonly player: Player) {
        this.volume = player.ctx.createGain();
        this.volume.gain.value = 0.5;
        this.volume.connect(player.output);
    }

    setVolume(volume: number): void {
        this.volume.gain.value = volume;
    }

    reset(): void {
        for (const osc of this.active) {
            try {
                osc.stop();
            } catch {
                // Already stopped
            }
        }
        this.active.clear();
        this.lastScheduledMs = -Infinity;
    }

    tick(timingPoints: TimingPoint[], offsetMs: number): void {
        if (!this.player.clockReady) return;

        const now = this.player.timeMs();
        // The offset is real time (as in ClickScheduler), the window song time
        const songOffsetMs = offsetMs * this.player.rate;
        const windowStart = now + songOffsetMs - 5;
        const windowEnd =
            now + songOffsetMs + LOOKAHEAD_MS * this.player.rate;
        const from = Math.max(windowStart, this.lastScheduledMs);
        if (windowEnd <= from) return;

        const ctxNow = this.player.ctx.currentTime;
        let scheduled = 0;
        for (const line of gridLines(timingPoints, from, windowEnd, 1)) {
            if (line.time <= this.lastScheduledMs + MIN_BEEP_GAP_MS) continue;
            const ctxTime =
                this.player.toCtxTime(line.time) - offsetMs / 1000;
            if (ctxTime >= ctxNow - 0.005) {
                this.scheduleBeep(
                    Math.max(ctxTime, ctxNow),
                    line.kind === "measure",
                );
                scheduled++;
            }
            this.lastScheduledMs = line.time;
            if (scheduled >= MAX_BEEPS_PER_TICK) break;
        }
    }

    private scheduleBeep(atCtxTime: number, accent: boolean): void {
        const ctx = this.player.ctx;
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const env = ctx.createGain();

        osc.type = "square";
        osc.frequency.setValueAtTime(accent ? 1500 : 1000, atCtxTime);
        osc.frequency.exponentialRampToValueAtTime(
            accent ? 1100 : 750,
            atCtxTime + 0.03,
        );

        filter.type = "lowpass";
        filter.frequency.setValueAtTime(accent ? 4200 : 2800, atCtxTime);

        const peak = accent ? 0.95 : 0.7;
        env.gain.setValueAtTime(0.0001, atCtxTime);
        env.gain.linearRampToValueAtTime(peak, atCtxTime + 0.002);
        env.gain.exponentialRampToValueAtTime(0.0001, atCtxTime + 0.048);

        osc.connect(filter);
        filter.connect(env);
        env.connect(this.volume);

        this.active.add(osc);
        osc.onended = () => {
            this.active.delete(osc);
            osc.disconnect();
            filter.disconnect();
            env.disconnect();
        };

        osc.start(atCtxTime);
        osc.stop(atCtxTime + 0.052);
    }
}
