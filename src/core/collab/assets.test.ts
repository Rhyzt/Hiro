import { describe, expect, it } from "vitest";
import { demoChart } from "../../demo";
import type { Chart } from "../model";
import {
    assetSpecsKey,
    autoDownloadIds,
    cleanAssetPath,
    isWindowsReservedName,
    collectSessionAssets,
    decodeAssetEntries,
    decodeAssetEvent,
    guestMapFileName,
    MAX_SAMPLE_BYTES,
    sameAssetPath,
    type AssetEntry,
} from "./assets";

const HASH = "d".repeat(64);

function entry(overrides: Partial<AssetEntry> = {}): AssetEntry {
    return {
        id: 1,
        path: "audio.mp3",
        size: 10,
        hash: HASH,
        kind: "audio",
        ...overrides,
    };
}

describe("cleanAssetPath", () => {
    it("normalizes like the Rust side and refuses escapes", () => {
        expect(cleanAssetPath("sfx\\clap.wav")).toBe("sfx/clap.wav");
        expect(cleanAssetPath("./song.mp3")).toBe("song.mp3");
        expect(cleanAssetPath("Song..mp3")).toBe("Song..mp3");
        for (const bad of [
            "",
            "/abs.mp3",
            "../up.mp3",
            "a/../../b.mp3",
            "C:/x.mp3",
            "a\0b",
            "trail./x.mp3",
        ]) {
            expect(cleanAssetPath(bad), bad).toBeNull();
        }
        expect(sameAssetPath("SFX\\Clap.wav", "sfx/clap.wav")).toBe(true);
        expect(sameAssetPath("a.wav", "b.wav")).toBe(false);
    });

    it("refuses Windows device names", () => {
        for (const bad of [
            "CON",
            "nul.txt",
            "Aux .png",
            "com1.wav",
            "LPT¹.mp3",
            "a/CON/b.wav",
            "conin$.ogg",
        ]) {
            expect(cleanAssetPath(bad), bad).toBeNull();
            expect(isWindowsReservedName(bad.split("/").pop()!), bad).toBe(
                !bad.includes("/"),
            );
        }
        for (const ok of ["CONSOLE.mp3", "com10.wav", "icon.png", "lpt.wav"]) {
            expect(cleanAssetPath(ok), ok).toBe(ok);
        }
    });
});

describe("decodeAssetEntries", () => {
    it("keeps valid entries and drops the rest", () => {
        const good = entry();
        expect(
            decodeAssetEntries([
                good,
                entry({ id: 2, path: "../x.mp3" }),
                entry({ id: 3, hash: "XYZ" }),
                entry({ id: 4, kind: "sample", size: MAX_SAMPLE_BYTES + 1 }),
                { ...entry({ id: 5 }), kind: "exe" },
                "nope",
            ]),
        ).toEqual([good]);
        expect(decodeAssetEntries("x")).toBeNull();
    });
});

describe("collectSessionAssets", () => {
    it("lists the song, background, video and samples once each", () => {
        const chart: Chart = {
            ...demoChart,
            audioFile: "audio.mp3",
            backgroundFile: "bg.jpg",
            videoFile: "video.mp4",
        };
        const specs = collectSessionAssets(chart, [
            "sfx/clap.wav",
            "SFX\\clap.wav",
            "../escape.wav",
            "audio.mp3",
        ]);
        expect(specs).toEqual([
            { path: "audio.mp3", kind: "audio" },
            { path: "bg.jpg", kind: "background" },
            { path: "video.mp4", kind: "video" },
            { path: "sfx/clap.wav", kind: "sample" },
        ]);
        // Same list in another order: same key
        expect(assetSpecsKey([...specs].reverse())).toBe(assetSpecsKey(specs));
        expect(assetSpecsKey(specs.slice(1))).not.toBe(assetSpecsKey(specs));
    });
});

describe("decodeAssetEvent", () => {
    it("reads the events the Rust guest sends", () => {
        expect(
            decodeAssetEvent(
                '{"type":"progress","assetId":1,"received":5,"total":10}',
            ),
        ).toEqual({ type: "progress", assetId: 1, received: 5, total: 10 });
        expect(
            decodeAssetEvent('{"type":"done","assetId":1,"path":"C:\\\\x"}'),
        ).toEqual({ type: "done", assetId: 1, path: "C:\\x" });
        expect(
            decodeAssetEvent('{"type":"failed","assetId":1,"reason":"no"}'),
        ).toEqual({ type: "failed", assetId: 1, reason: "no" });
        expect(decodeAssetEvent('{"type":"done","assetId":1}')).toBeNull();
        expect(decodeAssetEvent("nope")).toBeNull();
    });
});

describe("autoDownloadIds", () => {
    it("never takes the video and follows the auto-download setting", () => {
        const entries = [
            entry({ id: 1 }),
            entry({ id: 2, kind: "video", path: "v.mp4" }),
            entry({ id: 3, kind: "sample", path: "mine.wav", hash: "e".repeat(64) }),
        ];
        expect(
            autoDownloadIds(entries, { autoDownload: true, ownHashes: new Set() }),
        ).toEqual([1, 3]);
        // Off: only what this guest uploaded itself (already cached)
        expect(
            autoDownloadIds(entries, {
                autoDownload: false,
                ownHashes: new Set(["e".repeat(64)]),
            }),
        ).toEqual([3]);
    });
});

describe("guestMapFileName", () => {
    it("keeps the host's name when it fits the format", () => {
        const osu: Chart = { ...demoChart, original: undefined };
        expect(guestMapFileName("Song [Hard].osu", osu)).toBe("Song [Hard].osu");
        // Wrong extension or no name: built from the metadata
        expect(guestMapFileName("", osu)).toMatch(/\.osu$/);
        expect(guestMapFileName("../x.osu", osu)).not.toContain("..");
        const ssc: Chart = {
            ...demoChart,
            original: {
                format: "ssc",
                chartIndex: 0,
                stepType: "dance-single",
                difficultySlot: "Hard",
                meter: 5,
            },
        };
        // A pending .sm -> .ssc conversion
        expect(guestMapFileName("song.sm", ssc)).toBe("song.ssc");
    });
});
