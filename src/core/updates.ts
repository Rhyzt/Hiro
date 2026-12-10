// State of the in-app updater, shown by ui/UpdateNotice.tsx.
// Versions are already in display form (A.BC, see core/appVersion.ts).
export type UpdateState =
    | { status: "idle" }
    // Only shown for a manual check; the startup check stays silent
    | { status: "checking" }
    // Manual check found nothing newer (version null if unknown)
    | { status: "upToDate"; version: string | null }
    | { status: "available"; version: string; notes: string | null }
    // percent is null while the download size is unknown
    | { status: "downloading"; version: string; percent: number | null }
    | { status: "error"; title: string; message: string };

// Wait before the startup check, so it never competes with opening the app
export const STARTUP_UPDATE_CHECK_DELAY_MS = 5000;

// The "up to date" notice closes by itself after this long
export const UP_TO_DATE_NOTICE_MS = 4000;

// Longest release notes excerpt shown in the notice
export const MAX_UPDATE_NOTES_CHARS = 280;

// Whole percent downloaded (0-100), or null when the total size is unknown
export function downloadPercent(
    downloadedBytes: number,
    totalBytes: number | null,
): number | null {
    if (totalBytes === null || !(totalBytes > 0)) return null;
    const ratio = Math.max(0, downloadedBytes) / totalBytes;
    return Math.min(100, Math.floor(ratio * 100));
}

// Short plain-text excerpt of the release notes (markdown headings and
// bullets stripped, blank lines collapsed), or null when there are none
export function summarizeReleaseNotes(
    body: string | null | undefined,
    maxChars: number = MAX_UPDATE_NOTES_CHARS,
): string | null {
    if (!body) return null;
    const lines = body
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) =>
            line
                .replace(/^\s{0,3}#{1,6}\s+/, "")
                .replace(/^\s*[-*+]\s+/, "• ")
                .trimEnd(),
        );
    const text = lines
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    if (text === "") return null;
    if (text.length <= maxChars) return text;
    return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}
