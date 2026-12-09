import { describe, expect, it } from "vitest";
import { demoChart, demoText } from "../demo";
import { parseOsu } from "../core/formats/osu";
import type { FileOps } from "../core/saveMap";
import { writeEmergencyBackup, type RecoverySnapshot } from "./crashRecovery";

function memoryOps(): { ops: FileOps; files: Map<string, string> } {
    const files = new Map<string, string>();
    const ops: FileOps = {
        exists: async (p) => files.has(p),
        makeDir: async () => {},
        list: async () => [],
        readText: async (p) => files.get(p) ?? "",
        writeText: async (p, c) => {
            files.set(p, c);
        },
        copy: async () => {},
        rename: async () => {},
        remove: async () => {},
    };
    return { ops, files };
}

const NOW = new Date(2026, 11, 9, 10, 30, 0, 0);

function snapshot(over: Partial<RecoverySnapshot> = {}): RecoverySnapshot {
    return {
        chart: { ...demoChart, notes: demoChart.notes.slice(1) },
        format: "osu",
        baseText: demoText,
        backupDir: "backups/demo",
        dirty: true,
        readOnly: false,
        ...over,
    };
}

describe("writeEmergencyBackup", () => {
    it("writes the unsaved chart as a dated backup", async () => {
        const { ops, files } = memoryOps();
        const name = await writeEmergencyBackup(ops, snapshot(), NOW);
        expect(name).toMatch(/\[20261209-103000-000\]\.osu$/);
        const text = files.get(`backups/demo/${name}`)!;
        expect(parseOsu(text).notes).toHaveLength(demoChart.notes.length - 1);
    });

    it("does nothing without unsaved changes or for read-only maps", async () => {
        const { ops, files } = memoryOps();
        expect(await writeEmergencyBackup(ops, snapshot({ dirty: false }), NOW)).toBe(
            null,
        );
        expect(
            await writeEmergencyBackup(ops, snapshot({ readOnly: true }), NOW),
        ).toBe(null);
        expect(await writeEmergencyBackup(ops, null, NOW)).toBe(null);
        expect(files.size).toBe(0);
    });

    it("never throws when the write fails", async () => {
        const { ops } = memoryOps();
        ops.writeText = async () => {
            throw new Error("disk full");
        };
        expect(await writeEmergencyBackup(ops, snapshot(), NOW)).toBe(null);
    });
});
