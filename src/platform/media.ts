import { readFile, stat } from "@tauri-apps/plugin-fs";

export interface LoadedImage {
    image: HTMLImageElement;
    dispose: () => void;
}

// Reads a file and returns its bytes as a standalone ArrayBuffer
// (decodeAudioData takes ownership of the buffer it receives).
export async function readAudioBytes(path: string): Promise<ArrayBuffer> {
    const bytes = await readFile(path);
    // Usually the view spans its whole buffer, so no copy is needed
    if (
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength &&
        bytes.buffer instanceof ArrayBuffer
    ) {
        return bytes.buffer;
    }
    return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
}

// Size and modification time used to recognise an already decoded song.
// Returns null when the file cannot be inspected.
export async function statAudioFile(
    path: string,
): Promise<{ sizeBytes: number; modifiedMs: number | null } | null> {
    try {
        const info = await stat(path);
        return {
            sizeBytes: info.size,
            modifiedMs: info.mtime ? info.mtime.getTime() : null,
        };
    } catch {
        return null;
    }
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

// A small JPEG data URL of an image file (at most `maxSide` px per side),
// e.g. for the host to preview a background a guest uploads
export async function createImagePreview(
    path: string,
    maxSide: number = 320,
    quality: number = 0.6,
): Promise<string> {
    const loaded = await loadBackgroundImage(path);
    try {
        const { naturalWidth: w, naturalHeight: h } = loaded.image;
        if (w <= 0 || h <= 0) throw new Error("Empty image");
        const scale = Math.min(1, maxSide / Math.max(w, h));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("No canvas");
        ctx.drawImage(loaded.image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/jpeg", quality);
    } finally {
        loaded.dispose();
    }
}

// A square JPEG data URL of the center of an image file, `side` px wide,
// small enough for a collab profile (lower quality until it fits `maxBytes`)
export async function createAvatarImage(
    path: string,
    side: number,
    maxBytes: number,
): Promise<string> {
    const loaded = await loadBackgroundImage(path);
    try {
        const { naturalWidth: w, naturalHeight: h } = loaded.image;
        if (w <= 0 || h <= 0) throw new Error("Empty image");
        const crop = Math.min(w, h);
        const canvas = document.createElement("canvas");
        canvas.width = side;
        canvas.height = side;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("No canvas");
        ctx.drawImage(
            loaded.image,
            (w - crop) / 2,
            (h - crop) / 2,
            crop,
            crop,
            0,
            0,
            side,
            side,
        );
        for (const quality of [0.85, 0.7, 0.5, 0.3]) {
            const url = canvas.toDataURL("image/jpeg", quality);
            if (url.length <= maxBytes) return url;
        }
        throw new Error("The picture is too detailed to use as an avatar");
    } finally {
        loaded.dispose();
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
