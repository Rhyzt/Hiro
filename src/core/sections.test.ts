import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import {
    addNote,
    addRices,
    copyNotes,
    mirrorNotes,
    moveNotes,
    pasteNotes,
    removeNote,
    removeNotes,
    resizeNote,
    toggleNote,
} from "./edit";
import {
    convertToFullLn,
    convertToRice,
    rotateNotes,
    shortenLns,
    shuffleNotes,
    swapLanes,
} from "./patterns";
import {
    addSection,
    countNotesInSection,
    isNoteLocked,
    normalizeMapSectionKey,
    parseSectionStore,
    removeSection,
    serializeSectionStore,
    setAllSectionsLocked,
    suggestSectionRange,
    toggleSectionLock,
    updateSection,
    type ChartSection,
} from "./sections";

describe("sections CRUD and persistence", () => {
    it("creates, sorts, updates, toggles lock, and removes sections", () => {
        let list: ChartSection[] = [];
        list = addSection(list, { name: "Chorus", start: 2000, end: 3000 });
        list = addSection(list, {
            name: "Intro",
            start: 0,
            end: 1000,
            locked: true,
        });

        expect(list.map((s) => s.name)).toEqual(["Intro", "Chorus"]);
        expect(list[0].locked).toBe(true);
        expect(list[1].locked).toBe(false);

        list = toggleSectionLock(list, list[1].id);
        expect(list[1].locked).toBe(true);

        list = updateSection(list, list[0].id, {
            name: "Verse 1",
            start: 4000,
        });
        expect(list.map((s) => s.name)).toEqual(["Chorus", "Verse 1"]);
        expect(list[1].end).toBeGreaterThan(list[1].start);

        list = setAllSectionsLocked(list, false);
        expect(list.every((s) => !s.locked)).toBe(true);

        list = removeSection(list, list[0].id);
        expect(list).toHaveLength(1);
    });

    it("suggests range from selection or cursor and counts overlapping notes", () => {
        // demoChart note 1: 500, note 5: LN 1500..2000
        const fromSel = suggestSectionRange(
            demoChart,
            new Set([1, 5]),
            0,
            5000,
        );
        expect(fromSel).toEqual({ start: 500, end: 2000 });

        const list = addSection([], {
            name: "Part A",
            ...fromSel,
            locked: true,
        });
        expect(countNotesInSection(demoChart.notes, list[0])).toBe(6);
        expect(isNoteLocked(list, demoChart.notes[4])).toBe(true); // LN 1500..2000
    });

    it("round-trips section store through JSON safely", () => {
        const key = normalizeMapSectionKey("D:/osu!/Songs/Set/Map.osu");
        const sections = addSection([], {
            name: "Drop",
            start: 1000,
            end: 5000,
            locked: true,
        });
        const raw = serializeSectionStore({ [key]: sections });
        const restored = parseSectionStore(raw);
        expect(restored[key]).toEqual(sections);
        expect(parseSectionStore("not-json")).toEqual({});
    });
});

