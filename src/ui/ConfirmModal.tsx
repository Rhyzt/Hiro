import { useEffect, useState, useSyncExternalStore } from "react";
import {
    answerConfirm,
    currentConfirm,
    dismissAllConfirms,
    subscribeConfirm,
    type ConfirmAnswer,
    type ConfirmRequest,
} from "../app/confirmDialog";
import { Modal } from "./Modal";

interface ConfirmModalProps {
    request: ConfirmRequest;
    onAnswer: (answer: ConfirmAnswer) => void;
}

// Esc dismisses; the backdrop does not close it so a stray click never decides
function ConfirmModal({ request, onAnswer }: ConfirmModalProps) {
    const { title, okLabel, cancelLabel = "Cancel", danger = false } =
        request.options;
    const [previousFocus] = useState(() => document.activeElement);

    // Back to where the focus was, e.g. inside the modal below
    useEffect(
        () => () => {
            if (
                previousFocus instanceof HTMLElement &&
                previousFocus.isConnected
            ) {
                previousFocus.focus({ preventScroll: true });
            }
        },
        [previousFocus],
    );

    return (
        <Modal
            ariaLabel={title}
            className="modal-card confirm-modal"
            backdropClassName="confirm-backdrop"
            alwaysOnTop
            closeOnBackdrop={false}
            onClose={() => onAnswer("dismiss")}
            onKeyDown={(e) => {
                // The key that opened the dialog, still held, must not answer it
                if (e.repeat && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                }
            }}
        >
            <h3 className="batch-modal-title">{title}</h3>
            <p className="confirm-text">{request.text}</p>
            <div className="modal-actions">
                {request.kind === "confirm" && (
                    <button
                        data-autofocus={danger ? true : undefined}
                        onClick={() => onAnswer("cancel")}
                    >
                        {cancelLabel}
                    </button>
                )}
                <button
                    className={danger ? "btn-danger-solid" : "btn-primary"}
                    data-autofocus={danger ? undefined : true}
                    onClick={() => onAnswer("ok")}
                >
                    {okLabel}
                </button>
            </div>
        </Modal>
    );
}

let mountedHosts = 0;

// Mounted once next to App, so a question works on every screen
export function ConfirmHost() {
    const request = useSyncExternalStore(subscribeConfirm, currentConfirm);

    // Strict Mode unmounts and mounts again at once: that must not dismiss
    // a message raised during startup
    useEffect(() => {
        mountedHosts++;
        return () => {
            mountedHosts--;
            queueMicrotask(() => {
                if (mountedHosts === 0) dismissAllConfirms();
            });
        };
    }, []);

    if (request === null) return null;
    return (
        <ConfirmModal
            key={request.id}
            request={request}
            onAnswer={(answer) => answerConfirm(request.id, answer)}
        />
    );
}
