import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { formatDisplayVersion } from "../core/appVersion";

// Requests a normal window close so the unsaved-changes guard
// (onCloseRequested) can still intercept it.
export function requestAppExit(): void {
    void getCurrentWindow().close();
}

// The version as shown to the user (A.BC, see core/appVersion.ts)
export async function loadAppVersion(): Promise<string | null> {
    try {
        return formatDisplayVersion(await getVersion());
    } catch {
        return null;
    }
}
