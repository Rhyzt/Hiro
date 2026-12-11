import { convertFileSrc, invoke } from "@tauri-apps/api/core";

// Showcase stickers: a global image library in <app data>/showcase/stickers
// (see src-tauri/src/showcase.rs)

export async function importSticker(sourcePath: string): Promise<string> {
    return invoke<string>("import_showcase_sticker", { sourcePath });
}

export async function listStickers(): Promise<string[]> {
    return invoke<string[]>("list_showcase_stickers");
}

export async function deleteSticker(path: string): Promise<void> {
    await invoke("delete_showcase_sticker", { name: stickerFileName(path) });
}

export function stickerFileName(path: string): string {
    const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return idx === -1 ? path : path.slice(idx + 1);
}

// URL the WebView can load (asset protocol, app data scope)
export function stickerUrl(path: string): string {
    return convertFileSrc(path);
}
