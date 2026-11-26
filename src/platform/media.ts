import { readFile } from "@tauri-apps/plugin-fs";

// Reads a file and returns its bytes as a standalone ArrayBuffer
// (decodeAudioData takes ownership of the buffer it receives).
export async function readAudioBytes(path: string): Promise<ArrayBuffer> {
    const bytes = await readFile(path);
    return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
}