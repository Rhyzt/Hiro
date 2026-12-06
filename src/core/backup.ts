export const MAX_BACKUPS = 10;
export const ORIGINAL_TAG = "original";

// Replaces characters Windows does not allow in file names.
function sanitize(text: string): string {
    const clean = text.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
    return clean.replace(/[. ]+$/, "") || "untitled";
}

function pad(n: number, width: number): string {
    return String(n).padStart(width, "0");
}

// Sortable timestamp: 2026-11-24 15:30:45.123 -> "20261124-153045-123".
// Fixed width, year first, so comparing the text compares the dates.
export function formatStamp(date: Date): string {
    const day = `${date.getFullYear()}${pad(date.getMonth() + 1, 2)}${pad(date.getDate(), 2)}`;
    const time = `${pad(date.getHours(), 2)}${pad(date.getMinutes(), 2)}${pad(date.getSeconds(), 2)}`;
    return `${day}-${time}-${pad(date.getMilliseconds(), 3)}`;
}

// Parses a stamp produced by formatStamp ("20261124-153045-123") back to a Date.
export function parseStamp(tag: string): Date | null {
    const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})$/.exec(
        tag,
    );
    if (!match) return null;
    const [, y, mo, d, h, mi, s, ms] = match;
    const date = new Date(
        Number(y),
        Number(mo) - 1,
        Number(d),
        Number(h),
        Number(mi),
        Number(s),
        Number(ms),
    );
    return Number.isNaN(date.getTime()) ? null : date;
}

// tag is a timestamp, or ORIGINAL_TAG for the copy made when opening.
export function backupFileName(
    mapper: string,
    title: string,
    diffName: string,
    tag: string,
    ext: string = ".osu",
): string {
    const cleanExt = ext.startsWith(".")
        ? ext.toLowerCase()
        : `.${ext.toLowerCase()}`;
    const base = sanitize(`${mapper} - ${title} (${diffName})`).slice(0, 100);
    return `${base}[${tag}]${cleanExt}`;
}

// What is inside the last [...] before a supported chart extension, or undefined.
export function backupTag(fileName: string): string | undefined {
    const match = /\[([^\]]*)\]\.(?:osu|qua|sm|ssc)$/i.exec(fileName);
    return match ? match[1] : undefined;
}

// Names to delete so that at most `max` dated backups remain.
// The original copy is never deleted and does not count.
export function backupsToDelete(
    fileNames: string[],
    max: number = MAX_BACKUPS,
): string[] {
    const dated: { name: string; stamp: string }[] = [];
    for (const name of fileNames) {
        const tag = backupTag(name);
        if (tag !== undefined && tag !== ORIGINAL_TAG) {
            dated.push({ name, stamp: tag });
        }
    }
    dated.sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0));

    const excess = dated.length - max;
    return excess > 0 ? dated.slice(0, excess).map((b) => b.name) : [];
}

// Short fingerprint of a text (FNV-1a, 32 bits), as 8 hex characters.
// Same text always gives the same result; different texts almost never do.
function hash32(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
}

// Folder name for the backups of one map. The key is its library plus its
// path inside that library, e.g. ("osu-stable", "123 Artist - Song/diff.osu").
export function backupFolderName(
    library: string,
    relativePath: string,
): string {
    const key = `${library}/${relativePath.replace(/\\/g, "/")}`;
    return `${sanitize(key).slice(0, 60)}-${hash32(key)}`;
}

// True if the backup folder already has the original copy.
export function hasOriginal(fileNames: string[]): boolean {
    return fileNames.some((name) => backupTag(name) === ORIGINAL_TAG);
}

export interface BackupPlan {
    create: string; // name of the new backup (a copy of what is on disk now)
    remove: string[]; // old backups to delete afterwards
}

// What to do right before overwriting a map file.
export function planBackup(
    existing: string[],
    mapper: string,
    title: string,
    diffName: string,
    now: Date,
    ext: string = ".osu",
): BackupPlan {
    const create = backupFileName(
        mapper,
        title,
        diffName,
        formatStamp(now),
        ext,
    );
    return { create, remove: backupsToDelete([...existing, create]) };
}

export type BackupAgePreset = "7d" | "30d" | "90d" | "180d" | "all";

export interface BackupAgeOption {
    id: BackupAgePreset;
    label: string;
    days: number | null;
}

export const BACKUP_AGE_OPTIONS: readonly BackupAgeOption[] = [
    { id: "7d", label: "Older than 1 week", days: 7 },
    { id: "30d", label: "Older than 1 month", days: 30 },
    { id: "90d", label: "Older than 3 months", days: 90 },
    { id: "180d", label: "Older than 6 months", days: 180 },
    {
        id: "all",
        label: "All dated backups (keep [original] only)",
        days: null,
    },
];

export interface BackupCleanupCutoff {
    cutoffStamp: string | null;
    cutoffEpochMs: number | null;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function backupCleanupCutoff(
    preset: BackupAgePreset,
    now: Date = new Date(),
): BackupCleanupCutoff {
    const opt = BACKUP_AGE_OPTIONS.find((o) => o.id === preset);
    if (!opt || opt.days === null) {
        return { cutoffStamp: null, cutoffEpochMs: null };
    }
    const cutoffDate = new Date(now.getTime() - opt.days * MS_PER_DAY);
    return {
        cutoffStamp: formatStamp(cutoffDate),
        cutoffEpochMs: cutoffDate.getTime(),
    };
}

export function formatByteSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
    const mb = kb / 1024;
    if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
    const gb = mb / 1024;
    return `${gb.toFixed(2)} GB`;
}
