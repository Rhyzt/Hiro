import type { PluginCategory, PluginKind, PluginMeta } from "./types";

// A user plugin (.js) only runs once the user approved that exact code.
// Approval is tied to a SHA-256 of the file's content: copying or unzipping
// a different file with the same name keeps its modification time, so the
// time alone could not tell a swapped file apart. Any change to the code
// makes it untrusted again until the user approves it on first use.

export interface PluginTrustRecord {
    // SHA-256 (hex) of the approved code
    codeHash?: string;
    // Records saved before hashes existed: the approved modification time.
    // Accepted once and upgraded to a hash when the plugin loads.
    modifiedMs?: number;
    // Last inspected metadata: lets disabled plugins stay listed without running
    meta?: PluginMeta;
}

// Identity of one plugin file version
export interface PluginVersion {
    codeHash: string;
    modifiedMs: number;
}

export type PluginTrustStore = Readonly<Record<string, PluginTrustRecord>>;

// SHA-256 of the plugin code, as lowercase hex
export async function hashPluginCode(code: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(code),
    );
    return [...new Uint8Array(digest)]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

const KINDS: readonly PluginKind[] = [
    "transform",
    "new-difficulty",
    "analysis",
    "showcase",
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
            const codeHash =
                typeof rec.codeHash === "string" &&
                /^[0-9a-f]{64}$/.test(rec.codeHash)
                    ? rec.codeHash
                    : undefined;
            const modifiedMs =
                typeof rec.modifiedMs === "number" &&
                Number.isFinite(rec.modifiedMs)
                    ? rec.modifiedMs
                    : undefined;
            if (codeHash === undefined && modifiedMs === undefined) continue;
            const meta = parseCachedMeta(rec.meta);
            out[fileName] = {
                ...(codeHash !== undefined
                    ? { codeHash }
                    : { modifiedMs: modifiedMs as number }),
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
    version: PluginVersion,
): boolean {
    const rec = store[fileName];
    if (!rec) return false;
    if (rec.codeHash !== undefined) return rec.codeHash === version.codeHash;
    return rec.modifiedMs === version.modifiedMs;
}

// True when this file was approved before but changed on disk since then
export function wasPluginChanged(
    store: PluginTrustStore,
    fileName: string,
    version: PluginVersion,
): boolean {
    return (
        store[fileName] !== undefined &&
        !isPluginTrusted(store, fileName, version)
    );
}

export function approvePlugin(
    store: PluginTrustStore,
    fileName: string,
    version: PluginVersion,
): PluginTrustStore {
    if (store[fileName]?.codeHash === version.codeHash) return store;
    return { ...store, [fileName]: { codeHash: version.codeHash } };
}

// Also upgrades a record saved before hashes existed to the code's hash
export function rememberPluginMeta(
    store: PluginTrustStore,
    fileName: string,
    version: PluginVersion,
    meta: PluginMeta,
): PluginTrustStore {
    if (!isPluginTrusted(store, fileName, version)) return store;
    return { ...store, [fileName]: { codeHash: version.codeHash, meta } };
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
    plugin: { fileName: string } & PluginVersion,
    disabledIds: readonly string[],
): PluginMeta | undefined {
    if (!isPluginTrusted(store, plugin.fileName, plugin)) {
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
