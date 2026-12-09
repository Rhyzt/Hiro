import { describe, expect, it } from "vitest";
import { buildPluginWorkerSource } from "./pluginWorker";

interface FakeWorkerScope {
    fetch?: unknown;
    XMLHttpRequest?: unknown;
    WebSocket?: unknown;
    importScripts?: unknown;
    onmessage?: (event: { data: unknown }) => Promise<void>;
    postMessage: (msg: unknown) => void;
}

// Runs the generated worker script against a fake worker global
function startWorker(code: string): {
    scope: FakeWorkerScope;
    messages: unknown[];
} {
    const messages: unknown[] = [];
    const scope: FakeWorkerScope = {
        fetch: () => Promise.resolve(),
        XMLHttpRequest: function XMLHttpRequest() {},
        WebSocket: function WebSocket() {},
        importScripts: () => {},
        postMessage: (msg) => messages.push(msg),
    };
    new Function("self", buildPluginWorkerSource(code))(scope);
    return { scope, messages };
}

describe("plugin worker script", () => {
    it("embeds the plugin instead of evaluating it at runtime", () => {
        const src = buildPluginWorkerSource("module.exports = {};");
        expect(src).not.toContain("new Function");
        expect(src).not.toMatch(/\beval\(/);
    });

    it("removes network and script loading before plugin code runs", async () => {
        const { scope, messages } = startWorker(`
            module.exports = {
                id: "user.probe",
                name: typeof self.fetch + "/" + typeof self.XMLHttpRequest + "/" + typeof self.importScripts,
                run() { return { type: "analysis", summary: "", blocks: [] }; },
            };
        `);
        expect(scope.fetch).toBeUndefined();
        expect(scope.WebSocket).toBeUndefined();
        await scope.onmessage?.({ data: { op: "inspect" } });
        expect(messages).toHaveLength(1);
        const msg = messages[0] as { ok: boolean; meta: { name: string } };
        expect(msg.ok).toBe(true);
        expect(msg.meta.name).toBe("undefined/undefined/undefined");
    });

    it("keeps plugin code in sloppy mode and accepts export default", async () => {
        const { scope, messages } = startWorker(`
            export default {
                id: "user.mode",
                name: (function () { return this === undefined ? "strict" : "sloppy"; })(),
                run() {},
            };
        `);
        await scope.onmessage?.({ data: { op: "inspect" } });
        const msg = messages[0] as {
            ok: boolean;
            meta: { id: string; name: string };
        };
        expect(msg.ok).toBe(true);
        expect(msg.meta.id).toBe("user.mode");
        expect(msg.meta.name).toBe("sloppy");
    });

    it("runs a plugin with Hiro's helpers", async () => {
        const { scope, messages } = startWorker(`
            module.exports = {
                id: "user.run",
                name: "Run",
                run(ctx, params) {
                    return { type: "analysis", summary: String(ctx.helpers.noteEnd({ type: "ln", time: 1, release: 9 }) + params.n), blocks: [] };
                },
            };
        `);
        await scope.onmessage?.({
            data: {
                op: "run",
                ctx: { chart: { notes: [] } },
                params: { n: 1 },
            },
        });
        // Results travel as JSON text so the editor can measure them first
        const msg = messages[0] as { ok: boolean; resultJson: string };
        expect(msg.ok).toBe(true);
        expect(JSON.parse(msg.resultJson).summary).toBe("10");
    });

    it("does not let plugin code post its own messages", async () => {
        const { scope, messages } = startWorker(`
            module.exports = {
                id: "user.spam",
                name: typeof self.postMessage,
                run() { return { type: "analysis", summary: "", blocks: [] }; },
            };
        `);
        await scope.onmessage?.({ data: { op: "inspect" } });
        expect(messages).toHaveLength(1);
        const msg = messages[0] as { meta: { name: string } };
        expect(msg.meta.name).toBe("undefined");
    });
});
