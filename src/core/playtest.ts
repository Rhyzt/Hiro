import {
    isHoldNote,
    noteEnd,
    type Chart,
    type ChartFormat,
    type Note,
} from "./model";
import {
    comboHitAtBeat,
    getCachedSmBeatClock,
    isChartNoteUnjudgeable,
    noteBeatOn,
} from "./smTiming";

const MIN_PLAYTEST_SPEED = 0.2;
const MAX_PLAYTEST_SPEED = 3.5;
export const DEFAULT_PLAYTEST_SPEED = 0.9;
export type PlaytestJudgmentMode = "default" | "mapOd" | "custom";

// Default osu!mania OD8 preset (ms): MAX, 300, 200, 100, 50, MISS
export const DEFAULT_PLAYTEST_WINDOWS: JudgmentWindows = {
    max: 15,
    w300: 37,
    w200: 70,
    w100: 100,
    w50: 124,
    miss: 161,
};

export type Judgment = "MAX" | "300" | "200" | "100" | "50" | "MISS";

export interface JudgmentWindows {
    max: number;
    w300: number;
    w200: number;
    w100: number;
    w50: number;
    miss: number;
}

export interface JudgmentCounts {
    MAX: number;
    "300": number;
    "200": number;
    "100": number;
    "50": number;
    MISS: number;
}

export type PlaytestNoteStatus =
    | "pending"
    | "holding"
    | "hit"
    | "dropped"
    | "avoided"
    | "fake"
    | "missed";

export interface PlaytestNote {
    note: Note;
    status: PlaytestNoteStatus;
    rollLifeUntilMs?: number;
    // StepMania #COMBOS: what hitting the head / finishing the hold adds to
    // the combo (1 when absent)
    comboGain?: number;
    endComboGain?: number;
    // Starts before the run's start position: only shown (dimmed) during the
    // lead-in, never judged. Its status is always "fake".
    leadIn?: boolean;
}

export interface HitErrorSample {
    timeMs: number;
    deltaMs: number; // negative = early, positive = late
    judgment: Judgment;
}

export interface PlaytestState {
    od: number;
    windows: JudgmentWindows;
    startTimeMs: number;
    // Song ms the run starts before startTimeMs (0 = no lead-in)
    leadMs: number;
    notes: PlaytestNote[];
    counts: JudgmentCounts;
    mineHits: number;
    lastJudgmentIsMine: boolean;
    combo: number;
    maxCombo: number;
    lastJudgment: Judgment | null;
    lastJudgmentAtMs: number;
    hitErrors: HitErrorSample[];
    laneMineSafeUntilMs: Record<number, number>;
    finished: boolean;
}

const MAX_ERROR_SAMPLES = 32;
const LN_RELEASE_SCALE = 1.5;
const ROLL_TIMEOUT_MS = 500;
const MAX_MINE_PRESS_WINDOW_MS = 45;
const MINE_HOLD_TRIGGER_MS = 40;
const MINE_TAP_COOLDOWN_MS = 90;
export const AUTO_TAP_PULSE_MS = 65;

export interface PlaytestAutoResult {
    hitNotes: Note[];
    activeLanes: Set<number>;
}

function minePressWindowMs(windows: JudgmentWindows): number {
    return Math.min(windows.w100, MAX_MINE_PRESS_WINDOW_MS);
}

export function clampPlaytestSpeed(pxPerMs: number): number {
    const clamped = Math.min(
        MAX_PLAYTEST_SPEED,
        Math.max(MIN_PLAYTEST_SPEED, pxPerMs),
    );
    return Math.round(clamped * 100) / 100;
}

// Standard osu!mania hit windows (ms) derived from Overall Difficulty (OD 0..10).
export function maniaWindows(od: number): JudgmentWindows {
    const clampedOd = Math.min(10, Math.max(0, od));
    return {
        max: 16.5,
        w300: 64 - 3 * clampedOd,
        w200: 97 - 3 * clampedOd,
        w100: 127 - 3 * clampedOd,
        w50: 151 - 3 * clampedOd,
        miss: 188 - 3 * clampedOd,
    };
}

