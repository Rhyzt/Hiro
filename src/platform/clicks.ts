import {
    chordClickGain,
    chordLineVolume,
    chordSampleGain,
    chordVolumeMultiplier,
    collapseChordSamples,
    type ChordVolumeMap,
    equalChordGain,
    fallbackClickGain,
    generalSampleSet,
    HITSOUND_CLAP,
    HITSOUND_FINISH,
    HITSOUND_WHISTLE,
    isRepeatedLiveChordHit,
    resolveNoteHitsound,
    type LiveChordHit,
    type SampleSetName,
} from "../core/hitsounds";
import type { Chart, Note } from "../core/model";
import { CHORD_TOLERANCE_MS, noteChordsInWindow } from "../core/schedule";
import { HitsoundBank } from "./hitsoundBank";
import type { Player } from "./player";
import { isChartNoteUnjudgeable } from "../core/smTiming";

const LOOKAHEAD_MS = 200; // how much of the song is scheduled in advance

export type AdditionKind = "whistle" | "finish" | "clap";

// Map samples of one chord, collected so repeated ones play once
// ("Same volume for chords")
interface ChordSample {
    key: string;
    buffer: AudioBuffer;
    volume: number;
}

export class ClickScheduler {
    private ctx: AudioContext;
    private player: Player;
    // Every sound enters here: the part of the volume above 100% is applied
    // before the compressor, so boosted chords are compressed, not clipped
    private input: GainNode;
    private bus: DynamicsCompressorNode; // soft limiter for multi-note chords & keysounds
    private master: GainNode; // overall volume of hitsounds/clicks (up to 1)
    private bank: HitsoundBank;
    // Default hitsounds follow the timing line / note sample volume
    private lineVolume = false;
    // Per-keymode chord-size multipliers (editor playback only)
    private chordVolumes: ChordVolumeMap = {};
    private noiseBuffer: AudioBuffer | null = null;
    // User-chosen default hitsound; null uses the synthesized click
    private defaultSample: AudioBuffer | null = null;
    private scheduledUntil = 0; // song time (ms) up to which hitsounds are scheduled
    private pending = new Set<AudioScheduledSourceNode>();
    // "Same volume for chords": fixed click gain and one sound per chord
    private equalChords = false;
    // Chord whose first live hit (Playtest) already sounded
    private lastLiveChord: LiveChordHit | null = null;

    constructor(player: Player) {
        this.player = player;
        this.ctx = player.ctx; // the same clock as the music

        this.bus = this.ctx.createDynamicsCompressor();
        this.bus.threshold.value = -6;
        this.bus.knee.value = 12;
        this.bus.ratio.value = 4;
        this.bus.attack.value = 0.002;
        this.bus.release.value = 0.06;

        this.input = this.ctx.createGain();
        this.input.connect(this.bus);
        this.master = this.ctx.createGain();
        this.bus.connect(this.master);
        this.master.connect(player.output);

        this.bank = new HitsoundBank(this.ctx, player.output);
    }

    // Previews start the shared context if needed; a failure only means the
    // preview stays silent (the Player reports a stalled output)
    private resumeContext(): void {
        this.ctx.resume().catch(() => {});
    }

    // Volume of hitsounds / clicks, from 0 to MAX_CLICK_VOLUME: up to 1 it
    // scales the output, the rest boosts the input of the compressor
    setVolume(volume: number): void {
        const v = Number.isFinite(volume) ? Math.max(0, volume) : 0;
        this.master.gain.value = Math.min(1, v);
        this.input.gain.value = Math.max(1, v);
    }

    setLineVolume(on: boolean): void {
        this.lineVolume = on;
    }

    setChordVolumes(map: ChordVolumeMap): void {
        this.chordVolumes = map;
    }

    // Gain of the default click for a chord during editor playback
    private chordExtraGain(chart: Chart, notes: readonly Note[]): number {
        const chord = this.equalChords
            ? 1
            : chordVolumeMultiplier(
                  this.chordVolumes,
                  chart.keyCount,
                  notes.length,
              );
        return this.lineVolume ? chord * chordLineVolume(chart, notes) : chord;
    }

    setDefaultSample(buffer: AudioBuffer | null): void {
        this.defaultSample = buffer;
    }

    // Every hit plays at the same volume whatever the chord size, and a
    // sample repeated inside a chord plays once
    setEqualChordVolume(on: boolean): void {
        this.equalChords = on;
        this.lastLiveChord = null;
    }

    // Decodes a default hitsound file with this scheduler's AudioContext
    async decodeDefaultSample(bytes: ArrayBuffer): Promise<AudioBuffer> {
        return this.ctx.decodeAudioData(bytes);
    }

