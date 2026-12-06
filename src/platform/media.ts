import { readFile } from "@tauri-apps/plugin-fs";

export interface LoadedImage {
    image: HTMLImageElement;
    dispose: () => void;
}

// Reads a file and returns its bytes as a standalone ArrayBuffer
// (decodeAudioData takes ownership of the buffer it receives).
export async function readAudioBytes(path: string): Promise<ArrayBuffer> {
    const bytes = await readFile(path);
    return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
}

function imageMimeType(path: string): string {
    const ext = path.split(".").pop()?.toLowerCase();
    switch (ext) {
        case "png":
            return "image/png";
        case "webp":
            return "image/webp";
        case "gif":
            return "image/gif";
        case "bmp":
            return "image/bmp";
        default:
            return "image/jpeg";
    }
}

// Loads a local image file into an HTMLImageElement ready for Canvas drawing.
// Call `dispose()` when replacing or unmounting to release the object URL.
export async function loadBackgroundImage(path: string): Promise<LoadedImage> {
    const buffer = await readAudioBytes(path);
    const url = URL.createObjectURL(
        new Blob([buffer], { type: imageMimeType(path) }),
    );

    try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () =>
                reject(new Error("Could not decode background image."));
            img.src = url;
        });
        return { image, dispose: () => URL.revokeObjectURL(url) };
    } catch (e) {
        URL.revokeObjectURL(url);
        throw e;
    }
}

export function audioMimeType(path: string): string {
    const ext = path.split(".").pop()?.toLowerCase();
    switch (ext) {
        case "ogg":
            return "audio/ogg";
        case "wav":
            return "audio/wav";
        case "flac":
            return "audio/flac";
        case "m4a":
            return "audio/mp4";
        default:
            return "audio/mpeg";
    }
}
