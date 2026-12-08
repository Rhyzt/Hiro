import type { PluginCategory, PluginKind, PluginMeta } from "./types";

// A user plugin (.js) only runs once the user approved that exact file
// version. Editing the file (or copying a new one into the plugins folder)
// makes it untrusted again until the user approves it on first use.

export interface PluginTrustRecord {
    // Modification time of the approved file version
    modifiedMs: number;
    // Last inspected metadata: lets disabled plugins stay listed without running
    meta?: PluginMeta;
}

export type PluginTrustStore = Readonly<Record<string, PluginTrustRecord>>;

const KINDS: readonly PluginKind[] = [
    "transform",
    "new-difficulty",
    "analysis",
];
const CATEGORIES: readonly PluginCategory[] = [
    "conversion",
    "timing",
    "patterns",
    "analysis",
    "custom",
];

function parseCachedMeta(raw: unknown): PluginMeta | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const m = raw as Record<string, unknown>;
    if (
        typeof m.id !== "string" ||
        typeof m.name !== "string" ||
        !KINDS.includes(m.kind as PluginKind) ||
        !CATEGORIES.includes(m.category as PluginCategory) ||
        !Array.isArray(m.params)
    ) {
        return undefined;
    }
    return {
        id: m.id,
        name: m.name,
        version: typeof m.version === "string" ? m.version : "1.0.0",
        author: typeof m.author === "string" ? m.author : "User",
        description: typeof m.description === "string" ? m.description : "",
        category: m.category as PluginCategory,
        kind: m.kind as PluginKind,
        source: "user",
        ...(typeof m.fileName === "string" ? { fileName: m.fileName } : {}),
        requiresSelection: Boolean(m.requiresSelection),
        requiresWaveform: Boolean(m.requiresWaveform),
        respectLockedSections: m.respectLockedSections !== false,
        params: m.params as PluginMeta["params"],
    };
}

export function parsePluginTrustStore(
    raw: string | null,
): Record<string, PluginTrustRecord> {
    if (!raw) return {};
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {};
        }
        const out: Record<string, PluginTrustRecord> = {};
        for (const [fileName, value] of Object.entries(
            parsed as Record<string, unknown>,
        )) {
            if (!value || typeof value !== "object") continue;
            const rec = value as Record<string, unknown>;
            if (
                typeof rec.modifiedMs !== "number" ||
                !Number.isFinite(rec.modifiedMs)
            ) {
                continue;
            }
            const meta = parseCachedMeta(rec.meta);
            out[fileName] = {
                modifiedMs: rec.modifiedMs,
                ...(meta ? { meta } : {}),
            };
        }
        return out;
    } catch {
        return {};
    }
}

export function serializePluginTrustStore(store: PluginTrustStore): string {
    return JSON.stringify(store);
}

export function isPluginTrusted(
    store: PluginTrustStore,
    fileName: string,
    modifiedMs: number,
): boolean {
    return store[fileName]?.modifiedMs === modifiedMs;
}

// True when this file was approved before but changed on disk since then
export function wasPluginChanged(
    store: PluginTrustStore,
    fileName: string,
    modifiedMs: number,
): boolean {
    const rec = store[fileName];
    return rec !== undefined && rec.modifiedMs !== modifiedMs;
}

export function approvePlugin(
    store: PluginTrustStore,
    fileName: string,
    modifiedMs: number,
): PluginTrustStore {
    if (isPluginTrusted(store, fileName, modifiedMs)) return store;
    return { ...store, [fileName]: { modifiedMs } };
}

export function rememberPluginMeta(
    store: PluginTrustStore,
    fileName: string,
    modifiedMs: number,
    meta: PluginMeta,
): PluginTrustStore {
    if (!isPluginTrusted(store, fileName, modifiedMs)) return store;
    return { ...store, [fileName]: { modifiedMs, meta } };
}

// Drops records of plugin files that no longer exist
export function prunePluginTrust(
    store: PluginTrustStore,
    fileNames: readonly string[],
): PluginTrustStore {
    const keep = new Set(fileNames);
    const stale = Object.keys(store).filter((name) => !keep.has(name));
    if (stale.length === 0) return store;
    const next = { ...store };
    for (const name of stale) delete next[name];
    return next;
}

// Metadata to show for a trusted plugin that is disabled, so it is listed
// without running its code. Catalog ids may carry an "@fileName" suffix
// when they collide with another plugin.
export function cachedMetaForDisabled(
    store: PluginTrustStore,
    plugin: { fileName: string; modifiedMs: number },
    disabledIds: readonly string[],
): PluginMeta | undefined {
    if (!isPluginTrusted(store, plugin.fileName, plugin.modifiedMs)) {
        return undefined;
    }
    const meta = store[plugin.fileName]?.meta;
    if (!meta) return undefined;
    const disabled = new Set(disabledIds);
    return disabled.has(meta.id) ||
        disabled.has(`${meta.id}@${plugin.fileName}`)
        ? meta
        : undefined;
}

export function pendingPluginId(fileName: string): string {
    return `user.pending:${fileName}`;
}

// Catalog placeholder for a plugin that has not been approved yet
export function pendingPluginMeta(fileName: string): PluginMeta {
    return {
        id: pendingPluginId(fileName),
        name: fileName.replace(/\.js$/i, ""),
        version: "?",
        author: "Unknown",
        description:
            "Not loaded yet. Opening it asks whether you trust this plugin.",
        category: "custom",
        kind: "analysis",
        source: "user",
        fileName,
        params: [],
    };
}
