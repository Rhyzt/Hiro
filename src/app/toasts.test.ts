import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    answerConfirm,
    confirmDialog,
    currentConfirm,
    dismissAllConfirms,
} from "./confirmDialog";
import {
    clearRoutineToasts,
    currentToasts,
    dismissToast,
    MAX_STACKED_TOASTS,
    MAX_TOAST_ERROR_CHARS,
    notifyError,
    setToastsPaused,
    setToastsQuiet,
    showToast,
    subscribeToasts,
    toastDuration,
} from "./toasts";

const texts = () => currentToasts().visible.map((t) => t.text);

function dismissAll() {
    while (currentToasts().visible.length > 0) {
        dismissToast(currentToasts().visible[0].id);
    }
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    for (const reason of ["hover", "dialog"]) setToastsPaused(reason, false);
    setToastsQuiet(false);
    dismissAll();
    dismissAllConfirms();
    vi.useRealTimers();
});

describe("toast duration", () => {
    it("keeps errors longer than warnings, and warnings by length", () => {
        expect(toastDuration("ok", "x".repeat(500), false)).toBe(3600);
        expect(toastDuration("warn", "short", false)).toBe(3600);
        expect(toastDuration("warn", "x".repeat(100), false)).toBe(6000);
        expect(toastDuration("warn", "x".repeat(500), false)).toBe(8000);
        expect(toastDuration("error", "short", false)).toBe(10000);
    });

    it("leaves time to click a button", () => {
        expect(toastDuration("ok", "Saved", true)).toBe(8000);
        expect(toastDuration("error", "Failed", true)).toBe(10000);
    });

    it("goes away when its time is over", () => {
        showToast("Saved");
        showToast("Failed", "error");
        vi.advanceTimersByTime(3599);
        expect(texts()).toEqual(["Saved", "Failed"]);
        vi.advanceTimersByTime(1);
        expect(texts()).toEqual(["Failed"]);
        vi.advanceTimersByTime(6400);
        expect(texts()).toEqual([]);
    });
});

describe("toast queue", () => {
    it("replaces a confirmation only with another confirmation", () => {
        showToast("Failed", "error");
        showToast("Blocked", "warn");
        showToast("Keep pitch: ON");
        showToast("Keep pitch: OFF");
        expect(texts()).toEqual(["Failed", "Blocked", "Keep pitch: OFF"]);
    });

    it("keeps the errors over the limit waiting, with their time intact", () => {
        const total = MAX_STACKED_TOASTS + 2;
        for (let i = 1; i <= total; i++) showToast(`Error ${i}`, "error");
        expect(texts()).toEqual(["Error 1", "Error 2", "Error 3", "Error 4"]);
        expect(currentToasts().waiting).toBe(2);

        vi.advanceTimersByTime(9000);
        dismissToast(currentToasts().visible[0].id);
        expect(texts()).toEqual(["Error 2", "Error 3", "Error 4", "Error 5"]);
        expect(currentToasts().waiting).toBe(1);

        vi.advanceTimersByTime(1000);
        expect(texts()).toEqual(["Error 5", "Error 6"]);
        vi.advanceTimersByTime(8999);
        expect(texts()).toEqual(["Error 5", "Error 6"]);
        vi.advanceTimersByTime(1);
        expect(texts()).toEqual(["Error 6"]);
    });

    it("shows a confirmation even when the errors fill the stack", () => {
        for (let i = 1; i <= MAX_STACKED_TOASTS + 1; i++) {
            showToast(`Error ${i}`, "error");
        }
        showToast("Autosaved");
        expect(texts()).toContain("Autosaved");
        expect(currentToasts().waiting).toBe(1);
    });

    it("counts a repeated error instead of stacking it", () => {
        showToast("Failed", "error");
        vi.advanceTimersByTime(9000);
        showToast("Failed", "error");
        expect(currentToasts().visible).toMatchObject([
            { text: "Failed", count: 2 },
        ]);
        // Its time started over
        vi.advanceTimersByTime(9999);
        expect(texts()).toEqual(["Failed"]);
        vi.advanceTimersByTime(1);
        expect(texts()).toEqual([]);
    });

    it("does not merge the same text with another title", async () => {
        await notifyError("Access denied", "Could not open the folder");
        await notifyError("Access denied", "Could not delete the skin");
        expect(currentToasts().visible).toHaveLength(2);
    });
});

