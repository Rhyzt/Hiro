import { noteEnd, type Chart, type Note } from "./model";
import { truncateUtf16 } from "./textEncoding";
import { timingPointAt } from "./timing";

const SECTION_EPS = 0.5; // ms tolerance for float/int boundary checks
const MIN_SECTION_LENGTH_MS = 10;

export const SECTION_COLORS = [
    "#f0a85a", // amber
    "#6ec4ff", // sky
    "#7be88c", // mint
    "#c38fff", // lavender
    "#ff85a1", // rose
    "#ffd166", // gold
] as const;

// A collab mapper a section is assigned to (the name is kept so it still
// shows while they are offline)
export interface SectionAssignee {
    uid: string;
    name: string;
}

export const MAX_SECTION_ASSIGNEES = 10;

export interface ChartSection {
    id: string;
    name: string;
    start: number; // ms
    end: number; // ms
    locked: boolean;
    color: string;
    // Collab: only these mappers (and the host) edit the notes inside
    assignees?: SectionAssignee[];
}

export interface AddSectionInput {
    id?: string;
    name?: string;
    start: number;
    end: number;
    locked?: boolean;
    color?: string;
}

export interface SectionPatch {
    name?: string;
    start?: number;
    end?: number;
    locked?: boolean;
    color?: string;
    // An empty list removes the assignment
    assignees?: readonly SectionAssignee[];
}

export function sameAssignees(
    a: readonly SectionAssignee[] | undefined,
    b: readonly SectionAssignee[] | undefined,
): boolean {
    const x = a ?? [];
    const y = b ?? [];
    return (
        x.length === y.length &&
        x.every((p, i) => p.uid === y[i].uid && p.name === y[i].name)
    );
}

// True if the interval [start, end] touches `section` (same tolerance as
// the lock checks)
export function sectionOverlapsRange(
    section: ChartSection,
    start: number,
    end: number,
): boolean {
    const a = Math.min(start, end);
    const b = Math.max(start, end);
    return a <= section.end + SECTION_EPS && b >= section.start - SECTION_EPS;
}

function sanitizeAssignees(raw: unknown): SectionAssignee[] {
    if (!Array.isArray(raw)) return [];
    const out: SectionAssignee[] = [];
    for (const item of raw) {
        if (out.length >= MAX_SECTION_ASSIGNEES) break;
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        if (
            typeof rec.uid !== "string" ||
            rec.uid === "" ||
            rec.uid.length > 128 ||
            typeof rec.name !== "string" ||
            out.some((p) => p.uid === rec.uid)
        ) {
            continue;
        }
        out.push({ uid: rec.uid, name: truncateUtf16(rec.name, 64) });
    }
    return out;
}

function sortSections(sections: ChartSection[]): ChartSection[] {
    return sections.sort(
        (a, b) =>
            a.start - b.start || a.end - b.end || a.id.localeCompare(b.id),
    );
}

function nextSectionId(sections: readonly ChartSection[]): string {
    let max = 0;
    for (const s of sections) {
        const match = /^sec-(\d+)$/.exec(s.id);
        if (match) {
            const n = Number(match[1]);
            if (n > max) max = n;
        }
    }
    return `sec-${max + 1}`;
}

function normalizeSectionRange(
    start: number,
    end: number,
): { start: number; end: number } {
    const a = Math.max(0, Math.round(Math.min(start, end)));
    const rawB = Math.max(0, Math.round(Math.max(start, end)));
    const b = Math.max(a + MIN_SECTION_LENGTH_MS, rawB);
    return { start: a, end: b };
}

// --- Lock queries ---

function hasLockedSections(
    sections: readonly ChartSection[] | undefined,
): boolean {
    if (!sections || sections.length === 0) return false;
    return sections.some((s) => s.locked);
}

// True if `time` falls inside any locked section.
export function isTimeLocked(
    sections: readonly ChartSection[] | undefined,
    time: number,
): boolean {
    if (!sections || sections.length === 0) return false;
    for (const s of sections) {
        if (!s.locked) continue;
        if (time >= s.start - SECTION_EPS && time <= s.end + SECTION_EPS) {
            return true;
        }
    }
    return false;
}

