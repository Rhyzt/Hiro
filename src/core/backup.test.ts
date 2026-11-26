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

    it("gives each difficulty its own folder, whatever the separator", () => {
        const a = backupFolderName("osu-stable", "123 Artist - Song/Rhyzt - Demo (4K).osu");
        const b = backupFolderName("osu-stable", "123 Artist - Song\\Rhyzt - Demo (4K).osu");
        const c = backupFolderName("osu-stable", "123 Artist - Song/Rhyzt - Demo (7K).osu");
        expect(a).toBe(b);
        expect(a).not.toBe(c);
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

    it("plans the next backup and what to remove", () => {
        const plan = planBackup([original, ...dated], "R", "D", "4K", new Date(2027, 0, 1, 12, 0, 0));
        expect(plan.create).toBe("R - D (4K)[20270101-120000-000].osu");
        expect(plan.remove).toEqual([dated[0]]);
    });
});