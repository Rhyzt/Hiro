// Which chat messages show as a popup on the screen (ui/ChatPopups.tsx).

import type { ChatEntry } from "../core/collab/protocol";
import type { ChatLine } from "./useCollabSession";

export const MAX_CHAT_POPUPS = 3;

// Id of the newest message (0: none). They only go up within a session, and
// a reconnection keeps them; it drops the pings and changes the client ids.
export function lastChatId(lines: readonly ChatLine[]): number {
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (line.kind === "message") return line.entry.id;
    }
    return 0;
}

// Whether someone else wrote `line` after the message `lastId`
export function isNewFromOthers(
    line: ChatLine,
    lastId: number,
    selfUid: string | undefined,
): line is Extract<ChatLine, { kind: "message" }> {
    return (
        line.kind === "message" &&
        line.entry.id > lastId &&
        line.entry.uid !== selfUid
    );
}

// What the others wrote after the message `lastId`, oldest first (only the
// last ones)
export function newChatMessages(
    lines: readonly ChatLine[],
    lastId: number,
    selfUid: string | undefined,
): ChatEntry[] {
    return lines
        .flatMap((l) => (isNewFromOthers(l, lastId, selfUid) ? [l.entry] : []))
        .slice(-MAX_CHAT_POPUPS);
}
