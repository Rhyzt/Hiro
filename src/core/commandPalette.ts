import {
    parseModTimestamp,
    timestampSeekTime,
    type ModTimestampNote,
} from "./modTimestamp";
import { clampRate, MAX_RATE, MIN_RATE } from "./settings";
import { formatSnapDivisor, parseSnapInput } from "./snaps";

export type PaletteCategory =
    | "Quick"
    | "File"
    | "Navigation"
    | "Edit"
    | "Tools"
    | "Patterns"
    | "Timing"
    | "View"
    | "Audio"
    | "Plugins";

export type PaletteBadgeTone = "default" | "accent" | "ok" | "warn";

export interface PaletteCommand {
    id: string;
    title: string;
    category: PaletteCategory;
    subtitle?: string;
    keywords?: readonly string[];
    shortcut?: string;
    badge?: string;
    badgeTone?: PaletteBadgeTone;
    // On / off commands: whether what the title names is on
    checked?: boolean;
    // One option of an exclusive group: whether it is the one in use
    selected?: boolean;
    disabled?: boolean;
    disabledReason?: string;
    isPlugin?: boolean;
    run: () => void;
    quickRun?: () => void;
}

export interface QuickPaletteAction {
    kind: "seek" | "rate" | "snap";
    value: number;
    title: string;
    subtitle: string;
    // Notes listed by an osu! timestamp (selected after seeking)
    notes?: ModTimestampNote[];
}

const MAX_RECENT_COMMANDS = 12;

export function parseRecentCommands(raw: string | null): string[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const out: string[] = [];
        const seen = new Set<string>();
        for (const item of parsed) {
            if (typeof item !== "string") continue;
            const clean = item.trim();
            if (!clean || seen.has(clean)) continue;
            seen.add(clean);
            out.push(clean);
            if (out.length >= MAX_RECENT_COMMANDS) break;
        }
        return out;
    } catch {
        return [];
    }
}

export function recordRecentCommand(
    recent: readonly string[],
    id: string,
): string[] {
    const clean = id.trim();
    if (!clean) return [...recent];
    return [clean, ...recent.filter((r) => r !== clean)].slice(
        0,
        MAX_RECENT_COMMANDS,
    );
}

export function serializeRecentCommands(recent: readonly string[]): string {
    return JSON.stringify(recent.slice(0, MAX_RECENT_COMMANDS));
}

function isWordBoundary(text: string, idx: number): boolean {
    if (idx <= 0) return true;
    const prev = text[idx - 1];
    return (
        prev === " " ||
        prev === "-" ||
        prev === "/" ||
        prev === "_" ||
        prev === "(" ||
        prev === "[" ||
        prev === ":"
    );
}

// Scores how well `token` matches `haystack` (0 = no match, higher = better).
function scoreTokenInText(token: string, haystack: string): number {
    const idx = haystack.indexOf(token);
    if (idx !== -1) {
        if (idx === 0) return 120;
        if (isWordBoundary(haystack, idx)) return 95;
        return 65;
    }

    // Ordered fuzzy subsequence match
    let ti = 0;
    let consecutive = 0;
    let score = 0;
    let lastMatch = -2;
    for (let hi = 0; hi < haystack.length && ti < token.length; hi++) {
        if (haystack[hi] === token[ti]) {
            if (hi === lastMatch + 1) {
                consecutive++;
                score += 10 + consecutive * 3;
            } else {
                consecutive = 0;
                score += isWordBoundary(haystack, hi) ? 16 : 6;
            }
            lastMatch = hi;
            ti++;
        }
    }
    if (ti < token.length) return 0;
    return Math.min(55, score);
}

function scorePaletteCommand(
    cmd: PaletteCommand,
    tokens: readonly string[],
    recentRank: number,
): number {
    const title = cmd.title.toLowerCase();
    const category = cmd.category.toLowerCase();
    const subtitle = (cmd.subtitle ?? "").toLowerCase();
    const keywords = (cmd.keywords ?? []).map((k) => k.toLowerCase());

    let total = 0;

    for (const tok of tokens) {
        let best = scoreTokenInText(tok, title) * 2;

        const catScore = scoreTokenInText(tok, category);
        if (catScore > 0) best = Math.max(best, catScore * 1.15);

        for (const kw of keywords) {
            const kwScore = scoreTokenInText(tok, kw);
            if (kwScore > 0) best = Math.max(best, kwScore * 1.35);
        }

        if (subtitle) {
            const subScore = scoreTokenInText(tok, subtitle);
            if (subScore > 0) best = Math.max(best, subScore * 0.9);
        }

        if (best <= 0) return -1;
        total += best;
    }

    const fullQuery = tokens.join(" ");
    if (title === fullQuery) total += 250;
    else if (title.startsWith(fullQuery)) total += 110;

    if (recentRank >= 0) {
        total += Math.max(10, 48 - recentRank * 4);
    }

    if (cmd.disabled) total -= 40;
    return total;
}

