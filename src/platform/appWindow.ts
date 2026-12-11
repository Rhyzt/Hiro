import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { formatDisplayVersion } from "../core/appVersion";

// Interface scale (1 = 100%): the whole webview is zoomed, playfield
// included; canvases follow through devicePixelRatio
export async function setInterfaceScale(scale: number): Promise<void> {
    try {
        await getCurrentWebview().setZoom(scale);
    } catch {
        // Outside Tauri (tests, browser preview) nothing is zoomed
    }
}

// Full screen on / off (Showcase mode); resolves the previous state
export async function setAppFullscreen(on: boolean): Promise<boolean> {
    try {
        const win = getCurrentWindow();
        const was = await win.isFullscreen();
        if (was !== on) await win.setFullscreen(on);
        return was;
    } catch {
        return false;
    }
}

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
