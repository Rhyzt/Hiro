import { useEffect, useState } from "react";
import { readClipboardText } from "../platform/clipboard";
import {
    cleanProfileName,
    COLLAB_INVITE_PREFIX,
    MAX_PROFILE_NAME_CHARS,
} from "../core/collab/protocol";
import { Modal } from "./Modal";

interface JoinSessionModalProps {
    // Connecting to the host, or waiting for the host to let this mapper in
    connecting: boolean;
    waitingForHost: boolean;
    // Waiting for this mapper's previous connection to close (tries again)
    waitingForOldConnection: boolean;
    // The mapper has no collab name yet: it is asked here too
    needsName: boolean;
    // Why the last join failed (null: it did not)
    error: string | null;
    onJoin: (invite: string, name?: string) => void;
    // Gives up a join in progress
    onCancelJoin: () => void;
    onClose: () => void;
}

// Home → Join Session (and the palette's Join without an invite on the
// clipboard): paste the host's invite. While the host decides (Ask
// policy) it shows that, with a way to give up; a failed join shows why.
export function JoinSessionModal({
    connecting,
    waitingForHost,
    waitingForOldConnection,
    needsName,
    error,
    onJoin,
    onCancelJoin,
    onClose,
}: JoinSessionModalProps) {
    const [invite, setInvite] = useState("");
    const [name, setName] = useState("");
    const busy = connecting || waitingForHost || waitingForOldConnection;
    const nameOk = !needsName || cleanProfileName(name) !== "";
    const canJoin = invite.trim() !== "" && nameOk;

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
                        : waitingForOldConnection
                          ? "Waiting for your previous connection to close…"
                          : "Connecting to the host…"}
                </p>
            ) : (
                <form
                    id="join-session-form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (!canJoin) return;
                        onJoin(invite.trim(), needsName ? cleanProfileName(name) : undefined);
                    }}
                >
                    {needsName && (
                        <label className="field-row">
                            <span className="field-label">Your name</span>
                            <input
                                type="text"
                                value={name}
                                maxLength={MAX_PROFILE_NAME_CHARS}
                                data-autofocus
                                placeholder="The name other mappers will see"
                                onChange={(e) => setName(e.target.value)}
                            />
                        </label>
                    )}
                    <label className="field-row">
                        <span className="field-label">Invite from the host</span>
                        <input
                            type="text"
                            value={invite}
                            data-autofocus={needsName ? undefined : true}
                            placeholder={`${COLLAB_INVITE_PREFIX}…`}
                            onChange={(e) => setInvite(e.target.value)}
                        />
                    </label>
                    {error !== null && <div className="collab-join-error">{error}</div>}
                    <p className="collab-offer-note">
                        The host's map opens in the editor; its files are downloaded
                        to a session folder. Save a copy to keep it after the session.
                        {needsName &&
                            " You can change your name and add a picture in Options → Collab."}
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
                        disabled={!canJoin}
                    >
                        Join
                    </button>
                )}
            </div>
        </Modal>
    );
}
