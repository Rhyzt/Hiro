// Chart edits as small operations that can be sent to other mappers.
//
// Every local edit is turned into ops by diffing the chart before and after
// it (diffChart), so the editing tools, plugins and re-snap never build ops
// by hand. Notes are synced per id and per field; sections per id; timing
// points, SVs, breaks and bookmarks as whole arrays; metadata and media
// fields per field. Conflicts are last-writer-wins in the order the
// sequencer delivers the ops.
//
// applyOps is deterministic and validates every op against the chart it is
// applied to, so every client that applies the same ops in the same order
// ends up with the same chart. Invalid ops are skipped, never thrown.

import type {
    BreakPeriod,
    Chart,
    Difficulty,
    LiftNote,
    LongNote,
    Metadata,
    MineNote,
    Note,
    NoteType,
    OriginalData,
    RiceNote,
    RollNote,
    SmTimingData,
    SVPoint,
    TimingPoint,
} from "../model";
import { MAX_SECTION_ASSIGNEES, type ChartSection } from "../sections";
import { isWindowsReservedName } from "./assets";
import {
    canEditSection,
    isNoteBlockedFor,
    type SectionSender,
} from "./sectionAccess";

// --- Types ---

// Every note field except the id
type AnyNoteKey = Exclude<
    | keyof RiceNote
    | keyof LongNote
    | keyof MineNote
    | keyof LiftNote
    | keyof RollNote,
    "id"
>;

export type NoteField = AnyNoteKey;

