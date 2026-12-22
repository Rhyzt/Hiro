import { describe, expect, it } from "vitest";
import { demoChart } from "../demo";
import { parseStamp } from "./backup";
import { writeOsu } from "./formats/osu";
import { MemoryFs } from "./memoryFs";
import {
    autosaveMap,
    ensureOriginal,
    saveMap,
    type FileOps,
    type FileStamp,
} from "./saveMap";
import {
    checkExternalDiskChange,
    dismissedExternalState,
    isExternalStateDismissed,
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

    it("keeps a dismissed change quiet until the disk changes again", async () => {
        const fs = new MemoryFs();
        const known = { text: writeOsu(demoChart) };
        const check = () => checkExternalDiskChange(fs, mapPath, known);

        fs.files.set(mapPath, "version A");
        const a = dismissedExternalState(await check());
        expect(isExternalStateDismissed(a, await check())).toBe(true);
        fs.files.set(mapPath, "version B");
        expect(isExternalStateDismissed(a, await check())).toBe(false);

        fs.files.delete(mapPath);
        expect(isExternalStateDismissed(a, await check())).toBe(false);
        const missing = dismissedExternalState(await check());
        expect(isExternalStateDismissed(missing, await check())).toBe(true);
        fs.files.set(mapPath, "version A");
        expect(isExternalStateDismissed(missing, await check())).toBe(false);

        // Back to the text Hiro knows: nothing is left to dismiss
        fs.files.set(mapPath, known.text);
        expect(dismissedExternalState(await check())).toBeNull();
        expect(isExternalStateDismissed(null, await check())).toBe(false);
    });

    it("does not recreate a removed map file on autosave", async () => {
        const fs = new MemoryFs();
        const text = writeOsu(demoChart);
        const edited = { ...demoChart, notes: demoChart.notes.slice(1) };
        const autosave = () =>
            autosaveMap(fs, mapPath, backupDir, edited, new Date(), { text });

        expect(await autosave()).toEqual({ status: "missing" });
        expect(fs.files.size).toBe(0);

        fs.files.set(mapPath, text);
        expect((await autosave()).status).toBe("saved");
        expect(fs.files.get(mapPath)).toBe(writeOsu(edited));
        const [backup] = await fs.list(backupDir);
        expect(backup).toContain("-auto]");
    });

    // MemoryFs with a stat whose stamp the test controls, counting reads
    function stampedFs() {
        const fs = new MemoryFs();
        const stamps = new Map<string, FileStamp>();
        let reads = 0;
        const ops: FileOps = {
            exists: (p) => fs.exists(p),
            stat: async (p) => stamps.get(p) ?? null,
            makeDir: (p) => fs.makeDir(p),
            list: (d) => fs.list(d),
            readText: async (p) => {
                reads++;
                return fs.readText(p);
            },
            writeText: async (p, c) => {
                await fs.writeText(p, c);
                stamps.set(p, { mtimeMs: Date.now() + stamps.size, size: c.length });
            },
            copy: (a, b) => fs.copy(a, b),
            rename: async (a, b) => {
                await fs.rename(a, b);
                const s = stamps.get(a);
                if (s) stamps.set(b, s);
                stamps.delete(a);
            },
            remove: (p) => fs.remove(p),
        };
        return { fs, ops, stamps, reads: () => reads };
    }

    it("skips the read when modification time and size match the known stamp", async () => {
        const { fs, ops, stamps, reads } = stampedFs();
        const text = writeOsu(demoChart);
        fs.files.set(mapPath, text);
        const stamp = { mtimeMs: 1000, size: text.length };
        stamps.set(mapPath, stamp);

        expect(
            await checkExternalDiskChange(ops, mapPath, { text, stamp }),
        ).toEqual({ status: "unchanged" });
        expect(reads()).toBe(0);

        // Touched but identical: unchanged, and the new stamp is reported
        const touched = { mtimeMs: 2000, size: text.length };
        stamps.set(mapPath, touched);
        expect(
            await checkExternalDiskChange(ops, mapPath, { text, stamp }),
        ).toEqual({ status: "unchanged", stamp: touched });
        expect(reads()).toBe(1);

        // Different content is always read and reported
        const edited = `${text}// edited`;
        fs.files.set(mapPath, edited);
        stamps.set(mapPath, { mtimeMs: 3000, size: edited.length });
        const mod = await checkExternalDiskChange(ops, mapPath, {
            text,
            stamp: touched,
        });
        expect(mod.status).toBe("modified");
        expect(reads()).toBe(2);
    });

    it("returns the written file's stamp from saveMap so the watcher can skip reads", async () => {
        const { fs, ops, stamps, reads } = stampedFs();
        const v0Text = writeOsu(demoChart);
        fs.files.set(mapPath, v0Text);
        stamps.set(mapPath, { mtimeMs: 1, size: v0Text.length });
        const v1 = { ...demoChart, notes: demoChart.notes.slice(1) };

        const saved = await saveMap(
            ops,
            mapPath,
            backupDir,
            v1,
            new Date(2026, 10, 29, 10, 0, 0),
            { text: v0Text },
        );
        expect(saved.status).toBe("saved");
        if (saved.status !== "saved") return;
        expect(saved.known.stamp).toEqual(stamps.get(mapPath));

        const before = reads();
        expect(
            await checkExternalDiskChange(ops, mapPath, saved.known),
        ).toEqual({ status: "unchanged" });
        expect(reads()).toBe(before);
    });
});
