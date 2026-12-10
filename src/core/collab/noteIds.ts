// Unique ids for notes (and sections) created while mapping together.
//
// The editing tools and plugins give new notes `max(id) + 1`, so two mappers
// adding a note at the same moment would pick the same id. Instead of
// touching every tool, each local edit is passed through remapNewNoteIds:
// every note whose id was not in the chart before the edit gets an id from a
// block the sequencer reserved for this client. Blocks never overlap and are
// never reused, so ids stay unique across the whole session.

import type { Chart, Note } from "../model";
import type { ChartSection } from "../sections";

export interface IdBlock {
    start: number;
    size: number;
}

// Blocks still available, in order; the first one is being used
export interface IdAllocator {
    blocks: readonly IdBlock[];
}

export function createIdAllocator(
    blocks: readonly IdBlock[] = [],
): IdAllocator {
    return { blocks: blocks.filter((b) => b.size > 0) };
}

export function addIdBlock(
    allocator: IdAllocator,
    block: IdBlock,
): IdAllocator {
    if (block.size <= 0) return allocator;
    return { blocks: [...allocator.blocks, block] };
}

export function availableIds(allocator: IdAllocator): number {
    let total = 0;
    for (const b of allocator.blocks) total += b.size;
    return total;
}

// Takes `count` ids, or returns null when the reserved blocks run short
export function takeIds(
    allocator: IdAllocator,
    count: number,
): { allocator: IdAllocator; ids: number[] } | null {
    if (count <= 0) return { allocator, ids: [] };
    if (availableIds(allocator) < count) return null;
    const ids: number[] = [];
    const blocks = [...allocator.blocks];
    while (ids.length < count) {
        const block = blocks[0];
        const n = Math.min(block.size, count - ids.length);
        for (let i = 0; i < n; i++) ids.push(block.start + i);
        if (n === block.size) blocks.shift();
        else blocks[0] = { start: block.start + n, size: block.size - n };
    }
    return { allocator: { blocks }, ids };
}

export function maxNoteId(chart: Pick<Chart, "notes">): number {
    // A loop, not Math.max(...ids): spreading 100k+ ids throws RangeError
    let max = 0;
    for (const n of chart.notes) if (n.id > max) max = n.id;
    return max;
}

const SECTION_ID_PATTERN = /^sec-(\d+)$/;

export function maxSectionNumber(chart: Pick<Chart, "sections">): number {
    let max = 0;
    for (const s of chart.sections ?? []) {
        const match = SECTION_ID_PATTERN.exec(s.id);
        if (match) max = Math.max(max, Number(match[1]));
    }
    return max;
}

// First id the sequencer may hand out for a session that starts from `chart`
export function idFloorFor(chart: Chart): number {
    return Math.max(maxNoteId(chart), maxSectionNumber(chart)) + 1;
}

// Gives every note created by the edit `prev -> next` (an id that `prev` did
// not have, or a repeated id) a fresh id. `idMap` maps the id the tool gave
// to the new one, so a selection made by the tool can follow. Returns null
// when the allocator has too few ids left.
export function remapNewNoteIds(
    prev: Chart,
    next: Chart,
    allocator: IdAllocator,
): {
    chart: Chart;
    allocator: IdAllocator;
    idMap: ReadonlyMap<number, number>;
} | null {
    const noChange = {
        chart: next,
        allocator,
        idMap: new Map<number, number>(),
    };
    if (prev.notes === next.notes) return noChange;

    const prevIds = new Set<number>();
    for (const n of prev.notes) prevIds.add(n.id);
    const seen = new Set<number>();
    const fresh: number[] = [];
    for (let i = 0; i < next.notes.length; i++) {
        const id = next.notes[i].id;
        if (!prevIds.has(id) || seen.has(id)) fresh.push(i);
        seen.add(id);
    }
    if (fresh.length === 0) return noChange;

    const taken = takeIds(allocator, fresh.length);
    if (taken === null) return null;
    const notes: Note[] = [...next.notes];
    const idMap = new Map<number, number>();
    fresh.forEach((index, k) => {
        const old = notes[index];
        const id = taken.ids[k];
        if (!idMap.has(old.id)) idMap.set(old.id, id);
        notes[index] = { ...old, id };
    });
    return {
        chart: { ...next, notes },
        allocator: taken.allocator,
        idMap,
    };
}

// Same rule for sections: `addSection` names them `sec-<max + 1>`. A new
// section becomes `sec-<allocated id>`, which the section tools still read.
export function remapNewSectionIds(
    prev: Chart,
    next: Chart,
    allocator: IdAllocator,
): { chart: Chart; allocator: IdAllocator } | null {
    const nextSections = next.sections;
    if (!nextSections || prev.sections === nextSections) {
        return { chart: next, allocator };
    }
    const prevIds = new Set((prev.sections ?? []).map((s) => s.id));
    const seen = new Set<string>();
    const fresh: number[] = [];
    nextSections.forEach((s, i) => {
        if (!prevIds.has(s.id) || seen.has(s.id)) fresh.push(i);
        seen.add(s.id);
    });
    if (fresh.length === 0) return { chart: next, allocator };

    const taken = takeIds(allocator, fresh.length);
    if (taken === null) return null;
    const sections: ChartSection[] = [...nextSections];
    fresh.forEach((index, k) => {
        sections[index] = { ...sections[index], id: `sec-${taken.ids[k]}` };
    });
    return { chart: { ...next, sections }, allocator: taken.allocator };
}

// A session can only start from a chart whose note ids are unique (a solo
// edit by a user plugin may have repeated one). Repeats get ids above the max.
export function ensureUniqueNoteIds(chart: Chart): Chart {
    const seen = new Set<number>();
    let next = maxNoteId(chart) + 1;
    let notes: Note[] | null = null;
    chart.notes.forEach((n, i) => {
        if (!seen.has(n.id)) {
            seen.add(n.id);
            return;
        }
        notes ??= [...chart.notes];
        notes[i] = { ...n, id: next++ };
    });
    return notes === null ? chart : { ...chart, notes };
}