// Own-key check for the key sets below: `in` would also accept inherited
// keys such as "constructor" or "toString" sent in another client's op
// (Object.hasOwn needs ES2022, the project targets ES2020)
function hasOwnKey(obj: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

// A Record over every note key: adding a field to the note types without
// listing it here is a compile error, so no field is silently left unsynced
const NOTE_FIELD_SET: Record<NoteField, true> = {
    type: true,
    time: true,
    lane: true,
    release: true,
    fake: true,
    warped: true,
    smBeat: true,
    smEndBeat: true,
    hitSound: true,
    sound: true,
    quaEditorLayer: true,
    quaKeySounds: true,
};

export const NOTE_FIELDS = Object.keys(NOTE_FIELD_SET) as NoteField[];

// Fields every note must have (they can be changed, never removed)
const REQUIRED_NOTE_FIELDS: ReadonlySet<NoteField> = new Set<NoteField>([
    "type",
    "time",
    "lane",
]);

export type NotePatch = Partial<Omit<LongNote, "id" | "type">> & {
    type?: NoteType;
};

export type ListKey = "timingPoints" | "svPoints" | "breaks" | "bookmarks";
interface ListValues {
    timingPoints: TimingPoint[];
    svPoints: SVPoint[];
    breaks: BreakPeriod[];
    bookmarks: number[];
}

export type FieldKey =
    | "difficulty"
    | "smTiming"
    | "backgroundFile"
    | "videoFile"
    | "videoOffsetMs";
interface FieldValues {
    difficulty: Difficulty;
    smTiming: SmTimingData;
    backgroundFile: string;
    videoFile: string;
    videoOffsetMs: number;
}

// Only the host may change these: they describe the file on the host's
// disk (format data, audio file) or the shape of the chart
export type HostFieldKey = "keyCount" | "audioFile" | "original";
interface HostFieldValues {
    keyCount: number;
    audioFile: string;
    original: OriginalData;
}

export type MetaKey = keyof Metadata;

export type ChartOp =
    | { kind: "noteAdd"; note: Note }
    | {
          kind: "noteUpdate";
          id: number;
          set?: NotePatch;
          unset?: NoteField[];
      }
    | { kind: "noteRemove"; id: number }
    | { kind: "sectionPut"; section: ChartSection }
    | { kind: "sectionRemove"; id: string }
    | {
          [K in ListKey]: { kind: "setList"; key: K; value?: ListValues[K] };
      }[ListKey]
    | {
          [K in MetaKey]: { kind: "setMeta"; key: K; value: Metadata[K] };
      }[MetaKey]
    | {
          [K in FieldKey]: {
              kind: "setField";
              key: K;
              value?: FieldValues[K];
          };
      }[FieldKey]
    | {
          [K in HostFieldKey]: {
              kind: "setHostField";
              key: K;
              value?: HostFieldValues[K];
          };
      }[HostFieldKey];

export interface ApplyContext {
    // The ops come from the session host (host-only fields are accepted)
    fromHost: boolean;
    // The sender's uid. When given, section locks and assignments are
    // enforced (sectionAccess.ts): note ops inside a section the sender may
    // not edit, and changes to assigned sections from a guest, are skipped.
    uid?: string;
}

// How each chart key is synced. A Record over keyof Chart: a new chart key
// must be routed here before the code compiles.
const CHART_KEY_ROUTES: Record<
    keyof Chart,
    "notes" | "sections" | "list" | "meta" | "field" | "host"
> = {
    keyCount: "host",
    metadata: "meta",
    audioFile: "host",
    difficulty: "field",
    original: "host",
    backgroundFile: "field",
    videoFile: "field",
    videoOffsetMs: "field",
    timingPoints: "list",
    smTiming: "field",
    bookmarks: "list",
    sections: "sections",
    svPoints: "list",
    breaks: "list",
    notes: "notes",
};

const META_KEY_SET: Record<MetaKey, true> = {
    title: true,
    artist: true,
    mapper: true,
    diffName: true,
    source: true,
    tags: true,
    // Format-specific fields (absent when the file has no such tag)
    titleUnicode: true,
    artistUnicode: true,
    subtitle: true,
    titleTranslit: true,
    subtitleTranslit: true,
    artistTranslit: true,
};

const OPTIONAL_META_KEYS: ReadonlySet<MetaKey> = new Set<MetaKey>([
    "titleUnicode",
    "artistUnicode",
    "subtitle",
    "titleTranslit",
    "subtitleTranslit",
    "artistTranslit",
]);

function keysWithRoute(route: string): (keyof Chart)[] {
    return (Object.keys(CHART_KEY_ROUTES) as (keyof Chart)[]).filter(
        (k) => CHART_KEY_ROUTES[k] === route,
    );
}

const HOST_KEYS = keysWithRoute("host") as HostFieldKey[];
const FIELD_KEYS = keysWithRoute("field") as FieldKey[];
const LIST_KEYS = keysWithRoute("list") as ListKey[];
const META_KEYS = Object.keys(META_KEY_SET) as MetaKey[];

// --- Limits (anything above them is rejected as malformed) ---

export const MAX_TIME_MS = 24 * 60 * 60 * 1000;
export const MAX_KEY_COUNT = 18;
const MAX_TEXT_LENGTH = 4096;
const MAX_LIST_ITEMS = 200_000;
const MAX_TAGS = 2000;
const MAX_KEY_SOUNDS = 64;
const NOTE_TYPES: ReadonlySet<string> = new Set<NoteType>([
    "rice",
    "ln",
    "mine",
    "lift",
    "roll",
]);
const FORMATS: ReadonlySet<string> = new Set(["osu", "qua", "sm", "ssc"]);

// --- Helpers ---

type Loose = Record<string, unknown>;

function isObject(v: unknown): v is Loose {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
    return typeof v === "number" && Number.isFinite(v);
}

function isTime(v: unknown): v is number {
    return isFiniteNumber(v) && Math.abs(v) <= MAX_TIME_MS;
}

function isText(v: unknown): v is string {
    return typeof v === "string" && v.length <= MAX_TEXT_LENGTH;
}

// A file name inside the map folder: relative, no "..", no NUL, no Windows
// device names
function isMapFileName(v: unknown): v is string {
    if (!isText(v) || v.includes("\0")) return false;
    if (/^([a-zA-Z]:|[\\/])/.test(v)) return false;
    return !v
        .split(/[\\/]/)
        .some((part) => part === ".." || isWindowsReservedName(part));
}

// Structural equality of plain JSON-like data. A key holding undefined is the
// same as a missing key (that is what JSON turns it into).
export function sameData(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== typeof b || typeof a !== "object") return false;
    if (a === null || b === null) return false;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!sameData(a[i], b[i])) return false;
        }
        return true;
    }
    if (Array.isArray(b)) return false;
    const ao = a as Loose;
    const bo = b as Loose;
    for (const k of Object.keys(ao)) {
        if (ao[k] !== undefined && !sameData(ao[k], bo[k])) return false;
    }
    for (const k of Object.keys(bo)) {
        if (bo[k] !== undefined && ao[k] === undefined) return false;
    }
    return true;
}

