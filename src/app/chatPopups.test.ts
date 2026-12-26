import { describe, expect, it } from "vitest";
import type { ChatLine } from "./useCollabSession";
import { lastChatId, MAX_CHAT_POPUPS, newChatMessages } from "./chatPopups";

function message(id: number, uid: string, clientId = 9): ChatLine {
    return {
        kind: "message",
        key: `m${id}`,
        entry: { id, clientId, uid, name: "Ana", text: "hi", at: 0 },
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
    const ids = (lines: ChatLine[], lastId: number) =>
        newChatMessages(lines, lastId, "u1").map((m) => m.id);

    it("lists what the others wrote after the last one shown", () => {
        const lines = [message(1, "u2"), message(2, "u1"), ping, message(3, "u3")];
        expect(ids(lines, 1)).toEqual([3]);
        expect(ids(lines, 0)).toEqual([1, 3]);
        expect(ids(lines, 3)).toEqual([]);
    });

    it("keeps only the last ones of many", () => {
        const lines = [3, 4, 5, 6, 7].map((id) => message(id, "u2"));
        expect(ids(lines, 1)).toEqual([5, 6, 7]);
        expect(MAX_CHAT_POPUPS).toBe(3);
    });

    it("lists nothing again after a reconnection", () => {
        const before = [message(1, "u2"), message(2, "u1", 1), ping];
        // The pings are gone and this mapper has another client id
        const after = [message(1, "u2"), message(2, "u1", 1)];
        expect(lastChatId(before)).toBe(2);
        expect(ids(after, lastChatId(before))).toEqual([]);
        expect(ids([...after, message(3, "u1", 4), message(4, "u2")], 2)).toEqual([
            4,
        ]);
        expect(lastChatId([])).toBe(0);
        expect(lastChatId([ping])).toBe(0);
    });
});
