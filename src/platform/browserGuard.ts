export interface GuardKeyEventLike {
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
}

const NON_TEXT_INPUT_TYPES = new Set([
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
]);

const CTRL_BLOCKED_ANY_SHIFT = new Set([
    "KeyP", // Print / system print
    "KeyF", // Find in page
    "KeyG", // Find next / previous
    "KeyR", // Reload / hard reload
    "KeyN", // New browser window / incognito
    "KeyT", // New / reopen tab
    "Equal", // Browser zoom in
    "Minus", // Browser zoom out
    "Digit0", // Reset browser zoom
    "NumpadAdd",
    "NumpadSubtract",
    "Numpad0",
]);

const CTRL_BLOCKED_NO_SHIFT = new Set([
    "KeyU", // View source
    "KeyJ", // Downloads (Ctrl+Shift+J stays free for DevTools console)
    "KeyH", // Browser history (when not handled by Hiro)
    "KeyS", // Save webpage (when not handled by Hiro)
    "KeyO", // Open file in browser (when not handled by Hiro)
    "KeyL", // Focus address bar
    "KeyW", // Close tab (when not handled by Hiro)
]);

// Returns true for native browser shortcuts that should be suppressed in
// WebView2 if Hiro did not already handle them. DevTools keys remain enabled.
export function shouldBlockBrowserKey(e: GuardKeyEventLike): boolean {
    const ctrl = e.ctrlKey || e.metaKey;

    // Keep DevTools shortcuts available
    if (e.code === "F12") return false;
    if (
        ctrl &&
        e.shiftKey &&
        !e.altKey &&
        (e.code === "KeyI" || e.code === "KeyJ")
    ) {
        return false;
    }

    // Dedicated browser navigation keys
    if (
        e.code === "BrowserBack" ||
        e.code === "BrowserForward" ||
        e.code === "BrowserRefresh" ||
        e.code === "BrowserSearch" ||
        e.code === "BrowserHome"
    ) {
        return true;
    }

    // Function keys with browser actions (Find, Reload, Address bar, Caret browsing)
    if (
        !e.altKey &&
        (e.code === "F3" ||
            e.code === "F5" ||
            e.code === "F6" ||
            e.code === "F7")
    ) {
        return true;
    }

    // History navigation and address bar focus
    if (
        e.altKey &&
        !ctrl &&
        !e.shiftKey &&
        (e.code === "ArrowLeft" || e.code === "ArrowRight" || e.code === "KeyD")
    ) {
        return true;
    }

    if (ctrl && !e.altKey) {
        if (CTRL_BLOCKED_ANY_SHIFT.has(e.code)) return true;
        if (!e.shiftKey && CTRL_BLOCKED_NO_SHIFT.has(e.code)) return true;
    }

    return false;
}

export function isEditableTextTarget(target: EventTarget | null): boolean {
    if (!target || typeof target !== "object") return false;
    const el = target as {
        tagName?: string;
        type?: string;
        isContentEditable?: boolean;
    };
    if (el.isContentEditable) return true;
    const tag = el.tagName?.toUpperCase();
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
        const type = (el.type ?? "text").toLowerCase();
        return !NON_TEXT_INPUT_TYPES.has(type);
    }
    return false;
}

export function shouldBlockContextMenu(target: EventTarget | null): boolean {
    return !isEditableTextTarget(target);
}

// Installs global listeners in bubble phase so Hiro's own shortcuts and
// custom context menus run first; only unhandled browser actions are blocked.
export function installBrowserGuard(): () => void {
    const onKeyDown = (e: KeyboardEvent) => {
        if (e.defaultPrevented) return;
        if (shouldBlockBrowserKey(e)) {
            e.preventDefault();
        }
    };

    const onContextMenu = (e: MouseEvent) => {
        if (e.defaultPrevented) return;
        if (shouldBlockContextMenu(e.target)) {
            e.preventDefault();
        }
    };

    const onWheel = (e: WheelEvent) => {
        if (e.defaultPrevented) return;
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
        }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("wheel", onWheel, { passive: false });

    return () => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("contextmenu", onContextMenu);
        window.removeEventListener("wheel", onWheel);
    };
}
