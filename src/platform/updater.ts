import {
    check,
    type DownloadEvent,
    type Update,
} from "@tauri-apps/plugin-updater";

export type { DownloadEvent, Update };

// A stalled network must not keep a manual check spinning forever
const CHECK_TIMEOUT_MS = 15_000;

// Asks the release feed (tauri.conf.json → plugins.updater.endpoints) for a
// newer signed version. Resolves to null when Hiro is up to date.
export function checkForUpdate(): Promise<Update | null> {
    return check({ timeout: CHECK_TIMEOUT_MS });
}
