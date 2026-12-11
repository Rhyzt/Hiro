// Chat messages with osu! timestamps in them ("01:24:500 (84500|2) - "),
// like Ctrl+C copies from a selection. Each timestamp becomes a link that
// does what the time readout does with a pasted timestamp: seek there and
// select the notes it lists.

import { parseModTimestamp, type ParsedModTimestamp } from "../modTimestamp";

export type ChatPart =
    | { kind: "text"; text: string }
    | { kind: "timestamp"; text: string; stamp: ParsedModTimestamp };

// mm:ss:mmm plus an optional note list, not glued to other digits
const STAMP_RE = /(?<![\d:])\d{1,3}:\d{2}:\d{3}(?:\s*\([^)]*\))?(?![\d:])/g;

export function splitChatText(text: string): ChatPart[] {
    const parts: ChatPart[] = [];
    let last = 0;
    for (const match of text.matchAll(STAMP_RE)) {
        const index = match.index ?? 0;
        const raw = match[0];
        const stamp = parseModTimestamp(raw);
        if (stamp === null) continue;
        if (index > last) parts.push({ kind: "text", text: text.slice(last, index) });
        parts.push({ kind: "timestamp", text: raw, stamp });
        last = index + raw.length;
    }
    if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
    return parts;
}
