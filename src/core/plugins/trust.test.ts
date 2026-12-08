import { describe, expect, it } from "vitest";
import { mergePluginCatalog } from "./registry";
import {
    approvePlugin,
    cachedMetaForDisabled,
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

function plugin(overrides: Partial<LoadedUserPlugin> = {}): LoadedUserPlugin {
    return {
        fileName: "stats.js",
        path: "C:/plugins/stats.js",
        code: "module.exports = {}",
        modifiedMs: 100,
        ...overrides,
    };
}

describe("plugin trust", () => {
    it("trusts only the approved file version", () => {
        const store = approvePlugin({}, "stats.js", 100);
        expect(isPluginTrusted(store, "stats.js", 100)).toBe(true);
        expect(isPluginTrusted(store, "stats.js", 200)).toBe(false);
        expect(isPluginTrusted(store, "other.js", 100)).toBe(false);
        expect(wasPluginChanged(store, "stats.js", 200)).toBe(true);
        expect(wasPluginChanged(store, "other.js", 100)).toBe(false);
    });

    it("re-approving a changed file drops its old metadata", () => {
        let store = approvePlugin({}, "stats.js", 100);
        store = rememberPluginMeta(store, "stats.js", 100, META);
        expect(store["stats.js"].meta).toEqual(META);
        store = approvePlugin(store, "stats.js", 200);
        expect(store["stats.js"]).toEqual({ modifiedMs: 200 });
        // Metadata of an unapproved version is never stored
        expect(rememberPluginMeta(store, "stats.js", 300, META)).toBe(store);
    });

    it("round-trips through JSON and rejects malformed records", () => {
        const store = rememberPluginMeta(
            approvePlugin({}, "stats.js", 100),
            "stats.js",
            100,
            META,
        );
        const back = parsePluginTrustStore(serializePluginTrustStore(store));
        expect(back["stats.js"].modifiedMs).toBe(100);
        expect(back["stats.js"].meta?.id).toBe("user.stats");

        const broken = parsePluginTrustStore(
            JSON.stringify({
                "a.js": { modifiedMs: "x" },
                "b.js": { modifiedMs: 5, meta: { id: 3 } },
            }),
        );
        expect(broken["a.js"]).toBeUndefined();
        expect(broken["b.js"]).toEqual({ modifiedMs: 5 });
        expect(parsePluginTrustStore("not json")).toEqual({});
    });

    it("forgets deleted plugin files", () => {
        const store = approvePlugin(approvePlugin({}, "a.js", 1), "b.js", 2);
        const pruned = prunePluginTrust(store, ["b.js"]);
        expect(Object.keys(pruned)).toEqual(["b.js"]);
        expect(prunePluginTrust(pruned, ["b.js"])).toBe(pruned);
    });

    it("reuses saved metadata only for trusted disabled plugins", () => {
        const store = rememberPluginMeta(
            approvePlugin({}, "stats.js", 100),
            "stats.js",
            100,
            META,
        );
        const item = { fileName: "stats.js", modifiedMs: 100 };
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
                { fileName: "stats.js", modifiedMs: 999 },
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
