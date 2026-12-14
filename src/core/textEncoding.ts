// Chart files are expected to be UTF-8. Older packs are often Shift-JIS or
// Windows-1252; decoding those as UTF-8 silently swaps bytes for U+FFFD, and
// saving that text would damage titles and artists for good.

export class NotUtf8Error extends Error {
    path: string;

    constructor(path: string) {
        super(
            `"${path}" is not valid UTF-8 (probably an older Shift-JIS or ` +
                "Windows-1252 file). Hiro will not overwrite it to avoid " +
                "corrupting its text.",
        );
        this.name = "NotUtf8Error";
        this.path = path;
    }
}

export function decodeUtf8Strict(bytes: Uint8Array, path: string): string {
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw new NotUtf8Error(path);
    }
}

export function decodeUtf8Lossy(bytes: Uint8Array): string {
    return new TextDecoder("utf-8").decode(bytes);
}

export const LEGACY_ENCODINGS = [
    { id: "windows-1252", label: "Western (Windows-1252)" },
    { id: "shift_jis", label: "Japanese (Shift-JIS)" },
    { id: "gbk", label: "Chinese (GBK)" },
    { id: "euc-kr", label: "Korean (EUC-KR)" },
    { id: "windows-1251", label: "Cyrillic (Windows-1251)" },
] as const;

export type LegacyEncoding = (typeof LEGACY_ENCODINGS)[number]["id"];

export function decodeLegacy(
    bytes: Uint8Array,
    encoding: LegacyEncoding,
): string {
    return new TextDecoder(encoding).decode(bytes);
}

export interface TextReader {
    readText(path: string): Promise<string>;
    readTextStrict?(path: string): Promise<string>;
}

// First `max` UTF-16 code units of `text`, one less when the cut would split
// a surrogate pair (emoji, 𝓶𝓪𝓽𝓱 letters...). A lone half cannot cross to
// Rust: serde_json rejects it ("unexpected end of hex escape").
export function truncateUtf16(text: string, max: number): string {
    if (text.length <= max) return text;
    const end = Math.max(0, Math.floor(max));
    const last = end > 0 ? text.charCodeAt(end - 1) : 0;
    const cut = last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
    return text.slice(0, cut);
}

// Read for a read-modify-write: never returns text that lost bytes decoding
export function readTextStrict(ops: TextReader, path: string): Promise<string> {
    return ops.readTextStrict ? ops.readTextStrict(path) : ops.readText(path);
}