function noteValue(n: Note, key: NoteField): unknown {
    return (n as unknown as Loose)[key];
}

// Copy of a note with only the known fields that hold a value
function cleanNote(n: Note): Note {
    const out: Loose = { id: n.id };
    for (const key of NOTE_FIELDS) {
        const v = noteValue(n, key);
        if (v !== undefined) out[key] = v;
    }
    return out as unknown as Note;
}

function sameNote(a: Note, b: Note): boolean {
    if (a === b) return true;
    if (a.id !== b.id) return false;
    for (const key of NOTE_FIELDS) {
        if (!sameData(noteValue(a, key), noteValue(b, key))) return false;
    }
    return true;
}

export function compareNotesCanonical(a: Note, b: Note): number {
    return a.time - b.time || a.lane - b.lane || a.id - b.id;
}

function compareSectionsCanonical(a: ChartSection, b: ChartSection): number {
    if (a.start !== b.start) return a.start - b.start;
    if (a.end !== b.end) return a.end - b.end;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function sortIfNeeded<T>(items: T[], compare: (a: T, b: T) => number): T[] {
    for (let i = 1; i < items.length; i++) {
        if (compare(items[i - 1], items[i]) > 0) return items.sort(compare);
    }
    return items;
}

// --- Validation ---

function isValidKeySounds(v: unknown): boolean {
    return (
        Array.isArray(v) &&
        v.length <= MAX_KEY_SOUNDS &&
        v.every(
            (k) =>
                isObject(k) &&
                Number.isInteger(k.sample) &&
                isFiniteNumber(k.volume),
        )
    );
}

// Checks one note field value (undefined = field absent)
function isValidNoteFieldValue(key: NoteField, v: unknown): boolean {
    if (v === undefined) return !REQUIRED_NOTE_FIELDS.has(key);
    switch (key) {
        case "type":
            return typeof v === "string" && NOTE_TYPES.has(v);
        case "time":
        case "release":
            return isTime(v);
        case "lane":
            return Number.isInteger(v) && (v as number) >= 0;
        case "fake":
        case "warped":
            return typeof v === "boolean";
        case "smBeat":
        case "smEndBeat":
        case "hitSound":
            return isFiniteNumber(v);
        case "quaEditorLayer":
            return Number.isInteger(v) && (v as number) >= 0;
        case "sound":
            return isText(v);
        case "quaKeySounds":
            return isValidKeySounds(v);
    }
}

// A complete note that may live in a chart with `keyCount` lanes
export function isValidNote(n: unknown, keyCount: number): n is Note {
    if (!isObject(n)) return false;
    if (!Number.isSafeInteger(n.id) || (n.id as number) <= 0) return false;
    for (const key of Object.keys(n)) {
        if (
            key !== "id" &&
            !hasOwnKey(NOTE_FIELD_SET, key) &&
            n[key] !== undefined
        ) {
            return false;
        }
    }
    for (const key of NOTE_FIELDS) {
        if (!isValidNoteFieldValue(key, n[key])) return false;
    }
    if ((n.lane as number) >= keyCount) return false;
    const hold = n.type === "ln" || n.type === "roll";
    if (hold) {
        return (
            n.release !== undefined &&
            (n.release as number) >= (n.time as number)
        );
    }
    return n.release === undefined;
}

function isValidAssignees(v: unknown): boolean {
    if (v === undefined) return true;
    if (!Array.isArray(v) || v.length > MAX_SECTION_ASSIGNEES) return false;
    return v.every(
        (a) =>
            isObject(a) &&
            typeof a.uid === "string" &&
            a.uid.length > 0 &&
            a.uid.length <= 128 &&
            typeof a.name === "string" &&
            a.name.length <= 64,
    );
}

function isValidSection(s: unknown): s is ChartSection {
    return (
        isObject(s) &&
        typeof s.id === "string" &&
        s.id.length > 0 &&
        s.id.length <= 128 &&
        isText(s.name) &&
        isTime(s.start) &&
        isTime(s.end) &&
        (s.end as number) >= (s.start as number) &&
        typeof s.locked === "boolean" &&
        typeof s.color === "string" &&
        s.color.length <= 64 &&
        isValidAssignees(s.assignees)
    );
}

// Sound data of a timing point or SV line (optional)
function isValidLineSound(v: unknown): boolean {
    if (v === undefined) return true;
    return (
        isObject(v) &&
        isFiniteNumber(v.sampleSet) &&
        isFiniteNumber(v.sampleIndex) &&
        isFiniteNumber(v.volume) &&
        isFiniteNumber(v.effects)
    );
}

// The same rules the parsers apply: any BPM but 0 (negative ones are kept
// on purpose, see sanitizeBpm), a positive meter
function isValidListItem(key: ListKey, item: unknown): boolean {
    switch (key) {
        case "timingPoints":
            return (
                isObject(item) &&
                isTime(item.time) &&
                isFiniteNumber(item.bpm) &&
                item.bpm !== 0 &&
                isFiniteNumber(item.meter) &&
                item.meter > 0 &&
                isValidLineSound(item.sound) &&
                (item.hidden === undefined || typeof item.hidden === "boolean")
            );
        case "svPoints":
            return (
                isObject(item) &&
                isTime(item.time) &&
                isFiniteNumber(item.multiplier) &&
                isValidLineSound(item.sound)
            );
        case "breaks":
            return (
                isObject(item) &&
                isTime(item.start) &&
                isTime(item.end) &&
                item.end >= item.start
            );
        case "bookmarks":
            return isTime(item);
    }
}

function isValidListValue(key: ListKey, v: unknown): boolean {
    // Only bookmarks is optional on a chart
    if (v === undefined) return key === "bookmarks";
    return (
        Array.isArray(v) &&
        v.length <= MAX_LIST_ITEMS &&
        v.every((item) => isValidListItem(key, item))
    );
}

function isValidMetaValue(key: MetaKey, v: unknown): boolean {
    if (key === "tags") {
        return (
            Array.isArray(v) &&
            v.length <= MAX_TAGS &&
            v.every((t) => isText(t))
        );
    }
    if (v === undefined) return OPTIONAL_META_KEYS.has(key);
    return isText(v);
}

// A list of StepMania timing items: every one an object whose `fields` are
// finite numbers (BPMs, stops and scrolls may be negative, as in the files)
function isValidSmList(v: unknown, fields: readonly string[]): boolean {
    return (
        Array.isArray(v) &&
        v.length <= MAX_LIST_ITEMS &&
        v.every(
            (item) =>
                isObject(item) && fields.every((f) => isFiniteNumber(item[f])),
        )
    );
}

const SM_BEAT_VALUE_LISTS = [
    "bpms",
    "stops",
    "delays",
    "warps",
    "scrolls",
    "fakes",
    "tickcounts",
] as const;

// Every list a parsed SmTimingData has (cloneSmTiming relies on them)
function isValidSmTiming(v: unknown): boolean {
    if (!isObject(v) || !isFiniteNumber(v.offsetSec)) return false;
    for (const key of SM_BEAT_VALUE_LISTS) {
        if (!isValidSmList(v[key], ["beat", "value"])) return false;
    }
    if (!isValidSmList(v.combos, ["beat", "hit", "miss"])) return false;
    if (!isValidSmList(v.timeSignatures, ["beat", "numerator", "denominator"])) {
        return false;
    }
    if (
        !isValidSmList(v.speeds, ["beat", "ratio", "duration"]) ||
        !(v.speeds as Loose[]).every(
            (s) => s.unit === "beats" || s.unit === "seconds",
        )
    ) {
        return false;
    }
    return (
        (v.splitTiming === undefined || typeof v.splitTiming === "boolean") &&
        (v.displayBpm === undefined || isText(v.displayBpm))
    );
}

function isValidFieldValue(key: FieldKey, v: unknown): boolean {
    if (v === undefined) return true;
    switch (key) {
        case "difficulty":
            return isObject(v) && isFiniteNumber(v.hp) && isFiniteNumber(v.od);
        case "smTiming":
            return isValidSmTiming(v);
        case "backgroundFile":
        case "videoFile":
            return isMapFileName(v);
        case "videoOffsetMs":
            return isTime(v);
    }
}

function isValidHostFieldValue(key: HostFieldKey, v: unknown): boolean {
    switch (key) {
        case "keyCount":
            return (
                Number.isInteger(v) &&
                (v as number) >= 1 &&
                (v as number) <= MAX_KEY_COUNT
            );
        case "audioFile":
            return isMapFileName(v);
        case "original":
            return (
                v === undefined ||
                (isObject(v) &&
                    typeof v.format === "string" &&
                    FORMATS.has(v.format))
            );
    }
}

function isValidNotePatch(op: Loose): boolean {
    const { set, unset } = op;
    if (set === undefined && unset === undefined) return false;
    if (set !== undefined) {
        if (!isObject(set)) return false;
        for (const key of Object.keys(set)) {
            if (!hasOwnKey(NOTE_FIELD_SET, key)) return false;
            const v = set[key];
            if (
                v !== undefined &&
                !isValidNoteFieldValue(key as NoteField, v)
            ) {
                return false;
            }
        }
    }
    if (unset !== undefined) {
        if (!Array.isArray(unset)) return false;
        for (const key of unset) {
            if (typeof key !== "string" || !hasOwnKey(NOTE_FIELD_SET, key))
                return false;
            if (REQUIRED_NOTE_FIELDS.has(key as NoteField)) return false;
        }
    }
    return true;
}

// Shape check of one op, independent of the chart it is applied to. Checks
// that need the chart (lane < keyCount, duplicate ids) happen in applyOps.
export function validateOp(op: unknown, ctx: ApplyContext): op is ChartOp {
    if (!isObject(op)) return false;
    switch (op.kind) {
        case "noteAdd":
            return isValidNote(op.note, MAX_KEY_COUNT);
        case "noteUpdate":
            return (
                Number.isSafeInteger(op.id) &&
                (op.id as number) > 0 &&
                isValidNotePatch(op)
            );
        case "noteRemove":
            return Number.isSafeInteger(op.id) && (op.id as number) > 0;
        case "sectionPut":
            return isValidSection(op.section);
        case "sectionRemove":
            return typeof op.id === "string" && op.id.length <= 128;
        case "setList":
            return (
                typeof op.key === "string" &&
                (LIST_KEYS as string[]).includes(op.key) &&
                isValidListValue(op.key as ListKey, op.value)
            );
        case "setMeta":
            return (
                typeof op.key === "string" &&
                hasOwnKey(META_KEY_SET, op.key) &&
                isValidMetaValue(op.key as MetaKey, op.value)
            );
        case "setField":
            return (
                typeof op.key === "string" &&
                (FIELD_KEYS as string[]).includes(op.key) &&
                isValidFieldValue(op.key as FieldKey, op.value)
            );
        case "setHostField":
            return (
                ctx.fromHost &&
                typeof op.key === "string" &&
                (HOST_KEYS as string[]).includes(op.key) &&
                isValidHostFieldValue(op.key as HostFieldKey, op.value)
            );
        default:
            return false;
    }
}

// Key of the entity an op writes: two ops conflict when their keys match
export function opEntityKey(op: ChartOp): string {
    switch (op.kind) {
        case "noteAdd":
            return `note:${op.note.id}`;
        case "noteUpdate":
        case "noteRemove":
            return `note:${op.id}`;
        case "sectionPut":
            return `section:${op.section.id}`;
        case "sectionRemove":
            return `section:${op.id}`;
        case "setList":
            return `list:${op.key}`;
        case "setMeta":
            return `meta:${op.key}`;
        case "setField":
            return `field:${op.key}`;
        case "setHostField":
            return `host:${op.key}`;
    }
}

// --- Apply ---

function mergeNote(
    base: Note,
    set: NotePatch | undefined,
    unset: readonly NoteField[] | undefined,
): Note {
    const out: Loose = { ...cleanNote(base) };
    if (set) {
        for (const key of Object.keys(set)) {
            const v = (set as Loose)[key];
            if (v === undefined) delete out[key];
            else out[key] = v;
        }
    }
    if (unset) {
        for (const key of unset) delete out[key];
    }
    return out as unknown as Note;
}

// Applies `ops` in order. Untouched notes and sections keep their objects,
// notes end sorted by (time, lane, id) and sections by (start, end, id).
// Returns `chart` itself when no op changed anything.
export function applyOps(
    chart: Chart,
    ops: readonly ChartOp[],
    ctx: ApplyContext = { fromHost: true },
): Chart {
    return applyOpsWithReport(chart, ops, ctx).chart;
}

// applyOps, also counting the ops skipped because the sender may not edit
// that part of the chart (section locks and assignments, see ApplyContext)
export function applyOpsWithReport(
    chart: Chart,
    ops: readonly ChartOp[],
    ctx: ApplyContext = { fromHost: true },
): { chart: Chart; refused: number } {
    let draft: Loose | null = null;
    const write = (): Loose => (draft ??= { ...chart });
    const current = (): Chart => (draft ?? chart) as unknown as Chart;

    let notesById: Map<number, Note> | null = null;
    let notesTouched = false;
    let sectionsById: Map<string, ChartSection> | null = null;
    let sectionsTouched = false;
    let metadata: Metadata | null = null;
    let refused = 0;

    const sender: SectionSender | null =
        ctx.uid === undefined ? null : { uid: ctx.uid, isHost: ctx.fromHost };
    // The sections as they are at this point of the batch
    let liveSections: readonly ChartSection[] | undefined = chart.sections;
    const sectionsChanged = () => {
        if (sectionsById !== null) liveSections = [...sectionsById.values()];
    };
    const blocked = (...notes: Note[]): boolean => {
        if (sender === null || !liveSections || liveSections.length === 0) {
            return false;
        }
        if (notes.some((n) => isNoteBlockedFor(liveSections, n, sender))) {
            refused++;
            return true;
        }
        return false;
    };
    const sectionRefused = (
        before: ChartSection | undefined,
        after: ChartSection | undefined,
    ): boolean => {
        if (sender === null || canEditSection(before, after, sender)) {
            return false;
        }
        refused++;
        return true;
    };

    const notes = (): Map<number, Note> => {
        if (notesById === null) {
            notesById = new Map();
            for (const n of chart.notes) notesById.set(n.id, n);
        }
        return notesById;
    };
    const sections = (): Map<string, ChartSection> => {
        if (sectionsById === null) {
            sectionsById = new Map();
            for (const s of chart.sections ?? []) sectionsById.set(s.id, s);
        }
        return sectionsById;
    };

    for (const op of ops) {
        if (!validateOp(op, ctx)) continue;
        switch (op.kind) {
            case "noteAdd": {
                const byId = notes();
                const note = cleanNote(op.note);
                if (byId.has(note.id)) break;
                if (!isValidNote(note, current().keyCount)) break;
                if (blocked(note)) break;
                byId.set(note.id, note);
                notesTouched = true;
                break;
            }
            case "noteUpdate": {
                const byId = notes();
                const existing = byId.get(op.id);
                if (!existing) break;
                const merged = mergeNote(existing, op.set, op.unset);
                if (!isValidNote(merged, current().keyCount)) break;
                if (sameNote(existing, merged)) break;
                // Both where it was and where it goes must be editable
                if (blocked(existing, merged)) break;
                byId.set(op.id, merged);
                notesTouched = true;
                break;
            }
            case "noteRemove": {
                const byId = notes();
                const existing = byId.get(op.id);
                if (!existing || blocked(existing)) break;
                byId.delete(op.id);
                notesTouched = true;
                break;
            }
            case "sectionPut": {
                const byId = sections();
                const existing = byId.get(op.section.id);
                if (existing && sameData(existing, op.section)) break;
                if (sectionRefused(existing, op.section)) break;
                byId.set(op.section.id, { ...op.section });
                sectionsTouched = true;
                sectionsChanged();
                break;
            }
            case "sectionRemove": {
                const byId = sections();
                const existing = byId.get(op.id);
                if (!existing || sectionRefused(existing, undefined)) break;
                byId.delete(op.id);
                sectionsTouched = true;
                sectionsChanged();
                break;
            }
            case "setList":
            case "setField":
            case "setHostField": {
                const key = op.key as keyof Chart;
                if (sameData(current()[key], op.value)) break;
                if (op.value === undefined) delete write()[key];
                else write()[key] = op.value;
                break;
            }
            case "setMeta": {
                const meta = metadata ?? chart.metadata;
                if (sameData(meta[op.key], op.value)) break;
                metadata ??= { ...chart.metadata };
                if (op.value === undefined) {
                    delete (metadata as unknown as Loose)[op.key];
                } else {
                    (metadata as unknown as Loose)[op.key] = op.value;
                }
                write().metadata = metadata;
                break;
            }
        }
    }

    if (notesTouched && notesById !== null) {
        const byId: Map<number, Note> = notesById;
        write().notes = sortIfNeeded(
            Array.from(byId.values()),
            compareNotesCanonical,
        );
    }
    if (sectionsTouched && sectionsById !== null) {
        const byId: Map<string, ChartSection> = sectionsById;
        const list = sortIfNeeded(
            Array.from(byId.values()),
            compareSectionsCanonical,
        );
        if (list.length === 0) delete write().sections;
        else write().sections = list;
    }
    return {
        chart: draft === null ? chart : (draft as unknown as Chart),
        refused,
    };
}

// --- Diff ---

function diffNotePair(
    id: number,
    a: Note,
    b: Note,
): { forward: ChartOp; inverse: ChartOp } | null {
    const set: Loose = {};
    const unset: NoteField[] = [];
    const invSet: Loose = {};
    const invUnset: NoteField[] = [];
    let changed = false;
    for (const key of NOTE_FIELDS) {
        const av = noteValue(a, key);
        const bv = noteValue(b, key);
        if (sameData(av, bv)) continue;
        changed = true;
        if (bv === undefined) {
            unset.push(key);
            invSet[key] = av;
        } else {
            set[key] = bv;
            if (av === undefined) invUnset.push(key);
            else invSet[key] = av;
        }
    }
    if (!changed) return null;
    const build = (s: Loose, u: NoteField[]): ChartOp => ({
        kind: "noteUpdate",
        id,
        ...(Object.keys(s).length > 0 ? { set: s as NotePatch } : {}),
        ...(u.length > 0 ? { unset: u } : {}),
    });
    return { forward: build(set, unset), inverse: build(invSet, invUnset) };
}

function diffNotes(
    prev: readonly Note[],
    next: readonly Note[],
    ops: ChartOp[],
    inverse: ChartOp[],
): void {
    if (prev === next) return;
    const prevById = new Map<number, Note>();
    for (const n of prev) prevById.set(n.id, n);
    const seen = new Set<number>();
    for (const n of next) {
        // A repeated id inside one chart cannot be synced: the first one wins
        // (local edits get unique ids before diffing, see noteIds.ts)
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        const old = prevById.get(n.id);
        if (old === n) continue;
        if (old === undefined) {
            ops.push({ kind: "noteAdd", note: cleanNote(n) });
            inverse.push({ kind: "noteRemove", id: n.id });
            continue;
        }
        const pair = diffNotePair(n.id, old, n);
        if (pair) {
            ops.push(pair.forward);
            inverse.push(pair.inverse);
        }
    }
    for (const n of prev) {
        if (seen.has(n.id)) continue;
        // Keep a repeated id in `prev` from being removed twice
        seen.add(n.id);
        ops.push({ kind: "noteRemove", id: n.id });
        inverse.push({ kind: "noteAdd", note: cleanNote(n) });
    }
}

function diffSections(
    prev: readonly ChartSection[],
    next: readonly ChartSection[],
    ops: ChartOp[],
    inverse: ChartOp[],
): void {
    if (prev === next) return;
    const prevById = new Map<string, ChartSection>();
    for (const s of prev) prevById.set(s.id, s);
    const seen = new Set<string>();
    for (const s of next) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        const old = prevById.get(s.id);
        if (old !== undefined && (old === s || sameData(old, s))) continue;
        ops.push({ kind: "sectionPut", section: { ...s } });
        inverse.push(
            old === undefined
                ? { kind: "sectionRemove", id: s.id }
                : { kind: "sectionPut", section: { ...old } },
        );
    }
    for (const s of prev) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        ops.push({ kind: "sectionRemove", id: s.id });
        inverse.push({ kind: "sectionPut", section: { ...s } });
    }
}

