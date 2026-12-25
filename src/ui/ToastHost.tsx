import { useEffect, useRef, useSyncExternalStore } from "react";
import { isConfirmOpen, subscribeConfirm } from "../app/confirmDialog";
import {
    currentToasts,
    dismissToast,
    setToastsPaused,
    subscribeToasts,
    type Toast,
} from "../app/toasts";
import { CloseIcon } from "./commonIcons";

interface ToastCardProps {
    toast: Toast;
    onDismiss: () => void;
}

export function ToastCard({ toast, onDismiss }: ToastCardProps) {
    const { kind, title, text, action, count } = toast;
    const isError = kind === "error";
    const hoveredRef = useRef(false);

    function setHovered(hovered: boolean) {
        hoveredRef.current = hovered;
        setToastsPaused("hover", hovered);
    }

    // Closing the card under the mouse never fires its mouseleave
    useEffect(
        () => () => {
            if (hoveredRef.current) setToastsPaused("hover", false);
        },
        [],
    );

    return (
        <div
            className={`toast ${kind}${action ? " has-action" : ""}`}
            role={isError ? "alert" : "status"}
            // Keeps the focus in the modal or the editor
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={isError ? () => setHovered(true) : undefined}
            onMouseLeave={isError ? () => setHovered(false) : undefined}
        >
            <span className="toast-dot" />
            <span className="toast-text">
                {title && <strong className="toast-title">{title}</strong>}
                {text}
            </span>
            {count > 1 && <span className="toast-count">×{count}</span>}
            {action && (
                <button
                    className="btn-compact"
                    onClick={() => {
                        onDismiss();
                        action.run();
                    }}
                >
                    {action.label}
                </button>
            )}
            {isError && (
                <button
                    className="btn-step"
                    title="Dismiss notice"
                    aria-label="Dismiss notice"
                    onClick={onDismiss}
                >
                    <CloseIcon size={12} className="icon-inline" />
                </button>
            )}
        </div>
    );
}

// Mounted once next to App, so a notice works on every screen
export function ToastHost() {
    const { visible, waiting } = useSyncExternalStore(
        subscribeToasts,
        currentToasts,
    );
    const dialogOpen = useSyncExternalStore(subscribeConfirm, isConfirmOpen);

    useEffect(() => {
        setToastsPaused("dialog", dialogOpen);
        return () => setToastsPaused("dialog", false);
    }, [dialogOpen]);

    // An error raised while the user is in another window waits for them
    useEffect(() => {
        const onFocus = () => setToastsPaused("unfocused", false);
        const onBlur = () => setToastsPaused("unfocused", true);
        setToastsPaused("unfocused", !document.hasFocus());
        window.addEventListener("focus", onFocus);
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("focus", onFocus);
            window.removeEventListener("blur", onBlur);
            setToastsPaused("unfocused", false);
        };
    }, []);

    if (visible.length === 0) return null;
    return (
        <div className="toast-host">
            {visible.map((toast) => (
                <ToastCard
                    key={toast.id}
                    toast={toast}
                    onDismiss={() => dismissToast(toast.id)}
                />
            ))}
            {waiting > 0 && (
                <div className="toast-waiting" role="status">
                    +{waiting} more
                </div>
            )}
        </div>
    );
}