function clampWindowMs(val: unknown, fallback: number): number {
    if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
    return Math.round(Math.min(500, Math.max(1, val)) * 10) / 10;
}

// Ensures custom judgment windows are valid and non-decreasing (MAX <= 300 <= ... <= MISS).
export function sanitizeJudgmentWindows(raw: unknown): JudgmentWindows {
    const rec =
        raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {};
    const max = clampWindowMs(rec.max, DEFAULT_PLAYTEST_WINDOWS.max);
    const w300 = Math.max(
        max,
        clampWindowMs(rec.w300, DEFAULT_PLAYTEST_WINDOWS.w300),
    );
    const w200 = Math.max(
        w300,
        clampWindowMs(rec.w200, DEFAULT_PLAYTEST_WINDOWS.w200),
    );
    const w100 = Math.max(
        w200,
        clampWindowMs(rec.w100, DEFAULT_PLAYTEST_WINDOWS.w100),
    );
    const w50 = Math.max(
        w100,
        clampWindowMs(rec.w50, DEFAULT_PLAYTEST_WINDOWS.w50),
    );
    const miss = Math.max(
        w50,
        clampWindowMs(rec.miss, DEFAULT_PLAYTEST_WINDOWS.miss),
    );
    return { max, w300, w200, w100, w50, miss };
}

// Quaver's judgment windows (ms): MARV, PERF, GREAT, GOOD, OKAY, MISS
export const QUAVER_PLAYTEST_WINDOWS: JudgmentWindows = {
    max: 18,
    w300: 43,
    w200: 76,
    w100: 106,
    w50: 127,
    miss: 164,
};

// Etterna Judge 5 (ms): Marvelous, Perfect, Great, Good, Bad, then a press
// up to 180 ms away counts as a miss
export const ETTERNA_J5_PLAYTEST_WINDOWS: JudgmentWindows = {
    max: 18,
    w300: 38,
    w200: 76,
    w100: 113,
    w50: 151,
    miss: 180,
};

export interface MapJudgmentPreset {
    label: string;
    windows: JudgmentWindows;
}

// Windows of the map's own game (the "mapOd" judgment mode): the chart's OD
// in .osu (only .osu stores one), Quaver's in .qua, Etterna J5 in .sm / .ssc
export function mapJudgmentPreset(
    format: ChartFormat,
    mapOd: number,
): MapJudgmentPreset {
    switch (format) {
        case "qua":
            return { label: "Quaver", windows: { ...QUAVER_PLAYTEST_WINDOWS } };
        case "sm":
        case "ssc":
            return {
                label: "Etterna J5",
                windows: { ...ETTERNA_J5_PLAYTEST_WINDOWS },
            };
        default:
            return { label: `Map OD${mapOd}`, windows: maniaWindows(mapOd) };
    }
}

export function resolvePlaytestWindows(
    mode: PlaytestJudgmentMode,
    customWindows: JudgmentWindows,
    mapOd: number,
    format: ChartFormat = "osu",
): JudgmentWindows {
    if (mode === "mapOd") return mapJudgmentPreset(format, mapOd).windows;
    if (mode === "custom") return sanitizeJudgmentWindows(customWindows);
    return { ...DEFAULT_PLAYTEST_WINDOWS };
}

// Windows in chart ms that last as long in real time at `playbackRate` as
// `windows` do at 1.00x (judging is done in chart time)
export function scaleWindowsForRate(
    windows: JudgmentWindows,
    playbackRate: number,
): JudgmentWindows {
    if (!(playbackRate > 0) || playbackRate === 1) return windows;
    return {
        max: windows.max * playbackRate,
        w300: windows.w300 * playbackRate,
        w200: windows.w200 * playbackRate,
        w100: windows.w100 * playbackRate,
        w50: windows.w50 * playbackRate,
        miss: windows.miss * playbackRate,
    };
}

