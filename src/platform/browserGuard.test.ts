import { describe, expect, it } from "vitest";
import {
    shouldBlockBrowserKey,
    shouldBlockContextMenu,
    type GuardKeyEventLike,
} from "./browserGuard";

function key(
    code: string,
    mods: Partial<Omit<GuardKeyEventLike, "code">> = {},
): GuardKeyEventLike {
    return {
        code,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        ...mods,
    };
}

describe("browserGuard", () => {
    it("blocks native browser shortcuts", () => {
        expect(shouldBlockBrowserKey(key("KeyP", { ctrlKey: true }))).toBe(
            true,
        );
        expect(shouldBlockBrowserKey(key("KeyF", { ctrlKey: true }))).toBe(
            true,
        );
        expect(shouldBlockBrowserKey(key("KeyG", { ctrlKey: true }))).toBe(
            true,
        );
        expect(shouldBlockBrowserKey(key("KeyR", { ctrlKey: true }))).toBe(
            true,
        );
        expect(
            shouldBlockBrowserKey(
                key("KeyR", { ctrlKey: true, shiftKey: true }),
            ),
        ).toBe(true);
        expect(shouldBlockBrowserKey(key("KeyU", { ctrlKey: true }))).toBe(
            true,
        );
        expect(shouldBlockBrowserKey(key("KeyJ", { ctrlKey: true }))).toBe(
            true,
        );
        expect(shouldBlockBrowserKey(key("F3"))).toBe(true);
        expect(shouldBlockBrowserKey(key("F5"))).toBe(true);
        expect(shouldBlockBrowserKey(key("F7"))).toBe(true);
        expect(shouldBlockBrowserKey(key("ArrowLeft", { altKey: true }))).toBe(
            true,
        );
        expect(shouldBlockBrowserKey(key("Equal", { ctrlKey: true }))).toBe(
            true,
        );
    });

    it("keeps DevTools and normal text/editor shortcuts unblocked", () => {
        expect(shouldBlockBrowserKey(key("F12"))).toBe(false);
        expect(
            shouldBlockBrowserKey(
                key("KeyI", { ctrlKey: true, shiftKey: true }),
            ),
        ).toBe(false);
        expect(
            shouldBlockBrowserKey(
                key("KeyJ", { ctrlKey: true, shiftKey: true }),
            ),
        ).toBe(false);

        expect(shouldBlockBrowserKey(key("KeyC", { ctrlKey: true }))).toBe(
            false,
        );
        expect(shouldBlockBrowserKey(key("KeyV", { ctrlKey: true }))).toBe(
            false,
        );
        expect(shouldBlockBrowserKey(key("KeyA", { ctrlKey: true }))).toBe(
            false,
        );
        expect(shouldBlockBrowserKey(key("KeyZ", { ctrlKey: true }))).toBe(
            false,
        );
        expect(shouldBlockBrowserKey(key("Tab", { shiftKey: true }))).toBe(
            false,
        );
    });

    it("blocks context menu outside editable text inputs", () => {
        const fakeTarget = (props: {
            tagName: string;
            type?: string;
            isContentEditable?: boolean;
        }) => props as unknown as EventTarget;

        expect(shouldBlockContextMenu(fakeTarget({ tagName: "DIV" }))).toBe(
            true,
        );
        expect(shouldBlockContextMenu(fakeTarget({ tagName: "CANVAS" }))).toBe(
            true,
        );
        expect(
            shouldBlockContextMenu(
                fakeTarget({ tagName: "INPUT", type: "checkbox" }),
            ),
        ).toBe(true);

        expect(
            shouldBlockContextMenu(
                fakeTarget({ tagName: "INPUT", type: "text" }),
            ),
        ).toBe(false);
        expect(
            shouldBlockContextMenu(fakeTarget({ tagName: "TEXTAREA" })),
        ).toBe(false);
        expect(
            shouldBlockContextMenu(
                fakeTarget({ tagName: "DIV", isContentEditable: true }),
            ),
        ).toBe(false);
    });
});
