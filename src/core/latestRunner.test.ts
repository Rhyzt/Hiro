import { describe, expect, it } from "vitest";
import { createLatestRunner } from "./latestRunner";

function deferred() {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("createLatestRunner", () => {
    it("runs one task at a time and only the latest pending one", async () => {
        const runner = createLatestRunner();
        const started: string[] = [];
        const a = deferred();
        const c = deferred();

        runner.run(() => {
            started.push("a");
            return a.promise;
        });
        runner.run(() => {
            started.push("b");
            return Promise.resolve();
        });
        runner.run(() => {
            started.push("c");
            return c.promise;
        });
        expect(started).toEqual(["a"]);

        a.resolve();
        await flush();
        expect(started).toEqual(["a", "c"]);

        c.resolve();
        await flush();
        runner.run(() => {
            started.push("d");
            return Promise.resolve();
        });
        expect(started).toEqual(["a", "c", "d"]);
    });

    it("keeps going after a task fails or throws", async () => {
        const runner = createLatestRunner();
        const started: string[] = [];
        const a = deferred();

        runner.run(() => {
            started.push("a");
            return a.promise;
        });
        runner.run(() => {
            started.push("b");
            throw new Error("sync failure");
        });
        a.reject(new Error("async failure"));
        await flush();
        expect(started).toEqual(["a", "b"]);

        await flush();
        runner.run(() => {
            started.push("c");
            return Promise.resolve();
        });
        expect(started).toEqual(["a", "b", "c"]);
    });
});