function judgeDelta(
    absDeltaMs: number,
    windows: JudgmentWindows,
    scale: number = 1,
): Judgment | null {
    if (absDeltaMs <= windows.max * scale) return "MAX";
    if (absDeltaMs <= windows.w300 * scale) return "300";
    if (absDeltaMs <= windows.w200 * scale) return "200";
    if (absDeltaMs <= windows.w100 * scale) return "100";
    if (absDeltaMs <= windows.w50 * scale) return "50";
    if (absDeltaMs <= windows.miss * scale) return "MISS";
    return null;
}

function emptyJudgmentCounts(): JudgmentCounts {
    return {
        MAX: 0,
        "300": 0,
        "200": 0,
        "100": 0,
        "50": 0,
        MISS: 0,
    };
}

// osu!mania weighted accuracy (0..100). Returns 100 before any judgment is scored.
export function computePlaytestAccuracy(counts: JudgmentCounts): number {
    const total =
        counts.MAX +
        counts["300"] +
        counts["200"] +
        counts["100"] +
        counts["50"] +
        counts.MISS;
    if (total === 0) return 100;

    const weighted =
        (counts.MAX + counts["300"]) * 300 +
        counts["200"] * 200 +
        counts["100"] * 100 +
        counts["50"] * 50;
    return (weighted / (total * 300)) * 100;
}

function noteComboGains(
    chart: Chart,
    note: Note,
): Pick<PlaytestNote, "comboGain" | "endComboGain"> {
    const sm = chart.smTiming;
    if (!sm || sm.combos.length === 0) return {};
    const clock = getCachedSmBeatClock(sm);
    const comboGain = comboHitAtBeat(
        sm.combos,
        noteBeatOn(clock, note.smBeat, note.time),
    );
    if (!isHoldNote(note)) return { comboGain };
    return {
        comboGain,
        endComboGain: comboHitAtBeat(
            sm.combos,
            noteBeatOn(clock, note.smEndBeat, note.release),
        ),
    };
}

// Song ms that go by in `seconds` of real time at `playbackRate`
export function playtestLeadMs(seconds: number, playbackRate: number): number {
    if (!(seconds > 0) || !(playbackRate > 0)) return 0;
    return seconds * 1000 * playbackRate;
}

// Notes of a run: the ones from its start on, and the ones before it that
// have not ended when its lead-in begins. A hold that starts before the run
// and ends after it is a lead-in note as a whole.
function runNoteKind(
    note: Note,
    startTimeMs: number,
    leadMs: number,
): "judged" | "leadIn" | null {
    if (note.time >= startTimeMs - 1) return "judged";
    return leadMs > 0 && noteEnd(note) >= startTimeMs - leadMs
        ? "leadIn"
        : null;
}

export function createPlaytestState(
    chart: Chart,
    startTimeMs: number = 0,
    windows: JudgmentWindows = DEFAULT_PLAYTEST_WINDOWS,
    leadMs: number = 0,
): PlaytestState {
    const od = chart.difficulty?.od ?? 8;
    const safeStart = Math.max(0, startTimeMs);
    const notes: PlaytestNote[] = chart.notes
        .filter((n) => runNoteKind(n, safeStart, leadMs) !== null)
        .sort((a, b) => a.time - b.time || a.lane - b.lane)
        .map((note) => {
            const leadIn = runNoteKind(note, safeStart, leadMs) === "leadIn";
            return {
                note,
                status:
                    leadIn || isChartNoteUnjudgeable(chart, note)
                        ? ("fake" as const)
                        : ("pending" as const),
                ...noteComboGains(chart, note),
                ...(leadIn ? { leadIn } : {}),
            };
        });

    return {
        od,
        windows: sanitizeJudgmentWindows(windows),
        startTimeMs: safeStart,
        leadMs,
        notes,
        counts: emptyJudgmentCounts(),
        combo: 0,
        maxCombo: 0,
        lastJudgment: null,
        lastJudgmentAtMs: -Infinity,
        hitErrors: [],
        laneMineSafeUntilMs: {},
        finished: notes.length === 0,
        mineHits: 0,
        lastJudgmentIsMine: false,
    };
}

