// StepMania / Etterna scroll by beats (ArrowEffects::GetYOffset): how far a
// note is from the receptors is
//     (displayed beat of the note - displayed beat of the song) * speed now
// Displayed beats integrate #SCROLLS over beats, so a warp keeps its beats on
// screen and the field jumps on reaching it. #SPEEDS scales the whole field by
// its ratio at the current moment.

import {
    isHoldNote,
    type Note,
    type SmBeatValue,
    type SmTimingData,
} from "./model";
import {
    beatToRow,
    getCachedSmBeatClock,
    lastIndexWhere,
    noteBeatOn,
    resolveSmImplicitWarps,
    type SmBeatClock,
} from "./smTiming";
import { SM_ROWS_PER_BEAT } from "./snaps";
import {
    buildSvTrackFromSpeedSegments,
    createSvAnchor,
    dominantBpm,
    svTimeToYAnchored,
    svVisibleTimeRanges,
    svYToTime,
    type SvAnchor,
    type SvScrollTrack,
    type SvSegmentCursor,
} from "./svEdit";

interface SmSpeedRamp {
    row: number;
    startMs: number;
    endMs: number;
    fromRatio: number;
    toRatio: number;
    hasDuration: boolean;
}

export interface SmScrollTrack {
    clock: SmBeatClock;
    // #SCROLLS over beats. Its axis is `beat * msPerBeat` instead of a time:
    // ms at the reference BPM, so px per ms means the same as in an SV track
    scroll: SvScrollTrack;
    msPerBeat: number;
    // #BPMS as played, on their own beats (a timing point only has a time,
    // which every beat of a warp shares)
    bpms: readonly SmBeatValue[];
    speeds: readonly SmSpeedRamp[];
    // Beats of the notes drawn so far (see smTrackNoteBeats)
    noteBeats: WeakMap<Note, SmNoteBeats>;
}

// Beats of a note's head and end (the same beat when it is not a hold)
export interface SmNoteBeats {
    head: number;
    tail: number;
}

// The scroll at one moment of the song: made once per frame, then used for
// every note and line
export interface SmScrollFrame {
    track: SmScrollTrack;
    songBeat: number;
    speed: number;
    anchor: SvAnchor;
}

export interface SmBeatRange {
    start: number;
    end: number;
}

function buildSpeedRamps(
    timing: SmTimingData,
    clock: SmBeatClock,
): SmSpeedRamp[] {
    const delayByRow = new Map<number, number>();
    for (const d of timing.delays) {
        if (!(d.value > 0)) continue;
        const row = beatToRow(d.beat);
        delayByRow.set(row, (delayByRow.get(row) ?? 0) + d.value * 1000);
    }
    // When the song reaches a beat, before the delay on it
    const arriveMs = (beat: number): number =>
        clock.beatToMs(beat) - (delayByRow.get(beatToRow(beat)) ?? 0);

    const sorted = [...timing.speeds].sort((a, b) => a.beat - b.beat);
    let prevRatio = 1;
    return sorted.map((seg) => {
        const startMs = arriveMs(seg.beat);
        const ramp: SmSpeedRamp = {
            row: beatToRow(seg.beat),
            startMs,
            endMs:
                seg.unit === "seconds"
                    ? startMs + seg.duration * 1000
                    : arriveMs(seg.beat + seg.duration),
            fromRatio: prevRatio,
            toRatio: seg.ratio,
            hasDuration: seg.duration > 0,
        };
        prevRatio = seg.ratio;
        return ramp;
    });
}

export function buildSmScrollTrack(
    timing: SmTimingData,
    songEndMs: number,
): SmScrollTrack {
    const clock = getCachedSmBeatClock(timing);
    const msPerBeat = 60000 / dominantBpm(clock.timingPoints, songEndMs);
    const segments = [...timing.scrolls]
        .sort((a, b) => a.beat - b.beat)
        .map((s) => ({
            startTime: (beatToRow(s.beat) / SM_ROWS_PER_BEAT) * msPerBeat,
            speed: s.value,
        }));
    return {
        clock,
        // The first ratio also covers the beats before it
        scroll: buildSvTrackFromSpeedSegments(segments[0]?.speed ?? 1, segments),
        msPerBeat,
        bpms: resolveSmImplicitWarps(timing).bpms.filter((b) => b.value > 0),
        speeds: buildSpeedRamps(timing, clock),
        noteBeats: new WeakMap(),
    };
}

// #SPEEDS ratio at one moment (TimingData::GetDisplayedSpeedPercent). The song
// beat picks the segment and the time says how far its ramp has gone.
export function smSpeedAt(
    speeds: readonly SmSpeedRamp[],
    songBeat: number,
    nowMs: number,
): number {
    if (speeds.length === 0) return 1;
    const row = beatToRow(songBeat);
    // Before the first segment, that segment already counts
    const index = Math.max(
        0,
        lastIndexWhere(speeds.length, (k) => speeds[k].row <= row),
    );
    const ramp = speeds[index];
    if (index === 0) {
        if (!ramp.hasDuration) return ramp.toRatio;
        if (nowMs < ramp.startMs) return 1;
    }
    const span = ramp.endMs - ramp.startMs;
    if (nowMs > ramp.endMs || span === 0) return ramp.toRatio;
    const progress = (nowMs - ramp.startMs) / span;
    return ramp.fromRatio + (ramp.toRatio - ramp.fromRatio) * progress;
}

