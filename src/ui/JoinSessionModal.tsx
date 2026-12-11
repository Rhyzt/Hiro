import { useEffect, useState } from "react";
import { readClipboardText } from "../platform/clipboard";
import { COLLAB_INVITE_PREFIX } from "../core/collab/protocol";
import { Modal } from "./Modal";

interface JoinSessionModalProps {
    // Connecting to the host, or waiting for the host to let this mapper in
    connecting: boolean;
    waitingForHost: boolean;
    onJoin: (invite: string) => void;
    // Gives up a join in progress
    onCancelJoin: () => void;
    onClose: () => void;
}

// Home → Join Session: paste the host's invite. While the host decides
// (Ask policy) it shows that, with a way to give up.
export function JoinSessionModal({
    connecting,
    waitingForHost,
    onJoin,
    onCancelJoin,
    onClose,
}: JoinSessionModalProps) {
    const [invite, setInvite] = useState("");
    const busy = connecting || waitingForHost;

    // An invite already on the clipboard is filled in
    useEffect(() => {
        let alive = true;
        void readClipboardText().then((text) => {
            const trimmed = text?.trim() ?? "";
            if (alive && trimmed.startsWith(COLLAB_INVITE_PREFIX)) setInvite(trimmed);
        });
        return () => {
            alive = false;
        };
    }, []);

    function close() {
        if (busy) onCancelJoin();
        onClose();
    }

    return (
        <Modal ariaLabel="Join a collab session" closeOnBackdrop={!busy} onClose={close}>
            <h3 className="batch-modal-title">Join a collab session</h3>
            {busy ? (
                <p>
                    {waitingForHost
                        ? "Waiting for the host to let you in…"
                        : "Connecting to the host…"}
                </p>
            ) : (
                <form
                    id="join-session-form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (invite.trim() !== "") onJoin(invite.trim());
                    }}
                >
                    <label className="field-row">
                        <span className="field-label">Invite from the host</span>
                        <input
                            type="text"
                            value={invite}
                            data-autofocus
                            placeholder={`${COLLAB_INVITE_PREFIX}…`}
                            onChange={(e) => setInvite(e.target.value)}
                        />
                    </label>
                    <p className="collab-offer-note">
                        The host's map opens in the editor; its files are downloaded
                        to a session folder. Save a copy to keep it after the session.
                    </p>
                </form>
            )}
            <div className="modal-actions">
                <button onClick={close}>{busy ? "Cancel" : "Close"}</button>
                {!busy && (
                    <button
                        type="submit"
                        form="join-session-form"
                        className="btn-primary"
                        disabled={invite.trim() === ""}
                    >
                        Join
                    </button>
                )}
            </div>
        </Modal>
    );
}
