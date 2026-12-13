import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import { stickerBaseName } from "../core/showcase";

// Showcase stickers: a global image library in <app data>/showcase/stickers
// (see src-tauri/src/showcase.rs). Layouts store only the file names.

let stickersDirPromise: Promise<string> | null = null;

// The library folder (same as showcase.rs stickers_dir)
export function stickersDir(): Promise<string> {
    stickersDirPromise ??= appDataDir().then((root) =>
        join(root, "showcase", "stickers"),
    );
    return stickersDirPromise;
}

// Copies an image into the library; returns its file name there
export async function importSticker(sourcePath: string): Promise<string> {
    const path = await invoke<string>("import_showcase_sticker", { sourcePath });
    return stickerBaseName(path);
}

// File names of every sticker in the library
export async function listStickers(): Promise<string[]> {
    const paths = await invoke<string[]>("list_showcase_stickers");
    return paths.map(stickerBaseName);
}

export async function deleteSticker(file: string): Promise<void> {
    await invoke("delete_showcase_sticker", { name: stickerBaseName(file) });
}

export function stickerFileName(path: string): string {
    return stickerBaseName(path);
}

// URL the WebView can load (asset protocol, app data scope)
export function stickerUrl(dir: string, file: string): string {
    const sep = dir.includes("\\") ? "\\" : "/";
    return convertFileSrc(`${dir.replace(/[\\/]+$/, "")}${sep}${file}`);
}