    async loadMapHitsounds(
        mapPath: string,
        chart: Chart,
        virtualFileMap?: Readonly<Record<string, string>>,
    ): Promise<void> {
        await this.bank.loadForMap(mapPath, chart, virtualFileMap);
    }

    async ensureChartHitsounds(chart: Chart): Promise<void> {
        await this.bank.ensureChartSamples(chart);
    }

    clearMapHitsounds(): void {
        this.bank.clear();
    }

    listMapSampleFiles(excludeAudioFile?: string): string[] {
        return this.bank.listSampleFiles(excludeAudioFile);
    }

    registerMapSampleFile(relPath: string, fullPath: string): void {
        this.bank.registerFile(relPath, fullPath);
    }

    // Map folder files the chart's hitsounds play (shared in collab sessions)
    referencedMapSampleFiles(chart: Chart): string[] {
        return this.bank.referencedSampleFiles(chart);
    }

    async previewSampleFile(sampleKey: string): Promise<boolean> {
        const vol = Math.max(0.25, Math.min(1, this.master.gain.value));
        return this.bank.previewSample(sampleKey, vol);
    }

    previewAddition(
        kind: AdditionKind,
        set: SampleSetName = "normal",
        volume: number = 0.85,
    ): void {
        if (this.ctx.state === "suspended") {
            this.resumeContext();
        }
        this.playSynthAddition(kind, set, this.ctx.currentTime, volume);
    }

    // Plays an immediate single-note default click.
    playNow(): void {
        if (this.ctx.state === "suspended") {
            this.resumeContext();
        }
        this.click(this.ctx.currentTime, 1);
    }

    // Plays live feedback for a key press in Playtest or Hitsound preview:
    // uses the hit note's real map hitsound(s) when available, otherwise falls
    // back to default synthesized clicks and additions.
    playNoteNow(
        chart: Chart,
        note: Note | null,
        useMapHitsounds: boolean,
    ): void {
        if (this.ctx.state === "suspended") {
            this.resumeContext();
        }
        const now = this.ctx.currentTime;
        if (
            note &&
            (note.type === "mine" || isChartNoteUnjudgeable(chart, note))
        ) {
            return;
        }
        // Keys of one chord arrive one by one: only the first one sounds,
        // so a chord is as loud as a single note
        if (this.equalChords && note) {
            if (
                isRepeatedLiveChordHit(
                    this.lastLiveChord,
                    note.time,
                    now,
                    CHORD_TOLERANCE_MS,
                )
            ) {
                return;
            }
            this.lastLiveChord = { noteTime: note.time, at: now };
        }
        // Live hits: the line volume applies, the chord-size volumes do not
        const lineGain =
            this.lineVolume && note ? chordLineVolume(chart, [note]) : 1;
        if (!note || !useMapHitsounds) {
            this.click(now, 1, lineGain);
            return;
        }
        const playedSynthAdds = new Set<string>();
        const res = this.scheduleNoteMapSamples(
            chart,
            note,
            now,
            generalSampleSet(chart),
            playedSynthAdds,
            null,
        );
        if (!res.baseHandled && fallbackClickGain(1, res.volume) > 0) {
            this.click(now, 1, lineGain);
        }
    }

    // Playback started or jumped: forget what was scheduled and cancel it
    reset(songMs: number): void {
        this.scheduledUntil = songMs;
        this.lastLiveChord = null;
        for (const src of this.pending) {
            try {
                src.stop();
            } catch {
                // Already stopped naturally
            }
        }
        this.pending.clear();
    }