// True if the interval [start, end] overlaps any locked section.
export function isRangeLocked(
    sections: readonly ChartSection[] | undefined,
    start: number,
    end: number,
): boolean {
    if (!sections || sections.length === 0) return false;
    const a = Math.min(start, end);
    const b = Math.max(start, end);
    for (const s of sections) {
        if (!s.locked) continue;
        if (a <= s.end + SECTION_EPS && b >= s.start - SECTION_EPS) {
            return true;
        }
    }
    return false;
}

// True if a note's head, body, or LN release touches any locked section.
export function isNoteLocked(
    sections: readonly ChartSection[] | undefined,
    note: Note,
): boolean {
    return isRangeLocked(sections, note.time, noteEnd(note));
}

// Returns the subset of `ids` whose notes are not protected by any locked section.
export function filterUnlockedIds(
    notes: readonly Note[],
    ids: ReadonlySet<number>,
    sections: readonly ChartSection[] | undefined,
): ReadonlySet<number> {
    if (ids.size === 0 || !hasLockedSections(sections)) return ids;

    const editable = new Set<number>();
    for (const note of notes) {
        if (!ids.has(note.id)) continue;
        if (!isNoteLocked(sections, note)) editable.add(note.id);
    }
    return editable;
}

export function sectionAtTime(
    sections: readonly ChartSection[],
    time: number,
): ChartSection | undefined {
    return sections.find(
        (s) => time >= s.start - SECTION_EPS && time <= s.end + SECTION_EPS,
    );
}

export function noteIdsInSection(
    notes: readonly Note[],
    section: ChartSection,
): number[] {
    const out: number[] = [];
    for (const n of notes) {
        if (
            n.time <= section.end + SECTION_EPS &&
            noteEnd(n) >= section.start - SECTION_EPS
        ) {
            out.push(n.id);
        }
    }
    return out;
}

export function countNotesInSection(
    notes: readonly Note[],
    section: ChartSection,
): number {
    let count = 0;
    for (const n of notes) {
        if (
            n.time <= section.end + SECTION_EPS &&
            noteEnd(n) >= section.start - SECTION_EPS
        ) {
            count++;
        }
    }
    return count;
}

// --- CRUD ---

export function addSection(
    sections: readonly ChartSection[],
    input: AddSectionInput,
): ChartSection[] {
    const { start, end } = normalizeSectionRange(input.start, input.end);
    const id = input.id?.trim() || nextSectionId(sections);
    const trimmedName = input.name?.trim() ?? "";
    const name = trimmedName || `Section ${sections.length + 1}`;
    const color =
        input.color || SECTION_COLORS[sections.length % SECTION_COLORS.length];

    const created: ChartSection = {
        id,
        name,
        start,
        end,
        locked: input.locked ?? false,
        color,
    };
    return sortSections([...sections, created]);
}

export function updateSection(
    sections: readonly ChartSection[],
    id: string,
    patch: SectionPatch,
): ChartSection[] {
    const idx = sections.findIndex((s) => s.id === id);
    if (idx === -1) return [...sections];

    const cur = sections[idx];
    let start = cur.start;
    let end = cur.end;

    if (patch.start !== undefined && patch.end !== undefined) {
        const norm = normalizeSectionRange(patch.start, patch.end);
        start = norm.start;
        end = norm.end;
    } else if (patch.start !== undefined) {
        start = Math.max(0, Math.round(patch.start));
        end = Math.max(cur.end, start + MIN_SECTION_LENGTH_MS);
    } else if (patch.end !== undefined) {
        end = Math.max(MIN_SECTION_LENGTH_MS, Math.round(patch.end));
        start = Math.min(cur.start, end - MIN_SECTION_LENGTH_MS);
    }

    const name =
        patch.name !== undefined ? patch.name.trim() || cur.name : cur.name;
    const locked = patch.locked !== undefined ? patch.locked : cur.locked;
    const color = patch.color !== undefined ? patch.color : cur.color;
    const assignees =
        patch.assignees !== undefined
            ? sanitizeAssignees(patch.assignees)
            : (cur.assignees ?? []);

    if (
        name === cur.name &&
        start === cur.start &&
        end === cur.end &&
        locked === cur.locked &&
        color === cur.color &&
        sameAssignees(assignees, cur.assignees)
    ) {
        return [...sections];
    }

    const next = [...sections];
    next[idx] = {
        id: cur.id,
        name,
        start,
        end,
        locked,
        color,
        ...(assignees.length > 0 ? { assignees } : {}),
    };
    return sortSections(next);
}

