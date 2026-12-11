import type { ChartFormat } from "./model";

// Discord rejects activity strings outside 2..128 characters
const MAX_TEXT_LENGTH = 128;
const MIN_TEXT_LENGTH = 2;

export type PresenceView = "home" | "library" | "editor";
export type PresenceSideMode = "none" | "playtest" | "reference";

export interface PresenceMapInfo {
    artist: string;
    title: string;
    diffName: string;
    keyCount: number;
    format: ChartFormat;
}

// A collab session this mapper is in
export interface PresenceCollabInfo {
    // Random per session (never the invite)
    partyId: string;
    // Mappers in the session, this one included
    size: number;
    maxSize: number;
    // The other mappers' names (shown only with showCollabUsers)
    others: readonly string[];
}

export interface DiscordPresenceInput {
    enabled: boolean;
    view: PresenceView;
    sideMode: PresenceSideMode;
    // Open chart while in the editor (null without a map session)
    map: PresenceMapInfo | null;
    idle: boolean;
    showMapDetails: boolean;
    appVersion: string | null;
    startTimestampMs: number | null;
    // null outside a collab session
    collab?: PresenceCollabInfo | null;
    // Name the other mappers (off: only how many there are, as the party)
    showCollabUsers?: boolean;
}

// Sent to the Rust `set_discord_presence` command (camelCase fields)
export interface DiscordPresencePayload {
    details: string;
    state?: string;
    largeText: string;
    startTimestampMs?: number;
    partyId?: string;
    // [mappers in the session, room size]
    partySize?: [number, number];
}

// Names shown before "+N"
const MAX_NAMED_MAPPERS = 3;

// "Collab", or "Collab with Ana, Bo +2" when names may be shown
export function collabStateText(
    collab: PresenceCollabInfo,
    showUsers: boolean,
): string {
    const others = collab.others.map((n) => n.trim()).filter((n) => n !== "");
    if (!showUsers || others.length === 0) return "Collab";
    const named = others.slice(0, MAX_NAMED_MAPPERS).join(", ");
    const rest = others.length - MAX_NAMED_MAPPERS;
    return `Collab with ${named}${rest > 0 ? ` +${rest}` : ""}`;
}

const FORMAT_LABELS: Record<ChartFormat, string> = {
    osu: "osu!mania",
    qua: "Quaver",
    sm: "StepMania",
    ssc: "StepMania",
};

// Collapses whitespace and cuts to Discord's limit without splitting a
// surrogate pair; too short results fall back to `fallback`
export function fitPresenceText(text: string, fallback: string): string {
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean.length < MIN_TEXT_LENGTH) return fallback;
    if (clean.length <= MAX_TEXT_LENGTH) return clean;
    let out = "";
    for (const ch of clean) {
        if (out.length + ch.length > MAX_TEXT_LENGTH - 1) break;
        out += ch;
    }
    return `${out.trimEnd()}…`;
}

function songLabel(map: PresenceMapInfo): string {
    const artist = map.artist.trim();
    const title = map.title.trim();
    if (artist && title) return `${artist} - ${title}`;
    return title || artist || "Untitled map";
}

function joinParts(parts: readonly string[]): string {
    return parts.filter((p) => p.length > 0).join(" · ");
}

function editorPresence(
    map: PresenceMapInfo,
    sideMode: PresenceSideMode,
    idle: boolean,
    showMapDetails: boolean,
): { details: string; state: string } {
    const playtesting = sideMode === "playtest";
    const verb = playtesting ? "Playtesting" : "Editing";
    const keys = `${map.keyCount}K`;
    const format = FORMAT_LABELS[map.format];
    const idleTag = idle && !playtesting ? "Idle" : "";
    if (!showMapDetails) {
        return {
            details: `${verb} a map`,
            state: joinParts([idleTag, keys, format]),
        };
    }
    const diff = map.diffName.trim();
    return {
        details: `${verb}: ${songLabel(map)}`,
        state: joinParts([
            idleTag,
            diff ? `[${diff}]` : "",
            keys,
            playtesting ? "" : format,
        ]),
    };
}

export function buildDiscordPresence(
    input: DiscordPresenceInput,
): DiscordPresencePayload | null {
    if (!input.enabled) return null;

    let details: string;
    let state: string | undefined;
    if (input.view === "home") {
        details = "In Home Screen";
    } else if (input.view === "library") {
        details = "Browsing the library";
    } else if (input.map) {
        ({ details, state } = editorPresence(
            input.map,
            input.sideMode,
            input.idle,
            input.showMapDetails,
        ));
    } else {
        details = "In the editor";
    }
    // A collab session: said in the editor's state, and shown as a party
    // (how many mappers) wherever this mapper is
    const collab = input.collab ?? null;
    if (collab !== null && input.view === "editor") {
        state = joinParts([
            state ?? "",
            collabStateText(collab, input.showCollabUsers === true),
        ]);
    }

    const largeText = input.appVersion ? `Hiro v${input.appVersion}` : "Hiro";
    const payload: DiscordPresencePayload = {
        details: fitPresenceText(details, "Using Hiro"),
        largeText: fitPresenceText(largeText, "Hiro"),
    };
    if (state) payload.state = fitPresenceText(state, "Mapping");
    if (input.startTimestampMs !== null) {
        payload.startTimestampMs = Math.floor(input.startTimestampMs);
    }
    if (collab !== null) {
        payload.partyId = collab.partyId;
        payload.partySize = [
            Math.max(1, collab.size),
            Math.max(collab.size, collab.maxSize),
        ];
    }
    return payload;
}
