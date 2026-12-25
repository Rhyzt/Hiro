import { afterEach, describe, expect, it, vi } from "vitest";
import {
    alertDialog,
    answerConfirm,
    confirmDialog,
    confirmDialogAnswer,
    currentConfirm,
    dismissAllConfirms,
    isConfirmOpen,
    subscribeConfirm,
} from "./confirmDialog";

const OPTIONS = { title: "Delete", okLabel: "Delete" };

afterEach(() => dismissAllConfirms());

describe("confirm dialog queue", () => {
    it("is true only for the confirm button", async () => {
        for (const [answer, expected] of [
            ["ok", true],
            ["cancel", false],
            ["dismiss", false],
        ] as const) {
            const result = confirmDialog("Sure?", OPTIONS);
            expect(isConfirmOpen()).toBe(true);
            answerConfirm(currentConfirm()!.id, answer);
            expect(await result).toBe(expected);
            expect(isConfirmOpen()).toBe(false);
        }
    });

    it("tells Esc apart from the cancel button when asked to", async () => {
        const dismissed = confirmDialogAnswer("Save?", OPTIONS);
        answerConfirm(currentConfirm()!.id, "dismiss");
        expect(await dismissed).toBe("dismiss");

        const cancelled = confirmDialogAnswer("Save?", OPTIONS);
        answerConfirm(currentConfirm()!.id, "cancel");
        expect(await cancelled).toBe("cancel");
    });

    it("shows simultaneous questions one at a time, in order", async () => {
        const first = confirmDialog("First", OPTIONS);
        const second = confirmDialog("Second", OPTIONS);
        const firstId = currentConfirm()!.id;
        expect(currentConfirm()!.text).toBe("First");

        answerConfirm(firstId, "ok");
        expect(currentConfirm()!.text).toBe("Second");
        // A second click on the answered dialog does not reach the next one
        answerConfirm(firstId, "ok");
        expect(currentConfirm()!.text).toBe("Second");

        answerConfirm(currentConfirm()!.id, "cancel");
        expect(await first).toBe(true);
        expect(await second).toBe(false);
    });

    it("holds the flow until a message is closed, in turn", async () => {
        const question = confirmDialog("First", OPTIONS);
        const closed = vi.fn();
        const message = alertDialog("Second", { title: "Import" }).then(closed);
        answerConfirm(currentConfirm()!.id, "ok");
        await question;
        expect(currentConfirm()).toMatchObject({
            kind: "alert",
            text: "Second",
            options: { title: "Import", okLabel: "OK" },
        });
        expect(isConfirmOpen()).toBe(true);
        expect(closed).not.toHaveBeenCalled();
        answerConfirm(currentConfirm()!.id, "dismiss");
        await message;
        expect(closed).toHaveBeenCalledTimes(1);
        expect(isConfirmOpen()).toBe(false);
    });
    it("dismisses every question when the host goes away", async () => {
        const all = Promise.all([
            confirmDialog("First", OPTIONS),
            confirmDialog("Second", OPTIONS),
        ]);
        dismissAllConfirms();
        expect(await all).toEqual([false, false]);
        expect(currentConfirm()).toBeNull();
    });

    it("notifies subscribers until they unsubscribe", () => {
        const listener = vi.fn();
        const stop = subscribeConfirm(listener);
        void confirmDialog("Sure?", OPTIONS);
        expect(listener).toHaveBeenCalledTimes(1);
        stop();
        dismissAllConfirms();
        expect(listener).toHaveBeenCalledTimes(1);
    });
});
