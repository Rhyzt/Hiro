import { describe, expect, it } from "vitest";
import { backupCleanupCutoff, formatByteSize, formatStamp } from "./backup";

describe("backup cleanup helpers", () => {
    it("computes local sortable cutoffs for age presets and null for 'all'", () => {
        const now = new Date(2026, 11, 4, 10, 30, 0, 0); // 2026-12-04 10:30:00.000

        const week = backupCleanupCutoff("7d", now);
        expect(week.cutoffStamp).toBe(
            formatStamp(new Date(now.getTime() - 7 * 86_400_000)),
        );
        expect(week.cutoffEpochMs).toBe(now.getTime() - 7 * 86_400_000);

        const month = backupCleanupCutoff("30d", now);
        expect(month.cutoffStamp).not.toBeNull();
        expect(month.cutoffStamp! < week.cutoffStamp!).toBe(true);

        const all = backupCleanupCutoff("all", now);
        expect(all).toEqual({ cutoffStamp: null, cutoffEpochMs: null });
    });

    it("formats byte sizes cleanly from bytes up to gigabytes", () => {
        expect(formatByteSize(0)).toBe("0 B");
        expect(formatByteSize(512)).toBe("512 B");
        expect(formatByteSize(2048)).toBe("2.0 KB");
        expect(formatByteSize(512 * 1024)).toBe("512 KB");
        expect(formatByteSize(1.5 * 1024 * 1024)).toBe("1.50 MB");
        expect(formatByteSize(25.4 * 1024 * 1024)).toBe("25.4 MB");
        expect(formatByteSize(1.25 * 1024 * 1024 * 1024)).toBe("1.25 GB");
    });
});
