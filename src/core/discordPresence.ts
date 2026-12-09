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
}

// Sent to the Rust `set_discord_presence` command (camelCase fields)
export interface DiscordPresencePayload {
    details: string;
    state?: string;
    largeText: string;
    startTimestampMs?: number;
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

    const largeText = input.appVersion ? `Hiro v${input.appVersion}` : "Hiro";
    const payload: DiscordPresencePayload = {
        details: fitPresenceText(details, "Using Hiro"),
        largeText: fitPresenceText(largeText, "Hiro"),
    };
    if (state) payload.state = fitPresenceText(state, "Mapping");
    if (input.startTimestampMs !== null) {
        payload.startTimestampMs = Math.floor(input.startTimestampMs);
    }
    return payload;
}
