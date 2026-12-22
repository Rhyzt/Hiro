import { describe, expect, it } from "vitest";
import {
    forgetLibraryFolders,
    forgetSettledFolders,
    MAX_WRITTEN_FOLDERS,
    parseWrittenFolders,
    recordWrittenMaps,
} from "./writtenFolders";

const QUAVER = { id: "q", kind: "quaver", rootPath: "C:\\Quaver\\Songs" } as const;

describe("written folders", () => {
    it("reads what is stored, and nothing when it is absent or broken", () => {
        expect(parseWrittenFolders(null)).toEqual({});
        expect(parseWrittenFolders("{")).toEqual({});
        expect(parseWrittenFolders("[1]")).toEqual({});
        expect(
            parseWrittenFolders('{"q":{"1001":5,"bad":"x","":1},"e":{},"n":3}'),
        ).toEqual({ q: { "1001": 5 } });
    });

    it("records the song folder of each chart, once", () => {
        const out = recordWrittenMaps(
            {},
            QUAVER,
            [
                "C:\\Quaver\\Songs\\1001\\a.qua",
                "c:/quaver/songs/1001/b.qua",
                "C:\\Quaver\\Songs\\Pack\\Song\\c.sm",
                // Not inside a song folder of this library
                "C:\\Quaver\\Songs\\loose.qua",
                "D:\\Other\\1\\a.qua",
            ],
            7,
        );
        expect(out).toEqual({ q: { "1001": 7, "Pack/Song": 7 } });
    });

    it("leaves out libraries that are always read from disk", () => {
        const none = {};
        for (const kind of ["hiro", "osu-stable", "osu-lazer"] as const) {
            const lib = { ...QUAVER, kind };
            const path = "C:\\Quaver\\Songs\\1\\a.osu";
            expect(recordWrittenMaps(none, lib, [path], 1)).toBe(none);
        }
    });

    it("drops the oldest folders above the limit", () => {
        const many = Object.fromEntries(
            Array.from({ length: MAX_WRITTEN_FOLDERS }, (_, i) => [`f${i}`, i]),
        );
        const out = recordWrittenMaps(
            { q: many },
            QUAVER,
            ["C:\\Quaver\\Songs\\new\\a.qua"],
            1e9,
        );
        expect(Object.keys(out.q)).toHaveLength(MAX_WRITTEN_FOLDERS);
        expect(out.q).toHaveProperty("new");
        expect(out.q).not.toHaveProperty("f0");
    });

    it("forgets settled folders, not those written during the scan", () => {
        const folders = { q: { old: 10, during: 30, other: 5 }, e: { x: 1 } };
        expect(
            forgetSettledFolders(folders, { q: ["old", "during"], e: [] }, 20),
        ).toEqual({ q: { during: 30, other: 5 }, e: { x: 1 } });
        expect(forgetSettledFolders(folders, { q: ["gone"] }, 20)).toBe(folders);
        expect(forgetLibraryFolders(folders, "q")).toEqual({ e: { x: 1 } });
        expect(forgetLibraryFolders(folders, "zz")).toBe(folders);
    });
});