export function removeSection(
    sections: readonly ChartSection[],
    id: string,
): ChartSection[] {
    const next = sections.filter((s) => s.id !== id);
    return next.length === sections.length ? [...sections] : next;
}

export function toggleSectionLock(
    sections: readonly ChartSection[],
    id: string,
): ChartSection[] {
    const cur = sections.find((s) => s.id === id);
    if (!cur) return [...sections];
    return updateSection(sections, id, { locked: !cur.locked });
}

export function setAllSectionsLocked(
    sections: readonly ChartSection[],
    locked: boolean,
): ChartSection[] {
    if (sections.every((s) => s.locked === locked)) return [...sections];
    return sections.map((s) => (s.locked === locked ? s : { ...s, locked }));
}

// Suggests a practical [start, end] range: uses the active selection bounds if
// any notes are selected, or 4 measures starting at the current cursor.
export function suggestSectionRange(
    chart: Chart,
    selectedIds: ReadonlySet<number>,
    currentTime: number,
    maxTime: number,
): { start: number; end: number } {
    const selected =
        selectedIds.size > 0
            ? chart.notes.filter((n) => selectedIds.has(n.id))
            : [];

    if (selected.length > 0) {
        let minStart = Infinity;
        let maxEnd = 0;
        for (const n of selected) {
            if (n.time < minStart) minStart = n.time;
            const end = noteEnd(n);
            if (end > maxEnd) maxEnd = end;
        }
        if (maxEnd - minStart < MIN_SECTION_LENGTH_MS) {
            const tp = timingPointAt(chart.timingPoints, minStart);
            const beatMs = tp && tp.bpm > 0 ? 60000 / tp.bpm : 500;
            maxEnd = minStart + beatMs;
        }
        return normalizeSectionRange(minStart, maxEnd);
    }

    const start = Math.max(0, Math.round(currentTime));
    const tp = timingPointAt(chart.timingPoints, start);
    const bpm = tp && tp.bpm > 0 ? tp.bpm : 120;
    const meter = tp && tp.meter > 0 ? tp.meter : 4;
    const fourMeasuresMs = (60000 / bpm) * meter * 4;
    const rawEnd =
        maxTime > start + MIN_SECTION_LENGTH_MS
            ? Math.min(maxTime, start + fourMeasuresMs)
            : start + fourMeasuresMs;
    return normalizeSectionRange(start, rawEnd);
}

// --- Persistence (map data file, keyed by normalized map path) ---

// Same key form as the other per-map data (check prefs, offsets, work time):
// forward slashes, lowercase drive letter. Older backslash keys are
// converted when the store is parsed.
export function normalizeMapSectionKey(mapPath: string): string {
    const norm = mapPath.trim().replace(/\\/g, "/");
    return /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
}

export function parseSectionStore(
    raw: string | null,
): Record<string, ChartSection[]> {
    if (!raw) return {};
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {};
        }
        const store: Record<string, ChartSection[]> = {};
        for (const [key, list] of Object.entries(
            parsed as Record<string, unknown>,
        )) {
            if (!Array.isArray(list)) continue;
            const valid: ChartSection[] = [];
            for (const item of list) {
                if (!item || typeof item !== "object") continue;
                const rec = item as Record<string, unknown>;
                if (
                    typeof rec.id !== "string" ||
                    typeof rec.name !== "string" ||
                    typeof rec.start !== "number" ||
                    typeof rec.end !== "number" ||
                    !Number.isFinite(rec.start) ||
                    !Number.isFinite(rec.end)
                ) {
                    continue;
                }
                const { start, end } = normalizeSectionRange(
                    rec.start,
                    rec.end,
                );
                const assignees = sanitizeAssignees(rec.assignees);
                valid.push({
                    id: rec.id,
                    name: rec.name.trim() || "Section",
                    start,
                    end,
                    locked: Boolean(rec.locked),
                    color:
                        typeof rec.color === "string" && rec.color.trim() !== ""
                            ? rec.color
                            : SECTION_COLORS[
                                  valid.length % SECTION_COLORS.length
                              ],
                    ...(assignees.length > 0 ? { assignees } : {}),
                });
            }
            if (valid.length > 0) {
                store[normalizeMapSectionKey(key)] = sortSections(valid);
            }
        }
        return store;
    } catch {
        return {};
    }
}

export function serializeSectionStore(
    store: Record<string, ChartSection[]>,
): string {
    return JSON.stringify(store);
}
