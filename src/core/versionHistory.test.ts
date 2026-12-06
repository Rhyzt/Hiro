import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { parseStamp } from "./backup";
import { writeOsu } from "./formats/osu";
import { MemoryFs } from "./memoryFs";
import { ensureOriginal, saveMap } from "./saveMap";
import {
    checkExternalDiskChange,
    listBackupVersions,
    loadBackupVersion,
} from "./versionHistory";

const mapPath = "songs/set/diff.osu";
const backupDir = "backups/map1";

describe("versionHistory", () => {
    it("parses formatted backup stamps back into valid dates", () => {
        const parsed = parseStamp("20261129-153045-123");
        expect(parsed).not.toBeNull();
        expect(parsed?.getFullYear()).toBe(2026);
        expect(parsed?.getMonth()).toBe(10);
        expect(parsed?.getDate()).toBe(29);
        expect(parsed?.getHours()).toBe(15);
        expect(parsed?.getMinutes()).toBe(30);
        expect(parsed?.getSeconds()).toBe(45);
        expect(parseStamp("original")).toBeNull();
        expect(parseStamp("not-a-date")).toBeNull();
    });

    it("lists backups newest first with original last and restores any version", async () => {
        const fs = new MemoryFs();
        const v0 = demoChart;
        const v1 = { ...demoChart, notes: demoChart.notes.slice(1) };
        const v2 = { ...demoChart, notes: demoChart.notes.slice(2) };

        const v0Text = writeOsu(v0);
        fs.files.set(mapPath, v0Text);
        await ensureOriginal(fs, mapPath, backupDir, v0);

        const s1 = await saveMap(
            fs,
            mapPath,
            backupDir,
            v1,
            new Date(2026, 10, 29, 10, 0, 0),
            { text: v0Text },
        );
        expect(s1.status).toBe("saved");
        if (s1.status !== "saved") return;

        const s2 = await saveMap(
            fs,
            mapPath,
            backupDir,
            v2,
            new Date(2026, 10, 29, 10, 5, 0),
            s1.known,
        );
        expect(s2.status).toBe("saved");

        const versions = await listBackupVersions(fs, backupDir);
        expect(versions).toHaveLength(3);
        expect(versions[0].isOriginal).toBe(false);
        expect(versions[0].noteCount).toBe(v1.notes.length);
        expect(versions[1].isOriginal).toBe(false);
        expect(versions[1].noteCount).toBe(v0.notes.length);
        expect(versions[2].isOriginal).toBe(true);
        expect(versions[2].noteCount).toBe(v0.notes.length);

        const restored = await loadBackupVersion(
            fs,
            backupDir,
            versions[0].fileName,
        );
        expect(restored.notes).toHaveLength(v1.notes.length);
    });

    it("detects unchanged, externally modified, and missing map files", async () => {
        const fs = new MemoryFs();
        const text = writeOsu(demoChart);
        fs.files.set(mapPath, text);

        expect(await checkExternalDiskChange(fs, mapPath, { text })).toEqual({
            status: "unchanged",
        });

        fs.files.set(mapPath, `${text}\n// edited externally`);
        const mod = await checkExternalDiskChange(fs, mapPath, { text });
        expect(mod.status).toBe("modified");

        fs.files.delete(mapPath);
        expect(await checkExternalDiskChange(fs, mapPath, { text })).toEqual({
            status: "missing",
        });
    });
});