export function filterPaletteCommands(
    commands: readonly PaletteCommand[],
    query: string,
    recentIds: readonly string[] = [],
): PaletteCommand[] {
    const recentIndex = new Map<string, number>();
    recentIds.forEach((id, idx) => recentIndex.set(id, idx));

    const tokens = query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 0);

    if (tokens.length === 0) {
        return commands
            .map((cmd, index) => ({
                cmd,
                index,
                recentRank: recentIndex.get(cmd.id) ?? -1,
            }))
            .sort((a, b) => {
                if (Boolean(a.cmd.disabled) !== Boolean(b.cmd.disabled)) {
                    return a.cmd.disabled ? 1 : -1;
                }
                const aRec = a.recentRank !== -1;
                const bRec = b.recentRank !== -1;
                if (aRec !== bRec) return aRec ? -1 : 1;
                if (aRec && bRec) return a.recentRank - b.recentRank;
                return a.index - b.index;
            })
            .map((item) => item.cmd);
    }

    const scored: { cmd: PaletteCommand; score: number; index: number }[] = [];
    for (let i = 0; i < commands.length; i++) {
        const cmd = commands[i];
        const rank = recentIndex.get(cmd.id) ?? -1;
        const score = scorePaletteCommand(cmd, tokens, rank);
        if (score >= 0) {
            scored.push({ cmd, score, index: i });
        }
    }

    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    return scored.map((item) => item.cmd);
}

function formatMs(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const minutes = Math.floor(safe / 60000);
    const seconds = Math.floor((safe % 60000) / 1000);
    const millis = safe % 1000;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

// Parses inline Editor shortcuts typed directly into the Command Palette:
// - "01:24:500 (84500|2,84750|3) - " (osu! modding timestamp) -> jump there
//   and select the listed notes
// - ":1:24", ":1:24.500", or ":84000" -> jump to timestamp
// - "1/12", "snap 1/1.5", or "snap 12" -> set snap divisor
// - "rate 0.85" or "0.85x" -> set playback speed
export function parseQuickPaletteInput(
    rawQuery: string,
    maxTimeMs: number,
): QuickPaletteAction | null {
    const q = rawQuery.trim();
    if (!q) return null;

    const stamp = parseModTimestamp(q);
    if (stamp) {
        const clamped = Math.min(
            Math.max(0, timestampSeekTime(stamp)),
            maxTimeMs,
        );
        const count = stamp.notes.length;
        return {
            kind: "seek",
            value: clamped,
            title:
                count > 0
                    ? `Jump to ${formatMs(clamped)} and select ${count} ${count === 1 ? "note" : "notes"}`
                    : `Jump to ${formatMs(clamped)}`,
            subtitle: "osu! timestamp",
            ...(count > 0 ? { notes: stamp.notes } : {}),
        };
    }

    // Timestamp jump: ":mm:ss(.mmm)" or ":ms"
    if (q.startsWith(":")) {
        const body = q.slice(1).trim();
        const mmss = /^(\d+):(\d{1,2})(?:\.(\d{1,3}))?$/.exec(body);
        if (mmss) {
            const mins = Number(mmss[1]);
            const secs = Number(mmss[2]);
            const msPart = mmss[3] ? Number(mmss[3].padEnd(3, "0")) : 0;
            if (secs < 60) {
                const rawMs = (mins * 60 + secs) * 1000 + msPart;
                const clamped = Math.min(Math.max(0, rawMs), maxTimeMs);
                return {
                    kind: "seek",
                    value: clamped,
                    title: `Jump to ${formatMs(clamped)}`,
                    subtitle: `${Math.round(clamped)} ms`,
                };
            }
        }
        const plainMs = /^(\d+)$/.exec(body);
        if (plainMs) {
            const rawMs = Number(plainMs[1]);
            if (Number.isFinite(rawMs)) {
                const clamped = Math.min(Math.max(0, rawMs), maxTimeMs);
                return {
                    kind: "seek",
                    value: clamped,
                    title: `Jump to ${formatMs(clamped)}`,
                    subtitle: `${Math.round(clamped)} ms`,
                };
            }
        }
        return null;
    }

    // Snap divisor: "1/12", "1/1.5", "snap 1/8", "snap 12"
    const snapMatch = /^(?:snap\s+)?(?:1\/)?(\d+(?:\.\d+)?)$/i.exec(q);
    if (snapMatch && (q.includes("/") || /^snap\s+/i.test(q))) {
        const clamped = parseSnapInput(snapMatch[1]);
        if (clamped !== null) {
            return {
                kind: "snap",
                value: clamped,
                title: `Set Snap to ${formatSnapDivisor(clamped)}`,
                subtitle: "Change active beat snap divisor",
            };
        }
    }

    // Playback rate: "rate 0.85", "rate 1.2x", "0.75x"
    const rateMatch = /^(?:rate\s+(\d+(?:\.\d+)?)x?|(\d+(?:\.\d+)?)x)$/i.exec(
        q,
    );
    if (rateMatch) {
        const raw = Number(rateMatch[1] ?? rateMatch[2]);
        if (Number.isFinite(raw) && raw > 0) {
            const clamped = clampRate(raw);
            return {
                kind: "rate",
                value: clamped,
                title: `Set Playback Rate to ${clamped.toFixed(2)}x`,
                subtitle: `Range ${MIN_RATE.toFixed(2)}x – ${MAX_RATE.toFixed(2)}x`,
            };
        }
    }

    return null;
}