function recordJudgment(
    state: PlaytestState,
    judgment: Judgment,
    timeMs: number,
    deltaMs: number | null,
    comboGain: number = 1,
): void {
    state.counts[judgment]++;
    if (judgment === "MISS") {
        state.combo = 0;
    } else {
        state.combo += comboGain;
        if (state.combo > state.maxCombo) state.maxCombo = state.combo;
    }
    state.lastJudgment = judgment;
    state.lastJudgmentAtMs = timeMs;
    state.lastJudgmentIsMine = false;

    if (deltaMs !== null && judgment !== "MISS") {
        state.hitErrors.push({ timeMs, deltaMs, judgment });
        if (state.hitErrors.length > MAX_ERROR_SAMPLES) {
            state.hitErrors.splice(
                0,
                state.hitErrors.length - MAX_ERROR_SAMPLES,
            );
        }
    }
}

function recordMineHit(state: PlaytestState, timeMs: number): void {
    state.counts.MISS++;
    state.mineHits++;
    state.combo = 0;
    state.lastJudgment = "MISS";
    state.lastJudgmentAtMs = timeMs;
    state.lastJudgmentIsMine = true;
}

function updateFinishedFlag(state: PlaytestState): void {
    state.finished = state.notes.every(
        (n) => n.status !== "pending" && n.status !== "holding",
    );
}

// A press closer to a lead-in note than to `noteTimeMs` was meant for the
// lead-in note: playing along must not hit the first judged notes early
export function pressAimsAtLeadIn(
    state: PlaytestState,
    lane: number,
    timeMs: number,
    noteTimeMs: number,
): boolean {
    if (state.leadMs <= 0) return false;
    const distance = Math.abs(timeMs - noteTimeMs);
    return state.notes.some(
        (item) =>
            item.leadIn === true &&
            item.note.lane === lane &&
            item.note.type !== "mine" &&
            item.note.type !== "lift" &&
            Math.abs(timeMs - item.note.time) < distance,
    );
}

// Processes a key press in `lane` at `timeMs`. Refreshes active rolls,
// detonates mines, or judges rice/LN/roll heads (lifts are ignored on keydown).
export function pressPlaytestLane(
    state: PlaytestState,
    lane: number,
    timeMs: number,
): Judgment | null {
    advancePlaytest(state, timeMs);

    // Refresh an active roll without scoring an extra judgment
    const activeRoll = state.notes.find(
        (item) =>
            item.status === "holding" &&
            item.note.lane === lane &&
            item.note.type === "roll",
    );
    if (activeRoll) {
        activeRoll.rollLifeUntilMs = timeMs + ROLL_TIMEOUT_MS;
        return null;
    }

    const mineWin = minePressWindowMs(state.windows);
    let playableCandidate: PlaytestNote | null = null;
    let mineCandidate: PlaytestNote | null = null;

    for (const item of state.notes) {
        if (item.status !== "pending" || item.note.lane !== lane) continue;
        if (item.note.type === "lift") continue;

        const delta = timeMs - item.note.time;
        if (delta < -state.windows.miss) break;

        if (item.note.type === "mine") {
            if (!mineCandidate && Math.abs(delta) <= mineWin) {
                mineCandidate = item;
            }
        } else if (
            !playableCandidate &&
            Math.abs(delta) <= state.windows.miss
        ) {
            playableCandidate = item;
        }
        if (playableCandidate && mineCandidate) break;
    }

    const nearest = playableCandidate ?? mineCandidate;
    if (
        nearest !== null &&
        pressAimsAtLeadIn(state, lane, timeMs, nearest.note.time)
    ) {
        return null;
    }

    const hitMineInstead =
        mineCandidate !== null &&
        (playableCandidate === null ||
            (Math.abs(timeMs - playableCandidate.note.time) >
                state.windows.w300 &&
                Math.abs(timeMs - mineCandidate.note.time) <
                    Math.abs(timeMs - playableCandidate.note.time)));

    if (hitMineInstead && mineCandidate) {
        mineCandidate.status = "missed";
        recordMineHit(state, timeMs);
        updateFinishedFlag(state);
        return "MISS";
    }

    if (!playableCandidate) return null;

    // Grant micro-hold cooldown so natural tap release does not trigger the next
    // mine, and mark already-passed mines in this lane as avoided.
    state.laneMineSafeUntilMs[lane] = timeMs + MINE_TAP_COOLDOWN_MS;
    for (const item of state.notes) {
        if (item.note.time > timeMs) break;
        if (
            item.status === "pending" &&
            item.note.lane === lane &&
            item.note.type === "mine"
        ) {
            item.status = "avoided";
        }
    }

    const delta = timeMs - playableCandidate.note.time;
    const judgment = judgeDelta(Math.abs(delta), state.windows, 1) ?? "MISS";

    if (playableCandidate.note.type === "rice") {
        playableCandidate.status = judgment === "MISS" ? "missed" : "hit";
        recordJudgment(
            state,
            judgment,
            timeMs,
            delta,
            playableCandidate.comboGain,
        );
    } else if (isHoldNote(playableCandidate.note)) {
        if (judgment === "MISS") {
            playableCandidate.status = "missed";
            recordJudgment(state, "MISS", timeMs, null);
        } else {
            playableCandidate.status = "holding";
            if (playableCandidate.note.type === "roll") {
                playableCandidate.rollLifeUntilMs = timeMs + ROLL_TIMEOUT_MS;
            }
            recordJudgment(
                state,
                judgment,
                timeMs,
                delta,
                playableCandidate.comboGain,
            );
        }
    }

    updateFinishedFlag(state);
    return judgment;
}

