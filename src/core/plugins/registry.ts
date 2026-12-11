import { columnDensityPlugin } from "./builtin/columnDensity";
import { difficultyCalculatorPlugin } from "./builtin/difficulty";
import { difficultyOverTimePlugin } from "./builtin/difficultyOverTime";
import { lazyMapperPlugin } from "./builtin/lazyMapper";
import { patternSimilarityPlugin } from "./builtin/patternSimilarity";
import { svCurvePlugin } from "./builtin/svCurve";
import { svNormalizerPlugin } from "./builtin/svNormalizer";
import { svScaleCleanupPlugin } from "./builtin/svScaleCleanup";
import { svStutterPlugin } from "./builtin/svStutter";
import { pendingPluginMeta } from "./trust";
import type { HiroPlugin, LoadedUserPlugin, PluginCatalogEntry } from "./types";

export const BUILTIN_PLUGINS: readonly HiroPlugin[] = [
    svNormalizerPlugin,
    svCurvePlugin,
    svStutterPlugin,
    svScaleCleanupPlugin,
    lazyMapperPlugin,
    columnDensityPlugin,
    patternSimilarityPlugin,
    difficultyCalculatorPlugin,
    difficultyOverTimePlugin,
];

export type PluginListFilter =
    | "all"
    | "transform"
    | "new-difficulty"
    | "analysis"
    | "user";

export function sanitizeDisabledPluginIds(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== "string") continue;
        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
    }
    return out;
}

export function mergePluginCatalog(
    builtins: readonly HiroPlugin[],
    userPlugins: readonly LoadedUserPlugin[],
    disabledIds: readonly string[],
): PluginCatalogEntry[] {
    const disabled = new Set(disabledIds);
    const entries: PluginCatalogEntry[] = [];
    const usedIds = new Set<string>();

    for (const plugin of builtins) {
        usedIds.add(plugin.meta.id);
        entries.push({
            meta: plugin.meta,
            enabled: !disabled.has(plugin.meta.id),
            builtin: plugin,
        });
    }

    for (const up of userPlugins) {
        if (up.pendingApproval) {
            const meta = pendingPluginMeta(up.fileName);
            usedIds.add(meta.id);
            entries.push({
                meta,
                enabled: !disabled.has(meta.id),
                user: up,
                pendingApproval: true,
            });
            continue;
        }
        if (!up.meta || up.loadError) continue;
        const id = usedIds.has(up.meta.id)
            ? `${up.meta.id}@${up.fileName}`
            : up.meta.id;
        usedIds.add(id);
        const meta = id === up.meta.id ? up.meta : { ...up.meta, id };
        entries.push({
            meta,
            enabled: !disabled.has(id),
            user: up,
        });
    }

    return entries;
}

// Showcase plugins do nothing outside Showcase mode: they are listed there
// (and in the plugin manager), not in the Plugins panel or the palette
export function splitShowcasePlugins(entries: readonly PluginCatalogEntry[]): {
    editor: PluginCatalogEntry[];
    showcase: PluginCatalogEntry[];
} {
    const editor: PluginCatalogEntry[] = [];
    const showcase: PluginCatalogEntry[] = [];
    for (const entry of entries) {
        if (entry.meta.kind !== "showcase") editor.push(entry);
        else if (entry.enabled) showcase.push(entry);
    }
    return { editor, showcase };
}

export function filterPluginCatalog(
    entries: readonly PluginCatalogEntry[],
    opts: {
        query?: string;
        filter?: PluginListFilter;
        onlyEnabled?: boolean;
    },
): PluginCatalogEntry[] {
    const q = (opts.query ?? "").trim().toLowerCase();
    const filter = opts.filter ?? "all";

    return entries.filter((entry) => {
        if (opts.onlyEnabled && !entry.enabled) return false;
        if (filter === "user" && entry.meta.source !== "user") return false;
        if (
            (filter === "transform" ||
                filter === "new-difficulty" ||
                filter === "analysis") &&
            entry.meta.kind !== filter
        ) {
            return false;
        }
        if (!q) return true;
        const hay =
            `${entry.meta.name} ${entry.meta.description} ${entry.meta.author} ${entry.meta.category} ${entry.meta.id}`.toLowerCase();
        return hay.includes(q);
    });
}
