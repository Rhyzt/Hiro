import { describe, expect, it } from "vitest";
import { createScanQueue } from "./scanQueue";

function setup() {
    const log: string[] = [];
    const queue = createScanQueue({
        onStart: () => log.push("start"),
        onWaitingChange: (waiting) => log.push(`waiting ${waiting}`),
        onIdle: () => log.push("idle"),
    });
    // A scan that runs until `finish` or `fail` is called
    function scan(name: string) {
        let finish!: () => void;
        let fail!: (e: Error) => void;
        const gate = new Promise<void>((resolve, reject) => {
            finish = resolve;
            fail = reject;
        });
        const result = queue.run(async () => {
            log.push(`${name} begins`);
            await gate;
            log.push(`${name} ends`);
            return name;
        });
        return { result, finish, fail };
    }
    return { log, queue, scan };
}

describe("createScanQueue", () => {
    it("runs scans one at a time, in order, as a single batch", async () => {
        const { log, queue, scan } = setup();
        const a = scan("a");
        const b = scan("b");
        // Finishing early does not let b overtake a
        b.finish();
        await Promise.resolve();
        expect(queue.isBusy()).toBe(true);
        a.finish();

        expect(await a.result).toBe("a");
        expect(queue.isBusy()).toBe(true);
        expect(await b.result).toBe("b");
        expect(queue.isBusy()).toBe(false);
        expect(log).toEqual([
            "start",
            "waiting 1",
            "a begins",
            "a ends",
            "waiting 0",
            "b begins",
            "b ends",
            "idle",
        ]);
    });

    it("keeps going after a scan that fails", async () => {
        const { log, queue, scan } = setup();
        const a = scan("a");
        const b = scan("b");
        a.fail(new Error("offline"));
        b.finish();

        await expect(a.result).rejects.toThrow("offline");
        expect(await b.result).toBe("b");
        expect(queue.isBusy()).toBe(false);
        expect(log.filter((l) => l === "idle")).toHaveLength(1);
    });

    it("starts a new batch once it was idle", async () => {
        const { log, scan } = setup();
        const a = scan("a");
        a.finish();
        await a.result;
        const b = scan("b");
        b.finish();
        await b.result;
        expect(log).toEqual([
            "start",
            "a begins",
            "a ends",
            "idle",
            "start",
            "b begins",
            "b ends",
            "idle",
        ]);
    });
});