// Processes a key release in `lane` at `timeMs`: judges active held LNs
// (rolls ignore keyup) or pending lift notes within the hit window.
export function releasePlaytestLane(
    state: PlaytestState,
    lane: number,
    timeMs: number,
): Judgment | null {
    delete state.laneMineSafeUntilMs[lane];
    const held = state.notes.find(
        (item) =>
            item.status === "holding" &&
            item.note.lane === lane &&
            item.note.type === "ln",
    );
    if (held && held.note.type === "ln") {
        const delta = timeMs - held.note.release;
        const judgment = judgeDelta(
            Math.abs(delta),
            state.windows,
            LN_RELEASE_SCALE,
        );

        if (judgment === null || judgment === "MISS") {
            held.status = "dropped";
            recordJudgment(state, "MISS", timeMs, null);
            updateFinishedFlag(state);
            return "MISS";
        }

        held.status = "hit";
        recordJudgment(state, judgment, timeMs, delta, held.endComboGain);
        updateFinishedFlag(state);
        return judgment;
    }

    advancePlaytest(state, timeMs);

    let liftCandidate: PlaytestNote | null = null;
    for (const item of state.notes) {
        if (
            item.status !== "pending" ||
            item.note.lane !== lane ||
            item.note.type !== "lift"
        ) {
            continue;
        }
        const delta = timeMs - item.note.time;
        if (delta < -state.windows.miss) break;
        if (Math.abs(delta) <= state.windows.miss) {
            liftCandidate = item;
            break;
        }
    }

    if (!liftCandidate) return null;

    const delta = timeMs - liftCandidate.note.time;
    const judgment = judgeDelta(Math.abs(delta), state.windows, 1) ?? "MISS";
    liftCandidate.status = judgment === "MISS" ? "missed" : "hit";
    recordJudgment(state, judgment, timeMs, delta, liftCandidate.comboGain);
    updateFinishedFlag(state);
    return judgment;
}

