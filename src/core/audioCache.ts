// Identity of a decoded song, used to reuse the AudioBuffer already loaded in
// the player when the next opened chart plays the very same file (another
// difficulty of the set, or reopening the same chart).

export interface DecodedAudioIdentity {
    audioPath: string;
    sizeBytes: number;
    // Last modification time; null when the file system cannot report it
    modifiedMs: number | null;
    // "chromium", or "rust:<profile>" for the Rust decoder
    decoder: string;
    sampleRate: number;
}

function normalizeAudioPath(path: string): string {
    const norm = path.replace(/\\/g, "/");
    // Windows paths are case-insensitive
    return /^[a-zA-Z]:/.test(norm) ? norm.toLowerCase() : norm;
}

// Returns null when the identity is not reliable enough to reuse audio
export function decodedAudioKey(id: DecodedAudioIdentity): string | null {
    if (
        !id.audioPath ||
        id.modifiedMs === null ||
        !Number.isFinite(id.modifiedMs) ||
        !Number.isFinite(id.sizeBytes) ||
        id.sizeBytes <= 0
    ) {
        return null;
    }
    return [
        normalizeAudioPath(id.audioPath),
        Math.round(id.sizeBytes),
        Math.round(id.modifiedMs),
        id.decoder,
        Math.round(id.sampleRate),
    ].join("|");
}
