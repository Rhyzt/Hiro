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

// tag is a timestamp, or ORIGINAL_TAG for the copy made when opening.
export function backupFileName(
    mapper: string,
    title: string,
    diffName: string,
    tag: string,
): string {
    const base = sanitize(`${mapper} - ${title} (${diffName})`).slice(0, 100);
    return `${base}[${tag}].osu`;
}

// What is inside the last [...] before ".osu", or undefined.
export function backupTag(fileName: string): string | undefined {
    const match = /\[([^\]]*)\]\.osu$/.exec(fileName);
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
): BackupPlan {
    const create = backupFileName(mapper, title, diffName, formatStamp(now));
    return { create, remove: backupsToDelete([...existing, create]) };
}