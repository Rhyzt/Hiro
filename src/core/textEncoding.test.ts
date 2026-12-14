import { describe, expect, it } from "vitest";
import { convertMapToUtf8, previewLegacyMetadata } from "./convertEncoding";
import { openMap } from "./openMap";
import { saveMap, type FileOps } from "./saveMap";
import {
    decodeLegacy,
    decodeUtf8Strict,
    NotUtf8Error,
    readTextStrict,
    truncateUtf16,
} from "./textEncoding";

describe("truncateUtf16", () => {
    it("cuts like slice but never splits a surrogate pair", () => {
        expect(truncateUtf16("abcdef", 3)).toBe("abc");
        expect(truncateUtf16("abc", 10)).toBe("abc");
        // "😀" is two code units: cutting after the first drops it
        expect(truncateUtf16("ab😀c", 3)).toBe("ab");
        expect(truncateUtf16("ab😀c", 4)).toBe("ab😀");
        expect(truncateUtf16("😀", 1)).toBe("");
        expect(truncateUtf16("abc", 0)).toBe("");
    });
});

// "Title: Café" in Windows-1252 (0xE9 is not valid UTF-8 here)
const SM_TEXT = `#TITLE:Caf\u00e9;\n#ARTIST:Tester;\n#MUSIC:song.ogg;\n#OFFSET:0;\n#BPMS:0=120;\n#NOTES:\n     dance-single:\n     :\n     Hard:\n     5:\n     0,0,0,0,0:\n1000\n0000\n0000\n0000\n;\n`;
const CP1252_SM_BYTES = Uint8Array.from(SM_TEXT, (ch) => ch.charCodeAt(0));

function createBytesFs(files: Map<string, Uint8Array>): FileOps {
    const lossy = (p: string) =>
        new TextDecoder().decode(files.get(p) as Uint8Array);
    return {
        exists: async (p) => files.has(p),
        makeDir: async () => {},
        list: async () => ["song.ogg"],
        readText: async (p) => lossy(p),
        readTextStrict: async (p) =>
            decodeUtf8Strict(files.get(p) as Uint8Array, p),
        readBytes: async (p) => files.get(p) as Uint8Array,
        writeText: async (p, c) => {
            files.set(p, new TextEncoder().encode(c));
        },
        copy: async (a, b) => {
            files.set(b, files.get(a) as Uint8Array);
        },
        rename: async (a, b) => {
            files.set(b, files.get(a) as Uint8Array);
            files.delete(a);
        },
        remove: async (p) => {
            files.delete(p);
        },
    };
}

describe("non-UTF-8 chart files", () => {
    it("rejects invalid UTF-8 and decodes legacy encodings", () => {
        expect(() => decodeUtf8Strict(CP1252_SM_BYTES, "a.sm")).toThrow(
            NotUtf8Error,
        );
        expect(decodeLegacy(CP1252_SM_BYTES, "windows-1252")).toContain(
            "Caf\u00e9",
        );
        const sjis = Uint8Array.from([0x82, 0xa0]); // あ
        expect(decodeLegacy(sjis, "shift_jis")).toBe("\u3042");
    });

    it("falls back to the lossy read when the ops have no strict read", async () => {
        const ops = { readText: async () => "x" };
        expect(await readTextStrict(ops, "a.sm")).toBe("x");
    });

    it("opens a non-UTF-8 .sm read-only", async () => {
        const files = new Map([["lib/Caf/a.sm", CP1252_SM_BYTES]]);
        files.set("lib/Caf/song.ogg", new Uint8Array(1));
        const ops = createBytesFs(files);
        const opened = await openMap(ops, "lib/Caf/a.sm", { chartIndex: 0 });
        expect(opened.nonUtf8).toBe(true);
        expect(opened.readOnly).toBe(true);
    });

    it("opens a UTF-8 .sm normally", async () => {
        const files = new Map([
            ["lib/Caf/a.sm", new TextEncoder().encode(SM_TEXT)],
        ]);
        files.set("lib/Caf/song.ogg", new Uint8Array(1));
        const opened = await openMap(createBytesFs(files), "lib/Caf/a.sm", {
            chartIndex: 0,
        });
        expect(opened.nonUtf8).toBe(false);
        expect(opened.readOnly).toBe(false);
        expect(opened.chart.metadata.title).toBe("Caf\u00e9");
    });

    it("refuses to save over a non-UTF-8 file and leaves it untouched", async () => {
        const files = new Map([["lib/Caf/a.sm", CP1252_SM_BYTES]]);
        files.set("lib/Caf/song.ogg", new Uint8Array(1));
        const ops = createBytesFs(files);
        const opened = await openMap(ops, "lib/Caf/a.sm", { chartIndex: 0 });

        await expect(
            saveMap(
                ops,
                "lib/Caf/a.sm",
                "backups/x",
                opened.chart,
                new Date(2026, 11, 8),
                opened.known,
                true,
            ),
        ).rejects.toThrow(NotUtf8Error);
        expect(files.get("lib/Caf/a.sm")).toBe(CP1252_SM_BYTES);
        expect([...files.keys()].some((k) => k.endsWith(".hiro-tmp"))).toBe(
            false,
        );
    });

    it("previews and converts a legacy file to UTF-8 keeping the original bytes in backups", async () => {
        const files = new Map([["lib/Caf/a.sm", CP1252_SM_BYTES]]);
        files.set("lib/Caf/song.ogg", new Uint8Array(1));
        const ops = createBytesFs(files);
        ops.list = async (dir) =>
            [...files.keys()]
                .filter((k) => k.startsWith(`${dir}/`))
                .map((k) => k.slice(dir.length + 1));

        expect(
            previewLegacyMetadata(CP1252_SM_BYTES, "a.sm", "windows-1252")
                ?.title,
        ).toBe("Café");

        const opened = await openMap(ops, "lib/Caf/a.sm", { chartIndex: 0 });
        const text = await convertMapToUtf8(
            ops,
            "lib/Caf/a.sm",
            "backups/caf",
            opened.chart,
            "windows-1252",
            new Date(2026, 11, 8, 12, 0, 0, 0),
        );
        expect(text).toContain("#TITLE:Café;");
        expect(await ops.readTextStrict!("lib/Caf/a.sm")).toBe(text);

        const backups = [...files.keys()].filter((k) =>
            k.startsWith("backups/caf/"),
        );
        expect(backups).toHaveLength(2);
        for (const b of backups) {
            expect(files.get(b)).toBe(CP1252_SM_BYTES);
        }
        expect([...files.keys()].some((k) => k.endsWith(".hiro-tmp"))).toBe(
            false,
        );

        const reopened = await openMap(ops, "lib/Caf/a.sm", { chartIndex: 0 });
        expect(reopened.nonUtf8).toBe(false);
        expect(reopened.readOnly).toBe(false);
        expect(reopened.chart.metadata.title).toBe("Café");
    });
});
