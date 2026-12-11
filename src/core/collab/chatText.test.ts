import { describe, expect, it } from "vitest";
import { formatModTimestamp } from "../modTimestamp";
import { splitChatText } from "./chatText";

describe("splitChatText", () => {
    it("turns timestamps into links and keeps the rest as text", () => {
        expect(splitChatText("check 01:24:500 (84500|2,84750|3) - too dense")).toEqual([
            { kind: "text", text: "check " },
            {
                kind: "timestamp",
                text: "01:24:500 (84500|2,84750|3)",
                label: "01:24:500",
                stamp: {
                    timeMs: 84500,
                    notes: [
                        { time: 84500, lane: 2 },
                        { time: 84750, lane: 3 },
                    ],
                },
            },
            { kind: "text", text: " - too dense" },
        ]);
    });

    it("reads a timestamp without notes and several in one message", () => {
        const parts = splitChatText("00:10:000 and 02:00:250");
        expect(parts.map((p) => p.kind)).toEqual(["timestamp", "text", "timestamp"]);
        expect(parts[2].kind === "timestamp" && parts[2].stamp.timeMs).toBe(120250);
    });

    it("reads what Ctrl+C copies from a selection", () => {
        const copied = formatModTimestamp([
            { time: 1500, lane: 0 },
            { time: 1750, lane: 1 },
        ]);
        const parts = splitChatText(`${copied}fix this`);
        expect(parts[0].kind).toBe("timestamp");
        expect(parts[0].kind === "timestamp" && parts[0].stamp.notes).toHaveLength(2);
    });

    it("labels a timestamp with only its time, keeping every note", () => {
        const parts = splitChatText("00:01:500 (1500|0,1750|1,2000|2) - here");
        const stamp = parts[0];
        expect(stamp.kind).toBe("timestamp");
        if (stamp.kind !== "timestamp") return;
        expect(stamp.label).toBe("00:01:500");
        expect(stamp.text).toBe("00:01:500 (1500|0,1750|1,2000|2)");
        expect(stamp.stamp.notes).toHaveLength(3);
        // Without a note list the label is the whole timestamp
        const plain = splitChatText("02:00:250")[0];
        expect(plain.kind === "timestamp" && plain.label).toBe("02:00:250");
    });

    it("leaves out what only looks like a timestamp", () => {
        for (const text of ["12:34", "1:99:000", "123:45:6789", "10:20:300:400", "plain"]) {
            expect(
                splitChatText(text).every((p) => p.kind === "text"),
                text,
            ).toBe(true);
        }
        expect(splitChatText("")).toEqual([]);
    });
});