// Advances playtest clock: expires missed notes, avoids/detonates mines,
// completes or drops active rolls, and drops overdue held LNs.
export function advancePlaytest(
    state: PlaytestState,
    timeMs: number,
    heldLanes?: ReadonlySet<number>,
): void {
    const missWin = state.windows.miss;
    const mineWin = minePressWindowMs(state.windows);
    const mineHoldWin = Math.min(mineWin, MINE_HOLD_TRIGGER_MS);
    const releaseMissWin = state.windows.miss * LN_RELEASE_SCALE;

    for (const item of state.notes) {
        if (item.status === "pending") {
            if (item.note.type === "mine") {
                const delta = timeMs - item.note.time;
                const safeUntil =
                    state.laneMineSafeUntilMs[item.note.lane] ?? -Infinity;
                if (
                    delta >= 0 &&
                    delta <= mineHoldWin &&
                    heldLanes?.has(item.note.lane) &&
                    timeMs >= safeUntil
                ) {
                    item.status = "missed";
                    recordMineHit(state, timeMs);
                } else if (delta > mineWin) {
                    item.status = "avoided";
                } else if (item.note.time > timeMs + missWin) {
                    break;
                }
            } else if (timeMs - item.note.time > missWin) {
                item.status = "missed";
                recordJudgment(state, "MISS", timeMs, null);
            } else if (item.note.time > timeMs + missWin) {
                break;
            }
        } else if (item.status === "holding") {
            if (item.note.type === "ln") {
                if (timeMs - item.note.release > releaseMissWin) {
                    item.status = "dropped";
                    recordJudgment(state, "MISS", timeMs, null);
                }
            } else if (item.note.type === "roll") {
                if (timeMs >= item.note.release) {
                    item.status = "hit";
                    recordJudgment(
                        state,
                        "MAX",
                        timeMs,
                        null,
                        item.endComboGain,
                    );
                } else if (
                    timeMs >
                    (item.rollLifeUntilMs ?? item.note.time + ROLL_TIMEOUT_MS)
                ) {
                    item.status = "dropped";
                    recordJudgment(state, "MISS", timeMs, null);
                }
            }
        }
    }

    updateFinishedFlag(state);
}

// Status of a note edited during the run. One already judged keeps its result
// unless it moved ahead of the hit window (it can be played again there), and
// one not judged yet that moved into the past is left out (null), like a new
// note placed there: neither may turn into a miss.
function editedNoteStatus(
    existing: PlaytestNote,
    note: Note,
    currentTimeMs: number,
    missWindowMs: number,
): PlaytestNoteStatus | null {
    if (existing.status === "pending" || existing.status === "fake") {
        return note.time >= currentTimeMs - missWindowMs ? "pending" : null;
    }
    if (note.time > currentTimeMs + missWindowMs) return "pending";
    if (existing.status !== "holding") return existing.status;
    // Still held, unless there is nothing left to hold in this lane
    return isHoldNote(note) &&
        note.type === existing.note.type &&
        note.lane === existing.note.lane &&
        note.release >= currentTimeMs
        ? "holding"
        : "hit";
}

// Syncs live chart edits into an active PlaytestState without resetting combo.
export function syncPlaytestChart(
    state: PlaytestState,
    chart: Chart,
    currentTimeMs: number,
): void {
    const byId = new Map<number, PlaytestNote>();
    for (const item of state.notes) {
        byId.set(item.note.id, item);
    }

    const nextNotes: PlaytestNote[] = [];
    const sorted = [...chart.notes].sort(
        (a, b) => a.time - b.time || a.lane - b.lane,
    );

    for (const note of sorted) {
        const unjudgeable = isChartNoteUnjudgeable(chart, note);
        const existing = byId.get(note.id);
        // Before the run's start (and not judged yet): a lead-in note, or
        // left out when the lead-in does not show it
        if (
            state.leadMs > 0 &&
            note.time < state.startTimeMs - 1 &&
            (!existing ||
                existing.status === "pending" ||
                existing.status === "fake")
        ) {
            if (runNoteKind(note, state.startTimeMs, state.leadMs) !== null) {
                nextNotes.push({
                    note,
                    status: "fake",
                    ...noteComboGains(chart, note),
                    leadIn: true,
                });
            }
            continue;
        }
        if (existing) {
            const sameSpot =
                existing.note.lane === note.lane &&
                Math.abs(existing.note.time - note.time) < 1 &&
                existing.note.type === note.type &&
                (!isHoldNote(note) ||
                    !isHoldNote(existing.note) ||
                    Math.abs(existing.note.release - note.release) < 1);
            const status = unjudgeable
                ? "fake"
                : sameSpot && existing.status !== "fake"
                  ? existing.status
                  : editedNoteStatus(
                        existing,
                        note,
                        currentTimeMs,
                        state.windows.miss,
                    );
            if (status === null) continue;
            nextNotes.push({
                note,
                status,
                ...((sameSpot || status === "holding") &&
                existing.rollLifeUntilMs !== undefined
                    ? { rollLifeUntilMs: existing.rollLifeUntilMs }
                    : {}),
                ...noteComboGains(chart, note),
            });
        } else if (note.time >= currentTimeMs - state.windows.miss) {
            nextNotes.push({
                note,
                status: unjudgeable ? "fake" : "pending",
                ...noteComboGains(chart, note),
            });
        }
    }

    state.notes = nextNotes;
    updateFinishedFlag(state);
}

