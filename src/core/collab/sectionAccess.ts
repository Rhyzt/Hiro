// Who may edit what inside sections during a collab session.
//
// A locked section protects its notes from everyone. A section without
// assignees works like in solo. A section the host restricted to some
// mappers (a non-empty assignee list) protects its notes from everyone
// else, the host included until it adds itself to the list. Only the host
// creates, changes or removes a restricted section, so it can always add
// itself back.
//
// The same rules run in two places: the editing tools see the sections
// assigned to others as locked (so a drag is refused as a whole, like with
// a lock), and applyOps checks every op against them on every client, so a
// modified client cannot get around them either.

import { noteEnd, type Chart, type Note } from "../model";
import { sectionOverlapsRange, type ChartSection } from "../sections";

export interface SectionSender {
    uid: string;
    isHost: boolean;
}

export function isAssigned(section: ChartSection | undefined): boolean {
    return (section?.assignees?.length ?? 0) > 0;
}

export function isAssignedTo(section: ChartSection, uid: string): boolean {
    return section.assignees?.some((a) => a.uid === uid) ?? false;
}

// The section keeps `sender` from editing the notes inside it
export function sectionBlocks(
    section: ChartSection,
    sender: SectionSender,
): boolean {
    if (section.locked) return true;
    return isAssigned(section) && !isAssignedTo(section, sender.uid);
}

export function isRangeBlockedFor(
    sections: readonly ChartSection[] | undefined,
    start: number,
    end: number,
    sender: SectionSender,
): boolean {
    if (!sections || sections.length === 0) return false;
    for (const s of sections) {
        if (sectionBlocks(s, sender) && sectionOverlapsRange(s, start, end)) {
            return true;
        }
    }
    return false;
}

export function isNoteBlockedFor(
    sections: readonly ChartSection[] | undefined,
    note: Note,
    sender: SectionSender,
): boolean {
    return isRangeBlockedFor(sections, note.time, noteEnd(note), sender);
}

// Creating, changing or removing a section (`before` / `after` undefined:
// it did not exist / is removed)
export function canEditSection(
    before: ChartSection | undefined,
    after: ChartSection | undefined,
    sender: SectionSender,
): boolean {
    return sender.isHost || (!isAssigned(before) && !isAssigned(after));
}

// The sections with those assigned to others marked locked. Returns
// `sections` itself when nothing changes.
export function lockForeignSections(
    sections: readonly ChartSection[],
    sender: SectionSender,
): readonly ChartSection[] {
    let out: ChartSection[] | null = null;
    sections.forEach((s, i) => {
        if (s.locked || !sectionBlocks(s, sender)) return;
        out ??= sections.slice();
        out[i] = { ...s, locked: true };
    });
    return out ?? sections;
}

// Puts the original sections back where the tool kept the locked copies
function restoreSections(
    out: Chart,
    locked: readonly ChartSection[],
    original: readonly ChartSection[],
): Chart {
    if (out.sections === locked) return { ...out, sections: [...original] };
    if (out.sections === undefined) return out;
    const lockedById = new Map(locked.map((s) => [s.id, s]));
    const originalById = new Map(original.map((s) => [s.id, s]));
    const sections = out.sections.map((s) => {
        const copy = lockedById.get(s.id);
        const orig = originalById.get(s.id);
        // Not one of the synthetic locks
        if (copy === undefined || orig === undefined || copy === orig) return s;
        return s === copy ? orig : { ...s, locked: orig.locked };
    });
    return { ...out, sections };
}

// Runs `change` on a chart whose sections assigned to others look locked,
// so the editing tools treat them like any lock; the result keeps the real
// sections
export function withForeignSectionsLocked(
    change: (chart: Chart) => Chart,
    sender: SectionSender,
): (chart: Chart) => Chart {
    return (view) => {
        const sections = view.sections;
        if (!sections || sections.length === 0) return change(view);
        const locked = lockForeignSections(sections, sender);
        if (locked === sections) return change(view);
        const input: Chart = { ...view, sections: [...locked] };
        const lockedList = input.sections as readonly ChartSection[];
        const out = change(input);
        if (out === input) return view;
        return restoreSections(out, lockedList, sections);
    };
}
