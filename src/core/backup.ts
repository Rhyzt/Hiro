import { truncateUtf16 } from "./textEncoding";

// Backup retention tiers. A dated backup is kept if any tier keeps it:
// - the MAX_BACKUPS newest ones made by manual saves
// - autosave backups (tag ends in AUTOSAVE_SUFFIX), thinned out: the
//   AUTO_KEEP_NEWEST newest, plus the newest one of every AUTO_BUCKET_MS slot
//   within AUTO_WINDOW_MS of the newest autosave. Autosaves run every couple
//   of minutes, so counting them against MAX_BACKUPS would leave only the
//   last ~20 minutes of a long session.
// - the newest one of each of the last KEEP_SESSIONS editing sessions
// - the newest one of each of the last KEEP_DAYS days that have backups
// A session ends when two consecutive backups are more than SESSION_GAP_MS apart.
const MAX_BACKUPS = 10;
const KEEP_SESSIONS = 10;
const KEEP_DAYS = 30;
const SESSION_GAP_MS = 30 * 60 * 1000;
const AUTO_KEEP_NEWEST = 3;
const AUTO_BUCKET_MS = 10 * 60 * 1000;
const AUTO_WINDOW_MS = 6 * 60 * 60 * 1000;
export const ORIGINAL_TAG = "original";
export const AUTOSAVE_SUFFIX = "-auto";

export type BackupKind = "manual" | "auto";

export function isAutosaveTag(tag: string): boolean {
    return tag.endsWith(AUTOSAVE_SUFFIX);
}

// The timestamp part of a dated backup tag (autosave suffix removed)
export function backupStamp(tag: string): string {
    return isAutosaveTag(tag) ? tag.slice(0, -AUTOSAVE_SUFFIX.length) : tag;
}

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
    const base = truncateUtf16(
        sanitize(`${mapper} - ${title} (${diffName})`),
        100,
    );
    return `${base}[${tag}]${cleanExt}`;
}

// What is inside the last [...] before a supported chart extension, or undefined.
// The base name can be cut inside a "[...", so the tag never contains a "[".
export function backupTag(fileName: string): string | undefined {
    const match = /\[([^[\]]*)\]\.(?:osu|qua|sm|ssc)$/i.exec(fileName);
    return match ? match[1] : undefined;
}

// Names of the dated backups no retention tier keeps (oldest first).
// The original copy is never deleted and does not count. Tags that are not
// valid stamps only count for the "newest" tier.
export function backupsToDelete(
    fileNames: string[],
    max: number = MAX_BACKUPS,
): string[] {
    const dated: {
        name: string;
        stamp: string;
        time: number | null;
        auto: boolean;
    }[] = [];
    for (const name of fileNames) {
        const tag = backupTag(name);
        if (tag !== undefined && tag !== ORIGINAL_TAG) {
            const stamp = backupStamp(tag);
            dated.push({
                name,
                stamp,
                time: parseStamp(stamp)?.getTime() ?? null,
                auto: isAutosaveTag(tag),
            });
        }
    }
    dated.sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0));

    const keep = new Set<string>();
    const manual = dated.filter((b) => !b.auto);
    for (const b of manual.slice(Math.max(0, manual.length - max))) {
        keep.add(b.name);
    }

    // Autosaves: the newest few, then one per time slot over the last hours
    const autos = dated.filter((b) => b.auto);
    for (const b of autos.slice(Math.max(0, autos.length - AUTO_KEEP_NEWEST))) {
        keep.add(b.name);
    }
    const newestAuto = autos.length > 0 ? autos[autos.length - 1].time : null;
    if (newestAuto !== null) {
        const bucketKeepers = new Map<number, string>();
        for (const b of autos) {
            if (b.time === null || newestAuto - b.time > AUTO_WINDOW_MS) continue;
            // Walking oldest to newest: the last one seen in a slot is its newest
            bucketKeepers.set(Math.floor(b.time / AUTO_BUCKET_MS), b.name);
        }
        for (const name of bucketKeepers.values()) keep.add(name);
    }

    // Newest backup of each session and of each day (walking oldest to newest,
    // the last one seen in a group is its newest)
    const sessionKeepers: string[] = [];
    const dayKeepers: string[] = [];
    let prevTime: number | null = null;
    let prevDay: string | null = null;
    for (const b of dated) {
        if (b.time === null) continue;
        if (prevTime !== null && b.time - prevTime <= SESSION_GAP_MS) {
            sessionKeepers[sessionKeepers.length - 1] = b.name;
        } else {
            sessionKeepers.push(b.name);
        }
        prevTime = b.time;

        const day = b.stamp.slice(0, 8);
        if (day === prevDay) {
            dayKeepers[dayKeepers.length - 1] = b.name;
        } else {
            dayKeepers.push(b.name);
        }
        prevDay = day;
    }
    for (const name of sessionKeepers.slice(-KEEP_SESSIONS)) keep.add(name);
    for (const name of dayKeepers.slice(-KEEP_DAYS)) keep.add(name);

    return dated.filter((b) => !keep.has(b.name)).map((b) => b.name);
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
    return `${truncateUtf16(sanitize(key), 60)}-${hash32(key)}`;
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
    kind: BackupKind = "manual",
): BackupPlan {
    const stamp = formatStamp(now);
    const create = backupFileName(
        mapper,
        title,
        diffName,
        kind === "auto" ? `${stamp}${AUTOSAVE_SUFFIX}` : stamp,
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