// Ops that turn `prev` into `next`, plus the ops that turn it back. Host
// fields come first, so a keyCount change is in place before the notes that
// depend on it.
export function diffChartWithInverse(
    prev: Chart,
    next: Chart,
): { ops: ChartOp[]; inverse: ChartOp[] } {
    const ops: ChartOp[] = [];
    const inverse: ChartOp[] = [];
    if (prev === next) return { ops, inverse };

    const prevLoose = prev as unknown as Loose;
    const nextLoose = next as unknown as Loose;
    const scalar = (
        kind: "setHostField" | "setField" | "setList",
        keys: readonly string[],
    ) => {
        for (const key of keys) {
            const a = prevLoose[key];
            const b = nextLoose[key];
            if (a === b || sameData(a, b)) continue;
            ops.push({ kind, key, value: b } as ChartOp);
            inverse.push({ kind, key, value: a } as ChartOp);
        }
    };

    scalar("setHostField", HOST_KEYS);
    if (prev.metadata !== next.metadata) {
        for (const key of META_KEYS) {
            const a = prev.metadata[key];
            const b = next.metadata[key];
            if (sameData(a, b)) continue;
            ops.push({ kind: "setMeta", key, value: b } as ChartOp);
            inverse.push({ kind: "setMeta", key, value: a } as ChartOp);
        }
    }
    scalar("setField", FIELD_KEYS);
    scalar("setList", LIST_KEYS);
    diffSections(prev.sections ?? [], next.sections ?? [], ops, inverse);
    diffNotes(prev.notes, next.notes, ops, inverse);
    return { ops, inverse };
}

export function diffChart(prev: Chart, next: Chart): ChartOp[] {
    return diffChartWithInverse(prev, next).ops;
}

// Ops that undo `ops` when they were applied to `before`
export function invertOps(
    before: Chart,
    ops: readonly ChartOp[],
    ctx: ApplyContext = { fromHost: true },
): ChartOp[] {
    return diffChart(applyOps(before, ops, ctx), before);
}