describe("closing toasts", () => {
    it("closes only the one asked for, once", () => {
        showToast("First", "error");
        showToast("Second", "error");
        const { id } = currentToasts().visible[0];
        dismissToast(id);
        dismissToast(id);
        expect(texts()).toEqual(["Second"]);
    });

    it("keeps the errors when the map changes", () => {
        showToast("Failed", "error");
        showToast("Blocked", "warn");
        showToast("Saved");
        clearRoutineToasts();
        expect(texts()).toEqual(["Failed"]);
    });

    it("hides only the confirmations while quiet", () => {
        showToast("Saved");
        setToastsQuiet(true);
        expect(texts()).toEqual([]);
        showToast("Autosaved");
        showToast("Blocked", "warn");
        showToast("Failed", "error");
        expect(texts()).toEqual(["Blocked", "Failed"]);
        setToastsQuiet(false);
        showToast("Autosaved");
        expect(texts()).toContain("Autosaved");
    });

    it("notifies subscribers until they unsubscribe", () => {
        const listener = vi.fn();
        const stop = subscribeToasts(listener);
        showToast("Saved");
        expect(listener).toHaveBeenCalledTimes(1);
        stop();
        showToast("Saved again");
        expect(listener).toHaveBeenCalledTimes(1);
    });
});

describe("paused toasts", () => {
    it("holds the time of the errors until every reason is gone", () => {
        showToast("Failed", "error");
        showToast("Saved");
        vi.advanceTimersByTime(2000);
        setToastsPaused("hover", true);
        setToastsPaused("dialog", true);
        vi.advanceTimersByTime(60000);
        expect(texts()).toEqual(["Failed"]);
        setToastsPaused("hover", false);
        vi.advanceTimersByTime(60000);
        expect(texts()).toEqual(["Failed"]);
        setToastsPaused("dialog", false);
        vi.advanceTimersByTime(7999);
        expect(texts()).toEqual(["Failed"]);
        vi.advanceTimersByTime(1);
        expect(texts()).toEqual([]);
    });

    it("holds an error raised while paused", () => {
        setToastsPaused("dialog", true);
        showToast("Failed", "error");
        vi.advanceTimersByTime(60000);
        expect(texts()).toEqual(["Failed"]);
        setToastsPaused("dialog", false);
        vi.advanceTimersByTime(10000);
        expect(texts()).toEqual([]);
    });
});

describe("notifyError", () => {
    it("does not wait for a short error to be closed", async () => {
        await notifyError(new Error("Access denied"), "Could not open the map");
        await notifyError("os error 5", "Could not open the map");
        expect(currentToasts().visible).toMatchObject([
            {
                kind: "error",
                title: "Could not open the map",
                text: "Access denied",
            },
            { kind: "error", text: "os error 5" },
        ]);
        expect(currentConfirm()).toBeNull();
    });

    it("shows a long or multi-line error as a dialog and waits for it", async () => {
        const atLimit = "x".repeat(MAX_TOAST_ERROR_CHARS);
        await notifyError(atLimit, "Import");
        expect(texts()).toEqual([atLimit]);

        for (const text of [`${atLimit}x`, "First line\nSecond line"]) {
            const closed = vi.fn();
            const done = notifyError(text, "Import").then(closed);
            expect(currentConfirm()).toMatchObject({
                kind: "alert",
                text,
                options: { title: "Import" },
            });
            await Promise.resolve();
            expect(closed).not.toHaveBeenCalled();
            answerConfirm(currentConfirm()!.id, "ok");
            await done;
            expect(closed).toHaveBeenCalledTimes(1);
        }
        expect(texts()).toEqual([atLimit]);
    });

    it("waits behind an open question", async () => {
        const question = confirmDialog("Sure?", {
            title: "Delete",
            okLabel: "Delete",
        });
        const error = notifyError("First\nSecond", "Import");
        expect(currentConfirm()!.kind).toBe("confirm");
        answerConfirm(currentConfirm()!.id, "ok");
        expect(await question).toBe(true);
        expect(currentConfirm()!.kind).toBe("alert");
        answerConfirm(currentConfirm()!.id, "dismiss");
        await error;
    });
});