describe("locked section protection in edit.ts", () => {
    // Locks 0..1000 ms: protects note 1 (500), note 2 (750), note 3 (1000).
    // Leaves note 4 (1250), note 5 (LN 1500..2000), note 6 (1500), note 7 (2250), note 8 (2500) unlocked.
    const lockedStart = addSection([], {
        name: "Intro",
        start: 0,
        end: 1000,
        locked: true,
    });

    it("blocks placing, removing, and toggling inside locked ranges", () => {
        expect(addNote(demoChart, 2, 600, 600, lockedStart)).toBe(demoChart);
        // LN starting unlocked (1100) cannot be placed if range overlaps locked (900..1100)
        expect(addNote(demoChart, 2, 900, 1100, lockedStart)).toBe(demoChart);
        expect(removeNote(demoChart, 1, lockedStart)).toBe(demoChart);
        expect(toggleNote(demoChart, 0, 500, lockedStart)).toBe(demoChart);

        // Unlocked range still works normally
        expect(
            addNote(demoChart, 2, 3000, 3000, lockedStart).notes,
        ).toHaveLength(demoChart.notes.length + 1);
    });

    it("addRices and pasteNotes skip locked spots and place unlocked ones", () => {
        const afterRices = addRices(
            demoChart,
            2,
            [500, 750, 3000, 3250],
            lockedStart,
        );
        expect(afterRices.notes).toHaveLength(demoChart.notes.length + 2);

        const clip = copyNotes(demoChart.notes, new Set([1, 4])); // offsets 0 and +750
        const { chart: pasted, pastedIds } = pasteNotes(
            demoChart,
            clip,
            600, // 600 is locked, 1350 is unlocked
            lockedStart,
        );
        expect(pastedIds).toHaveLength(1);
        expect(pasted.notes.find((n) => n.id === pastedIds[0])?.time).toBe(
            1350,
        );
    });

    it("deletes, moves, and mirrors only unlocked notes in a mixed selection", () => {
        // Mixed selection: note 1 (locked, 500) + note 4 (unlocked, lane 3, 1250)
        const mixed = new Set([1, 4]);

        const afterDel = removeNotes(demoChart, mixed, lockedStart);
        expect(afterDel.notes.some((n) => n.id === 1)).toBe(true);
        expect(afterDel.notes.some((n) => n.id === 4)).toBe(false);

        const afterMirror = mirrorNotes(demoChart, mixed, lockedStart);
        expect(afterMirror.notes.find((n) => n.id === 1)?.lane).toBe(0); // untouched
        expect(afterMirror.notes.find((n) => n.id === 4)?.lane).toBe(0); // mirrored from 3 -> 0

        const afterMove = moveNotes(demoChart, mixed, -1, 2000, lockedStart);
        expect(afterMove.notes.find((n) => n.id === 1)).toMatchObject({
            lane: 0,
            time: 500,
        });
        expect(afterMove.notes.find((n) => n.id === 4)).toMatchObject({
            lane: 2,
            time: 3250,
        });

        // Moving an unlocked note INTO a locked section is rejected
        expect(moveNotes(demoChart, new Set([4]), 0, -500, lockedStart)).toBe(
            demoChart,
        );
    });

    it("prevents resizing a locked note or stretching an unlocked note into a locked section", () => {
        expect(resizeNote(demoChart, 1, 800, lockedStart)).toBe(demoChart);

        const lockedTail = addSection([], {
            name: "Chorus",
            start: 1400,
            end: 2100,
            locked: true,
        });
        // Note 4 (lane 3, 1250) is unlocked, but stretching to 1500 enters lockedTail
        expect(resizeNote(demoChart, 4, 1500, lockedTail)).toBe(demoChart);
        // Stretching to 1350 stays outside lockedTail and succeeds
        expect(
            resizeNote(demoChart, 4, 1350, lockedTail).notes.find(
                (n) => n.id === 4,
            )?.type,
        ).toBe("ln");
    });
});

describe("locked section protection in patterns.ts", () => {
    const lockedMid = addSection([], {
        name: "Locked",
        start: 1400,
        end: 2100,
        locked: true,
    });
    // Protects note 5 (LN lane 0, 1500..2000) and note 6 (rice lane 2, 1500)

    it("applies rotate, swap, shuffle, toRice, and shortenLns only to unlocked notes", () => {
        const mixed = new Set([1, 5, 6]); // note 1 unlocked (lane 0, 500), notes 5 & 6 locked

        const rotated = rotateNotes(demoChart, mixed, 1, lockedMid);
        expect(rotated.notes.find((n) => n.id === 1)?.lane).toBe(1);
        expect(rotated.notes.find((n) => n.id === 5)?.lane).toBe(0);
        expect(rotated.notes.find((n) => n.id === 6)?.lane).toBe(2);

        const swapped = swapLanes(demoChart, mixed, 0, 3, lockedMid);
        expect(swapped.notes.find((n) => n.id === 1)?.lane).toBe(3);
        expect(swapped.notes.find((n) => n.id === 5)?.lane).toBe(0);

        const shuffled = shuffleNotes(
            demoChart,
            mixed,
            { avoidMinijacks: false, rng: () => 0.99 },
            lockedMid,
        );
        expect(shuffled.notes.find((n) => n.id === 5)?.lane).toBe(0);
        expect(shuffled.notes.find((n) => n.id === 6)?.lane).toBe(2);

        expect(convertToRice(demoChart, new Set([5]), lockedMid)).toBe(
            demoChart,
        );
        expect(shortenLns(demoChart, new Set([5]), 4, lockedMid)).toBe(
            demoChart,
        );
    });

    it("prevents convertToFullLn from stretching an unlocked note into a locked section", () => {
        // Note 1 (lane 0, 500), next note in lane 0 is note 5 (1500).
        // With locked section starting at 1200, Full LN (gap 1/4 = 125 -> release 1375) would enter 1200..2100.
        const earlyLock = addSection([], {
            name: "Locked",
            start: 1200,
            end: 2100,
            locked: true,
        });
        expect(convertToFullLn(demoChart, new Set([1]), 4, earlyLock)).toBe(
            demoChart,
        );
    });
});