    // Call periodically while playing.
    // offsetMs > 0 makes hitsounds sound earlier.
    tick(chart: Chart, offsetMs: number, useMapHitsounds: boolean): void {
        const player = this.player;
        if (!player.clockReady) return;

        const now = this.ctx.currentTime;
        const until =
            player.timeMs() +
            (LOOKAHEAD_MS + Math.max(offsetMs, 0)) * player.rate;

        const { chords, nextFrom } = noteChordsInWindow(
            chart.notes,
            this.scheduledUntil,
            until,
        );

        const fallbackSet = useMapHitsounds
            ? generalSampleSet(chart)
            : "normal";

        for (const chord of chords) {
            const playable = chord.notes.filter(
                (n) => n.type !== "mine" && !isChartNoteUnjudgeable(chart, n),
            );
            if (playable.length === 0) continue;

            const when = player.toCtxTime(chord.time) - offsetMs / 1000;
            if (when < now - 0.02) continue;
            const playAt = Math.max(when, now);

            if (!useMapHitsounds) {
                this.click(
                    playAt,
                    playable.length,
                    this.chordExtraGain(chart, playable),
                );
                continue;
            }

            const fallbackNotes: Note[] = [];
            let fallbackVolSum = 0;
            const playedSynthAdds = new Set<string>();
            const chordSamples: ChordSample[] | null = this.equalChords
                ? []
                : null;

            for (const note of playable) {
                const res = this.scheduleNoteMapSamples(
                    chart,
                    note,
                    playAt,
                    fallbackSet,
                    playedSynthAdds,
                    chordSamples,
                );
                if (!res.baseHandled) {
                    fallbackNotes.push(note);
                    fallbackVolSum += res.volume;
                }
            }

            if (chordSamples) {
                for (const s of collapseChordSamples(chordSamples)) {
                    this.playBuffer(s.buffer, playAt, s.volume);
                }
            }

            const fallbackCount = fallbackNotes.length;
            if (fallbackCount > 0) {
                const avgVol = fallbackVolSum / fallbackCount;
                if (fallbackClickGain(fallbackCount, avgVol) > 0) {
                    this.click(
                        playAt,
                        fallbackCount,
                        this.chordExtraGain(chart, fallbackNotes),
                    );
                }
            }
        }

        this.scheduledUntil = nextFrom;
    }

    // Schedules map-folder samples for a note head, falling back to synthesized
    // default additions (Whistle / Finish / Clap) when no map file exists.
    // With `chordSamples`, map samples are collected there instead of played,
    // so the caller can play each distinct sample of the chord once.
    private scheduleNoteMapSamples(
        chart: Chart,
        note: Note,
        when: number,
        fallbackSet: SampleSetName,
        playedSynthAdds: Set<string>,
        chordSamples: ChordSample[] | null,
    ): { baseHandled: boolean; volume: number } {
        const resolved = resolveNoteHitsound(chart, note, fallbackSet);
        let baseHandled = false;
        const playSample = (
            key: string,
            buffer: AudioBuffer,
            volume: number,
        ) => {
            if (chordSamples) chordSamples.push({ key, buffer, volume });
            else this.playBuffer(buffer, when, volume);
        };

        if (resolved.baseSample) {
            const sample = this.bank.get(resolved.baseSample.key);
            if (sample === "silent") {
                baseHandled = true;
            } else if (sample) {
                playSample(
                    resolved.baseSample.key,
                    sample,
                    resolved.baseSample.volume,
                );
                baseHandled = true;
            }
        }

        const handledAddKinds = new Set<AdditionKind>();
        for (const add of resolved.additionSamples) {
            const sample = this.bank.get(add.key);
            const kind: AdditionKind | null = add.key.includes("hitwhistle")
                ? "whistle"
                : add.key.includes("hitfinish")
                  ? "finish"
                  : add.key.includes("hitclap")
                    ? "clap"
                    : null;

            if (sample === "silent") {
                if (kind) handledAddKinds.add(kind);
            } else if (sample) {
                playSample(add.key, sample, add.volume);
                if (kind) handledAddKinds.add(kind);
            }
        }

        const bits = resolved.hitSoundBits;
        if (bits !== 0 && resolved.volume > 0.001) {
            const pairs: readonly [number, AdditionKind][] = [
                [HITSOUND_WHISTLE, "whistle"],
                [HITSOUND_FINISH, "finish"],
                [HITSOUND_CLAP, "clap"],
            ];
            for (const [mask, kind] of pairs) {
                if ((bits & mask) === 0 || handledAddKinds.has(kind)) continue;
                const dedupKey = `${kind}:${resolved.additionSet}`;
                if (playedSynthAdds.has(dedupKey)) continue;
                playedSynthAdds.add(dedupKey);
                this.playSynthAddition(
                    kind,
                    resolved.additionSet,
                    when,
                    resolved.volume,
                );
            }
        }

        return { baseHandled, volume: resolved.volume };
    }

