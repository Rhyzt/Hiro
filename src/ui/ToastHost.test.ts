import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Toast } from "../app/toasts";
import { ToastCard } from "./ToastHost";

function render(toast: Partial<Toast>): string {
    return renderToString(
        createElement(ToastCard, {
            toast: { id: 1, kind: "ok", text: "Autosaved", count: 1, ...toast },
            onDismiss: () => {},
        }),
    );
}

describe("ToastCard", () => {
    it("shows a confirmation without buttons", () => {
        const html = render({});
        expect(html).toContain("Autosaved");
        expect(html).toContain('role="status"');
        expect(html).not.toContain("<button");
    });

    it("shows an error as an alert that can be closed", () => {
        const html = render({ kind: "error", title: "Could not open the map" });
        expect(html).toContain('role="alert"');
        expect(html).toContain("Could not open the map");
        expect(html).toContain("Dismiss notice");
    });

    it("shows its kind and its button", () => {
        const html = render({
            kind: "warn",
            text: "Exported",
            action: { label: "Open folder", run: () => {} },
        });
        expect(html).toContain("toast warn has-action");
        expect(html).toContain("Open folder");
    });

    it("tells how many times it was raised", () => {
        expect(render({ kind: "error" })).not.toContain("toast-count");
        expect(render({ kind: "error", count: 3 })).toContain("toast-count");
    });
});
