import { describe, expect, it } from "vitest";
import {
    backupFileName,
    backupsToDelete,
    backupTag,
    formatStamp,
    planBackup,
} from "./backup";

const START = new Date(2026, 11, 9, 9, 0, 0, 0);

function at(minutes: number): Date {
    return new Date(START.getTime() + minutes * 60_000);
}

function autoName(minutes: number): string {
    return backupFileName("R", "D", "4K", `${formatStamp(at(minutes))}-auto`);
}

function manualName(minutes: number): string {
    return backupFileName("R", "D", "4K", formatStamp(at(minutes)));
}

describe("autosave backups", () => {
    it("tags autosave backups so they get their own tier", () => {
        const plan = planBackup([], "R", "D", "4K", at(0), ".osu", "auto");
        expect(backupTag(plan.create)).toBe(`${formatStamp(at(0))}-auto`);
        expect(backupTag(planBackup([], "R", "D", "4K", at(0)).create)).toBe(
            formatStamp(at(0)),
        );
    });

    it("keeps far more than 20 minutes of a long autosaved session", () => {
        // A 5 h session autosaving every 2 minutes, in one editing session
        const autos = Array.from({ length: 150 }, (_, i) => autoName(i * 2));
        const removed = new Set(backupsToDelete(autos));
        const kept = autos.filter((n) => !removed.has(n));
        // One per 10-minute slot over the whole 5 h, plus the newest few
        expect(kept.length).toBeGreaterThanOrEqual(30);
        expect(kept.length).toBeLessThan(40);
        // Something from the first hour survives
        expect(kept.some((n) => n === autoName(0) || n === autoName(8))).toBe(true);
    });

    it("never lets autosaves push manual saves out", () => {
        const manual = Array.from({ length: 5 }, (_, i) => manualName(i));
        const autos = Array.from({ length: 60 }, (_, i) => autoName(10 + i * 2));
        const removed = new Set(backupsToDelete([...manual, ...autos]));
        for (const m of manual) expect(removed.has(m)).toBe(false);
    });
});
