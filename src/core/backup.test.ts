import { describe, expect, it } from "vitest";
import {
    backupFileName,
    backupFolderName,
    backupsToDelete,
    backupTag,
    formatStamp,
    hasOriginal,
    ORIGINAL_TAG,
    planBackup,
} from "./backup";

const original = backupFileName("R", "D", "4K", ORIGINAL_TAG);
// Ten dated backups: seconds 00 to 09
const dated = Array.from({ length: 10 }, (_, i) =>
    backupFileName("R", "D", "4K", `20261124-1530${String(i).padStart(2, "0")}-000`),
);

describe("backup names", () => {
    it("formats a sortable timestamp", () => {
        expect(formatStamp(new Date(2026, 10, 24, 15, 30, 45, 123))).toBe("20261124-153045-123");
    });

    it("replaces characters Windows does not allow", () => {
        expect(backupFileName("Me", "Re:Zero", "4K", ORIGINAL_TAG)).toBe(
            "Me - Re_Zero (4K)[original].osu",
        );
    });

    it("reads the tag back, even if the title has brackets", () => {
        const name = "Me - Song [TV Size] (4K)[20261124-153045-123].osu";
        expect(backupTag(name)).toBe("20261124-153045-123");
        expect(backupTag("notes.txt")).toBeUndefined();
    });

    it("reads the tag back when the name was cut inside a bracket", () => {
        const title = `${"x".repeat(90)} [Extended Mix]`;
        const kept = backupFileName("M", title, "Hard", ORIGINAL_TAG);
        expect(kept).toContain("[Exte[");
        expect(backupTag(kept)).toBe(ORIGINAL_TAG);
        expect(hasOriginal([kept])).toBe(true);

        // Dated copies get their date back, so the day tier applies to them
        const names = Array.from({ length: 40 }, (_, i) =>
            backupFileName(
                "M",
                title,
                "Hard",
                formatStamp(new Date(2026, 0, 1 + i, 12, 0, 0)),
            ),
        );
        expect(backupsToDelete([kept, ...names])).toEqual(names.slice(0, 10));
    });

    it("gives each difficulty its own folder, whatever the separator", () => {
        const a = backupFolderName("osu-stable", "123 Artist - Song/Rhyzt - Demo (4K).osu");
        const b = backupFolderName("osu-stable", "123 Artist - Song\\Rhyzt - Demo (4K).osu");
        const c = backupFolderName("osu-stable", "123 Artist - Song/Rhyzt - Demo (7K).osu");
        expect(a).toBe(b);
        expect(a).not.toBe(c);
    });

    it("never cuts a name in the middle of a surrogate pair", () => {
        const lone =
            /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
        const styled = "𝙙𝙧𝙚𝙖𝙢𝙨 ".repeat(20);
        for (let pad = 0; pad < 2; pad++) {
            const title = `${"x".repeat(pad)}${styled}`;
            expect(backupFileName("Me", title, "4K", ORIGINAL_TAG)).not.toMatch(
                lone,
            );
            expect(backupFolderName("hiro", `${title}/a.osu`)).not.toMatch(lone);
        }
    });
});

describe("rotation", () => {
    it("tells if the original copy exists", () => {
        expect(hasOriginal([original, ...dated])).toBe(true);
        expect(hasOriginal(dated)).toBe(false);
    });

    it("deletes only the oldest dated backups, never the original", () => {
        const names = [original, ...dated, "R - D (4K)[20261124-153010-000].osu", "R - D (4K)[20261124-153011-000].osu"];
        expect(backupsToDelete(names)).toEqual([dated[0], dated[1]]);
    });

    it("keeps the newest backup of each earlier session and day", () => {
        const at = (d: Date) => backupFileName("R", "D", "4K", formatStamp(d));
        // Yesterday: one session of 5 autosaves, 2 minutes apart
        const yesterday = Array.from({ length: 5 }, (_, i) =>
            at(new Date(2026, 10, 23, 20, i * 2, 0)),
        );
        // Today, morning session: 3 backups; afternoon session: 15 backups
        const morning = Array.from({ length: 3 }, (_, i) =>
            at(new Date(2026, 10, 24, 9, i * 2, 0)),
        );
        const afternoon = Array.from({ length: 15 }, (_, i) =>
            at(new Date(2026, 10, 24, 15, i * 2, 0)),
        );
        const names = [original, ...yesterday, ...morning, ...afternoon];
        const removed = new Set(backupsToDelete(names));

        // Newest 10 of the afternoon survive, the older 5 go
        for (const n of afternoon.slice(5)) expect(removed.has(n)).toBe(false);
        for (const n of afternoon.slice(0, 5)) expect(removed.has(n)).toBe(true);
        // One per earlier session (also the newest of yesterday)
        expect(removed.has(morning[2])).toBe(false);
        expect(removed.has(yesterday[4])).toBe(false);
        for (const n of [...morning.slice(0, 2), ...yesterday.slice(0, 4)]) {
            expect(removed.has(n)).toBe(true);
        }
        expect(removed.has(original)).toBe(false);
    });

    it("caps session and day keepers", () => {
        // 40 days, one 1-backup session per day
        const names = Array.from({ length: 40 }, (_, i) =>
            backupFileName("R", "D", "4K", formatStamp(new Date(2026, 0, 1 + i, 12, 0, 0))),
        );
        // Newest 30 days kept (covering the 10 newest and 10 newest sessions)
        expect(backupsToDelete(names)).toEqual(names.slice(0, 10));
    });

    it("plans the next backup and what to remove", () => {
        const plan = planBackup([original, ...dated], "R", "D", "4K", new Date(2027, 0, 1, 12, 0, 0));
        expect(plan.create).toBe("R - D (4K)[20270101-120000-000].osu");
        expect(plan.remove).toEqual([dated[0]]);
    });
});