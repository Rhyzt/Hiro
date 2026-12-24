// Which chat messages show as a popup on the screen (ui/ChatPopups.tsx).

import type { ChatEntry, ClientId } from "../core/collab/protocol";
import type { ChatLine } from "./useCollabSession";

export const MAX_CHAT_POPUPS = 3;

// What the others wrote after the line `lastKey`, oldest first. Without
// that line (null: the chat was empty; or it is no longer kept) only the
// last ones count.
export function newChatMessages(
    lines: readonly ChatLine[],
    lastKey: string | null,
    self: ClientId | undefined,
): ChatEntry[] {
    const last = lines.findIndex((l) => l.key === lastKey);
    return lines
        .slice(last + 1)
        .flatMap((l) =>
            l.kind === "message" && l.entry.clientId !== self ? [l.entry] : [],
        )
        .slice(-MAX_CHAT_POPUPS);
}