export function createSmScrollFrame(
    track: SmScrollTrack,
    nowMs: number,
): SmScrollFrame {
    const songBeat = track.clock.msToBeat(nowMs);
    return {
        track,
        songBeat,
        speed: smSpeedAt(track.speeds, songBeat, nowMs),
        anchor: createSvAnchor(track.scroll, songBeat * track.msPerBeat),
    };
}

export function smNoteBeats(clock: SmBeatClock, note: Note): SmNoteBeats {
    const head = noteBeatOn(clock, note.smBeat, note.time);
    return {
        head,
        tail: isHoldNote(note)
            ? noteBeatOn(clock, note.smEndBeat, note.release)
            : head,
    };
}

// smNoteBeats worked out once per note, for the views that draw every frame
// (notes are immutable, and a timing change makes a new track)
export function smTrackNoteBeats(track: SmScrollTrack, note: Note): SmNoteBeats {
    let beats = track.noteBeats.get(note);
    if (!beats) {
        beats = smNoteBeats(track.clock, note);
        track.noteBeats.set(note, beats);
    }
    return beats;
}

// Last beat StepMania draws notes on, `maxPx` being where the field ends
// (FindLastDisplayedBeat). Its search never goes past 30 beats ahead (16 when
// the speed is under 0.75) and can stop earlier when the scroll folds: that is
// why some notes pop in while playing gimmick charts.
export function smLastDrawnBeat(
    frame: SmScrollFrame,
    maxPx: number,
    pxPerMs: number,
): number {
    let searchBeats = 10;
    let last = frame.songBeat + searchBeats;
    for (let i = 0; i < 20; i++) {
        const px = smBeatToY(frame, last, pxPerMs, 0, true);
        last += px > maxPx ? -searchBeats : searchBeats;
        searchBeats /= 2;
    }
    return frame.speed < 0.75 ? Math.min(last, frame.songBeat + 16) : last;
}

export function smBeatToY(
    frame: SmScrollFrame,
    beat: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
    cursor?: SvSegmentCursor,
): number {
    return svTimeToYAnchored(
        frame.anchor,
        beat * frame.track.msPerBeat,
        pxPerMs * frame.speed,
        hitY,
        upscroll,
        cursor,
    );
}

// Spot of a moment of the song: what is there on its beat (a warp's last one)
export function smTimeToY(
    frame: SmScrollFrame,
    ms: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
    cursor?: SvSegmentCursor,
): number {
    const beat = frame.track.clock.msToBeat(ms);
    return smBeatToY(frame, beat, pxPerMs, hitY, upscroll, cursor);
}

// Beat drawn at `y`: the nearest one to the song beat when the scroll folds.
// With a speed of 0 every beat is on the receptors: the song beat is returned.
export function smYToBeat(
    frame: SmScrollFrame,
    y: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    const { track, songBeat, speed } = frame;
    if (speed === 0) return songBeat;
    // A negative speed is the same scroll the other way up
    return (
        svYToTime(
            track.scroll,
            y,
            songBeat * track.msPerBeat,
            pxPerMs * Math.abs(speed),
            hitY,
            speed < 0 ? !upscroll : upscroll,
        ) / track.msPerBeat
    );
}

export function smYToTime(
    frame: SmScrollFrame,
    y: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    return frame.track.clock.beatToMs(
        smYToBeat(frame, y, pxPerMs, hitY, upscroll),
    );
}

// notesInBox by beats: tells apart the notes of a warp, which share one time
export function smNotesInBox(
    clock: SmBeatClock,
    notes: readonly Note[],
    minLane: number,
    maxLane: number,
    minBeat: number,
    maxBeat: number,
    padBeats: number = 0,
): Note[] {
    return notes.filter((n) => {
        if (n.lane < minLane || n.lane > maxLane) return false;
        const { head, tail } = smNoteBeats(clock, n);
        return head - padBeats <= maxBeat && tail + padBeats >= minBeat;
    });
}

// Beats drawn between `minPx` and `maxPx` from the receptors (positive = not
// reached yet). Several ranges when the scroll folds.
export function smVisibleBeatRanges(
    frame: SmScrollFrame,
    minPx: number,
    maxPx: number,
    pxPerMs: number,
): SmBeatRange[] {
    const { track, songBeat, speed } = frame;
    const scale = pxPerMs * speed;
    if (scale === 0) {
        return minPx <= 0 && maxPx >= 0
            ? [{ start: -Infinity, end: Infinity }]
            : [];
    }
    return svVisibleTimeRanges(
        track.scroll,
        songBeat * track.msPerBeat,
        Math.min(minPx / scale, maxPx / scale),
        Math.max(minPx / scale, maxPx / scale),
    ).map((r) => ({
        start: r.start / track.msPerBeat,
        end: r.end / track.msPerBeat,
    }));
}
