import type { ChartSection } from "./sections";

export interface Metadata {
    title: string;
    artist: string;
    mapper: string;
    diffName: string;
    source: string;
    tags: string[];
    // .osu only: TitleUnicode / ArtistUnicode (title and artist are the
    // romanised ones). Absent: the file has no such line.
    titleUnicode?: string;
    artistUnicode?: string;
    // .sm / .ssc only: #SUBTITLE and the transliterated (romanised) tags;
    // title and artist are #TITLE and #ARTIST as written
    subtitle?: string;
    titleTranslit?: string;
    subtitleTranslit?: string;
    artistTranslit?: string;
}

// Optional metadata fields, each owned by one family of formats
export const OSU_ONLY_META_KEYS = ["titleUnicode", "artistUnicode"] as const;
export const SM_ONLY_META_KEYS = [
    "subtitle",
    "titleTranslit",
    "subtitleTranslit",
    "artistTranslit",
] as const;

export type OptionalMetaKey =
    | (typeof OSU_ONLY_META_KEYS)[number]
    | (typeof SM_ONLY_META_KEYS)[number];

// The given optional fields that `meta` has (absent ones stay absent)
export function pickMetaKeys(
    meta: Metadata,
    keys: readonly OptionalMetaKey[],
): Partial<Pick<Metadata, OptionalMetaKey>> {
    const out: Partial<Pick<Metadata, OptionalMetaKey>> = {};
    for (const key of keys) {
        const value = meta[key];
        if (value !== undefined) out[key] = value;
    }
    return out;
}

// Sound data of a timing point or SV line (it also holds the kiai flag).
export interface LineSound {
    sampleSet: number;
    sampleIndex: number;
    volume: number;
    effects: number;
}

export interface TimingPoint {
    time: number;
    bpm: number;
    meter: number;
    sound?: LineSound;
    hidden?: boolean; // Quaver: timing line not drawn in the playfield
}

export interface SVPoint {
    time: number;
    multiplier: number;
    sound?: LineSound;
}

export interface Difficulty {
    hp: number;
    od: number;
}

export type ChartFormat = "osu" | "qua" | "sm" | "ssc";

export interface QuaCustomSample {
    path: string;
    // Raw lines of the item after "- Path:", e.g. "  UnaffectedByRate: true"
    extra: string[];
}

export interface QuaEmptyFields {
    title?: true;
    artist?: true;
    mapper?: true;
    diffName?: true;
}

// One Quaver KeySound of a note (sample is 1-based into CustomAudioSamples)
export interface QuaKeySound {
    sample: number;
    volume: number;
}

export interface SmBeatValue {
    beat: number;
    value: number;
}

export interface SmTimeSignature {
    beat: number;
    numerator: number;
    denominator: number;
}

export interface SmSpeedSegment {
    beat: number;
    ratio: number;
    duration: number;
    unit: "beats" | "seconds";
}

export interface SmComboSegment {
    beat: number;
    hit: number;
    miss: number;
}

export interface SmTimingData {
    offsetSec: number;
    bpms: SmBeatValue[];
    stops: SmBeatValue[];
    delays: SmBeatValue[];
    warps: SmBeatValue[];
    scrolls: SmBeatValue[];
    speeds: SmSpeedSegment[];
    fakes: SmBeatValue[];
    tickcounts: SmBeatValue[];
    combos: SmComboSegment[];
    timeSignatures: SmTimeSignature[];
    splitTiming?: boolean;
    // #DISPLAYBPM ("120", "120:180") that Hiro writes after inserting a snap
    // BPM segment into a file without one. Never read from files: undefined
    // leaves the file's own tag (if any) exactly as it is.
    displayBpm?: string;
}

