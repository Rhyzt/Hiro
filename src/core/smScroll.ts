// StepMania / Etterna scroll by beats (ArrowEffects::GetYOffset): how far a
// note is from the receptors is
//     (displayed beat of the note - displayed beat of the song) * speed now
// Displayed beats integrate #SCROLLS over beats, so a warp keeps its beats on
// screen and the field jumps on reaching it. #SPEEDS scales the whole field by
// its ratio at the current moment.
//
// With the gimmick preview off the editor spaces notes by time instead, but
// warps still take their beats (buildSmWarpTrack): nothing else tells their
// rows apart.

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
    SM_BEAT_EPS,
    type SmBeatClock,
    type SmGimmickMarker,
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

// Where beats and times go before any scroll, in ms at the reference speed (so
// px per ms means the same as in an SV track)
export interface SmAxis {
    ofBeat: (beat: number) => number;
    // What the song reaches at `ms`: after a warp that starts then
    ofTime: (ms: number) => number;
    ofNote: (note: Note) => SmNoteBeats;
    toBeat: (pos: number) => number;
    toTime: (pos: number) => number;
    // The beats of a warp take no time
    takesTime: (pos: number) => boolean;
}

export interface SmScrollTrack {
    clock: SmBeatClock;
    axis: SmAxis;
    // True when it scrolls as in the game; false: by time, with the warps open
    byBeats: boolean;
    // #SCROLLS over the axis
    scroll: SvScrollTrack;
    msPerBeat: number;
    // #BPMS as played, on their own beats (a timing point only has a time,
    // which every beat of a warp shares)
    bpms: readonly SmBeatValue[];
    speeds: readonly SmSpeedRamp[];
    // Beats of the notes drawn so far (see smTrackNoteBeats)
    noteBeats: WeakMap<Note, SmNoteBeats>;
    // Axis positions of the notes drawn so far (see smTrackNoteAxis)
    noteAxis: WeakMap<Note, SmNoteBeats>;
    // Stretches of the gimmicks drawn so far (see smMarkerSpan)
    markerSpans: WeakMap<SmGimmickMarker, SmAxisRange>;
}

// Beats of a note's head and end (the same beat when it is not a hold), or
// their positions on an axis
export interface SmNoteBeats {
    head: number;
    tail: number;
}

// The scroll at one moment of the song: made once per frame, then used for
// every note and line
export interface SmScrollFrame {
    track: SmScrollTrack;
    songBeat: number;
    songAxis: number;
    speed: number;
    anchor: SvAnchor;
}

export interface SmAxisRange {
    start: number;
    end: number;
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
    const ofBeat = (beat: number) => beat * msPerBeat;
    return {
        clock,
        axis: {
            ofBeat,
            ofTime: (ms) => ofBeat(clock.msToBeat(ms)),
            ofNote: (note) => {
                const { head, tail } = smNoteBeats(clock, note);
                return { head: ofBeat(head), tail: ofBeat(tail) };
            },
            toBeat: (pos) => pos / msPerBeat,
            toTime: (pos) => clock.beatToMs(pos / msPerBeat),
            takesTime: (pos) => {
                const beat = pos / msPerBeat;
                return (
                    clock.beatToMs(beat + 1e-3) - clock.beatToMs(beat - 1e-3) >=
                    1e-6
                );
            },
        },
        byBeats: true,
        // The first ratio also covers the beats before it
        scroll: buildSvTrackFromSpeedSegments(segments[0]?.speed ?? 1, segments),
        msPerBeat,
        bpms: resolveSmImplicitWarps(timing).bpms.filter((b) => b.value > 0),
        speeds: buildSpeedRamps(timing, clock),
        noteBeats: new WeakMap(),
        noteAxis: new WeakMap(),
        markerSpans: new WeakMap(),
    };
}

