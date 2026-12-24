import { describe, expect, it } from "vitest";
import type { ChatLine } from "./useCollabSession";
import { MAX_CHAT_POPUPS, newChatMessages } from "./chatPopups";

function message(id: number, clientId: number): ChatLine {
    return {
        kind: "message",
        key: `m${id}`,
        entry: { id, clientId, uid: `u${clientId}`, name: "Ana", text: "hi", at: 0 },
    };
}

const ping: ChatLine = {
    kind: "ping",
    key: "p2:0:0",
    clientId: 2,
    uid: "u2",
    name: "Ana",
    color: "#ff0000",
    time: 0,
    at: 0,
};

describe("newChatMessages", () => {
    const ids = (lines: ChatLine[], lastKey: string | null) =>
        newChatMessages(lines, lastKey, 1).map((m) => m.id);

    it("lists what the others wrote after the last one shown", () => {
        const lines = [message(1, 2), message(2, 1), ping, message(3, 3)];
        expect(ids(lines, "m1")).toEqual([3]);
        expect(ids(lines, null)).toEqual([1, 3]);
        expect(ids(lines, "m3")).toEqual([]);
    });

    it("keeps only the last ones of many", () => {
        const lines = [1, 2, 3, 4, 5].map((id) => message(id, 2));
        expect(ids(lines, "gone")).toEqual([3, 4, 5]);
        expect(MAX_CHAT_POPUPS).toBe(3);
    });
});