export type OriginalData =
    | {
          format: "osu";
          sections: Record<string, string[]>;
      }
    | {
          format: "qua";
          bpmDoesNotAffectSv?: boolean;
          initialScrollVelocity?: number;
          hasScratchKey?: boolean;
          // Top-level blocks Hiro does not edit (MapId, Description,
          // EditorLayers, Bookmarks...), kept verbatim and written back
          extraBlocks?: string[];
          // CustomAudioSamples as read, in order (KeySounds index into it),
          // with the raw lines after Path (UnaffectedByRate...); written
          // back even when no note uses them
          customAudioSamples?: QuaCustomSample[];
          // Metadata that was empty in the file and is shown with a
          // placeholder ("Untitled"...): written back empty while unchanged
          emptyFields?: QuaEmptyFields;
      }
    | {
          format: "sm";
          rawText: string;
          chartIndex: number;
          stepType: string;
          description: string;
          difficultySlot: string;
          meter: number;
          radar: string;
          // Legacy (title merged with #SUBTITLE): only on charts saved
          // before metadata.subtitle existed (crash recovery, history)
          initialTitle?: string;
          hasSubtitle?: boolean;
          hasStopsOrDelays: boolean;
          initialTimingPoints: TimingPoint[];
      }
    | {
          format: "ssc";
          rawText?: string;
          chartIndex: number;
          stepType: string;
          description?: string;
          difficultySlot: string;
          meter: number;
          radar?: string;
          // Legacy, see the "sm" variant
          initialTitle?: string;
          hasSubtitle?: boolean;
          hasSplitTiming?: boolean;
      };

export interface Chart {
    keyCount: number;
    metadata: Metadata;
    audioFile: string;
    difficulty?: Difficulty;
    original?: OriginalData;
    backgroundFile?: string;
    videoFile?: string;
    videoOffsetMs?: number;
    // Where the song preview starts, in whole ms of the audio file. Absent:
    // the file sets none (PreviewTime -1, no SongPreviewTime / #SAMPLESTART)
    previewTimeMs?: number;
    // .sm / .ssc only: #SAMPLELENGTH in whole ms. Absent: the game's default
    previewLengthMs?: number;
    timingPoints: TimingPoint[];
    smTiming?: SmTimingData;
    bookmarks?: number[];
    sections?: ChartSection[];
    svPoints: SVPoint[];
    breaks: BreakPeriod[];
    notes: Note[];
}

interface NoteBase {
    time: number;
    lane: number;
    id: number;
    fake?: boolean; // StepMania explicit fake tap note ('F')
    warped?: boolean; // StepMania note a #WARPS range skips (rows with a stop or delay are still judged)
    smBeat?: number; // StepMania head beat as read (or as last retimed), reused on save while the time still matches
    smEndBeat?: number; // StepMania tail beat as read (hold tails), same rule
    hitSound?: number; // which sounds play (whistle, finish, clap...)
    sound?: string; // sample data of the .osu line, without the release time
    quaEditorLayer?: number; // Quaver EditorLayers index (absent = default layer)
    // Quaver: every KeySound as read when there is more than one (`sound`
    // only holds the first); written back while `sound` is unchanged
    quaKeySounds?: QuaKeySound[];
}

export interface RiceNote extends NoteBase {
    type: "rice";
}

export interface LongNote extends NoteBase {
    type: "ln";
    release: number;
}

export interface MineNote extends NoteBase {
    type: "mine";
}

export interface LiftNote extends NoteBase {
    type: "lift";
}

export interface RollNote extends NoteBase {
    type: "roll";
    release: number;
}

export type Note = RiceNote | LongNote | MineNote | LiftNote | RollNote;
export type NoteType = Note["type"];
export type HoldNote = LongNote | RollNote;

export function isHoldNote(n: Note): n is HoldNote {
    return n.type === "ln" || n.type === "roll";
}

export function noteEnd(n: Note): number {
    return isHoldNote(n) ? n.release : n.time;
}

export function chartFormat(chart: Pick<Chart, "original">): ChartFormat {
    return chart.original?.format ?? "osu";
}

export function supportedNoteTypes(format: ChartFormat): readonly NoteType[] {
    switch (format) {
        case "qua":
            return ["rice", "ln", "mine"];
        case "sm":
        case "ssc":
            return ["rice", "ln", "roll", "mine", "lift"];
        case "osu":
        default:
            return ["rice", "ln"];
    }
}

export function isNoteTypeSupported(
    format: ChartFormat,
    type: NoteType,
): boolean {
    return supportedNoteTypes(format).includes(type);
}

// Formats that can store a rice on top of an LN body. StepMania cannot: a tap
// before the tail makes it drop the whole hold when it loads the file.
export function supportsRiceOnLn(format: ChartFormat): boolean {
    return format === "osu" || format === "qua";
}

// A rest period without notes.
export interface BreakPeriod {
    start: number; // ms
    end: number; // ms
}