    private getNoiseBuffer(): AudioBuffer {
        if (this.noiseBuffer) return this.noiseBuffer;
        const len = Math.floor(this.ctx.sampleRate * 0.4);
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) {
            data[i] = Math.random() * 2 - 1;
        }
        this.noiseBuffer = buf;
        return buf;
    }

    private playSynthAddition(
        kind: AdditionKind,
        set: SampleSetName,
        when: number,
        volume: number,
    ): void {
        if (volume <= 0.001) return;

        if (kind === "whistle") {
            const baseFreq =
                set === "soft" ? 2150 : set === "drum" ? 3050 : 2620;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = set === "soft" ? "sine" : "triangle";
            osc.frequency.setValueAtTime(baseFreq, when);
            osc.frequency.exponentialRampToValueAtTime(
                baseFreq * 1.07,
                when + 0.085,
            );
            gain.gain.setValueAtTime(0.001, when);
            gain.gain.linearRampToValueAtTime(volume * 0.24, when + 0.005);
            gain.gain.exponentialRampToValueAtTime(0.001, when + 0.095);
            osc.connect(gain);
            gain.connect(this.input);
            osc.onended = () => {
                this.pending.delete(osc);
                osc.disconnect();
                gain.disconnect();
            };
            this.pending.add(osc);
            osc.start(when);
            osc.stop(when + 0.1);
            return;
        }

        if (kind === "clap") {
            const src = this.ctx.createBufferSource();
            src.buffer = this.getNoiseBuffer();
            const filter = this.ctx.createBiquadFilter();
            filter.type = "bandpass";
            filter.frequency.value =
                set === "soft" ? 1150 : set === "drum" ? 1950 : 1550;
            filter.Q.value = 1.6;

            const gain = this.ctx.createGain();
            const peak = volume * 0.45;
            gain.gain.setValueAtTime(peak, when);
            gain.gain.exponentialRampToValueAtTime(peak * 0.35, when + 0.012);
            gain.gain.setValueAtTime(peak * 0.9, when + 0.016);
            gain.gain.exponentialRampToValueAtTime(0.001, when + 0.085);

            src.connect(filter);
            filter.connect(gain);
            gain.connect(this.input);
            src.onended = () => {
                this.pending.delete(src);
                src.disconnect();
                filter.disconnect();
                gain.disconnect();
            };
            this.pending.add(src);
            src.start(when);
            src.stop(when + 0.09);
            return;
        }

        // Finish: high-passed cymbal wash + subtle low punch
        const src = this.ctx.createBufferSource();
        src.buffer = this.getNoiseBuffer();
        const hp = this.ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value =
            set === "soft" ? 2600 : set === "drum" ? 3800 : 3200;

        const nGain = this.ctx.createGain();
        nGain.gain.setValueAtTime(volume * 0.36, when);
        nGain.gain.exponentialRampToValueAtTime(0.001, when + 0.27);
        src.connect(hp);
        hp.connect(nGain);
        nGain.connect(this.input);
        src.onended = () => {
            this.pending.delete(src);
            src.disconnect();
            hp.disconnect();
            nGain.disconnect();
        };
        this.pending.add(src);
        src.start(when);
        src.stop(when + 0.28);

        const body = this.ctx.createOscillator();
        const bGain = this.ctx.createGain();
        body.type = "sine";
        body.frequency.setValueAtTime(set === "drum" ? 150 : 115, when);
        body.frequency.exponentialRampToValueAtTime(52, when + 0.08);
        bGain.gain.setValueAtTime(volume * 0.28, when);
        bGain.gain.exponentialRampToValueAtTime(0.001, when + 0.09);
        body.connect(bGain);
        bGain.connect(this.input);
        body.onended = () => {
            this.pending.delete(body);
            body.disconnect();
            bGain.disconnect();
        };
        this.pending.add(body);
        body.start(when);
        body.stop(when + 0.095);
    }

    private playBuffer(
        buffer: AudioBuffer,
        when: number,
        volume: number,
    ): void {
        if (volume <= 0.001) return;
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(volume, when);
        src.connect(gain);
        gain.connect(this.input);
        src.onended = () => {
            this.pending.delete(src);
            src.disconnect();
            gain.disconnect();
        };
        this.pending.add(src);
        src.start(when);
    }

    // Default click for one chord moment, played once and scaled by chord
    // size (custom samples and the synthesized click use their own curves),
    // or at one fixed gain with "Same volume for chords". `extraGain`: the
    // user's chord-size volume and / or the timing line volume.
    private click(when: number, chordSize: number, extraGain = 1): void {
        const extra = Number.isFinite(extraGain) ? Math.max(0, extraGain) : 1;
        if (this.defaultSample) {
            this.playBuffer(
                this.defaultSample,
                when,
                (this.equalChords
                    ? equalChordGain(chordSize)
                    : chordSampleGain(chordSize)) * extra,
            );
            return;
        }
        const gainScale =
            (this.equalChords
                ? equalChordGain(chordSize)
                : chordClickGain(chordSize)) * extra;
        if (gainScale <= 0.001) return;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "square";
        osc.frequency.value = 1600;
        gain.gain.setValueAtTime(gainScale, when);
        gain.gain.exponentialRampToValueAtTime(0.001, when + 0.04);
        osc.connect(gain);
        gain.connect(this.input);
        osc.onended = () => {
            this.pending.delete(osc);
            osc.disconnect();
            gain.disconnect();
        };
        this.pending.add(osc);
        osc.start(when);
        osc.stop(when + 0.04);
    }
}
