// Readable names for Undo / Redo steps (History panel). A step that did not
// get an explicit label is described from the ops that make it, the same
// structural diff collab sessions send (collab/chartOps.ts).

import { diffChart, type ChartOp } from "./collab/chartOps";
import type { Chart } from "./model";

// What the History panel lists: every step oldest first, `current` being the
// present one (the ones after it can be redone)
export interface HistoryPanelEntry {
    label: string;
    // Collab: part of the step was changed by another mapper since, so
    // undoing it leaves that part alone
    skipped?: boolean;
}

export interface HistoryPanelView {
    count: number;
    current: number;
    // Read per shown row (names may be worked out on demand)
    entry: (index: number) => HistoryPanelEntry;
}

function plural(n: number, one: string, many = `${one}s`): string {
    return `${n} ${n === 1 ? one : many}`;
}

const LIST_NAMES: Record<string, string> = {
    timingPoints: "timing",
    svPoints: "SVs",
    breaks: "breaks",
    bookmarks: "bookmarks",
};

const FIELD_NAMES: Record<string, string> = {
    difficulty: "HP / OD",
    smTiming: "timing",
    backgroundFile: "background",
    videoFile: "video",
    videoOffsetMs: "video offset",
    previewTimeMs: "preview point",
    previewLengthMs: "preview length",
    keyCount: "keymode",
    audioFile: "audio file",
    original: "map file",
};

export function describeOps(ops: readonly ChartOp[]): string {
    let added = 0;
    let removed = 0;
    let moved = 0;
    let resized = 0;
    let hitsounds = 0;
    let otherNotes = 0;
    const parts = new Set<string>();

    for (const op of ops) {
        switch (op.kind) {
            case "noteAdd":
                added++;
                break;
            case "noteRemove":
                removed++;
                break;
            case "noteUpdate": {
                const keys = [
                    ...Object.keys(op.set ?? {}),
                    ...(op.unset ?? []),
                ];
                if (keys.some((k) => k === "time" || k === "lane")) moved++;
                else if (keys.includes("release")) resized++;
                else if (keys.every((k) => k === "hitSound" || k === "sound")) {
                    hitsounds++;
                } else otherNotes++;
                break;
            }
            case "sectionPut":
            case "sectionRemove":
                parts.add("sections");
                break;
            case "setList":
                parts.add(LIST_NAMES[op.key] ?? op.key);
                break;
            case "listAdd":
            case "listRemove":
                parts.add(
                    op.key.startsWith("smTiming.")
                        ? "timing"
                        : (LIST_NAMES[op.key] ?? op.key),
                );
                break;
            case "setSmField":
                parts.add("timing");
                break;
            case "setMeta":
                parts.add("metadata");
                break;
            case "setField":
            case "setHostField":
                parts.add(FIELD_NAMES[op.key] ?? op.key);
                break;
        }
    }

    const noteKinds = [added, removed, moved, resized, hitsounds, otherNotes]
        .filter((n) => n > 0).length;
    let notePart = "";
    if (noteKinds === 1) {
        if (added > 0) notePart = `Add ${plural(added, "note")}`;
        else if (removed > 0) notePart = `Delete ${plural(removed, "note")}`;
        else if (moved > 0) notePart = `Move ${plural(moved, "note")}`;
        else if (resized > 0) notePart = `Resize ${plural(resized, "hold")}`;
        else if (hitsounds > 0) {
            notePart = `Hitsounds on ${plural(hitsounds, "note")}`;
        } else notePart = `Edit ${plural(otherNotes, "note")}`;
    } else if (noteKinds > 1) {
        const total = added + removed + moved + resized + hitsounds + otherNotes;
        notePart = `Edit ${plural(total, "note")}`;
    }

    const other = [...parts];
    const otherPart =
        other.length > 0
            ? `Edit ${other.join(", ")}`
            : "";
    if (notePart && otherPart) return `${otherPart} · ${notePart}`;
    return notePart || otherPart || "Edit";
}

export function describeChartChange(prev: Chart, next: Chart): string {
    if (prev === next) return "Edit";
    return describeOps(diffChart(prev, next));
}
