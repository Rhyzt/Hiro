// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { ShortcutOverrides } from "../core/keybinds";
import { defaultSnapKeybinds, type SnapKeybind } from "../core/snapKeybinds";
import { KeybindsPanel } from "./KeybindsPanel";
import { pressKey, render, type Rendered } from "./renderTest";

describe("KeybindsPanel snap keys", () => {
    let view: Rendered;
    let snaps: SnapKeybind[];
    let shortcuts: ShortcutOverrides;

    function Host() {
        const [snapKeybinds, setSnapKeybinds] = useState(defaultSnapKeybinds);
        const [overrides, setOverrides] = useState<ShortcutOverrides>({});
        snaps = snapKeybinds;
        shortcuts = overrides;
        return (
            <KeybindsPanel
                initialKeyCount={4}
                laneKeybinds={{}}
                shortcuts={overrides}
                disabledShortcuts={[]}
                snapKeybinds={snapKeybinds}
                onChangeLaneKeybinds={() => {}}
                onChangeShortcuts={setOverrides}
                onChangeDisabledShortcuts={() => {}}
                onChangeSnapKeybinds={setSnapKeybinds}
                onCapturingChange={() => {}}
            />
        );
    }

    const button = (name: string) => {
        const found = [...view.container.querySelectorAll("button")].find(
            (b) =>
                b.getAttribute("aria-label") === name ||
                b.textContent?.trim() === name,
        );
        if (!found) throw new Error(`No button "${name}"`);
        return found;
    };
    const click = (name: string) => act(async () => button(name).click());
    const type = (label: string, text: string) =>
        act(async () => {
            const input = view.container.querySelector<HTMLInputElement>(
                `input[aria-label="${label}"]`,
            )!;
            input.focus();
            Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                "value",
            )!.set!.call(input, text);
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
    const show = async () => {
        view = await render(<Host />);
        await click("Editor Shortcuts");
    };
    afterEach(() => view.unmount());

    it("adds a snap and waits for its key", async () => {
        await show();
        await type("New snap", "1/5.5");
        await click("+ Add snap");
        await pressKey({ code: "KeyQ", altKey: true });
        expect(snaps).toHaveLength(11);
        expect(snaps[10]).toEqual({
            divisor: 5.5,
            combo: { code: "KeyQ", alt: true },
        });
        await click("Remove the 1/5.5 snap");
        expect(snaps).toEqual(defaultSnapKeybinds());
    });

    it("changes the divisor of a key, and ignores an invalid one", async () => {
        await show();
        const label = "Divisor of the 1/5 snap key";
        await type(label, "abc");
        await pressKey({ key: "Enter", code: "Enter" });
        expect(snaps).toEqual(defaultSnapKeybinds());
        await type(label, "24");
        await pressKey({ key: "Enter", code: "Enter" });
        expect(snaps[4]).toEqual({
            divisor: 24,
            combo: { code: "Digit5", shift: true },
        });
        await click("Reset snaps");
        expect(snaps).toEqual(defaultSnapKeybinds());
    });

    it("takes a key from a shortcut, with Undo", async () => {
        await show();
        await click("Key of the 1/7 snap");
        await pressKey({ code: "KeyH", ctrlKey: true });
        expect(snaps[6].combo).toEqual({ code: "KeyH", ctrl: true });
        expect(shortcuts.mirror).toBeNull();
        expect(view.container.textContent).toContain(
            'Ctrl+H was bound to "Mirror selection"',
        );
        await click("Undo");
        expect(snaps).toEqual(defaultSnapKeybinds());
        expect(shortcuts).toEqual({});
    });

    it("gives a snap's key to a shortcut, with Undo", async () => {
        await show();
        // Mirror selection, whose key is Ctrl+H
        await click("Ctrl+H");
        await pressKey({ code: "Digit5", shiftKey: true });
        expect(shortcuts.mirror).toEqual({ code: "Digit5", shift: true });
        expect(snaps[4]).toEqual({ divisor: 5, combo: null });
        expect(view.container.textContent).toContain(
            'Shift+5 was bound to "Snap 1/5"',
        );
        await click("Undo");
        expect(snaps).toEqual(defaultSnapKeybinds());
        expect(shortcuts).toEqual({});
    });
});
