import { describe, expect, it } from "vitest";
import type { AssetEntry } from "./assets";
import { GuestAssetTable } from "./guestAssets";

function entry(
    id: number,
    path: string,
    size = 100,
    kind: AssetEntry["kind"] = "audio",
): AssetEntry {
    return { id, path, size, hash: String(id).padStart(64, "0"), kind };
}

describe("GuestAssetTable", () => {
    it("tracks downloads and reports the wave's progress", () => {
        const table = new GuestAssetTable();
        table.add([
            entry(1, "audio.mp3", 100),
            entry(2, "bg.png", 50, "background"),
            entry(3, "video.mp4", 1000, "video"),
        ]);
        expect(table.missingIds(["audio", "background"])).toEqual([1, 2]);
        expect(table.request([1, 2])).toEqual([1, 2]);
        // Asking again while they download does nothing
        expect(table.request([1, 2])).toEqual([]);
        table.apply({ type: "progress", assetId: 1, received: 40, total: 100 });
        expect(table.progress()).toEqual({
            total: 2,
            done: 0,
            failed: 0,
            receivedBytes: 40,
            totalBytes: 150,
            active: true,
        });
        table.apply({ type: "done", assetId: 1, path: "C:/s/audio.mp3" });
        table.apply({ type: "failed", assetId: 2, reason: "lost" });
        const p = table.progress();
        expect(p.active).toBe(false);
        expect(p.done).toBe(1);
        expect(p.failed).toBe(1);
        expect(table.localPathFor("AUDIO.mp3")).toBe("C:/s/audio.mp3");
        expect(table.localPathFor("bg.png")).toBeUndefined();
        // Failed and pending files can be asked for again
        expect(table.missingIds()).toEqual([2, 3]);
    });

    it("replaces the entry of a file the host changed", () => {
        const table = new GuestAssetTable();
        table.add([entry(1, "bg.png", 10, "background")]);
        table.request([1]);
        table.apply({ type: "done", assetId: 1, path: "x/bg.png" });
        const added = table.add([entry(5, "BG.png", 20, "background")]);
        expect(added.map((e) => e.id)).toEqual([5]);
        expect(table.get(1)).toBeUndefined();
        expect(table.forPath("bg.png")?.entry.id).toBe(5);
        expect(table.forPath("bg.png")?.status).toBe("pending");
        // Events for the old id are ignored
        expect(table.apply({ type: "done", assetId: 1, path: "x" })).toBeNull();
        // An id seen before is not added twice
        expect(table.add([entry(5, "bg.png")])).toEqual([]);
    });

    it("lets a rejoin ask again for unfinished downloads", () => {
        const table = new GuestAssetTable();
        table.add([entry(1, "audio.mp3")]);
        table.request([1]);
        table.resetInFlight();
        expect(table.isDownloading()).toBe(false);
        expect(table.request([1])).toEqual([1]);
    });
});
