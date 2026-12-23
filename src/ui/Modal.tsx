import {
    useEffect,
    useRef,
    type CSSProperties,
    type FormEventHandler,
    type KeyboardEventHandler,
    type ReactNode,
    type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { isAlwaysOnTopLayerOpen, useModalLayer } from "../app/modalLayer";

interface ModalProps {
    // Called on Esc and on backdrop click; ignored while `busy`
    onClose?: () => void;
    busy?: boolean;
    // Backdrop click closes the modal (default true)
    closeOnBackdrop?: boolean;
    // Classes of the dialog card (default "modal-card")
    className?: string;
    backdropClassName?: string;
    style?: CSSProperties;
    ariaLabel?: string;
    // Renders the card as a <form> (submit buttons inside it work as usual)
    as?: "div" | "form";
    onSubmit?: FormEventHandler<HTMLFormElement>;
    noValidate?: boolean;
    onKeyDown?: KeyboardEventHandler<HTMLElement>;
    // Renders into document.body (e.g. when opened from a clipped dock window)
    portal?: boolean;
    // Stays the top layer even when another modal opens later
    alwaysOnTop?: boolean;
    children: ReactNode;
}

// Shared dialog shell. While open it blocks the editor shortcuts, closes on
// Esc (only the top modal) and optionally on backdrop click, keeps Tab focus
// inside the dialog, and moves focus into it: to an element marked
// `data-autofocus`, or to the dialog itself when nothing inside has focus.
export function Modal({
    onClose,
    busy = false,
    closeOnBackdrop = true,
    className = "modal-card",
    backdropClassName,
    style,
    ariaLabel,
    as = "div",
    onSubmit,
    noValidate,
    onKeyDown,
    portal = false,
    alwaysOnTop = false,
    children,
}: ModalProps) {
    const cardRef = useRef<HTMLElement>(null);
    const busyRef = useRef(busy);
    busyRef.current = busy;
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    function requestClose() {
        if (!busyRef.current) onCloseRef.current?.();
    }

    useModalLayer({
        alwaysOnTop,
        onEscape: requestClose,
        trapFocusRef: cardRef,
    });

    // autoFocus elements already have focus when this runs
    useEffect(() => {
        // Opened behind a confirmation: the focus stays there
        if (!alwaysOnTop && isAlwaysOnTopLayerOpen()) return;
        const card = cardRef.current;
        if (!card || card.contains(document.activeElement)) return;
        const preferred = card.querySelector<HTMLElement>("[data-autofocus]");
        (preferred ?? card).focus({ preventScroll: true });
    }, []);

    const cardProps = {
        className: `${className} modal-dialog`,
        style,
        role: "dialog",
        "aria-modal": true,
        "aria-label": ariaLabel,
        tabIndex: -1,
        onKeyDown,
    } as const;

    const content = (
        <div
            className={`modal-backdrop${backdropClassName ? ` ${backdropClassName}` : ""}`}
            onMouseDown={(e) => {
                if (closeOnBackdrop && e.target === e.currentTarget) {
                    requestClose();
                }
            }}
        >
            {as === "form" ? (
                <form
                    {...cardProps}
                    ref={cardRef as RefObject<HTMLFormElement>}
                    noValidate={noValidate}
                    onSubmit={onSubmit}
                >
                    {children}
                </form>
            ) : (
                <div {...cardProps} ref={cardRef as RefObject<HTMLDivElement>}>
                    {children}
                </div>
            )}
        </div>
    );

    return portal ? createPortal(content, document.body) : content;
}