// By time, as with no scroll at all, but each warp takes the room its beats
// have at its BPM. undefined without warps: plain time does.
export function buildSmWarpTrack(
    timing: SmTimingData,
    songEndMs: number,
): SmScrollTrack | undefined {
    const clock = getCachedSmBeatClock(timing);
    const { states } = clock;
    if (!states.some((st) => st.warpedAfter)) return undefined;

    // Room taken by the warps before each knot, and where the knot starts
    const before: number[] = [];
    const starts: number[] = [];
    let room = 0;
    states.forEach((st, i) => {
        before.push(room);
        starts.push(st.arriveSec * 1000 + room);
        if (st.warpedAfter && i + 1 < states.length) {
            room += ((states[i + 1].beat - st.beat) * 60000) / st.bpmAfter;
        }
    });

    const roomAtBeat = (beat: number): number => {
        const i = lastIndexWhere(
            states.length,
            (k) => states[k].beat <= beat + SM_BEAT_EPS,
        );
        if (i < 0) return 0;
        const st = states[i];
        const inside = st.warpedAfter ? Math.max(0, beat - st.beat) : 0;
        return before[i] + (inside * 60000) / st.bpmAfter;
    };
    const locate = (pos: number) => {
        const i = lastIndexWhere(starts.length, (k) => starts[k] <= pos + 1e-6);
        if (i < 0) return { beat: clock.msToBeat(pos), ms: pos, inWarp: false };
        const st = states[i];
        const pauseMs = (st.departSec - st.arriveSec) * 1000;
        const ms = st.arriveSec * 1000 + (pos - starts[i]);
        const moved = pos - starts[i] - pauseMs;
        if (moved <= 0) return { beat: st.beat, ms, inWarp: false };
        const beat = st.beat + (moved * st.bpmAfter) / 60000;
        return st.warpedAfter
            ? { beat, ms: st.departSec * 1000, inWarp: true }
            : { beat, ms, inWarp: false };
    };

    return {
        clock,
        axis: {
            ofBeat: (beat) => clock.beatToMs(beat) + roomAtBeat(beat),
            ofTime: (ms) => {
                const i = lastIndexWhere(
                    states.length,
                    (k) => states[k].arriveSec <= ms / 1000 + SM_BEAT_EPS,
                );
                return ms + (i < 0 ? 0 : before[i]);
            },
            ofNote: (note) => {
                const { head, tail } = smNoteBeats(clock, note);
                const end = isHoldNote(note) ? note.release : note.time;
                return {
                    head: note.time + roomAtBeat(head),
                    tail: end + roomAtBeat(tail),
                };
            },
            toBeat: (pos) => locate(pos).beat,
            toTime: (pos) => locate(pos).ms,
            takesTime: (pos) => !locate(pos).inWarp,
        },
        byBeats: false,
        scroll: buildSvTrackFromSpeedSegments(1, []),
        msPerBeat: 60000 / dominantBpm(clock.timingPoints, songEndMs),
        bpms: resolveSmImplicitWarps(timing).bpms.filter((b) => b.value > 0),
        speeds: [],
        noteBeats: new WeakMap(),
        noteAxis: new WeakMap(),
        markerSpans: new WeakMap(),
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
    const songAxis = track.axis.ofTime(nowMs);
    return {
        track,
        songBeat,
        songAxis,
        speed: smSpeedAt(track.speeds, songBeat, nowMs),
        anchor: createSvAnchor(track.scroll, songAxis),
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

// Where a note goes on the track's axis, worked out once per note
export function smTrackNoteAxis(track: SmScrollTrack, note: Note): SmNoteBeats {
    let axis = track.noteAxis.get(note);
    if (!axis) {
        axis = track.axis.ofNote(note);
        track.noteAxis.set(note, axis);
    }
    return axis;
}

// Stretch of a gimmick on the track's axis. By beats a stop or delay takes no
// room; by time it does, and the note on its beat goes before the stop and
// after the delay.
export function smMarkerSpan(
    track: SmScrollTrack,
    mk: SmGimmickMarker,
): SmAxisRange {
    let span = track.markerSpans.get(mk);
    if (!span) {
        span = markerSpanOn(track, mk);
        track.markerSpans.set(mk, span);
    }
    return span;
}

function markerSpanOn(track: SmScrollTrack, mk: SmGimmickMarker): SmAxisRange {
    const { axis } = track;
    const at = axis.ofBeat(mk.beat);
    const endMs = mk.endTimeMs ?? mk.timeMs;
    switch (mk.kind) {
        case "warp":
        case "fake":
            return { start: at, end: axis.ofBeat(mk.beat + mk.value) };
        case "speed":
            return {
                start: at,
                end: endMs > mk.timeMs ? axis.ofTime(endMs) : at,
            };
        case "stop":
            return {
                start: at,
                end: track.byBeats ? at : at + endMs - mk.timeMs,
            };
        case "delay":
            return {
                start: track.byBeats ? at : at - (endMs - mk.timeMs),
                end: at,
            };
        default:
            return { start: at, end: at };
    }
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

export function smAxisToY(
    frame: SmScrollFrame,
    pos: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
    cursor?: SvSegmentCursor,
): number {
    return svTimeToYAnchored(
        frame.anchor,
        pos,
        pxPerMs * frame.speed,
        hitY,
        upscroll,
        cursor,
    );
}

export function smBeatToY(
    frame: SmScrollFrame,
    beat: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
    cursor?: SvSegmentCursor,
): number {
    const pos = frame.track.axis.ofBeat(beat);
    return smAxisToY(frame, pos, pxPerMs, hitY, upscroll, cursor);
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
    const pos = frame.track.axis.ofTime(ms);
    return smAxisToY(frame, pos, pxPerMs, hitY, upscroll, cursor);
}

// Axis position drawn at `y`: the nearest one to the song when the scroll
// folds. With a speed of 0 everything is on the receptors: the song's own.
function smYToAxis(
    frame: SmScrollFrame,
    y: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean,
): number {
    const { track, songAxis, speed } = frame;
    if (speed === 0) return songAxis;
    // A negative speed is the same scroll the other way up
    return svYToTime(
        track.scroll,
        y,
        songAxis,
        pxPerMs * Math.abs(speed),
        hitY,
        speed < 0 ? !upscroll : upscroll,
    );
}

export function smYToBeat(
    frame: SmScrollFrame,
    y: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    return frame.track.axis.toBeat(
        smYToAxis(frame, y, pxPerMs, hitY, upscroll),
    );
}

export function smYToTime(
    frame: SmScrollFrame,
    y: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    return frame.track.axis.toTime(
        smYToAxis(frame, y, pxPerMs, hitY, upscroll),
    );
}

// Song time drawn at `y`, for the audio behind the lanes: NaN inside a warp,
// whose beats have no audio
export function smYToAudioTime(
    frame: SmScrollFrame,
    y: number,
    pxPerMs: number,
    hitY: number,
    upscroll: boolean = false,
): number {
    const { axis } = frame.track;
    const pos = smYToAxis(frame, y, pxPerMs, hitY, upscroll);
    return axis.takesTime(pos) ? axis.toTime(pos) : NaN;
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

// Axis positions drawn between `minPx` and `maxPx` from the receptors (positive
// = not reached yet). Several ranges when the scroll folds.
export function smVisibleAxisRanges(
    frame: SmScrollFrame,
    minPx: number,
    maxPx: number,
    pxPerMs: number,
): SmAxisRange[] {
    const { track, songAxis, speed } = frame;
    const scale = pxPerMs * speed;
    if (scale === 0) {
        return minPx <= 0 && maxPx >= 0
            ? [{ start: -Infinity, end: Infinity }]
            : [];
    }
    return svVisibleTimeRanges(
        track.scroll,
        songAxis,
        Math.min(minPx / scale, maxPx / scale),
        Math.max(minPx / scale, maxPx / scale),
    );
}

export function smVisibleBeatRanges(
    frame: SmScrollFrame,
    minPx: number,
    maxPx: number,
    pxPerMs: number,
): SmBeatRange[] {
    const { axis } = frame.track;
    return smVisibleAxisRanges(frame, minPx, maxPx, pxPerMs).map((r) => ({
        start: axis.toBeat(r.start),
        end: axis.toBeat(r.end),
    }));
}
