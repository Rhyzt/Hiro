import { describe, expect, it } from "vitest";
import { mergePluginCatalog } from "./registry";
import {
    approvePlugin,
    cachedMetaForDisabled,
    hashPluginCode,
    isPluginTrusted,
    parsePluginTrustStore,
    pendingPluginId,
    prunePluginTrust,
    rememberPluginMeta,
    serializePluginTrustStore,
    wasPluginChanged,
} from "./trust";
import type { LoadedUserPlugin, PluginMeta } from "./types";

const META: PluginMeta = {
    id: "user.stats",
    name: "Stats",
    version: "1.0.0",
    author: "Someone",
    description: "Counts notes",
    category: "analysis",
    kind: "analysis",
    source: "user",
    fileName: "stats.js",
    params: [],
};

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const v = (codeHash: string, modifiedMs = 100) => ({ codeHash, modifiedMs });

function plugin(overrides: Partial<LoadedUserPlugin> = {}): LoadedUserPlugin {
    return {
        fileName: "stats.js",
        path: "C:/plugins/stats.js",
        code: "module.exports = {}",
        modifiedMs: 100,
        codeHash: HASH_A,
        ...overrides,
    };
}

describe("plugin trust", () => {
    it("trusts only the approved code, whatever its modification time", () => {
        const store = approvePlugin({}, "stats.js", v(HASH_A));
        expect(isPluginTrusted(store, "stats.js", v(HASH_A))).toBe(true);
        // Same name and time but different code (e.g. a swapped file)
        expect(isPluginTrusted(store, "stats.js", v(HASH_B))).toBe(false);
        // Same code touched on disk: still trusted
        expect(isPluginTrusted(store, "stats.js", v(HASH_A, 999))).toBe(true);
        expect(isPluginTrusted(store, "other.js", v(HASH_A))).toBe(false);
        expect(wasPluginChanged(store, "stats.js", v(HASH_B))).toBe(true);
        expect(wasPluginChanged(store, "other.js", v(HASH_A))).toBe(false);
    });

    it("hashes plugin code with SHA-256", async () => {
        expect(await hashPluginCode("abc")).toBe(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        );
    });

    it("upgrades records saved before hashes existed", () => {
        const legacy = parsePluginTrustStore(
            JSON.stringify({ "stats.js": { modifiedMs: 100 } }),
        );
        expect(isPluginTrusted(legacy, "stats.js", v(HASH_A, 100))).toBe(true);
        expect(isPluginTrusted(legacy, "stats.js", v(HASH_A, 200))).toBe(false);
        const upgraded = rememberPluginMeta(
            legacy,
            "stats.js",
            v(HASH_A, 100),
            META,
        );
        expect(upgraded["stats.js"]).toEqual({ codeHash: HASH_A, meta: META });
        expect(isPluginTrusted(upgraded, "stats.js", v(HASH_B, 100))).toBe(
            false,
        );
    });

    it("re-approving a changed file drops its old metadata", () => {
        let store = approvePlugin({}, "stats.js", v(HASH_A));
        store = rememberPluginMeta(store, "stats.js", v(HASH_A), META);
        expect(store["stats.js"].meta).toEqual(META);
        store = approvePlugin(store, "stats.js", v(HASH_B));
        expect(store["stats.js"]).toEqual({ codeHash: HASH_B });
        // Metadata of an unapproved version is never stored
        expect(rememberPluginMeta(store, "stats.js", v(HASH_C), META)).toBe(
            store,
        );
    });

    it("round-trips through JSON and rejects malformed records", () => {
        const store = rememberPluginMeta(
            approvePlugin({}, "stats.js", v(HASH_A)),
            "stats.js",
            v(HASH_A),
            META,
        );
        const back = parsePluginTrustStore(serializePluginTrustStore(store));
        expect(back["stats.js"].codeHash).toBe(HASH_A);
        expect(back["stats.js"].meta?.id).toBe("user.stats");

        const broken = parsePluginTrustStore(
            JSON.stringify({
                "a.js": { modifiedMs: "x" },
                "b.js": { modifiedMs: 5, meta: { id: 3 } },
                "c.js": { codeHash: "not-a-hash" },
            }),
        );
        expect(broken["a.js"]).toBeUndefined();
        expect(broken["b.js"]).toEqual({ modifiedMs: 5 });
        expect(broken["c.js"]).toBeUndefined();
        expect(parsePluginTrustStore("not json")).toEqual({});
    });

    it("forgets deleted plugin files", () => {
        const store = approvePlugin(
            approvePlugin({}, "a.js", v(HASH_A)),
            "b.js",
            v(HASH_B),
        );
        const pruned = prunePluginTrust(store, ["b.js"]);
        expect(Object.keys(pruned)).toEqual(["b.js"]);
        expect(prunePluginTrust(pruned, ["b.js"])).toBe(pruned);
    });

    it("reuses saved metadata only for trusted disabled plugins", () => {
        const store = rememberPluginMeta(
            approvePlugin({}, "stats.js", v(HASH_A)),
            "stats.js",
            v(HASH_A),
            META,
        );
        const item = { fileName: "stats.js", ...v(HASH_A) };
        expect(cachedMetaForDisabled(store, item, ["user.stats"])).toEqual(
            META,
        );
        // Catalog ids get an @fileName suffix when they collide
        expect(
            cachedMetaForDisabled(store, item, ["user.stats@stats.js"]),
        ).toEqual(META);
        expect(cachedMetaForDisabled(store, item, [])).toBeUndefined();
        expect(
            cachedMetaForDisabled(
                store,
                { fileName: "stats.js", ...v(HASH_B) },
                ["user.stats"],
            ),
        ).toBeUndefined();
    });

    it("lists unapproved plugins as placeholders that never ran", () => {
        const catalog = mergePluginCatalog(
            [],
            [plugin({ pendingApproval: true })],
            [],
        );
        expect(catalog).toHaveLength(1);
        expect(catalog[0].pendingApproval).toBe(true);
        expect(catalog[0].meta.id).toBe(pendingPluginId("stats.js"));
        expect(catalog[0].meta.name).toBe("stats");
        expect(catalog[0].enabled).toBe(true);

        const loaded = mergePluginCatalog([], [plugin({ meta: META })], []);
        expect(loaded[0].pendingApproval).toBeUndefined();
        expect(loaded[0].meta.id).toBe("user.stats");
    });
});
