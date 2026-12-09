import { invoke } from "@tauri-apps/api/core";
import type { DiscordPresencePayload } from "../core/discordPresence";

let lastSent: string | undefined;

// Sends Hiro's Discord activity (null clears it and disconnects). Identical
// payloads are skipped, so callers may call this on every state change.
export function updateDiscordPresence(
    presence: DiscordPresencePayload | null,
): void {
    const key = JSON.stringify(presence);
    if (key === lastSent) return;
    lastSent = key;
    invoke("set_discord_presence", { presence }).catch((e) => {
        lastSent = undefined;
        console.warn("Discord presence update failed:", e);
    });
}
