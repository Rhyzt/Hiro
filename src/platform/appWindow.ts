import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";

// Requests a normal window close so the unsaved-changes guard
// (onCloseRequested) can still intercept it.
export function requestAppExit(): void {
    void getCurrentWindow().close();
}

export async function loadAppVersion(): Promise<string | null> {
    try {
        return await getVersion();
    } catch {
        return null;
    }
}