// Advances Playtest in Auto mode: hits every playable note with 0 ms error,
// holds LNs/rolls until release, avoids mines, skips fake/warped notes, and
// returns hit notes (for hitsounds) plus visually lit lanes.
export function stepPlaytestAuto(
    state: PlaytestState,
    timeMs: number,
    pulseUntilByLane: Map<number, number>,
): PlaytestAutoResult {
    const hitNotes: Note[] = [];

    // 1. Finish or maintain already-held LNs and rolls
    for (const item of state.notes) {
        if (item.status !== "holding") continue;
        if (item.note.type === "ln") {
            if (timeMs >= item.note.release) {
                item.status = "hit";
                recordJudgment(state, "MAX", timeMs, 0, item.endComboGain);
                pulseUntilByLane.delete(item.note.lane);
            }
        } else if (item.note.type === "roll") {
            if (timeMs >= item.note.release) {
                item.status = "hit";
                recordJudgment(state, "MAX", timeMs, 0, item.endComboGain);
                pulseUntilByLane.delete(item.note.lane);
            } else {
                item.rollLifeUntilMs = timeMs + ROLL_TIMEOUT_MS;
            }
        }
    }

    // 2. Hit pending playable notes whose timestamp has arrived
    for (const item of state.notes) {
        if (item.note.time > timeMs) break;
        if (item.status !== "pending") continue;
        if (item.note.type === "mine") continue;

        if (item.note.type === "rice" || item.note.type === "lift") {
            item.status = "hit";
            recordJudgment(state, "MAX", timeMs, 0, item.comboGain);
            hitNotes.push(item.note);
            pulseUntilByLane.set(item.note.lane, timeMs + AUTO_TAP_PULSE_MS);
        } else if (isHoldNote(item.note)) {
            item.status = "holding";
            if (item.note.type === "roll") {
                item.rollLifeUntilMs = timeMs + ROLL_TIMEOUT_MS;
            }
            recordJudgment(state, "MAX", timeMs, 0, item.comboGain);
            hitNotes.push(item.note);

            if (timeMs >= item.note.release) {
                item.status = "hit";
                recordJudgment(state, "MAX", timeMs, 0, item.endComboGain);
                pulseUntilByLane.set(
                    item.note.lane,
                    timeMs + AUTO_TAP_PULSE_MS,
                );
            }
        }
    }

    // 3. Avoid passed mines safely (no heldLanes passed -> never detonates)
    advancePlaytest(state, timeMs);

    // 4. Compute visually active lanes (held LNs/rolls + short tap pulses)
    const activeLanes = new Set<number>();
    for (const item of state.notes) {
        if (item.status === "holding") {
            activeLanes.add(item.note.lane);
        }
    }
    for (const [lane, until] of pulseUntilByLane) {
        if (until > timeMs) {
            activeLanes.add(lane);
        } else {
            pulseUntilByLane.delete(lane);
        }
    }

    return { hitNotes, activeLanes };
}
