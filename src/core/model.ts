export interface Metadata {
    title: string;
    artist: string;
    mapper: string;
    diffName: string;
    source: string;
    tags: string[];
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

export interface OriginalData {
    format: "osu";
    sections: Record<string, string[]>;
}

export interface Chart {
    keyCount: number;
    metadata: Metadata;
    audioFile: string;
    difficulty?: Difficulty;
    original?: OriginalData;
    backgroundFile?: string;
    timingPoints: TimingPoint[];
    svPoints: SVPoint[];
    breaks: BreakPeriod[];
    notes: Note[];
}

interface NoteBase {
    time: number;
    lane: number;
    id: number;
    hitSound?: number; // which sounds play (whistle, finish, clap...)
    sound?: string; // sample data of the .osu line, without the release time
}

export interface RiceNote extends NoteBase {
    type: "rice";
}

export interface LongNote extends NoteBase {
    type: "ln";
    release: number;
}

export type Note = RiceNote | LongNote;

export function noteEnd(n: Note): number {
    return n.type === "ln" ? n.release : n.time;
}

// A rest period without notes.
export interface BreakPeriod {
  start: number; // ms
  end: number;   // ms
}